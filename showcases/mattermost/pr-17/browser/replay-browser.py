#!/usr/bin/env python3
"""Run the frozen and retained suites against the disposable fixture on port 18066."""

import argparse
import json
import os
from pathlib import Path
import shutil
import statistics
import subprocess
import sys
import time

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project', type=Path, required=True, help='Installed showcase with e2e.config.ts and node_modules')
parser.add_argument('--original', type=Path, required=True, help='Frozen seven-test spec')
parser.add_argument('--retained', type=Path, required=True, help='Reviewed two-test spec')
parser.add_argument('--recovery-fault', type=Path, required=True, help='Path to recovery-fault.py')
parser.add_argument('--component-project', type=Path, required=True, help='Healthy installed project with the five Jest cases and pinned source')
parser.add_argument('--output', type=Path, required=True, help='New directory for results')
args = parser.parse_args()
if not os.environ.get('MM_PASSWORD'):
    parser.error('Set MM_PASSWORD to the disposable test member password.')
root = args.output.resolve()
project = args.project.resolve()
login_fault = Path(__file__).with_name('login-fault.py')
recovery_fault = args.recovery_fault.resolve()
root.mkdir(parents=True, exist_ok=False)
for name, source in [('original', args.original), ('retained', args.retained)]:
    suite = root / name
    (suite / 'tests').mkdir(parents=True)
    shutil.copyfile(source, suite / 'tests/account-access.spec.ts')
    for filename in ['e2e.config.ts', 'package.json']:
        shutil.copyfile(project / filename, suite / filename)
    (suite / 'node_modules').symlink_to(project / 'node_modules', target_is_directory=True)

def apply_fault(script, mode):
    output = subprocess.check_output([sys.executable, str(script), mode], text=True)
    with (root / 'served-hashes.txt').open('a') as log:
        log.write(output)

failures = {
    'heading': ('ASSERTION_FAILED', 'name: "Password Reset"'),
    'email': ('ASSERTION_FAILED', 'read-only'),
    'validation': ('ASSERTION_FAILED', 'Please enter a valid email address.'),
    'reveal-type': ('POLICY_DENIED', 'secure field'),
    'reveal-type-email': ('ASSERTION_FAILED', 'email'),
    'reveal-label': ('ASSERTION_FAILED', 'Hide password'),
    'login-identity': ('ASSERTION_FAILED', 'Please enter your email or username'),
    'login-password': ('ASSERTION_FAILED', 'Please enter your password'),
}

timings = []

def run(phase, variant, measure=False):
    suite = root / variant
    target = suite / 'measurements' / phase
    cmd = [str(suite / 'node_modules/.bin/e2e'), 'run', '--workers', '1', '--retries', '0', '--action-timeout', '5000',
           '--trace', 'off', '--video', 'off', '--reporter', 'list,junit', '--output', str(target)]
    env = {**os.environ, 'APP_URL': 'http://127.0.0.1:18066', 'E2E_TELEMETRY_DISABLED': '1'}
    component_report = suite / f'{phase}-jest.json'
    with (suite / f'{phase}.log').open('w') as log:
        start = time.perf_counter_ns()
        result = subprocess.run(cmd, cwd=suite, env=env, stdout=log, stderr=subprocess.STDOUT)
        browser_end = time.perf_counter_ns()
        if measure and variant == 'retained' and result.returncode == 0:
            component_cmd = ['node', 'node_modules/jest/bin/jest.js', '--runInBand', '--json', f'--outputFile={component_report}']
            subprocess.run(component_cmd, cwd=args.component_project.resolve(), env={**env, 'FORCE_COLOR': '0'},
                           check=True, stdout=log, stderr=subprocess.STDOUT)
            end = time.perf_counter_ns()
            jest = json.loads(component_report.read_text())
            if not jest['success'] or jest['numTotalTests'] != 5 or jest['numPassedTests'] != 5:
                raise RuntimeError(f'Expected five passing component tests in {component_report}')
        else:
            end = browser_end
    report = json.loads((target / 'report.json').read_text())['run']
    summary = report['summary']
    expected = failures.get(phase) if variant == 'original' or phase == 'heading' else None
    failed = [case for case in report['results'] if case['status'] == 'failed']
    exit_code = 2 if expected and expected[0] == 'POLICY_DENIED' else int(bool(expected))
    case_count = 7 if variant == 'original' else 2
    if result.returncode != exit_code or summary['passed'] + len(failed) != case_count or len(failed) != int(bool(expected)):
        raise RuntimeError(f'Unexpected outcome in {target / "report.json"}')
    if expected:
        error = failed[0]['attempts'][0]['error']
        if error['code'] != expected[0] or expected[1] not in error['message']:
            raise RuntimeError(f'Unexpected failure in {target / "report.json"}')
    print(f'{phase} {variant}: {summary["passed"]}/{case_count} passed ({report["durationMs"]} ms)', flush=True)
    if measure:
        timings.append({'pair': phase, 'suite': variant, 'browserRunnerMs': report['durationMs'],
                        'browserWallMs': (browser_end - start) / 1e6, 'jestWallMs': (end - browser_end) / 1e6,
                        'totalWallMs': (end - start) / 1e6})
    return report['durationMs']

apply_fault(recovery_fault, 'restore')
apply_fault(login_fault, 'restore')
# Warm both browser suites and the component runner before the four pairs.
for version in ['original', 'retained']:
    run('warmup', version, measure=True)
timings.clear()
times = {'original': [], 'retained': []}
for pair in range(1, 5):
    order = ['original', 'retained'] if pair % 2 else ['retained', 'original']
    for version in order:
        times[version].append(run(f'healthy-{pair}', version, measure=True))
(root / 'paired-wall-times.json').write_text(json.dumps(timings, indent=2) + '\n')
for script, modes in [(recovery_fault, ['heading', 'email', 'validation']),
                      (login_fault, ['reveal-type', 'reveal-type-email', 'reveal-label', 'login-identity', 'login-password'])]:
    try:
        for fault in modes:
            apply_fault(script, fault)
            for version in ['original', 'retained']:
                run(fault, version)
    finally:
        apply_fault(script, 'restore')
for version in ['original', 'retained']:
    run('restored', version)
    print(f'{version} healthy median: {statistics.median(times[version])} ms')
