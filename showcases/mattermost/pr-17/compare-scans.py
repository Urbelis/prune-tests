"""Run both Prune Tests revisions against the same Mattermost inputs."""

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
from urllib.request import urlopen

HERE = Path(__file__).resolve().parent
EVIDENCE = json.loads((HERE / 'evidence/scans.json').read_text())


def command(*args, cwd=None):
    return subprocess.check_output(args, cwd=cwd, text=True).strip()


def snapshot(project):
    command('git', 'add', '.', cwd=project)
    command('git', '-c', 'user.name=Replay', '-c', 'user.email=replay@example.invalid',
            '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Snapshot of scan inputs', cwd=project)


def scan(scanner, project, index):
    summary = json.loads(command('node', scanner, 'index', '--repo', project, '--out', index))
    views = {}
    for view in ('candidates', 'warnings', 'inventory'):
        details = ['--details'] if view == 'inventory' else []
        views[view] = json.loads(command('node', scanner, 'query', '--index', index, '--view', view, '--limit', '1000', *details))
    return {'summary': summary, **views}


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('base', type=Path, help='Installed checkout at the base revision')
parser.add_argument('pr17', type=Path, help='Installed checkout at the PR revision')
args = parser.parse_args()
scanners = {}
for name, path in vars(args).items():
    revision = command('git', 'rev-parse', 'HEAD', cwd=path)
    if revision != EVIDENCE[name]:
        parser.error(f'{name} must be at {EVIDENCE[name]}')
    scanners[name] = path.resolve() / 'scripts/scan.mjs'

with tempfile.TemporaryDirectory() as work:
    project = Path(work) / 'suite'
    project.mkdir()
    command('git', 'init', '-q', '-b', 'chore/mattermost-inputs', cwd=project)
    shutil.copytree(HERE.parent / 'tests', project / 'tests')
    for filename in ('e2e.config.ts', 'package.json'):
        shutil.copyfile(HERE.parent / filename, project / filename)
    snapshot(project)
    results = {}
    for scope in ('generated', 'with-product-source'):
        if scope == 'with-product-source':
            for filename, digest in EVIDENCE['addedProductFiles'].items():
                url = f'https://raw.githubusercontent.com/mattermost/mattermost/{EVIDENCE["mattermost"]}/{filename}'
                with urlopen(url, timeout=30) as response:
                    data = response.read()
                if hashlib.sha256(data).hexdigest() != digest:
                    raise SystemExit(f'Source hash differs at {filename}')
                target = project / filename
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
            snapshot(project)
        results[scope] = {name: scan(scanner, project, Path(work) / f'{scope}-{name}.json') for name, scanner in scanners.items()}
    print(json.dumps(results, indent=2))
