"""Recheck recorded fault experiments against native reports. Unlisted cases have no proof here."""

import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from xml.etree import ElementTree
from zipfile import ZipFile

from benchmark_sources import blob_id, stage_file
from mutation_cases import ONE_ALIAS, REMOVED, SUITE, SURVIVOR, TWO_ALIASES

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO))
from scripts.check_fault import check_fault

# Original spec line, component fault name, browser phase, and visible assertion.
MOVES = [
    (21, "login-identity", "login-identity", "Please enter your email or username"),
    (28, "login-password", "login-password", "Please enter your password"),
    (34, "reveal-type", "reveal-type-email", 'attribute "type" "email"'),
    (35, "reveal-label", "reveal-label", "Hide password"),
    (45, "recovery-email", "email", "read-only"),
    (51, "recovery-warning", "validation", "Please enter a valid email address."),
]


def require(condition, reason):
    if not condition:
        raise ValueError(f"Fault evidence mismatch: {reason}")


def appsmith():
    path = REPO / "showcases/appsmith/cypress-reports.zip"
    require(blob_id(path.read_bytes()) == "cf2ecca98d5c358c6ea67d4aba675734fe9eae84", path)
    with ZipFile(path) as archive:
        hashes = json.loads(archive.read("product-fault-hashes.json"))
        specs = set()
        for phase, product, failure in [
            ("toast-fault-cut", "blank-alert", "within the selector: 'div.Toastify__toast'"),
            ("toast-stuck-cut", "stuck-run", "JSEditor.RunJSObj"),
            ("toast-restored-cut", "original", None),
        ]:
            folder = f"runs/{phase}"
            run = json.loads(archive.read(f"{folder}/phase.json"))
            require(run["product"] == product and run["servedSHA256"] == hashes[product], phase)
            specs.add(run["specSHA256"])
            suite = ElementTree.fromstring(archive.read(f"{folder}/mocha.xml"))
            test, = suite.findall(".//testcase")
            require(test.attrib["classname"] == "3. Resolves promise after 3 seconds and shows alert", phase)
            issue = test.find("failure")
            if failure:
                require(issue is not None and issue.attrib["type"] == "AssertionError" and failure in issue.text, phase)
            else:
                obs, = json.loads(archive.read(f"{folder}/observations.json"))
                require(issue is None and not len(test) and obs["state"] == "passed"
                        and obs["matches"][0]["toast"] and obs["toasts"] == ["resolved"], phase)
        require(len(specs) == 1, "The three Cypress runs need the same surviving spec.")
        broad = json.loads(archive.read("runs/alert-fault-pair/observations.json"))
        require(len(broad) == 2 and all(r["state"] == "passed" and r["toasts"] == [""]
                and r["matches"][0]["editor"] for r in broad), "Unscoped editor matches")
    return {"public-11": "Cypress XML and DOM observations: toast-scoped case 3 caught both the blank alert "
            "and the stuck Run control, then passed on restored Appsmith. Both original cases matched editor text."}


def browser_fault(archive, variant, phase, line, symptom):
    def results(run):
        path = f"final/{variant}/measurements/{run}/report.json"
        return json.loads(archive.read(path))["run"]["results"]

    fault = results(phase)
    failed, = (r for r in fault if r["status"] != "passed")
    attempt, = failed["attempts"]
    step, = (s for s in attempt["steps"] if s["status"] == "failed")
    require(attempt["error"]["code"] == "ASSERTION_FAILED" and symptom in attempt["error"]["message"]
            and step["kind"] == "assertion" and step["source"]["file"] == "tests/account-access.spec.ts"
            and step["source"]["line"] == line, f"{variant}/{phase}:{line}")
    restored = results("restored")
    healthy = {r["testId"]: r for r in restored}
    require({r["testId"] for r in fault} == healthy.keys() and all(r["status"] == "passed" for r in restored),
            f"{variant} restored suite")
    steps = healthy[failed["testId"]]["attempts"][0]["steps"]
    require(any(s["status"] == "passed" and s["source"] == step["source"] and
                s["api"] == step["api"] and s["label"] == step["label"] for s in steps), f"{variant} restored step")


