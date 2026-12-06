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
V8_FRAME = re.compile(r'^\s+at (?:(.+?) \((.+)\)|(.+))$')
QUERY = re.compile(r'(get|find|query)(All)?By(Role|LabelText|PlaceholderText|Text|DisplayValue|AltText|Title|TestId)')
TEXT_HINT = ('. This could be because the text is broken up by multiple elements. '
             'In this case, you can provide a function for your text matcher to make your matcher more flexible.')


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


def check_query_error(detail, message, query, expected, root, suite, line):
    method = QUERY.fullmatch(query)
    if not method and query not in {'missing', 'multiple'}:
        raise EvidenceError('use a DOM query name or its missing or multiple error category')
    if detail.get('name') != 'TestingLibraryElementError' or 'matcherResult' in detail:
        raise EvidenceError('expected a native TestingLibraryElementError from a DOM query')

    lines = ANSI.sub('', message).rstrip().splitlines()
    header = re.fullmatch(r'(?:Error|TestingLibraryElementError): (.+)', lines[0]) if lines else None
    reason = header[1].removesuffix(TEXT_HINT) if header else ''
    missing = reason.startswith('Unable to find ')
    multiple = reason.startswith('Found multiple ')
    if (reason != expected or not (missing or multiple)
            or (query == 'missing' and not missing) or (query == 'multiple' and not multiple)
            or (method and ((missing and method[1] == 'query') or (multiple and method[2])))):
        raise EvidenceError('expected the exact missing- or multiple-element query diagnostic')

    # Read only the final V8 stack. The preceding DOM dump can contain stack-like text.
    frames = []
    for entry in reversed(lines):
        frame = V8_FRAME.fullmatch(entry)
        if not frame:
            break
        frames.append(frame)

    saw_query_helper = False
    for frame in reversed(frames):
        location = re.fullmatch(r'(.+):(\d+):\d+', frame[2] or frame[3])
        if not location:
            break
        path = location[1].replace('\\', '/')
        if '/node_modules/@testing-library/dom/' in '/' + path:
            if path.endswith('/query-helpers.js') or '/dist/queries/' in path:
                saw_query_helper = True
            continue
        # A caller later in the stack can be the right test invoking the wrong helper.
        function = (frame[1] or '').rsplit('.', 1)[-1]
        if saw_query_helper and (not method or function == query) and int(location[2]) == line:
            if suite_path(location[1], root) == suite:
                return
        break
    raise EvidenceError('the query did not originate at the specified suite and line in the native stack')


def check_fault(restored, fault, case, line, matcher, fragment, restored_root, fault_root, *, query_error=None):
    if line <= 0:
        raise EvidenceError('line must be a positive source line number')
    if query_error is None:
        nonempty_text(matcher, 'matcher name')
    elif matcher is not None:
        raise EvidenceError('choose one diagnostic mode')
    else:
        nonempty_text(query_error, 'query name')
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
        raise EvidenceError('expected exactly one native failure with a stack trace')
    if query_error is not None:
        check_query_error(details[0], messages[0], query_error, fragment, fault_root, suite, line)
        return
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
        'Use native Jest --json reports from the two prepared trees. For --query-error, '
        'copy the complete first diagnostic reason, such as "Unable to find an element with the text: Archive". '
        'Omit the error name and the stock text-matcher hint. Use missing or multiple when '
        'the stack omits the query name. These categories verify the error and its source line. '
        'The final V8 stack must show a native DOM query helper and the originating user frame. Review the fault '
        'and the restored source to establish what behavior these results cover.'
    ))
    parser.add_argument('--restored', required=True, type=Path, help='passing Jest JSON report')
    parser.add_argument('--fault', required=True, type=Path, help='Jest JSON report with the one intended failure')
    parser.add_argument('--suite', required=True, help='repo-relative POSIX path to the Jest suite')
    parser.add_argument('--name', required=True, help='exact Jest fullName of the surviving case')
    parser.add_argument('--line', required=True, type=int, help='assertion stack-frame line in the fault suite')
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--matcher', help='native Jest matcher name, such as toEqual')
    mode.add_argument('--query-error', metavar='QUERY_OR_CATEGORY',
                      help='DOM Testing Library query name (such as findByText), or missing or multiple')
    parser.add_argument('--message', required=True, help='matcher message fragment or exact query diagnostic reason')
    parser.add_argument('--restored-root', default=str(Path.cwd()), help='absolute checkout root for the restored report')
    parser.add_argument('--fault-root', default=str(Path.cwd()), help='absolute checkout root for the fault report')
    args = parser.parse_args(argv)
    try:
        case = planned_case({'suite': args.suite, 'name': args.name})
        check_fault(read_json(args.restored), read_json(args.fault), case,
                    args.line, args.matcher, args.message, args.restored_root, args.fault_root,
                    query_error=args.query_error)
    except EvidenceError as exc:
        print(f'check failed: {exc}', file=sys.stderr)
        return 1
    diagnostic = 'query' if args.query_error else 'matcher'
    print(f'The restored case passed. The fault case failed at the specified {diagnostic} and location.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
