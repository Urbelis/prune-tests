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
MISSING = 'Unable to find an element with the text: Archive'
MULTIPLE = 'Found multiple elements with the text: Archive'
LIBRARY = '    at /app/node_modules/@testing-library/dom/dist/query-helpers.js:42:11'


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

    def set_query_failure(self, query='getByText', reason=MISSING, dom='<body />', frames=None):
        if frames is None:
            frames = [LIBRARY, f'    at Object.{query} (/fault/{SUITE}:{LINE}:18)']
        self.case['failureDetails'] = [{'name': 'TestingLibraryElementError'}]
        self.case['failureMessages'] = ['\n'.join(['TestingLibraryElementError: ' + reason, '', dom, *frames])]

    def compare_query(self, query='getByText', reason=MISSING):
        return check_fault(self.restored, self.fault, (SUITE, NAME), LINE, None, reason,
                           '/restored', '/fault', query_error=query)

    def test_missing_and_multiple_queries_require_the_declared_method_and_reason(self):
        for query, reason in [('getByText', MISSING), ('findByText', MISSING), ('queryByText', MULTIPLE)]:
            with self.subTest(query=query):
                self.set_query_failure(query, reason)
                self.compare_query(query, reason)
        with self.assertRaises(EvidenceError):
            self.compare_query('queryByText', MISSING)
        self.set_query_failure('getByText', MISSING)
        for query, reason in [('findByText', MISSING), ('unknown', MISSING), ('getByText', 'Archive')]:
            with self.subTest(query=query, reason=reason), self.assertRaises(EvidenceError):
                self.compare_query(query, reason)

    def test_query_checks_diagnostic_before_dom_and_user_stack_origin(self):
        target = f'    at Object.getByText (/fault/{SUITE}:{LINE}:18)'
        self.set_query_failure(reason='Unable to find an element with the text: Draft',
                               dom='<body>' + MISSING + '</body>')
        with self.assertRaisesRegex(EvidenceError, 'diagnostic'):
            self.compare_query()
        for frames in ([target], [LIBRARY, f'    at Object.getByText (/fault/{SUITE}:5:18)', target],
                       [LIBRARY, '    at Object.getByText (/fault/tests/setup.js:8:18)', target],
                       [LIBRARY, f'    at Object.prepare (/fault/{SUITE}:{LINE}:18)']):
            with self.subTest(frames=frames):
                self.set_query_failure(dom='<pre>\n' + LIBRARY + '\n' + target + '\n</pre>', frames=frames)
                with self.assertRaisesRegex(EvidenceError, 'originate'):
                    self.compare_query()

    def test_category_checks_an_anonymous_user_frame_from_a_native_query(self):
        frame = f'    at Object.<anonymous> (/fault/{SUITE}:{LINE}:18)'
        self.set_query_failure(reason=MULTIPLE, frames=[LIBRARY, frame])
        self.compare_query('multiple', MULTIPLE)
        for mode, reason in [('queryByText', MULTIPLE), ('missing', MULTIPLE), ('multiple', MISSING)]:
            with self.subTest(mode=mode, reason=reason), self.assertRaises(EvidenceError):
                self.compare_query(mode, reason)
        self.set_query_failure(frames=[LIBRARY, frame])
        self.compare_query('missing')
        for invalid in ([LIBRARY, frame.replace(':8:18', ':9:18'), frame],
                        [LIBRARY, frame.replace(SUITE, 'tests/setup.js'), frame],
                        [LIBRARY.replace('query-helpers.js', 'config.js'), frame]):
            self.set_query_failure(frames=invalid)
            with self.subTest(frames=invalid), self.assertRaises(EvidenceError):
                self.compare_query('missing')
        with self.assertRaisesRegex(EvidenceError, 'matcher'):
            self.compare()

    def test_query_rejects_wrong_error_or_additional_failures_and_requires_restored_pass(self):
        self.set_query_failure()
        with self.assertRaisesRegex(EvidenceError, 'matcher'):
            self.compare()
        self.case['failureDetails'][0]['name'] = 'TypeError'
        with self.assertRaisesRegex(EvidenceError, 'TestingLibraryElementError'):
            self.compare_query()
        self.set_query_failure()
        self.case['failureMessages'] *= 2
        with self.assertRaisesRegex(EvidenceError, 'exactly one'):
            self.compare_query()
        self.set_query_failure()
        self.suite['assertionResults'].append({'fullName': 'another case', 'status': 'failed'})
        with self.assertRaises(EvidenceError):
            self.compare_query()
        self.suite['assertionResults'].pop()
        self.restored['testResults'][0]['assertionResults'][0]['fullName'] = 'unrelated passing case'
        with self.assertRaisesRegex(EvidenceError, 'did not pass'):
            self.compare_query()

    def test_query_cli_accepts_async_message_and_rejects_conflicting_modes(self):
        reason = MISSING + ('. This could be because the text is broken up by multiple elements. '
                            'In this case, you can provide a function for your text matcher to make your matcher more flexible.')
        self.set_query_failure('findByText', reason)
        self.case['failureMessages'][0] = self.case['failureMessages'][0].replace('TestingLibraryElementError:', 'Error:', 1)
        with tempfile.TemporaryDirectory() as tmp:
            restored, fault = Path(tmp) / 'restored.json', Path(tmp) / 'fault.json'
            restored.write_text(json.dumps(self.restored), encoding='utf-8')
            fault.write_text(json.dumps(self.fault), encoding='utf-8')
            command = [sys.executable, str(SCRIPT), '--restored', str(restored), '--fault', str(fault),
                       '--restored-root', '/restored', '--fault-root', '/fault', '--suite', SUITE,
                       '--name', NAME, '--line', str(LINE), '--query-error', 'findByText', '--message', MISSING]
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertNotEqual(subprocess.run(command + ['--matcher', 'toBe'], capture_output=True).returncode, 0)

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
