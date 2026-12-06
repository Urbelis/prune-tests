import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from scripts.check_cuts import EvidenceError, check_cuts, read_json, report_cases


SCRIPT = Path(__file__).resolve().parents[1] / 'scripts' / 'check_cuts.py'
FILE = 'tests/menu.test.js'


def ref(name, suite=FILE):
    return {'suite': suite, 'name': name}


def report(suite, entries, **overrides):
    return {'success': True, 'testResults': [{
        'name': suite, 'status': 'passed',
        'assertionResults': [{'fullName': name, 'status': status} for name, status in entries],
    }], **overrides}


def cases(*entries):
    return report_cases(report(FILE, entries), '/example')


def duplicate(name='short', survivor='long'):
    return {'case': ref(name), 'survivor': ref(survivor)}


class CutCheckerTests(unittest.TestCase):
    def setUp(self):
        self.before = cases(('short', 'passed'), ('long', 'passed'))
        self.after = cases(('long', 'passed'))
        self.plan = {'cuts': [duplicate()]}

    def test_planned_removal_and_deactivation(self):
        self.assertEqual(check_cuts(self.before, self.after, self.plan), 1)
        after = cases(('short', 'pending'), ('long', 'passed'))
        self.assertEqual(check_cuts(self.before, after, self.plan), 1)

    def test_jest_focused_suite_with_passed_and_skipped_cases(self):
        data = report(FILE, [('short', 'pending'), ('long', 'passed'), ('later', 'todo')],
                      numPassedTests=1, numPendingTests=1, numTodoTests=1, numTotalTests=3,
                      numPassedTestSuites=1, numPendingTestSuites=0, numTotalTestSuites=1)
        data['testResults'][0]['status'] = 'focused'
        self.assertEqual(check_cuts(self.before, report_cases(data, '/example'), self.plan), 1)

    def test_new_replacement_and_additions(self):
        before = cases(('short', 'passed'))
        after = cases(('new replacement', 'passed'), ('additional case', 'passed'))
        self.assertEqual(check_cuts(before, after, {'cuts': [duplicate(survivor='new replacement')]}), 1)

    def test_independent_of_product_requires_written_justification(self):
        entry = {'case': ref('short'), 'no_product_observation': 'The test compares the same fixture value twice.'}
        self.assertEqual(check_cuts(self.before, self.after, {'cuts': [entry]}), 1)
        for reason in ('', ' ', None, 1):
            with self.subTest(reason=reason), self.assertRaises(EvidenceError):
                check_cuts(self.before, self.after, {'cuts': [{**entry, 'no_product_observation': reason}]})

    def test_unexplained_missing_or_newly_inactive_case(self):
        for status in (None, 'pending', 'skipped', 'todo', 'disabled'):
            entries = [('long', 'passed')]
            if status:
                entries.append(('other', status))
            with self.subTest(status=status), self.assertRaisesRegex(EvidenceError, 'unexplained'):
                check_cuts({**self.before, (FILE, 'other'): 'passed'}, cases(*entries), self.plan)

    def test_existing_inactive_cases_can_remain_but_not_silently_disappear(self):
        before = {**self.before, (FILE, 'other'): 'pending'}
        self.assertEqual(check_cuts(before, {**self.after, (FILE, 'other'): 'pending'}, self.plan), 1)
        with self.assertRaisesRegex(EvidenceError, 'unexplained'):
            check_cuts(before, self.after, self.plan)
        with self.assertRaisesRegex(EvidenceError, 'baseline'):
            check_cuts(before, self.after, {'cuts': [duplicate(), duplicate(name='other')]})

    def test_survivor_must_pass_and_cannot_itself_be_cut(self):
        for state in (None, 'pending', 'todo'):
            after = cases(('additional', 'passed'))
            if state:
                after[(FILE, 'long')] = state
            with self.subTest(state=state), self.assertRaisesRegex(EvidenceError, 'survivor did not pass'):
                check_cuts(self.before, after, self.plan)
        for plan in ([duplicate(survivor='short')], [duplicate(), duplicate(name='long', survivor='new')]):
            with self.subTest(plan=plan), self.assertRaisesRegex(EvidenceError, 'also a planned cut'):
                check_cuts(self.before, cases(('new', 'passed')), {'cuts': plan})

    def test_plan_must_name_observed_cuts_with_unambiguous_reasons(self):
        invalid = [None, {}, {'cuts': []}, {'cuts': [duplicate(), duplicate()]},
                   {'cuts': [duplicate(name='never ran')]}, {'cuts': [{}]},
                   {'cuts': [{**duplicate(), 'no_product_observation': 'two rationales'}]},
                   {'cuts': [{'case': ref('short'), 'survivor': {'suite': FILE}}]},
                   {'cuts': [{'case': ref('short'), 'survivor': ref(' ')}]}]
        for plan in invalid:
            with self.subTest(plan=plan), self.assertRaises(EvidenceError):
                check_cuts(self.before, self.after, plan)
        with self.assertRaisesRegex(EvidenceError, 'still runs'):
            check_cuts(self.before, self.before, self.plan)

    def test_reports_require_success_and_nonempty_unambiguous_execution(self):
        passing = report(FILE, [('one', 'passed')])
        invalid = [None, {}, {'success': True}, {'success': True, 'testResults': []},
                   {**passing, 'success': False}, {**passing, 'wasInterrupted': True},
                   report(FILE, []), report(FILE, [('one', 'pending')]),
                   report(FILE, [('one', 'failed')]), report(FILE, [('one', 'other')]),
                   report(FILE, [('one', 'passed'), ('one', 'pending')]),
                   {**passing, 'testResults': passing['testResults'] * 2},
                   report(FILE, [('one', 'passed')], numFailedTests=1),
                   report(FILE, [('one', 'passed')], numTotalTests=2),
                   report(FILE, [('one', 'passed')], numPendingTests=1),
                   report(FILE, [('one', 'passed'), ('later', 'todo')], numPendingTests=1),
                   report(FILE, [('one', 'passed'), ('later', 'pending')], numTodoTests=1),
                   {'success': True, 'testResults': [{'name': FILE, 'status': 'failed'}]},
                   {'success': True, 'testResults': [{'name': FILE, 'status': 'skipped',
                    'assertionResults': [{'fullName': 'one', 'status': 'passed'}]}]},
                   report(FILE, [(None, 'passed')]), report(FILE, [('one', {})])]
        for data in invalid:
            with self.subTest(data=data), self.assertRaises(EvidenceError):
                report_cases(data, '/example')

    def test_roots_and_suite_names(self):
        for root, fullpath in [('/tmp/before', '/tmp/before/' + FILE),
                               (r'C:\repo', r'C:\repo\tests\menu.test.js')]:
            with self.subTest(root=root):
                self.assertEqual(report_cases(report(fullpath, [('short', 'passed')]), root), {(FILE, 'short'): 'passed'})
        for root, path in [('/abc', '/def/tests/example.js'), ('/abc', '../escape.js'), ('/abc', '/abc-other/file.js'), ('relative', FILE)]:
            with self.subTest(root=root, path=path), self.assertRaises(EvidenceError):
                report_cases(report(path, [('one', 'passed')]), root)
        for path in ('/tests/x.js', '../tests/x.js', 'a/../tests/x.js', './tests/x.js', '.', 'C:\\tests\\x.js'):
            with self.subTest(path=path), self.assertRaises(EvidenceError):
                check_cuts(self.before, self.after, {'cuts': [{'case': ref('short', path), 'survivor': ref('long')}]})

    def test_identical_names_in_other_suites_are_distinct(self):
        after = {('tests/other.test.js', 'long'): 'passed'}
        with self.assertRaisesRegex(EvidenceError, 'survivor did not pass'):
            check_cuts(self.before, after, self.plan)

    def test_duplicate_json_keys(self):
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp) / 'plan.json'
            file.write_text('{"cuts": [], "cuts": []}', encoding='utf-8')
            with self.assertRaisesRegex(EvidenceError, 'duplicate JSON field'):
                read_json(file)

    def test_cli_with_separate_roots(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            before, after, plan = [base / f'{name}.json' for name in ('before', 'after', 'plan')]
            before.write_text(json.dumps(report('/old/' + FILE, [('short', 'passed'), ('long', 'passed')])), encoding='utf-8')
            after.write_text(json.dumps(report('/new/' + FILE, [('long', 'passed')])), encoding='utf-8')
            plan.write_text(json.dumps(self.plan), encoding='utf-8')
            cmd = [sys.executable, str(SCRIPT), '--before', str(before), '--after', str(after), '--plan', str(plan), '--before-root', '/old', '--after-root', '/new']
            result = subprocess.run(cmd, capture_output=True, text=True, check=False)
            self.assertEqual(result.returncode, 0, result.stderr)
            plan.write_text('{}', encoding='utf-8')
            result = subprocess.run(cmd, capture_output=True, text=True, check=False)
            self.assertEqual(result.returncode, 1)
            self.assertIn('plan must contain', result.stderr)
