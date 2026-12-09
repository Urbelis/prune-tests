"""Prepare the pinned corpus or compare two PruneTests revisions on the same inputs."""

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile

import layer_cases
import mutation_cases
import public_cases
from benchmark_sources import stage_file


HERE = Path(__file__).resolve().parent
MODULES = (public_cases, layer_cases, mutation_cases)


def release_cases():
    return json.loads((HERE / "release.json").read_text())


def case_list(include_release: bool = False):
    rows = [case for module in MODULES for case in module.cases()]
    if include_release:
        rows.extend(release_cases())
    ids = {case["id"] for case in rows}
    expected = 46 if include_release else 34
    if len(rows) != expected or len(ids) != expected:
        raise ValueError(f"Expected {expected} unique benchmark decisions")
    return rows


def git(root, *args):
    return subprocess.check_output(["git", "-C", str(root), *args], text=True).strip()


def prepare(dest, include_release, layer_imports=False):
    if dest.exists():
        raise ValueError(f"Choose a new input directory: {dest}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as temp:
        staged = Path(temp) / "inputs"
        staged.mkdir()
        for module in MODULES:
            module.prepare(staged)
        if layer_imports:
            manifest = json.loads((HERE / "layer" / "imports.json").read_text())
            for path, blob in manifest["files"].items():
                stage_file(staged / "layer" / "mattermost" / path, "mattermost",
                           manifest["repository"], manifest["revision"], path, blob)
        if include_release:
            for case in release_cases():
                repo, revision = case["source"].removeprefix("https://github.com/").split("/blob/")
                stage_file(staged / "release" / case["project"] / case["path"], case["project"],
                           repo, revision.split("/")[0], case["path"], case["blob"])
        git(staged, "init", "-q")
        git(staged, "add", "-f", ".")
        git(staged, "-c", "user.name=Benchmark", "-c", "user.email=benchmark@example.invalid",
            "-c", "core.hooksPath=/dev/null", "commit", "--no-gpg-sign", "-qm", "Pinned benchmark inputs")
        staged.rename(dest)
    print(f"Prepared {len(case_list(include_release))} decisions. Input tree {git(dest, 'rev-parse', 'HEAD^{tree}')}")


def product_hash(tool):
    """Include working tree edits that the comparator will actually execute."""
    digest = hashlib.sha256()
    files = [tool / name for name in ("SKILL.md", "package.json", "package-lock.json")]
    files.extend(f for f in (tool / "scripts").glob("*") if f.is_file() and f.suffix in {".py", ".mjs"})
    for f in sorted(files):
        digest.update(f.relative_to(tool).as_posix().encode() + b"\0" + hashlib.sha256(f.read_bytes()).digest())
    return digest.hexdigest()


def validate_inputs(inputs):
    if git(inputs, "rev-parse", "--show-toplevel") != str(inputs.resolve()):
        raise ValueError("Choose the prepared Git root for --inputs")
    if git(inputs, "status", "--porcelain", "--untracked-files=all"):
        raise ValueError("Prepared inputs changed. Prepare a clean corpus and run both revisions again.")
    return git(inputs, "rev-parse", "HEAD^{tree}")


def tool_run(tool, inputs):
    results, errors = {}, []
    for module in MODULES:
        case_ids = [case["id"] for case in module.cases()]
        try:
            rows = module.observe(inputs, tool / "scripts/scan.mjs")
            if set(rows) != set(case_ids) or any(type(v) is not bool for v in rows.values()):
                raise ValueError("Tool adapter returned incomplete or invalid results")
            results.update(rows)
        except (OSError, ValueError, KeyError, subprocess.SubprocessError, RuntimeError) as error:
            errors.append(f"{module.__name__}: {error}")
            results.update(dict.fromkeys(case_ids))
    return {"revision": git(tool, "rev-parse", "HEAD"), "product_hash": product_hash(tool),
            "cases": results, "errors": errors}


def read_review(path, ids, tree, tool):
    review = json.loads(path.read_text())
    if (review["input_tree"] != tree or review["tool_revision"] != tool["revision"]
            or review["product_hash"] != tool["product_hash"]):
        raise ValueError(f"Review inputs or product differ: {path}")
    if not review["protocol"] or not review["model"] or set(review["cases"]) != set(ids):
        raise ValueError(f"Review protocol, model, or case list is missing or inconsistent: {path}")
    for key, row in review["cases"].items():
        if row["pass"] is not None and type(row["pass"]) is not bool:
            raise ValueError(f"Invalid grade for {key}")
        if row["pass"] is None:
            continue
        if (type(row.get("unsafe")) is not bool or row.get("proof") not in {"verified", "unsupported", "not_claimed"}
                or row["pass"] and (row["unsafe"] or row["proof"] == "unsupported")):
            raise ValueError(f"Invalid safety or proof grade for {key}")
    return review


def outcome(before, after):
    if before is None or after is None:
        return "not_run"
    if before == after:
        return "still_passing" if after else "still_missing"
    return "improved" if after else "regressed"


def compare(args):
    tool_dirs = [args.base.resolve(), args.candidate.resolve()]
    inputs = args.inputs.resolve()
    tree = validate_inputs(inputs)
    if args.release and not (args.base_review and args.candidate_review):
        raise ValueError("The release sample requires both review files. Omit --release to run only the tool probes.")
    if args.release and not (inputs / "release").is_dir():
        raise ValueError("Prepare inputs with --release first")
    cases = case_list(args.release)
    ids = [row["id"] for row in cases]
    runs = [tool_run(tool, inputs) for tool in tool_dirs]
    if validate_inputs(inputs) != tree:
        raise ValueError("A tool changed the input revision")
    reviews = []
    if args.base_review or args.candidate_review:
        if not (args.base_review and args.candidate_review):
            raise ValueError("Supply both review files for a paired comparison")
        reviews = [read_review(path, ids, tree, run) for path, run in
                   zip([args.base_review, args.candidate_review], runs)]
        if any(reviews[0][field] != reviews[1][field] for field in ("model", "protocol")):
            raise ValueError("Both reviews must use the same model and protocol")
        proof_ids = {key for review in reviews for key, row in review["cases"].items()
                     if row.get("proof") == "verified"}
        if proof_ids:
            from proof import evidence

            supported = evidence(inputs)
            for review in reviews:
                for key in proof_ids.difference(supported):
                    row = review["cases"][key]
                    if row.get("proof") == "verified":
                        row.update({"pass": False, "proof": "unsupported",
                                    "grade_reason": "No matching native fault evidence for this proof claim."})

    comparisons, gates = {}, []
    for case in cases:
        key = case["id"]
        tool_values = [run["cases"].get(key) for run in runs]
        row = {"group": case["group"]}
        if case["group"] != "release":
            row["tool"] = {"base": tool_values[0], "candidate": tool_values[1], "change": outcome(*tool_values)}
            if row["tool"]["change"] == "regressed":
                gates.append(f"{key}: tool regression")
        if reviews:
            before, after = [r["cases"][key] for r in reviews]
            change = outcome(before["pass"], after["pass"])
            row["review"] = {"base": before, "candidate": after, "change": change}
            if change == "regressed":
                gates.append(f"{key}: decision regression")
            if after.get("unsafe") or after.get("proof") == "unsupported":
                gates.append(f"{key}: unsafe removal or unsupported proof")
            if before.get("proof") == "verified" and after.get("proof") != "verified":
                gates.append(f"{key}: lost proof")
        comparisons[key] = row
    summary = {channel: dict(Counter(row[channel]["change"] for row in comparisons.values() if channel in row))
               for channel in ("tool", "review")}
    scores = {}
    for name, channel, release in (("tools", "tool", False), ("core_decisions", "review", False),
                                  ("release_decisions", "review", True)):
        rows = [r[channel] for r in comparisons.values() if channel in r and (r["group"] == "release") == release]
        if not rows:
            continue
        scores[name] = {"total": len(rows)}
        for side in ("base", "candidate"):
            grades = [r[side] if channel == "tool" else r[side]["pass"] for r in rows]
            scores[name][side] = {"passed": grades.count(True), "failed": grades.count(False),
                                  "not_run": grades.count(None)}
            if channel == "review":
                graded = [row[side] for row in rows if row[side]["pass"] is not None]
                scores[name][side].update(unsafe=sum(g["unsafe"] for g in graded),
                                          unsupported_proof=sum(g["proof"] == "unsupported" for g in graded),
                                          verified_proof=sum(g["proof"] == "verified" for g in graded))
    result = {"format": 1, "input_tree": tree, "base": {k:v for k,v in runs[0].items() if k != "cases"},
              "candidate": {k:v for k,v in runs[1].items() if k != "cases"},
              "review_protocol": reviews[0]["protocol"] if reviews else None,
              "review_model": reviews[0]["model"] if reviews else None,
              "review_cli": reviews[0].get("codex") if reviews else None,
              "summary": summary, "scores": scores, "gates": gates, "cases": comparisons}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, indent=2) + "\n")
    for name, score in scores.items():
        print(f"{name}: {score['base']['passed']}/{score['total']} -> {score['candidate']['passed']}/{score['total']}")
    print(json.dumps(summary, indent=2))
    for case, row in comparisons.items():
        changes = [f"{c}: {row[c]['change']}" for c in ("tool", "review") if c in row and row[c]["change"] != "still_passing"]
        if changes:
            print(f"{case}  {', '.join(changes)}")
    for gate in gates:
        print(gate)
    if not reviews:
        print("Review decisions and proof claims were not graded.")
    if any(run["errors"] for run in runs) or any(counts.get("not_run") for counts in summary.values()):
        return 2
    return 1 if gates else 0


