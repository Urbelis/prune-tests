"""Replay all five component tests against six independent Mattermost UI faults."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parent
RECOVERY = 'tests/recovery.test.tsx'
REVEAL = 'tests/password-reveal.test.tsx'
LOGIN = 'tests/login-validation.test.tsx'
REVEAL_CASE = 'Show password reveals the field and names the control Hide password'
# Each entry pins the exact test, assertion line, and native Jest or DOM query diagnostic.
TARGETS = {
    'login-identity': (LOGIN, 'an empty login form asks for an email or username',
                       "expect(screen.getByText('Please enter your email or username'))", '--query-error', 'missing',
                       'Unable to find an element with the text: Please enter your email or username'),
    'login-password': (LOGIN, 'a member who omits the password sees the password prompt',
                       "expect(screen.getByText('Please enter your password'))", '--query-error', 'missing',
                       'Unable to find an element with the text: Please enter your password'),
    'reveal-type': (REVEAL, REVEAL_CASE, "expect(password.getAttribute('type'))", '--matcher', 'toBe', 'Received: "email"'),
    'reveal-label': (REVEAL, REVEAL_CASE, "expect(screen.getByRole('button', {name: 'Hide password'}))",
                     '--query-error', 'missing', 'Unable to find an accessible element with the role "button" and name "Hide password"'),
    'recovery-email': (RECOVERY, 'the recovery form displays an editable Email field',
                       'expect(email.value)', '--matcher', 'toBe', 'Expected: "member@example.test"'),
    'recovery-warning': (RECOVERY, 'submitting an empty email shows the warning before requesting a reset',
                         'expect(screen.getByText(warning))', '--query-error', 'missing',
                         'Unable to find an element with the text: Please enter a valid email address.'),
}


def checks(report):
    return [result for suite in report['testResults'] for result in suite['assertionResults']]


def run_jest(phase, source, out):
    report_path = out / (phase + '.json')
    report_path.unlink(missing_ok=True)
    env = {**os.environ, 'MM_COMPONENT_SOURCE': str(source), 'FORCE_COLOR': '0'}
    start = time.monotonic()
    with (out / (phase + '.log')).open('w') as stream:
        run = subprocess.run(['node', 'node_modules/jest/bin/jest.js', '--runInBand', '--json', f'--outputFile={report_path}'],
                             cwd=ROOT, env=env, stdout=stream, stderr=subprocess.STDOUT)
    elapsed = round(1000 * (time.monotonic() - start))
    data = json.loads(report_path.read_text())
    cases = checks(data)
    failed = [case for case in cases if case['status'] != 'passed']
    target = TARGETS.get(phase)
    if run.returncode != int(bool(target)) or len(cases) != 5 or [case['fullName'] for case in failed] != ([target[1]] if target else []):
        raise SystemExit(f'Unexpected results during {phase}. See {out / (phase + ".log")}.')
    if target and target[-1] not in failed[0]['failureMessages'][0]:
        raise SystemExit(f'{phase} failed for the wrong reason. See {report_path}.')
    print(f'{phase}: {len(cases) - len(failed)} passed, {len(failed)} failed', flush=True)
    return {'phase': phase, 'processMs': elapsed, 'cases': [{'title': c['fullName'], 'status': c['status'], 'durationMs': c['duration']} for c in cases]}


def verify_reports(checker, out):
    commands = []
    for phase, (suite, name, statement, kind, query, message) in TARGETS.items():
        lines = [i for i, line in enumerate((ROOT / suite).read_text().splitlines(), 1) if statement in line]
        if len(lines) != 1:
            raise SystemExit(f'{phase} must identify exactly one original assertion line.')
        args = ['--restored', str(out / 'restored.json'), '--fault', str(out / (phase + '.json')),
                '--suite', suite, '--name', name, '--line', str(lines[0]), kind, query,
                '--message', message, '--restored-root', str(ROOT), '--fault-root', str(ROOT)]
        commands.append({'phase': phase, 'suite': suite, 'name': name, 'line': lines[0],
                         'kind': kind, 'reason': query, 'message': message})
        if checker:
            subprocess.run([sys.executable, checker, *args], check=True)
    (out / 'verifier-inputs.json').write_text(json.dumps(commands, indent=2) + '\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--checker', type=Path, help='Run the Prune Tests scripts/check_fault.py on each pair of native Jest reports.')
    parser.add_argument('--out', type=Path, default=ROOT / 'results')
    args = parser.parse_args()
    output = args.out.resolve()
    output.mkdir(parents=True, exist_ok=True)
    subprocess.run([sys.executable, str(ROOT / 'fetch-source.py')], check=True)
    manifest = json.loads((ROOT / 'source-manifest.json').read_text())
    runs = []
    with tempfile.TemporaryDirectory(prefix='.component-proof-', dir=ROOT) as temp:
        stage = Path(temp)
        for phase in ('healthy', *TARGETS, 'restored'):
            shutil.copytree(ROOT / 'source', stage, dirs_exist_ok=True)
            if phase in TARGETS:
                patch = ROOT / 'faults' / (phase + '.patch')
                subprocess.run(['patch', '-s', '-f', '-p1', '-i', str(patch)], cwd=stage, check=True)
            current = {name: sha256((stage / name).read_bytes()).hexdigest() for name in manifest}
            changed = {path: digest for path, digest in current.items() if manifest[path] != digest}
            if len(changed) != int(phase in TARGETS):
                raise SystemExit(f'Unexpected source change during {phase}.')
            result = run_jest(phase, stage, output)
            runs.append({**result, 'changedSourceHashes': changed})
    verify_reports(args.checker, output)
    (output / 'summary.json').write_text(json.dumps(runs, indent=2) + '\n')
