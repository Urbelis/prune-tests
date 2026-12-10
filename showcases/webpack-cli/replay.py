"""Reproduce the two healthy runs and ten fault runs in a clean webpack-cli checkout."""

import argparse
import json
import os
import re
import subprocess
from contextlib import contextmanager
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

HERE = Path(__file__).resolve().parent
EXPECTED = json.loads((HERE / "proof.json").read_text())
DIRECTORIES = ["test/help", "test/version", "test/info"]


def check_result(report, expected):
    counts = (report["numPassedTests"], report["numFailedTests"], report["numPendingTests"])
    if counts != (expected["passed"], expected["failed"], expected["skippedByNameFilter"]):
        raise ValueError(f"Unexpected pass, failure, or skip counts: {counts}")
    if "cases" not in expected:
        if (
            report["numPassedTestSuites"] != 6
            or report["snapshot"]["matched"] != expected["snapshotsMatched"]
        ):
            raise ValueError("The complete healthy suites and snapshots must pass.")
        return
    cases = {}
    for suite in report["testResults"]:
        for case in suite["assertionResults"]:
            if case["status"] != "pending":
                path = Path(suite["name"]).as_posix().rsplit("/test/", 1)[-1]
                cases["test/" + path, case["fullName"]] = case

    for wanted in expected["cases"]:
        case = cases.pop((wanted["suite"], wanted["name"]))
        if case["status"] != wanted["status"]:
            raise ValueError(f"Unexpected outcome for {wanted['name']}")
        if wanted["status"] == "failed":
            error = case["failureMessages"][0]
            matcher = f".{wanted['matcher']}("
            frame = f"/{wanted['suite']}:{wanted['assertionLine']}:"
            if matcher not in error.splitlines()[0] or frame not in error:
                raise ValueError(f"Unexpected failing assertion for {wanted['name']}")
    if cases:
        raise ValueError(f"Unaccounted cases: {list(cases)}")


# Preserve the CLI section headings and omit their local inventories from shared reports.
INVENTORY_SECTION = re.compile(
    r"^(?P<header>[ \t]*⬡ (?:Binaries|Browsers):[ \t]*\n[ \t]*─+[ \t]*\n)"
    r"(?:(?![ \t]*(?:⬡ |─|$))[^\n]+\n)+",
    re.MULTILINE,
)


def shareable_value(value, prefixes):
    if isinstance(value, str):
        for prefix, replacement in prefixes:
            value = value.replace(prefix, replacement)
        return INVENTORY_SECTION.sub(r"\g<header>  [Local environment omitted]\n", value)
    if isinstance(value, list):
        return [shareable_value(item, prefixes) for item in value]
    if isinstance(value, dict):
        return {key: shareable_value(item, prefixes) for key, item in value.items()}
    return value


def share_reports(repo, output, archive_path):
    prefixes = {}
    for path, replacement in ((repo, "/fixture"), (output, "/evidence"), (Path.home(), "/home/user")):
        location = str(path.resolve())
        prefixes[location] = replacement
        if location.startswith("/private/"):
            prefixes[location.removeprefix("/private")] = replacement
    prefixes = sorted(prefixes.items(), key=lambda item: len(item[0]), reverse=True)
    names = ["native-before", "native-after"]
    for fault in EXPECTED["faults"]:
        names.extend(phase + "-" + fault["id"] for phase in ("before", "after"))
    with ZipFile(archive_path, "w") as archive:
        for name in names:
            path = output / (name + ".json")
            report = shareable_value(json.loads(path.read_text()), prefixes)
            text = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
            archive.writestr(ZipInfo(path.name), text, compress_type=ZIP_DEFLATED)


@contextmanager
def apply_patch(repo, path):
    subprocess.run(["git", "apply", "--check", path], cwd=repo, check=True)
    subprocess.run(["git", "apply", path], cwd=repo, check=True)
    try:
        yield
    finally:
        subprocess.run(["git", "apply", "--reverse", path], cwd=repo, check=True)


def run_jest(repo, output, label, arguments, expected):
    report_path = output / (label + ".json")
    command = [
        "npm",
        "run",
        "test:base",
        "--",
        "--runInBand",
        *arguments,
        "--json",
        "--outputFile=" + str(report_path),
    ]
    with (output / (label + ".log")).open("w") as log:
        proc = subprocess.run(
            command,
            cwd=repo,
            env={**os.environ, "CI": "1"},
            stdout=log,
            stderr=subprocess.STDOUT,
            check=False,
        )
    if proc.returncode != int(expected["failed"] > 0):
        raise RuntimeError(f"Unexpected exit status in {label}. Inspect {log.name}.")
    check_result(json.loads(report_path.read_text()), expected)
    print(
        f"{label}: {expected['passed']} passed, {expected['failed']} failed as expected", flush=True
    )


def build(repo):
    subprocess.run(["./node_modules/.bin/tsc", "--build"], cwd=repo, check=True)


def exercise(repo, output, phase):
    variant = "original" if phase == "before" else "pruned"
    healthy = EXPECTED["baseline" if phase == "before" else "restoredAfterCut"]
    for fault in EXPECTED["faults"]:
        old_cases = fault["original"]["cases"]
        names = sorted({case["name"] for case in old_cases})
        pattern = "^(?:" + "|".join(re.escape(name) for name in names) + ")$"
        directory = old_cases[0]["suite"].rsplit("/", 1)[0]
        with apply_patch(repo, HERE / fault["sourcePatch"]):
            build(repo)
            run_jest(
                repo, output, phase + "-" + fault["id"], [directory, "-t", pattern], fault[variant]
            )
    build(repo)
    run_jest(repo, output, "native-" + phase, DIRECTORIES, healthy)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkout", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    repo = args.checkout.resolve()
    output = args.output.resolve()
    head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, text=True).strip()
    dirty = subprocess.check_output(
        ["git", "status", "--porcelain", "--untracked-files=no"], cwd=repo
    )
    if head != EXPECTED["sha"] or dirty:
        parser.error("Use a clean checkout of the commit in proof.json.")
    output.mkdir(parents=True, exist_ok=False)
    try:
        exercise(repo, output, "before")
        with apply_patch(repo, HERE / "five-cuts.patch"):
            exercise(repo, output, "after")
    finally:
        build(repo)
    share_reports(repo, output, output / "jest-reports.zip")


if __name__ == "__main__":
    main()
