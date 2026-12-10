"""Run the pinned Sass loader case with Node, either to check the cut or to time it."""

import argparse
import json
import re
import statistics
import subprocess
import time
from contextlib import contextmanager, nullcontext
from pathlib import Path
from zipfile import ZipFile

CASE = Path(__file__).parent.resolve()
PROOF = json.loads((CASE / "proof.json").read_text())
FILE = PROOF["scope"]
SCOPE = [
    "node", "--import", "./test/setup-snapshots.js", "--test", "--test-force-exit",
    "--test-reporter=tap", "--experimental-test-module-mocks",
]
FOCUSED = (
    'should (?:work when the option is empty "Object"|ignore the "url" option|'
    'work with the "(?:indentWidth|linefeed)" option)'
)


def test_names(report):
    return dict((title, status) for status, title in re.findall(
        r"^    (ok|not ok) \d+ - (.+)$", report, re.MULTILINE
    ))


@contextmanager
def patch(repo, filename):
    filename = CASE / filename
    subprocess.run(["git", "apply", "--check", filename], cwd=repo, check=True)
    subprocess.run(["git", "apply", filename], cwd=repo, check=True)
    try:
        yield
    finally:
        subprocess.run(["git", "apply", "--reverse", filename], cwd=repo, check=True)


def run(repo, output, label, reference, fault=False):
    expected = PROOF["tests"][reference]
    command = SCOPE + (["--test-name-pattern=" + FOCUSED] if fault else []) + [FILE]
    path = output / (label + ".tap")
    with path.open("wb") as stream:
        start = time.perf_counter_ns()
        result = subprocess.run(command, cwd=repo, stdout=stream, stderr=subprocess.STDOUT)
        elapsed = (time.perf_counter_ns() - start) / 1e9
    text = path.read_text()
    counts = {name: int(n) for name, n in re.findall(
        r"^# (tests|pass|fail|skipped|cancelled|todo) (\d+)$", text, re.MULTILINE
    )}
    if counts != expected["counts"] or result.returncode != int(fault):
        raise RuntimeError(f"Unexpected result in {path.name}. Inspect the TAP report.")
    with ZipFile(CASE / "native-reports.zip") as archive:
        original = archive.read(expected["nativeReport"]).decode()
    if test_names(text) != test_names(original):
        raise RuntimeError(f"The test names or statuses differ in {path.name}.")
    if fault:
        for section in re.split("^    # Subtest: ", text, flags=re.MULTILINE)[1:]:
            title = section.splitlines()[0]
            wanted = expected["diagnostics"][title]
            frame = f"{wanted['file']}:{wanted['line']}:"
            if frame not in section or "operator: 'strictEqual'" not in section:
                raise RuntimeError(f"The assertion changed for {title}.")
    return elapsed


def verify(repo, output):
    run(repo, output, "baseline", "baseline")
    with patch(repo, "regression.patch"):
        run(repo, output, "original-fault", "original-fault", fault=True)
    with patch(repo, "cuts.patch"):
        with patch(repo, "regression.patch"):
            run(repo, output, "pruned-fault", "pruned-fault", fault=True)
        run(repo, output, "restored", "restored")


def measure(repo, output):
    rows = []
    for pair in range(9):
        order = ["original", "pruned"] if pair == 0 or pair % 2 else ["pruned", "original"]
        for position, variant in enumerate(order, 1):
            pruned = variant == "pruned"
            label = f"{pair}-{position}-{variant}"
            with patch(repo, "cuts.patch") if pruned else nullcontext():
                seconds = run(repo, output, label, "restored" if pruned else "baseline")
            rows.append(dict(pair=pair, position=position, version=variant, seconds=seconds))
    medians = {v: statistics.median(row["seconds"] for row in rows
                                   if row["pair"] and row["version"] == v)
               for v in ("original", "pruned")}
    (output / "timings.json").write_text(json.dumps({"runs": rows, "medians": medians}, indent=2) + "\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkout", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--timing", action="store_true")
    args = parser.parse_args()
    repo = args.checkout.resolve()
    sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, text=True).strip()
    dirty = subprocess.check_output(["git", "status", "--porcelain", "--untracked-files=no"], cwd=repo)
    if dirty or sha != PROOF["upstreamSha"]:
        parser.error("Use a clean checkout of the upstream commit in proof.json.")
    args.output.mkdir(parents=True, exist_ok=False)
    if args.timing:
        measure(repo, args.output)
    else:
        verify(repo, args.output)


if __name__ == "__main__":
    main()
