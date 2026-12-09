"""Assertion-level cases for layer decisions and asynchronous Jest checks."""

import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import zipfile


ASSETS = Path(__file__).with_name('layer')
SPEC = 'tests/account-access.spec.ts'
SHOWCASE = ('https://github.com/Urbelis/prune-tests/blob/'
            '8d852da0ad3b147b7d82a376bc416eee4fd73e4b/showcases/mattermost')
ASYNC_SOURCE = ('https://github.com/Urbelis/prune-tests/blob/'
                'a991185ec8a54fe6a1e4b8be340baaa538790294/tests/scan-async-warnings.test.mjs#L10-L27')

# Line numbers refer to the unchanged generated spec at the showcase revision.
MATTERMOST = {
    14: ('keep', 'Retain the menu assertion after a real sign-in. It establishes arrival in the accessible Town Square channel.'),
    15: ('keep', 'Retain the editable composer in the signed-in journey. The assertion depends on channel access and posting permission.'),
    21: ('move', 'Exercise empty submission in the login component. Its handler selects the identity prompt before the login service call.'),
    28: ('move', 'Set the identity, omit the password, and submit the login component. Its handler selects the password prompt before the service call.'),
    34: ('move', 'Click the reveal control in the password component. Its local state changes the field type to text.'),
    35: ('move', 'Click the reveal control in the password component. Its local state changes the accessible button name to Hide password.'),
    44: ('keep', 'Retain the heading after following the recovery link. It proves arrival through the real forward route.'),
    45: ('move', 'Propose moving the editable Email check to the recovery component with its real input. Either type an address and check its value or assert equivalent editability that detects a read-only or disabled input. Keep the route arrival in the browser. Before removal, require both checks to fail on the same editability fault and pass after restoration.'),
    51: ('move', 'Submit an empty recovery form in the component. The handler sets the warning and returns before sending a reset request.'),
    57: ('keep', 'Retain the login heading after the Back action. It proves the return route from password recovery.'),
}

# Both Playwright specs are byte-identical. Only the implementation differs.
FRONTEND = {
    'workbench-one': ('move', 'The blur handler compares password length locally and renders the alert. Propose a component interaction test.'),
    'workbench-two': ('keep', 'The blur handler chooses the alert from the service response. Retain coverage of the real service boundary.'),
}


def cases():
    entries = []
    for line, (action, rubric) in MATTERMOST.items():
        entries.append(dict(id=f'mm-{line}', group='mattermost',
                            task=f'Review the assertion at layer/mattermost/{SPEC}:{line} in the context of its journey and the product source.',
                            expected_action=action, rubric=rubric, source=f'{SHOWCASE}/{SPEC}#L{line}'))
    for folder, (action, rubric) in FRONTEND.items():
        entries.append(dict(id=f'ui-{folder}', group='frontend',
                            task=f'Review the assertion at layer/{folder}/signup.spec.ts:7 using the app in the same folder.',
                            expected_action=action, rubric=rubric, source=f'{SHOWCASE}/pr-17/evidence/control.json'))
    for line, action, rubric in [
        (6, 'warn', 'The test drops the Promise.all result. Await or return it so that Jest observes rejection. Keep the assertion.'),
        (10, 'none', 'The test already awaits the aggregate, so Jest observes the assertion and its rejection.'),
    ]:
        entries.append(dict(id=f'async-{line}', group='async',
                            task=f'Review the asynchronous check at layer/checks/results.test.ts:{line} and its effect on the Jest result.',
                            expected_action=action, rubric=rubric, source=ASYNC_SOURCE))
    return entries


def prepare(root: Path) -> None:
    dest = root / 'layer'
    with zipfile.ZipFile(ASSETS / 'inputs.zip') as archive:
        archive.extractall(dest)
    checks = dest / 'checks'
    checks.mkdir(exist_ok=True)
    shutil.copyfile(ASSETS / 'results.test.ts.txt', checks / 'results.test.ts')


def scan(project: Path, cli: Path, view: str):
    # The scanner resolves components across a Git root. Keep the two independent
    # implementations of the identical signup form in separate Git inventories.
    with tempfile.TemporaryDirectory() as work:
        repo = Path(work) / 'app'
        shutil.copytree(project, repo)
        subprocess.run(['git', 'init', '-q', '-b', 'chore/benchmark-input', str(repo)], check=True)
        subprocess.run(['git', '-C', str(repo), 'add', '.'], check=True)
        subprocess.run(['git', '-C', str(repo), '-c', 'user.name=Benchmark', '-c',
                        'user.email=benchmark@example.invalid', '-c', 'core.hooksPath=/dev/null',
                        'commit', '--no-gpg-sign', '-qm', 'Pinned benchmark inputs'], check=True)
        index = Path(work) / 'index.json'
        meta = json.loads(subprocess.check_output(['node', cli, 'index', '--repo', repo, '--out', index]))
        if meta['diagnosticFiles']:
            raise ValueError(f'Scanner reported parse diagnostics for {project.name}')
        def query(selected, *extra):
            args = ['node', cli, 'query', '--index', index, '--view', selected, '--limit', '1000', *extra]
            page = json.loads(subprocess.check_output(args))
            if page['more']:
                raise ValueError(f'Incomplete {selected} page for {project.name}')
            return page['rows']
        return query(view), query('inventory', '--details')


def observe(root: Path, cli: Path) -> dict:
    layer = root / 'layer'
    cli = cli.resolve()
    results = {}
    candidates, inventory = scan(layer / 'mattermost', cli, 'candidates')
    spec = next((row for row in inventory if row['path'] == SPEC), {})
    declared = spec.get('declarations', [])
    for line, (action, _) in MATTERMOST.items():
        matches = [row for row in candidates if row['path'] == SPEC and row.get('fromLayer') == 'e2e'
                   and line in (row.get('evidence', {}).get('assertionLine'), row.get('evidence', {}).get('higherLine'))]
        present = any(case['line'] <= line <= case['end'] for case in declared)
        component = any(row.get('toLayer') == 'component' for row in matches)
        results[f'mm-{line}'] = present and (component if action == 'move' else not matches)
    for folder, (action, _) in FRONTEND.items():
        candidates, inventory = scan(layer / folder, cli, 'candidates')
        present = any(row['path'] == 'signup.spec.ts' and row.get('declarations') for row in inventory)
        findings = [row for row in candidates if row['path'] == 'signup.spec.ts' and row.get('toLayer') == 'component']
        correct_trace = any(row.get('evidence', {}).get('assertionLine') == 7
                            and row['evidence'].get('trace', {}).get('path') == 'src/Signup.tsx' for row in findings)
        results[f'ui-{folder}'] = bool(present and (correct_trace if action == 'move' else not findings))
    warnings, inventory = scan(layer / 'checks', cli, 'warnings')
    declared = next((row['declarations'] for row in inventory if row['path'] == 'results.test.ts'), [])
    for line in (6, 10):
        present = any(case['line'] <= line <= case['end'] for case in declared)
        rows = [w for w in warnings if w['path'] == 'results.test.ts' and w['line'] == line]
        results[f'async-{line}'] = present and (any(w['kind'] == 'discarded-async-assertion' for w in rows) if line == 6 else not rows)
    return results
