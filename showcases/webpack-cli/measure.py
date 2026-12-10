"""Measure the complete webpack CLI help, info, and version suites on a clean checkout."""

import argparse
import hashlib
import json
import os
import platform
import shutil
import statistics
import subprocess
import tempfile
import time
from pathlib import Path

PIN = "7de630d80967e4a835b17fe5b899741c05451181"
FEATURES = ("help", "info", "version")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkout", type=Path)
    parser.add_argument("patch", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--pairs", type=int, default=8)
    args = parser.parse_args()
    if args.pairs < 2 or args.pairs % 2:
        parser.error("Choose an even number of pairs so each version runs first equally often.")
    repo, patch, output = (p.resolve() for p in (args.checkout, args.patch, args.output))
    if output.exists():
        parser.error("Choose a new results directory.")

    def git(*args):
        return subprocess.check_output(["git", *args], cwd=repo, text=True).strip()

    if git("rev-parse", "HEAD") != PIN or git("status", "--porcelain", "--untracked-files=no"):
        parser.error(
            "Use a clean checkout of " + PIN + " with dependencies installed and the CLI built."
        )
    paths = sorted(
        str(f.relative_to(repo)) for d in FEATURES for f in (repo / "test" / d).glob("*.test.js")
    )
    if len(paths) != 6:
        parser.error("Expected six upstream files across the three command suites.")
    command = [
        "npm",
        "run",
        "test:base",
        "--",
        "--runInBand",
        *["test/" + name for name in FEATURES],
        "--json",
    ]
    for tool in ("node", "npm", "yarn", "pnpm"):
        if shutil.which(tool) is None:
            parser.error(f"Install {tool} on PATH before measuring.")
    output.mkdir(parents=True)
    env = {**os.environ, "CI": "1"}
    patched = False
    completed = []
    identities = {}

    def set_variant(variant):
        nonlocal patched
        if patched != (variant == "pruned"):
            direction = ["--reverse"] if patched else []
            git("apply", "--check", *direction, str(patch))
            git("apply", *direction, str(patch))
            patched = not patched

    def run(variant, stage, pair, order):
        set_variant(variant)
        label = f"{stage}-{pair:02d}-{order}-{variant}"
        with tempfile.TemporaryDirectory() as tmp:
            report = Path(tmp) / "jest.json"
            with (output / (label + ".log")).open("wb") as log:
                start = time.perf_counter_ns()
                result = subprocess.run(
                    [*command, "--outputFile", str(report)],
                    check=False,
                    cwd=repo,
                    env=env,
                    stdout=log,
                    stderr=subprocess.STDOUT,
                )
                elapsed = (time.perf_counter_ns() - start) / 1e9
            if result.returncode or not report.is_file():
                raise RuntimeError(f"Unhealthy run {label}. Inspect its log.")
            data = json.loads(report.read_text())
        cases = sorted(
            (str(Path(f["name"]).relative_to(repo)), c["fullName"], c["status"])
            for f in data["testResults"]
            for c in f["assertionResults"]
        )
        if (
            not data["success"]
            or data["numPassedTestSuites"] != len(paths)
            or sorted({case[0] for case in cases}) != paths
            or data["numPassedTests"] != {"original": 105, "pruned": 100}[variant]
            or any(c[2] != "passed" for c in cases)
            or data["snapshot"]["unchecked"]
        ):
            raise RuntimeError(f"Incomplete or failed suite in {label}.")
        if variant in identities and identities[variant] != cases:
            raise RuntimeError(f"Test identities changed in {label}.")
        identities[variant] = cases
        row = {
            "stage": stage,
            "pair": pair,
            "position": order,
            "version": variant,
            "seconds": elapsed,
            "passed": len(cases),
            "files": len(paths),
            "snapshotsPassed": data["snapshot"]["matched"],
        }
        completed.append(row)
        print(f"{label}: {len(cases)} passed in {elapsed:.3f}s", flush=True)
        (output / "trials.json").write_text(json.dumps(completed, indent=2) + "\n")

    try:
        for index, variant in enumerate(("original", "pruned"), 1):
            run(variant, "warmup", 0, index)
        a, b = (set(identities[key]) for key in ("original", "pruned"))
        if b - a or len(a - b) != 5:
            raise RuntimeError(
                "The test patch must remove exactly five names and preserve all survivors."
            )
        for pair in range(1, args.pairs + 1):
            order = ("original", "pruned") if pair % 2 else ("pruned", "original")
            for position, variant in enumerate(order, 1):
                run(variant, "measured", pair, position)
    finally:
        set_variant("original")
    if git("status", "--porcelain", "--untracked-files=no"):
        raise RuntimeError("The run left tracked changes in the checkout.")
    samples = {
        v: [r["seconds"] for r in completed if r["stage"] == "measured" and r["version"] == v]
        for v in ("original", "pruned")
    }
    a, b = (statistics.median(samples[v]) for v in ("original", "pruned"))
    deltas = [x - y for x, y in zip(samples["original"], samples["pruned"], strict=True)]
    summary = {
        "upstreamCommit": PIN,
        "patchSha256": hashlib.sha256(patch.read_bytes()).hexdigest(),
        "command": command,
        "host": f"{platform.system()} {platform.release()} {platform.machine()}",
        "toolVersions": {
            t: subprocess.check_output([t, "--version"], text=True).strip()
            for t in ("node", "npm", "yarn", "pnpm")
        },
        "pairs": args.pairs,
        "originalMedianSeconds": a,
        "prunedMedianSeconds": b,
        "medianSecondsSaved": a - b,
        "percentChangeInMedians": 100 * (a - b) / a,
        "pairedSecondsSaved": deltas,
        "fasterPairs": sum(x > 0 for x in deltas),
        "runs": completed,
        "removedNames": sorted(set(identities["original"]) - set(identities["pruned"])),
    }
    (output / "timings.json").write_text(json.dumps(summary, indent=2) + "\n")


if __name__ == "__main__":
    main()
