#!/usr/bin/env python3
"""Check that one Jest case passes when restored and fails at a specified assertion under a fault."""

import argparse
from pathlib import Path
import re
import sys

if __package__:
    from .check_cuts import EvidenceError, nonempty_text, planned_case, read_json, report_cases, suite_path
else:
    from check_cuts import EvidenceError, nonempty_text, planned_case, read_json, report_cases, suite_path


ANSI = re.compile(r'\x1b\[[0-9;]*m')
FRAME = re.compile(r'^\s*at\s+(?:.*\()?([^()]+?):(\d+):\d+\)?\s*$')


def matching_frame(message, root, suite, line):
    for entry in message.splitlines():
        frame = FRAME.match(entry)
        if frame and int(frame[2]) == line:
            try:
                if suite_path(frame[1].strip(), root) == suite:
                    return True
            except EvidenceError:
                continue
    return False


def check_fault(restored, fault, case, line, matcher, fragment, restored_root, fault_root):
    if line <= 0:
        raise EvidenceError('line must be a positive source line number')
    nonempty_text(matcher, 'matcher name')
    nonempty_text(fragment, 'failure message fragment')
    suite, name = case
    if report_cases(restored, restored_root).get(case) != 'passed':
        raise EvidenceError('the specified case did not pass in the restored report')
    report_cases(fault, fault_root, failed_case=case)
    for result in fault['testResults']:
        if suite_path(result['name'], fault_root) == suite:
            assertion = next(a for a in result['assertionResults'] if a['fullName'] == name)
            break
    details = assertion.get('failureDetails')
    messages = assertion.get('failureMessages')
    if not (isinstance(details, list) and len(details) == 1 and isinstance(details[0], dict)
            and isinstance(messages, list) and len(messages) == 1 and isinstance(messages[0], str)):
        raise EvidenceError('expected exactly one native Jest matcher failure with a stack trace')
    result = details[0].get('matcherResult')
    if not isinstance(result, dict) or result.get('name') != matcher:
        raise EvidenceError('failure has no native Jest matcher result with the specified name')
    message = result.get('message')
    if not isinstance(message, str) or fragment not in ANSI.sub('', message):
        raise EvidenceError('the expected message fragment is missing from the matcher result')
    if not matching_frame(ANSI.sub('', messages[0]), fault_root, suite, line):
        raise EvidenceError('the error stack does not include the specified suite and line')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, epilog=(
        'Supply Jest --json reports from the two prepared trees. Specify the matcher, '
        'a distinctive fragment of its expected diagnostic, and the test source line in '
        'the fault tree. This checks recorded outcomes. Review the fault diff, matching '
        'assertion, and restored source independently. Unsupported error formats are rejected.'
    ))
    parser.add_argument('--restored', required=True, type=Path, help='passing Jest JSON report')
    parser.add_argument('--fault', required=True, type=Path, help='Jest JSON report with the one intended failure')
    parser.add_argument('--suite', required=True, help='repo-relative POSIX path to the Jest suite')
    parser.add_argument('--name', required=True, help='exact Jest fullName of the surviving case')
    parser.add_argument('--line', required=True, type=int, help='assertion stack-frame line in the fault suite')
    parser.add_argument('--matcher', required=True, help='native Jest matcher name, such as toEqual')
    parser.add_argument('--message', required=True, help='literal fragment of the intended matcher message')
    parser.add_argument('--restored-root', default=str(Path.cwd()), help='absolute checkout root for the restored report')
    parser.add_argument('--fault-root', default=str(Path.cwd()), help='absolute checkout root for the fault report')
    args = parser.parse_args(argv)
    try:
        case = planned_case({'suite': args.suite, 'name': args.name})
        check_fault(read_json(args.restored), read_json(args.fault), case,
                    args.line, args.matcher, args.message, args.restored_root, args.fault_root)
    except EvidenceError as exc:
        print(f'check failed: {exc}', file=sys.stderr)
        return 1
    print('The restored case passed. The fault case failed at the specified matcher and location.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
