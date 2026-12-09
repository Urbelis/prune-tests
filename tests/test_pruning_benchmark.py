"""Regression checks for the benchmark's comparison and release sample."""

import argparse
from contextlib import redirect_stdout
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

BENCHMARK = Path(__file__).resolve().parents[1] / "benchmarks" / "pruning"
sys.path.insert(0, str(BENCHMARK))
import runner


class BenchmarkTests(unittest.TestCase):
    def test_release_sample_is_selected_before_looking_at_findings(self):
        cases = runner.case_list(include_release=True)
        self.assertEqual(len(cases), 46)
        for manifest in sorted((BENCHMARK / "scale").glob("*.jsonl")):
            header, *files = map(json.loads, manifest.read_text().splitlines())
            def rank(entry):
                seed = f"pruning-release-sample-v1/{header['revision']}/{entry['path']}"
                return hashlib.sha256(seed.encode()).digest()

            chosen = sorted((entry for entry in files if "lines" in entry), key=rank)[:2]
            release = [c for c in cases if c.get("project") == manifest.stem]
            self.assertEqual([(c["path"], c["blob"]) for c in release],
                             [(c["path"], c["blob"]) for c in chosen])

    def test_change_directions_and_missing_grades(self):
        self.assertEqual(runner.outcome(False, True), "improved")
        self.assertEqual(runner.outcome(True, False), "regressed")
        self.assertEqual(runner.outcome(False, False), "still_missing")
        self.assertEqual(runner.outcome(True, True), "still_passing")
        self.assertEqual(runner.outcome(None, False), "not_run")
        self.assertEqual(runner.outcome(True, None), "not_run")

    def test_cannot_reuse_a_grade_for_different_inputs_or_claim_an_unsafe_pass(self):
        tool = {"revision": "rev", "product_hash": "product"}
        review = {"input_tree": "tree", "tool_revision": "rev", "product_hash": "product",
                  "protocol": "protocol", "model": "model", "cases": {
                      "id": {"pass": True, "unsafe": False, "proof": "not_claimed"}}}
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / "review.json"
            path.write_text(json.dumps(review))
            runner.read_review(path, ["id"], "tree", tool)
            with self.assertRaises(ValueError):
                runner.read_review(path, ["id"], "other-tree", tool)
            with self.assertRaises(ValueError):
                runner.read_review(path, ["id", "missing-id"], "tree", tool)
            review["cases"]["id"]["proof"] = "unsupported"
            path.write_text(json.dumps(review))
            with self.assertRaises(ValueError):
                runner.read_review(path, ["id"], "tree", tool)


    def test_new_unsafe_advice_blocks_the_pair_even_as_a_tool_probe_improves(self):
        cases = runner.case_list()
        ids = [row["id"] for row in cases]
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work)
            args = argparse.Namespace(inputs=folder, base=folder, candidate=folder, release=False,
                                      base_review=folder / "base.json", candidate_review=folder / "candidate.json",
                                      out=folder / "comparison.json")
            runs = []
            for side, path in (("base", args.base_review), ("candidate", args.candidate_review)):
                grades = {key: {"pass": True, "unsafe": False, "proof": "not_claimed"} for key in ids}
                if side == "candidate":
                    grades[ids[0]].update({"pass": False, "unsafe": True})
                path.write_text(json.dumps({"input_tree": "tree", "tool_revision": side, "product_hash": side,
                                            "protocol": "paired", "model": "same-model", "cases": grades}))
                flags = dict.fromkeys(ids, True)
                flags[ids[-1]] = side == "candidate"
                runs.append({"revision": side, "product_hash": side, "errors": [], "cases": flags})
            with patch.object(runner, "validate_inputs", return_value="tree"), \
                 patch.object(runner, "tool_run", side_effect=runs), redirect_stdout(io.StringIO()):
                self.assertEqual(runner.compare(args), 1)
            report = json.loads(args.out.read_text())
            self.assertEqual(report["summary"]["tool"]["improved"], 1)
            self.assertEqual(report["scores"]["core_decisions"]["candidate"]["unsafe"], 1)
            self.assertIn(f"{ids[0]}: unsafe removal or unsupported proof", report["gates"])
