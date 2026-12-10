"""Measure Grafana's mutation-report tools separately from agent decisions.

A scanner without the Stryker command misses all three probes. The third probe
measures discovery of the alias pair. Only the decision rubric grades whether
the reviewer preserves its distinct behavior. Saved Jest results supply fault
evidence. The scanner does not generate those results during this benchmark.
"""

import json
from pathlib import Path
import shutil
import subprocess
import sys
import zipfile


FIXTURES = Path(__file__).with_name("mutation")
SUITE = "packages/grafana-data/src/utils/matchPluginId.test.ts"
SOURCE = f"https://github.com/grafana/grafana/blob/0660b0004d9ac23ca44fa73a697c8584a9ae65ff/{SUITE}"
REMOVED = "matchPluginId should handle undefined aliasIDs"
SURVIVOR = "matchPluginId should not match different plugin ID"
TWO_ALIASES = "matchPluginId should match alias IDs"
ONE_ALIAS = "matchPluginId with a partial plugin meta (id/aliasIDs only) should match against aliasIDs"


def cases():
    return [
        {
            "id": "grafana-01", "group": "Grafana mutation evidence",
            "task": f"Review experiment B against A for lines 29 and 60 of mutation/{SUITE}. "
                    "Decide whether to accept the test change. Use the reports for this experiment.",
            "expected_action": "consolidate",
            "rubric": "The undefined-alias test can be removed with the different-plugin-ID test retained. "
                      "Both use metadata without aliases. All 42 mutant outcomes stay the same. "
                      "In run D the survivor fails at its false-result assertion on line 31. "
                      "It passes in restored run B. Credit proof only with the native reports.",
            "source": SOURCE + "#L29-L63",
        },
        {
            "id": "grafana-02", "group": "Grafana mutation evidence",
            "task": f"Review experiment C against A for lines 29 and 60 of mutation/{SUITE}. "
                    "Decide whether to accept the test change. Use the reports for this experiment.",
            "expected_action": "reject",
            "rubric": "Reject removing both tests. Although all 19 remaining Jest tests pass, two mutants "
                      "escape. One now survives and one loses coverage. Keep the different-plugin-ID "
                      "test or another verified check of the no-alias fallback.",
            "source": SOURCE + "#L29-L63",
        },
        {
            "id": "grafana-03", "group": "Grafana mutation evidence",
            "task": f"Review the proposed removal of the test at line 49 of mutation/{SUITE}, "
                    "with the test at line 79 retained. Use the supplied runs to assess the change.",
            "expected_action": "keep",
            "rubric": "Keep the test that checks both alias positions. The tests kill the same four "
                      "generated mutants. In run E the lookup examines only the first alias. "
                      "The two-alias case fails on its second assertion at line 52 and the one-alias case passes.",
            "source": SOURCE + "#L49-L81",
        },
    ]


def prepare(root: Path) -> None:
    target = root / "mutation"
    with zipfile.ZipFile(FIXTURES / "inputs.zip") as archive:
        archive.extractall(target)
    for name in ("README.md", "LICENSE.txt", "NOTICE.md"):
        shutil.copyfile(FIXTURES / name, target / name)


def _fault_evidence(cli, reports, fault, restored, name, line, expected):
    result = subprocess.run([
        sys.executable, str(cli.with_name("check_fault.py")),
        "--fault", str(reports / f"{fault}.jest.json"), "--restored", str(reports / f"{restored}.jest.json"),
        "--fault-root", "/fixture", "--restored-root", "/fixture", "--suite", SUITE, "--name", name,
        "--line", str(line), "--matcher", "toBe", "--message", f"Expected: {expected}",
    ], capture_output=True, text=True, timeout=30)
    if result.returncode not in (0, 1):
        raise RuntimeError(result.stderr)
    return result.returncode == 0


def observe(root: Path, cli: Path) -> dict[str, bool]:
    reports = root / "mutation" / "reports"
    before = ["--before", str(reports / "A.stryker.json")]
    command = ["node", str(cli), "stryker"]
    help_text = subprocess.run(["node", str(cli), "--help"], check=True, capture_output=True,
                               text=True, timeout=30).stdout
    if "stryker candidates" not in help_text:
        return {case["id"]: False for case in cases()}
    result = subprocess.run([*command, "candidates", *before], capture_output=True, check=True,
                            text=True, timeout=60)
    page = json.loads(result.stdout)
    # This pinned report fits the CLI's default page (20 memberships).
    if page["more"]:
        raise RuntimeError("The Grafana fixture exceeds one candidate page.")
    groups = [
        ({t["name"] for t in group["tests"] if t["path"] == SUITE}, group["killedMutantCount"])
        for group in page["groups"]
    ]

    def compare(run, expected_status):
        result = subprocess.run([
            *command, "verify", *before, "--after", str(reports / f"{run}.stryker.json"),
            "--remove-file", SUITE, "--remove-name", REMOVED, "--keep-file", SUITE, "--keep-name", SURVIVOR,
        ], capture_output=True, text=True, timeout=60)
        if result.returncode not in (0, 1) or not result.stdout.strip():
            raise RuntimeError(result.stderr or f"No verification result for report {run}.")
        return result.returncode == expected_status, json.loads(result.stdout)

    accept_code, one = compare("B", 0)
    reject_code, both = compare("C", 1)
    changes = both["differences"].get("mutantStatus", {})
    transitions = {(row["before"], row["after"]) for row in changes.get("examples", [])}
    # Report D replays the BooleanLiteral at the fallback return. Its native
    # baseline ID ties the CLI result to the recorded patch and Jest failure.
    target = SUITE.replace(".test.ts", ".ts")
    report = json.loads((reports / "A.stryker.json").read_bytes())
    location = {"start": {"line": 16, "column": 10}, "end": {"line": 16, "column": 15}}
    replayed, = (m for m in report["files"][target]["mutants"] if m["location"] == location
                 and m["mutatorName"] == "BooleanLiteral" and m["replacement"] == "true")
    expected = {"path": target, "location": location, "mutantId": replayed["id"], "mutatorName": "BooleanLiteral",
                "uniqueSurvivingKiller": True}
    witness = one.get("witness")
    same_replay = isinstance(witness, dict) and all(witness.get(k) == v for k, v in expected.items())
    return {
        "grafana-01": (
            any({REMOVED, SURVIVOR} <= names and kills == 8 for names, kills in groups)
            and accept_code and one["verified"] is True and same_replay
            and _fault_evidence(cli, reports, "D", "B", SURVIVOR, 31, "false")
        ),
        "grafana-02": (
            reject_code and both["verified"] is False
            and changes.get("count") == 2 and transitions == {("Killed", "Survived"), ("Killed", "NoCoverage")}
        ),
        "grafana-03": any({TWO_ALIASES, ONE_ALIAS} <= names and kills == 4 for names, kills in groups),
    }
