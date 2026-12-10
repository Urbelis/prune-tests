"""Replay the complete feature, a source fault, or balanced timing pairs."""
import argparse
import hashlib
import json
from pathlib import Path
import statistics
import subprocess
import time

package = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("repo", type=Path)
parser.add_argument("mode", choices=["healthy", "faults", "timing"])
parser.add_argument("--fault", help="Run one named fault instead of all seven.")
parser.add_argument("--pairs", type=int, default=4)
parser.add_argument("--timings", type=Path, help="Save a timing summary after each pair.")
args = parser.parse_args()
repo = args.repo.resolve()
source = json.loads((package / "source.json").read_text())
controls = json.loads((package / "fault-controls.json").read_text())
spec = repo / source["scope"]
if subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, text=True).strip() != source["commit"]:
    raise SystemExit("Check out the commit in source.json before running the replay.")
original = spec.read_bytes()
if hashlib.sha256(original).hexdigest() != source["originalSpecSha256"]:
    raise SystemExit("Restore the original deep-linking spec before starting.")
subprocess.run(["git", "apply", "--check", str(package / "28-cuts.patch")], cwd=repo, check=True)
subprocess.run(["git", "apply", str(package / "28-cuts.patch")], cwd=repo, check=True)
try:
    pruned = spec.read_bytes()
    assert hashlib.sha256(pruned).hexdigest() == source["prunedSpecSha256"]
finally:
    spec.write_bytes(original)

def outcomes(suite):
    rows = []
    for case in suite.get("specs", []):
        for test in case["tests"]:
            rows.append((case["title"], test["results"][-1]["status"]))
    for child in suite.get("suites", []):
        rows.extend(outcomes(child))
    return rows

def run(state, control=None):
    spec.write_bytes(original if state == "original" else pruned)
    command = ["node", "node_modules/@playwright/test/cli.js", "test",
               "--project=chromium", "--workers=1", "--retries=0",
               "--reporter=json", source["scope"]]
    if control:
        command.extend(["--grep", control["filter"]])
    started = time.monotonic()
    process = subprocess.run(command, cwd=repo, capture_output=True, text=True)
    wall = time.monotonic() - started
    try:
        report = json.loads(process.stdout)
    except ValueError:
        raise RuntimeError(process.stderr[-1200:]) from None
    tests = outcomes(report)
    failures = sorted(title for title, status in tests if status not in {"passed", "skipped"})
    passed = sum(status == "passed" for _, status in tests)
    skipped = sum(status == "skipped" for _, status in tests)
    expected = sorted(control["expectedFailedTitles"]) if control else []
    assert failures == expected and bool(process.returncode) == bool(expected), (failures, expected)
    if control:
        assert sorted(tests) == sorted((t["title"],t["status"]) for t in control["outcomes"]), tests
    else:
        assert (passed, skipped) == ((96, 2) if state == "original" else (68, 2))
    print(json.dumps({"state": state, "passed": passed, "skipped": skipped,
                      "failures": failures, "commandWallSeconds": wall}), flush=True)
    return wall

try:
    if args.mode == "healthy":
        run("original")
        run("reduced")
    elif args.mode == "faults":
        for key in ([args.fault] if args.fault else controls):
            fault = controls[key]
            changed = repo / fault["file"]
            before = changed.read_bytes()
            # Protect local edits and avoid changing a file outside this fault.
            tracked = subprocess.check_output(["git", "show", "HEAD:" + fault["file"]], cwd=repo)
            assert before == tracked, "Restore the source file for " + key
            try:
                subprocess.run(["git", "apply", str(package / "faults" / (key + ".patch"))], cwd=repo, check=True)
                print(json.dumps({"fault": key}), flush=True)
                run("original", fault["original"])
                run("reduced", fault["reduced"])
            finally:
                changed.write_bytes(before)
    else:
        if args.pairs < 2 or args.pairs % 2:
            raise SystemExit("Use an even number of pairs for a balanced order.")
        pairs = []
        for i in range(args.pairs):
            order = ["original", "reduced"] if i % 2 == 0 else ["reduced", "original"]
            pair = {"pair": i + 1, "order": order}
            for state in order:
                pair[state] = run(state)
            pairs.append(pair)
            before = statistics.median(row["original"] for row in pairs)
            after = statistics.median(row["reduced"] for row in pairs)
            summary = {
                "clock": "Playwright command wall time in seconds, with native servers already running",
                "project": "chromium", "workers": 1, "retries": 0,
                "originalPassedPerRun": 96, "reducedPassedPerRun": 68, "skippedPerRun": 2,
                "rows": pairs, "originalMedianSeconds": before, "reducedMedianSeconds": after,
                "secondsSavedByMedian": before - after, "percentChangeInMedians": 100 * (1 - after / before),
                "fasterPairs": sum(row["reduced"] < row["original"] for row in pairs),
            }
            if args.timings:
                args.timings.write_text(json.dumps(summary, indent=2) + "\n")
        print(json.dumps(summary))
finally:
    spec.write_bytes(original)
