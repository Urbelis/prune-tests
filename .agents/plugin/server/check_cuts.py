#!/usr/bin/env python3
"""Compare a test-cut plan with two Jest JSON reports."""

import argparse
import json
from pathlib import Path, PurePosixPath, PureWindowsPath
import sys


class EvidenceError(ValueError):
    """The plan or a report cannot support the comparison."""


def unique_fields(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise EvidenceError(f'duplicate JSON field {key!r}')
        result[key] = value
    return result


def read_json(path):
    try:
        return json.loads(path.read_text(encoding='utf-8'), object_pairs_hook=unique_fields)
    except (ValueError, OSError) as exc:
        raise EvidenceError(f'{path}: {exc}') from exc


def nonempty_list(value, label):
    if not isinstance(value, list) or not value:
        raise EvidenceError(f'{label} must be a nonempty array')
    return value


def nonempty_text(value, label):
    if not isinstance(value, str) or not value.strip():
        raise EvidenceError(f'{label} must be a nonempty string')
    return value


def suite_path(name, root):
    """Return a relative POSIX identifier without depending on the checkout still existing."""
    name = nonempty_text(name, 'suite path')
    path_type = PureWindowsPath if PureWindowsPath(root).drive else PurePosixPath
    if path_type is PurePosixPath and (PureWindowsPath(name).drive or '\\' in name):
        raise EvidenceError(f'path {name!r} needs a matching Windows checkout root')
    base, path = path_type(root), path_type(name)
    if not base.is_absolute() or '..' in base.parts or '..' in path.parts:
        raise EvidenceError(f'use an absolute checkout root and paths without ..: {root!r}, {name!r}')
    if path.anchor:
        try:
            path = path.relative_to(base)
        except ValueError as exc:
            raise EvidenceError(f'suite {name!r} is outside checkout root {root!r}') from exc
    if not path.parts:
        raise EvidenceError('suite path cannot be empty or the checkout root')
    return path.as_posix()


def report_cases(report, root, *, failed_case=None):
    expected_success = failed_case is None
    if not isinstance(report, dict) or report.get('success') is not expected_success:
        raise EvidenceError(f'expected Jest --json report with success: {str(expected_success).lower()}')
    if report.get('wasInterrupted', False) is not False:
        raise EvidenceError('interrupted report')
    cases = {}
    suites = set()
    pending = {'pending', 'skipped', 'disabled'}
    active_suites = {'passed', 'focused'}
    allowed_suites = active_suites | {'skipped', 'pending'}
    if failed_case is not None:
        allowed_suites.add('failed')
    for suite in nonempty_list(report.get('testResults'), 'testResults'):
        if not isinstance(suite, dict) or not isinstance(suite.get('status'), str) or suite['status'] not in allowed_suites:
            raise EvidenceError('failed suite or missing suite status')
        path = suite_path(suite.get('name'), root)
        if (suite['status'] == 'failed') != (failed_case is not None and path == failed_case[0]):
            raise EvidenceError(f'unexpected suite result for {path!r}')
        if path in suites:
            raise EvidenceError(f'duplicate suite {path!r}; use separate reports for each Jest project')
        suites.add(path)
        for case in nonempty_list(suite.get('assertionResults'), f'{path}: assertionResults'):
            if not isinstance(case, dict):
                raise EvidenceError(f'{path}: invalid assertion result')
            name = nonempty_text(case.get('fullName'), f'{path}: fullName')
            status = case.get('status')
            key = path, name
            if key == failed_case:
                if status != 'failed':
                    raise EvidenceError(f'the specified case did not fail: {key!r}')
            elif not isinstance(status, str) or (status not in ('passed', 'todo') and status not in pending):
                raise EvidenceError(f'{path}: {name!r} has failed, missing, or unsupported status {status!r}')
            if suite['status'] in ('skipped', 'pending') and status == 'passed':
                raise EvidenceError(f'{path}: passed case in an inactive suite')
            if key in cases:
                raise EvidenceError(f'ambiguous case {key!r}')
            cases[key] = status
    passed = sum(status == 'passed' for status in cases.values())
    if failed_case is not None and cases.get(failed_case) != 'failed':
        raise EvidenceError(f'specified failing case is missing: {failed_case!r}')
    if failed_case is None and not passed:
        raise EvidenceError('no passing test cases in the report')
    failed = int(failed_case is not None)
    counts = {'numFailedTests': failed, 'numFailedTestSuites': failed, 'numRuntimeErrorTestSuites': 0,
              'numTotalTests': len(cases), 'numPassedTests': passed, 'numTotalTestSuites': len(suites),
              'numPendingTests': sum(status in pending for status in cases.values()),
              'numTodoTests': sum(status == 'todo' for status in cases.values())}
    for field, expected in counts.items():
        if field in report and (type(report[field]) is not int or report[field] != expected):
            raise EvidenceError(f'inconsistent {field}: expected {expected}, got {report[field]!r}')
    return cases


def planned_case(case):
    if not isinstance(case, dict) or set(case) != {'suite', 'name'}:
        raise EvidenceError('case references require exactly suite and name')
    path = nonempty_text(case['suite'], 'suite')
    if PureWindowsPath(path).anchor or '\\' in path or '..' in PurePosixPath(path).parts:
        raise EvidenceError(f'use a canonical repo-relative POSIX path in the plan: {path!r}')
    if not PurePosixPath(path).parts or PurePosixPath(path).as_posix() != path:
        raise EvidenceError(f'use a canonical repo-relative POSIX path in the plan: {path!r}')
    return path, nonempty_text(case['name'], 'name')


def check_cuts(before, after, plan):
    if not isinstance(plan, dict) or set(plan) != {'cuts'}:
        raise EvidenceError('plan must contain exactly a cuts array')
    cuts = {}
    for entry in nonempty_list(plan['cuts'], 'cuts'):
        if not isinstance(entry, dict) or set(entry) not in ({'case', 'survivor'}, {'case', 'no_product_observation'}):
            raise EvidenceError('each cut requires case and exactly one of survivor or no_product_observation')
        case = planned_case(entry['case'])
        if case in cuts:
            raise EvidenceError(f'duplicate cut {case!r}')
        if 'survivor' in entry:
            cuts[case] = planned_case(entry['survivor'])
        else:
            nonempty_text(entry['no_product_observation'], 'no_product_observation')
            cuts[case] = None
    for case, survivor in cuts.items():
        if before.get(case) != 'passed':
            raise EvidenceError(f'planned cut did not pass in the baseline: {case!r}')
        if after.get(case) == 'passed':
            raise EvidenceError(f'planned cut still runs and passes: {case!r}')
        if survivor in cuts:
            raise EvidenceError(f'survivor is also a planned cut: {survivor!r}')
        if survivor is not None and after.get(survivor) != 'passed':
            raise EvidenceError(f'survivor did not pass in the after report: {survivor!r}')
    for case, status in before.items():
        removed = case not in after
        stopped_passing = status == 'passed' and after.get(case) != 'passed'
        if (removed or stopped_passing) and case not in cuts:
            raise EvidenceError(f'unexplained removal or deactivation: {case!r}')
    return len(cuts)


PLAN_HELP = '''Example plan:
  {"cuts": [{"case": {"suite": "tests/menu.js", "name": "menu opens"},
             "survivor": {"suite": "tests/menu.js", "name": "menu opens and closes"}}]}

For a case that cannot observe product behavior, replace the survivor field with
"no_product_observation": "<specific reason>". Each planned case must pass
before and be absent or inactive after. New passing tests can be survivors.
Use comparable, complete reports for the affected suites. Case names are Jest
fullName values. The check compares recorded identities and statuses. Reviewers
judge equivalence, the explanation, and whether both reports cover the intended scope.
'''


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, epilog=PLAN_HELP,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--before', required=True, type=Path, help='baseline Jest --json output')
    parser.add_argument('--after', required=True, type=Path, help='post-change Jest --json output')
    parser.add_argument('--plan', required=True, type=Path, help='JSON plan for removed or deactivated cases')
    parser.add_argument('--before-root', default=str(Path.cwd()), help='absolute checkout root used in the before report (default: current directory)')
    parser.add_argument('--after-root', default=str(Path.cwd()), help='absolute checkout root used in the after report (default: current directory)')
    args = parser.parse_args(argv)
    try:
        before = report_cases(read_json(args.before), args.before_root)
        after = report_cases(read_json(args.after), args.after_root)
        count = check_cuts(before, after, read_json(args.plan))
    except EvidenceError as exc:
        print(f'check failed: {exc}', file=sys.stderr)
        return 1
    print(f'Checked {count} planned cut(s) against {len(before)} before and {len(after)} after case(s).')
    return 0


if __name__ == '__main__':
    sys.exit(main())
