import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from scripts.check_cuts import EvidenceError
from scripts.check_fault import check_fault


SCRIPT = Path(__file__).resolve().parents[1] / 'scripts' / 'check_fault.py'
SUITE = 'tests/menu.test.js'
NAME = 'menu counts visible choices'
LINE = 8


def jest_report(fault=False):
    root = '/fault' if fault else '/restored'
    message = 'Expected: 3\nReceived: 2'
    status = 'failed' if fault else 'passed'
    case = {'fullName': NAME, 'status': status}
    if fault:
        case.update(failureDetails=[{'matcherResult': {'name': 'toBe', 'message': message, 'pass': False}}],
                    failureMessages=[message + '\n    at Object.toBe (' + root + '/' + SUITE + ':8:21)'])
    return {'success': not fault, 'wasInterrupted': False, 'numFailedTests': int(fault),
            'numFailedTestSuites': int(fault), 'numRuntimeErrorTestSuites': 0,
            'testResults': [{'name': root + '/' + SUITE, 'status': status, 'assertionResults': [case]}]}


class FaultCheckerTests(unittest.TestCase):
    def setUp(self):
        self.restored = jest_report()
        self.fault = jest_report(fault=True)
        self.suite = self.fault['testResults'][0]
        self.case = self.suite['assertionResults'][0]

    def compare(self, name=NAME, line=LINE, matcher='toBe', fragment='Expected: 3'):
        return check_fault(self.restored, self.fault, (SUITE, name), line, matcher, fragment, '/restored', '/fault')

    def test_native_matcher_failure_in_named_case(self):
        self.compare()
        self.case['failureMessages'] = ['error\n    at ' + SUITE + ':8:21']
        self.compare()

    def test_expected_assertion_must_match(self):
        for args in ({'line': 7}, {'line': 0}, {'matcher': 'toEqual'}, {'fragment': 'Expected: 4'},
                     {'name': 'a different case'}, {'matcher': ''}, {'fragment': ' '}):
            with self.subTest(args=args), self.assertRaises(EvidenceError):
                self.compare(**args)
        self.case['failureMessages'] = ['  at Object.toBe (/fault/other/' + SUITE + ':8:21)']
        with self.assertRaisesRegex(EvidenceError, 'stack'):
            self.compare()

    def test_build_error_and_no_test_are_inconclusive(self):
        self.case['failureDetails'] = [{'name': 'SyntaxError'}]
        with self.assertRaisesRegex(EvidenceError, 'matcher'):
            self.compare()
        self.suite['assertionResults'] = []
        with self.assertRaisesRegex(EvidenceError, 'nonempty'):
            self.compare()
        self.suite['assertionResults'] = [self.case]
        self.fault['numRuntimeErrorTestSuites'] = 1
        with self.assertRaisesRegex(EvidenceError, 'numRuntimeErrorTestSuites'):
            self.compare()

    def test_restored_pass_and_isolated_failure_are_required(self):
        self.restored['testResults'][0]['assertionResults'][0]['fullName'] = 'another green test'
        with self.assertRaisesRegex(EvidenceError, 'did not pass'):
            self.compare()
        self.restored = jest_report()
        self.suite['assertionResults'].append({'fullName': 'another case', 'status': 'failed'})
        with self.assertRaisesRegex(EvidenceError, 'failed'):
            self.compare()
        self.suite['assertionResults'].pop()
        self.case['failureDetails'].append({'matcherResult': {'name': 'toBe'}})
        with self.assertRaisesRegex(EvidenceError, 'exactly one'):
            self.compare()

    def test_cli_reports_wrong_assertion(self):
        with tempfile.TemporaryDirectory() as tmp:
            restored, fault = Path(tmp) / 'restored.json', Path(tmp) / 'fault.json'
            restored.write_text(json.dumps(self.restored), encoding='utf-8')
            fault.write_text(json.dumps(self.fault), encoding='utf-8')
            command = [sys.executable, str(SCRIPT), '--restored', str(restored), '--fault', str(fault),
                       '--restored-root', '/restored', '--fault-root', '/fault', '--suite', SUITE,
                       '--name', NAME, '--line', str(LINE), '--matcher', 'toBe', '--message', 'Expected: 5']
            result = subprocess.run(command, capture_output=True, text=True, check=False)
            self.assertEqual(result.returncode, 1)
            self.assertIn('message', result.stderr)
