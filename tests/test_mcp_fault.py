import json
import unittest

from scripts.mcp_fault import verify_inline
from test_check_fault import jest_report, LIBRARY, LINE, MISSING, NAME, SUITE


class InlineFaultTests(unittest.TestCase):
    def test_query_reports_preserve_the_originating_line(self):
        fault = jest_report(True)
        case = fault['testResults'][0]['assertionResults'][0]
        case['failureDetails'] = [{'name': 'TestingLibraryElementError'}]
        case['failureMessages'] = [f'TestingLibraryElementError: {MISSING}\n\n<body />\n{LIBRARY}\n'
                                   f'    at Object.getByText (/fault/{SUITE}:{LINE}:18)']
        args = dict(restoredJson=json.dumps(jest_report()), faultJson=json.dumps(fault),
                    restoredRoot='/restored', faultRoot='/fault', suite=SUITE, name=NAME,
                    line=LINE, queryError='getByText', message=MISSING)
        self.assertEqual(verify_inline(args), {'verified': True, 'diagnosticMode': 'query'})
        rejected = verify_inline({**args, 'line': LINE + 1})
        self.assertFalse(rejected['verified'])
        self.assertNotIn(MISSING, json.dumps(rejected))
        with self.assertRaises(ValueError):
            verify_inline({**args, 'restoredPath': '/not-an-inline-report'})
        with self.assertRaises(ValueError):
            verify_inline({**args, 'faultJson': '{"success":true,"success":false}'})