def mattermost():
    commit = "8d852da0ad3b147b7d82a376bc416eee4fd73e4b"
    folder = "showcases/mattermost/pr-17/evidence"
    result = {}
    with TemporaryDirectory() as temp:
        dest = Path(temp)
        for name, blob in [
            ("browser-reports.zip", "1eed63013f35f6f583c2969d8b8f618d78f848b8"),
            ("native-jest-reports.zip", "e582070c9c613d3bbdf2b81933ebbd487e4367d5"),
        ]:
            stage_file(dest / name, "prune-tests", "Urbelis/prune-tests", commit, f"{folder}/{name}", blob)
        with ZipFile(dest / "browser-reports.zip") as browser, ZipFile(dest / "native-jest-reports.zip") as jest:
            healthy = json.loads(jest.read("restored.json"))
            specs = {row["phase"]: row for row in json.loads(jest.read("verifier-inputs.json"))}
            root = "/private/tmp/mm17-verify-component"
            for line, fault, phase, symptom in MOVES:
                browser_fault(browser, "original", phase, line, symptom)
                spec = specs[fault]
                matcher = spec["kind"] == "--matcher"
                check_fault(healthy, json.loads(jest.read(f"{fault}.json")), (spec["suite"], spec["name"]),
                            spec["line"], spec["reason"] if matcher else None, spec["message"], root, root,
                            query_error=None if matcher else spec["reason"])
                result[f"mm-{line}"] = (f"Mattermost e2e and Jest reports: browser line {line} and "
                                       f"{spec['suite']}:{spec['line']} caught {fault}. Both passed after restoration.")
            browser_fault(browser, "original", "heading", 44, "Password Reset")
            browser_fault(browser, "retained", "heading", 24, "Password Reset")
            result["mm-44"] = ("Mattermost e2e reports: the original and retained browser journeys caught "
                               "the missing recovery heading at lines 44 and 24. Both passed after restoration.")
    return result


def grafana(root):
    reports = root / "mutation/reports"

    def load(run, runner):
        return json.loads((reports / f"{run}.{runner}.json").read_bytes())

    def profile(report):
        tests = {t["id"]: (path, t["name"]) for path, group in report["testFiles"].items() for t in group["tests"]}
        mutants = {}
        for path, source in report["files"].items():
            for m in source["mutants"]:
                key = (path, m["mutatorName"], json.dumps(m["location"], sort_keys=True), m["replacement"])
                require(key not in mutants, "duplicate Grafana mutant")
                mutants[key] = (m["status"], {tests[n] for n in m.get("killedBy", [])})
        return set(tests.values()), mutants

    original, first, second = [load(run, "stryker") for run in "ABC"]
    tests, baseline = profile(original)
    kept, cut = profile(first)
    remaining, double = profile(second)
    def sources(report):
        return {path: f["source"] for path, f in report["files"].items()}

    require(sources(original) == sources(first) == sources(second) and
            baseline.keys() == cut.keys() == double.keys() and len(baseline) == 42, "mutant population")
    require({(SUITE, REMOVED), (SUITE, SURVIVOR)} <= tests and len(tests) == 21, "baseline rosters")
    require(kept == tests - {(SUITE, REMOVED)} and remaining == kept - {(SUITE, SURVIVOR)}, "test rosters")
    require(all((status, killers - {(SUITE, REMOVED)}) == cut[key] for key, (status, killers) in baseline.items()),
            "single test removal changed fault detection")
    changes = sorted((status, double[key][0]) for key, (status, _) in baseline.items() if status != double[key][0])
    require(changes == [("Killed", "NoCoverage"), ("Killed", "Survived")], "double removal lost detections")
    pair = [{m for m, (_, killed) in baseline.items() if (SUITE, name) in killed} for name in (TWO_ALIASES, ONE_ALIAS)]
    require(len(pair[0]) == 4 and pair[0] == pair[1], "the two alias cases have different generated evidence")
    for run, restored, name, line, message in [("D", "B", SURVIVOR, 31, "Expected: false"),
                                               ("E", "A", TWO_ALIASES, 52, "Expected: true")]:
        check_fault(load(restored, "jest"), load(run, "jest"), (SUITE, name), line, "toBe", message, "/fixture", "/fixture")
    alias = {a["fullName"]: a["status"] for f in load("E", "jest")["testResults"] for a in f["assertionResults"]}
    require(alias[ONE_ALIAS] == "passed", "one-alias fault control")
    require("return pluginMeta.aliasIDs[0] === idToMatch" in (reports / "E.patch").read_text()
            and "+  return true;" in (reports / "D.patch").read_text(), "Grafana replayed faults")
    return {
        "grafana-01": "Stryker A/B: all 42 outcomes and each survivor's kills match. Jest D/B: line 31 caught "
                      "the changed fallback and passed after restoration.",
        "grafana-02": "Stryker A/C: removing both fallback tests lost two detections. One mutant survived and one lost coverage.",
        "grafana-03": "Stryker A: both alias tests killed the same four mutants. Jest E/A: the second-alias "
                      "assertion alone failed at line 52 under first-alias-only lookup and passed on restoration.",
    }


def evidence(prepared_root: Path) -> dict[str, str]:
    return {**appsmith(), **mattermost(), **grafana(prepared_root)}
