#!/usr/bin/env python3
"""Change one recovery-form behavior on the disposable port 18066 fixture."""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import time
from urllib.request import urlopen

BUNDLE = '5968.361c6cb399a1a978fba6.js'
ORIGINAL_SHA256 = '3bc6e58ab6046f53d6828ba833fede9e2faa98d434bb7821b1fa2a5b1082858b'
CHANGES = {
    'heading': (b'id:"password_send.title",tagName:"h1"', b'id:"password_send.title",tagName:"p"'),
    'email': (b'id:"passwordResetEmailInput",type:"email"', b'id:"passwordResetEmailInput",readOnly:!0,type:"email"'),
    'validation': (
        b'error:c().createElement(m.FormattedMessage,{id:"password_send.error",defaultMessage:"Please enter a valid email address."})',
        b'error:null',
    ),
}

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('mode', choices=['restore', *CHANGES])
mode = parser.parse_args().mode
container = json.loads(subprocess.check_output(['docker', 'inspect', 'prune-mm-18066-app']))[0]
root = Path(next(m['Source'] for m in container['Mounts'] if m['Destination'] == '/mattermost'))
asset = root / 'client' / BUNDLE
backup = root.parent / 'recovery-component.original.js'
current = asset.read_bytes()
original = backup.read_bytes() if backup.exists() else current
if hashlib.sha256(original).hexdigest() != ORIGINAL_SHA256:
    raise SystemExit('The original bundle must match Mattermost Team Edition 11.1.1.')
versions = {'restore': original}
for name, (old, new) in CHANGES.items():
    if original.count(old) != 1:
        raise SystemExit(f'Expected exactly one replacement for {name}.')
    versions[name] = original.replace(old, new)
if current not in versions.values():
    raise SystemExit('The deployed bundle contains another edit.')
if not backup.exists():
    backup.write_bytes(original)
new_content = versions[mode]
if current != new_content:
    temp = asset.with_suffix('.next')
    temp.write_bytes(new_content)
    temp.replace(asset)
    # Mattermost caches static-file metadata, including the response length, at startup.
    subprocess.run(['docker', 'restart', 'prune-mm-18066-app'], check=True, stdout=subprocess.DEVNULL)
    for attempt in range(60):
        try:
            with urlopen('http://127.0.0.1:18066/api/v4/system/ping', timeout=2) as ping:
                if json.load(ping).get('status') == 'OK':
                    break
        except OSError:
            pass
        time.sleep(1)
    else:
        raise SystemExit('The local fixture did not become ready after the restart.')
url = f'http://127.0.0.1:18066/static/{BUNDLE}'
with urlopen(url, timeout=10) as response:
    served = response.read()
if served != new_content:
    raise SystemExit('The served bundle differs from the requested version.')
print(f'{mode}  {hashlib.sha256(served).hexdigest()}  {url}')