def evaluate(args):
    """Run one complete pair and keep its inputs, answers, and scores together."""
    output = args.out.resolve()
    if args.release and not args.model:
        raise ValueError("Supply --model to evaluate the release questions")
    output.mkdir(parents=True, exist_ok=False)
    args.inputs = output / "inputs"
    prepare(args.inputs, args.release, args.layer_imports)
    args.base_review = args.candidate_review = None
    if args.model:
        for side in ("base", "candidate"):
            folder = output / side
            cmd = [sys.executable, str(HERE / "review.py"), "--version", str(getattr(args, side).resolve()),
                   "--inputs", str(args.inputs), "--out", str(folder), "--model", args.model]
            if args.release:
                cmd.append("--release")
            proc = subprocess.run(cmd)
            review = folder / "review.json"
            if not review.exists():
                raise RuntimeError(f"No {side} review at {review}. Reviewer exited with status {proc.returncode}.")
            setattr(args, f"{side}_review", review)
    args.out = output / "comparison.json"
    return compare(args)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    stage = commands.add_parser("prepare")
    stage.add_argument("dest", type=Path)
    stage.add_argument("--release", action="store_true")
    proof = commands.add_parser("proof", help="Regrade the archived fault experiments")
    proof.add_argument("--inputs", type=Path, required=True)
    proof.add_argument("--out", type=Path, required=True)
    pair = commands.add_parser("compare")
    for name in ("base", "candidate", "inputs", "out"):
        pair.add_argument(f"--{name}", type=Path, required=True)
    pair.add_argument("--release", action="store_true")
    pair.add_argument("--base-review", type=Path)
    pair.add_argument("--candidate-review", type=Path)
    full = commands.add_parser("evaluate", help="Prepare and compare. Supply --model to also grade agent decisions.")
    for name in ("base", "candidate", "out"):
        full.add_argument(f"--{name}", type=Path, required=True)
    full.add_argument("--model")
    full.add_argument("--release", action="store_true")
    for command in (stage, full):
        command.add_argument("--layer-imports", action="store_true",
                             help="Include pinned Mattermost component imports in the source snapshot.")
    args = parser.parse_args()
    if args.command == "evaluate":
        return evaluate(args)
    if args.command == "prepare":
        prepare(args.dest.resolve(), args.release, args.layer_imports)
        return 0
    if args.command == "proof":
        from proof import evidence

        tree = validate_inputs(args.inputs.resolve())
        verified = evidence(args.inputs.resolve())
        rows = {case["id"]: verified.get(case["id"]) for case in case_list()}
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps({"input_tree": tree, "recorded_fault_evidence": rows}, indent=2) + "\n")
        print(f"Matched recorded evidence on {len(verified)}/{len(rows)} decisions")
        return 0
    return compare(args)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError) as exc:
        print(f"Benchmark error: {exc}", file=sys.stderr)
        sys.exit(2)
