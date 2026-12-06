"""Verify two inline Jest reports without opening paths from the request."""
import json
from pathlib import Path
import sys

if __package__:
    from .check_cuts import EvidenceError, planned_case, unique_fields
    from .check_fault import check_fault
else:
    # Isolated Python omits the script directory from imports.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from check_cuts import EvidenceError, planned_case, unique_fields
    from check_fault import check_fault


REPORT_LIMIT = 2 * 1024 * 1024
REQUEST_LIMIT = 4 * 1024 * 1024
REQUIRED = {'restoredJson', 'faultJson', 'restoredRoot', 'faultRoot', 'suite', 'name', 'line', 'message'}
TEXT_LIMITS = {'restoredRoot': 4096, 'faultRoot': 4096, 'suite': 512, 'name': 2048,
               'message': 4096, 'matcher': 256, 'queryError': 256}


def verify_inline(args):
    """Return a verdict, or raise ValueError for invalid tool arguments."""
    if not isinstance(args, dict) or set(args) not in (REQUIRED | {'matcher'}, REQUIRED | {'queryError'}):
        raise ValueError('Supply the two reports, case, and exactly one diagnostic mode.')
    for key, value in args.items():
        if key == 'line':
            if type(value) is not int or not 1 <= value <= 2**53 - 1:
                raise ValueError('Supply a positive assertion line.')
            continue
        if not isinstance(value, str) or not value.strip():
            raise ValueError('Supply nonempty text for each required field.')
        too_large = (len(value) > TEXT_LIMITS[key] if key in TEXT_LIMITS
                     else len(value.encode('utf-8')) > REPORT_LIMIT)
        if too_large:
            raise ValueError('A required field is empty or too large.')
    restored = json.loads(args['restoredJson'], object_pairs_hook=unique_fields)
    fault = json.loads(args['faultJson'], object_pairs_hook=unique_fields)
    if not isinstance(restored, dict) or not isinstance(fault, dict):
        raise ValueError('Supply two JSON report objects.')

    case = planned_case({'suite': args['suite'], 'name': args['name']})
    mode = 'matcher' if 'matcher' in args else 'query'
    try:
        check_fault(restored, fault, case, args['line'], args.get('matcher'), args['message'],
                    args['restoredRoot'], args['faultRoot'], query_error=args.get('queryError'))
    except EvidenceError as exc:
        # Some underlying errors contain report text. Return only fixed diagnostics.
        reason = 'The reports do not establish this failure in the specified surviving case.'
        if str(exc).startswith('the error stack does not include'):
            reason = 'The failure stack does not match the specified suite and line.'
        return {'verified': False, 'diagnosticMode': mode, 'reason': reason}
    return {'verified': True, 'diagnosticMode': mode}


if __name__ == '__main__':
    try:
        payload = sys.stdin.buffer.read(REQUEST_LIMIT + 1)
        if len(payload) > REQUEST_LIMIT:
            raise ValueError('Request too large.')
        print(json.dumps(verify_inline(json.loads(payload, object_pairs_hook=unique_fields))))
    except (ValueError, RecursionError, TypeError, KeyError):
        print('Supply valid Jest reports and assertion details within the input limits.', file=sys.stderr)
        sys.exit(2)
