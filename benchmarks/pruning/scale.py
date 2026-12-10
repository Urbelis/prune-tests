"""Compare two Prune Tests scanners on the six pinned suites.

Install each checkout's locked Node dependencies first. Set PRUNE_BENCH_SOURCE_DIR
to a parent directory of local upstream checkouts to avoid the initial downloads.
The manifest supplies the independently counted declaration lines for each spec.
Runtime measures one scanner CLI process per checkout and suite, including startup
and index output. It excludes source staging and report analysis. The command exits
with status 1 for new inventory differences or diagnostics and writes their details.
"""

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from time import perf_counter

from benchmark_sources import stage_file


HERE = Path(__file__).resolve().parent


def track(source: Path) -> None:
    for args in (["init", "-q"], ["add", "-f", "."], ["commit", "--no-gpg-sign", "-qm", "Pinned source"]):
        subprocess.run(["git", "-C", str(source), "-c", "core.hooksPath=/dev/null", "-c", "user.name=Benchmark",
                        "-c", "user.email=benchmark@example.invalid", *args], check=True)


def finding_key(row: dict) -> str:
    """Identify a finding by its source locations, independent of rank and wording."""
    location = f"{row['kind']} {row['path']}"
    if cases := row.get("cases"):
        location += ":" + ",".join(str(line) for line in sorted(case["line"] for case in cases))
    elif "line" in row:
        location += f":{row['line']}:{row.get('column', 0)}"
    if lower := row.get("lower"):
        location += f" -> {lower['path']}:{lower['line']}"
    if call := row.get("callSite"):
        location += f" call={call['line']} observer={row['source']}:{row['observation']['observer']['line']}"
    evidence = row.get("evidence", {})
    for key in sorted(evidence):
        if key == "pattern" or key.endswith("Line"):
            location += f" {key}={evidence[key]}"
    return location


def scan(checkout: Path, source: Path, index: Path, expected: dict) -> tuple[dict, Counter]:
    started = perf_counter()
    subprocess.run(["node", str(checkout / "scripts" / "scan.mjs"), "index", "--repo", str(source),
                    "--out", str(index)], check=True, stdout=subprocess.DEVNULL)
    elapsed = round(perf_counter() - started, 3)
    report = json.loads(index.read_bytes())
    observed = {
        file["path"]: [case["line"] for case in file["declarations"]]
        for file in report["files"] if file["path"] in expected
    }
    mismatches = {
        path: {"missing": sorted((Counter(lines) - Counter(observed.get(path, []))).elements()),
               "extra": sorted((Counter(observed.get(path, [])) - Counter(lines)).elements())}
        for path, lines in expected.items() if sorted(lines) != sorted(observed.get(path, []))
    }
    missing_inventory = sorted(expected.keys() - observed.keys())
    candidates = [row for row in report["candidates"] if row["path"] in expected]
    warnings = [row for row in report["warnings"] if row["path"] in expected]
    keys = Counter(finding_key(row) for row in candidates + warnings)
    return {
        "specsInScannerInventory": len(observed),
        "missingInventoryPaths": missing_inventory,
        "declarations": sum(len(lines) for lines in observed.values()),
        "filesWithMatchingDeclarationLines": len(observed.keys() - mismatches.keys()),
        "declarationLineDifferences": mismatches,
        "candidates": len(candidates),
        "warnings": len(warnings),
        "byKind": dict(sorted(Counter(row["kind"] for row in candidates + warnings).items())),
        "diagnostics": report["diagnostics"],
        "scannerSeconds": elapsed,
    }, keys


def inventory_problems(scan_result: dict) -> Counter:
    problems = Counter(f"Missing inventory row: {path}" for path in scan_result["missingInventoryPaths"])
    for path, diff in scan_result["declarationLineDifferences"].items():
        for direction, lines in diff.items():
            problems.update(f"{direction.capitalize()} declaration: {path}:{line}" for line in lines)
    for diagnostic in scan_result["diagnostics"]:
        description = f"{diagnostic['reason']}: {diagnostic['path']}"
        if errors := diagnostic.get("errors"):
            problems.update(f"{description}:{error['line']} (TS{error['code']})" for error in errors)
        else:
            problems[description] += 1
    return problems


def summarize(roots: dict[str, Path]) -> dict:
    versions = {
        side: {"commit": subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip(),
               "modifiedScannerFiles": subprocess.check_output(
                   ["git", "-C", str(root), "status", "--porcelain", "--", "scripts", "package.json", "package-lock.json"],
                   text=True).splitlines()}
        for side, root in roots.items()
    }
    suites = []
    projects = ["appsmith", "grafana", "gutenberg", "kibana", "mattermost", "metabase"]
    for order, project in enumerate(projects):
        manifest = HERE / "scale" / f"{project}.jsonl"
        raw_manifest = manifest.read_bytes()
        header, *files = [json.loads(line) for line in raw_manifest.splitlines()]
        if len({file["path"] for file in files}) != len(files):
            raise ValueError(f"Duplicate paths in {manifest.name}")
        expected = {entry["path"]: entry["lines"] for entry in files if "lines" in entry}
        with TemporaryDirectory() as work:
            scratch = Path(work)
            source = scratch / "source"

            def stage(entry: dict) -> None:
                path = entry["path"]
                stage_file(source / path, manifest.stem, header["repo"], header["revision"], path, entry["blob"])

            with ThreadPoolExecutor(max_workers=8) as pool:
                list(pool.map(stage, files))
            track(source)
            results = {}
            keys = {}
            sides = ["before", "after"] if order % 2 == 0 else ["after", "before"]
            for side in sides:
                results[side], keys[side] = scan(roots[side], source, scratch / f"{side}.json", expected)
            new_problems = inventory_problems(results["after"]) - inventory_problems(results["before"])
            suites.append({
                **header, "manifestSha256": sha256(raw_manifest).hexdigest(),
                "specs": len(expected), "expectedDeclarations": sum(map(len, expected.values())),
                "before": results["before"], "after": results["after"],
                "newInventoryProblems": sorted(new_problems.elements()),
                "missingFindings": sorted((keys["before"] - keys["after"]).elements()),
                "newFindings": sorted((keys["after"] - keys["before"]).elements()),
            })
            print(f"{header['repo']}  {results['before']['candidates']} -> {results['after']['candidates']} candidates",
                  flush=True)
    totals = {"specs": sum(s["specs"] for s in suites),
              "expectedDeclarations": sum(s["expectedDeclarations"] for s in suites)}
    for side in roots:
        totals[side] = {field: sum(s[side][field] for s in suites) for field in
                        ["specsInScannerInventory", "declarations", "filesWithMatchingDeclarationLines", "candidates", "warnings"]}
        totals[side]["diagnostics"] = sum(len(s[side]["diagnostics"]) for s in suites)
        totals[side]["scannerSeconds"] = round(sum(s[side]["scannerSeconds"] for s in suites), 3)
    for field in ["missingFindings", "newFindings", "newInventoryProblems"]:
        totals[field] = sum(len(s[field]) for s in suites)
    return {"node": subprocess.check_output(["node", "--version"], text=True).strip(),
            "scanners": versions, "totals": totals, "suites": suites}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--before", required=True, type=Path, help="Base scanner checkout")
    parser.add_argument("--after", required=True, type=Path, help="Candidate scanner checkout")
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    report = summarize({"before": args.before.resolve(), "after": args.after.resolve()})
    args.output.parent.mkdir(exist_ok=True, parents=True)
    args.output.write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report["totals"], indent=2))
    if report["totals"]["newInventoryProblems"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
