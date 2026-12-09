#!/usr/bin/env python3
"""Switch one presentation fault on the disposable local Mattermost fixture."""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import time
from urllib.request import urlopen

BUNDLES = {
    'login': ('5356.e44c5cf3717aee7fe0aa.js', 'c02592be5a736121245b24109166796e5a9884e6c81a008561d465734b57c0c9'),
    'password': ('5648.2d91a2ce656bd4ff58a6.js', '9c00c9b15136ff5c82528a9b047eead3e869e7d054b1254124bd5867040e6f5d'),
}
CHANGES = {
    'reveal-type': ('password', b'type:k&&!w?"text":"password"', b'type:"password"'),
    'reveal-type-email': ('password', b'type:k&&!w?"text":"password"', b'type:k&&!w?"email":"password"'),
    'reveal-label': (
        'password',
        b'id:k?"widget.passwordInput.hidePassword":"widget.passwordInput.showPassword",defaultMessage:k?"Hide password":"Show password"',
        b'id:"widget.passwordInput.showPassword",defaultMessage:"Show password"',
    ),
    'login-identity': (
        'login',
        b'title:a({id:e},{ldapUsername:ce||a({id:"login.ldapUsernameLower",defaultMessage:"AD/LDAP username"})})',
        b'title:"Input required"',
    ),
    'login-password': (
        'login', b'title:a({id:"login.noPassword",defaultMessage:"Please enter your password"})', b'title:"Input required"',
    ),
}
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('mode', choices=['restore', *CHANGES])
mode=parser.parse_args().mode
name='prune-mm-18066-app'
container=json.loads(subprocess.check_output(['docker','inspect',name]))[0]
root=Path(next(m['Source'] for m in container['Mounts'] if m['Destination']=='/mattermost'))
changes=[]
for which,(file,sha) in BUNDLES.items():
    asset=root/'client'/file
    stored=root.parent/('original-'+file)
    current=asset.read_bytes()
    original=stored.read_bytes() if stored.exists() else current
    if hashlib.sha256(original).hexdigest()!=sha:
        raise SystemExit(f'Unexpected original bundle for {file}.')
    versions={'restore':original}
    for key,(bundle,old,new) in CHANGES.items():
        if bundle==which:
            if original.count(old)!=1: raise SystemExit(f'Expected one source expression for {key}.')
            versions[key]=original.replace(old,new)
    if current not in versions.values():raise SystemExit(f'Unknown local edit in {file}.')
    if not stored.exists():stored.write_bytes(original)
    desired=versions.get(mode,original)
    changes.append((asset,desired,current!=desired))
for asset,desired,changed in changes:
    if changed:
        temporary=asset.with_suffix('.next');temporary.write_bytes(desired);temporary.replace(asset)
base='http://127.0.0.1:18066'
if any(changed for _,_,changed in changes):
    subprocess.run(['docker','restart',name],check=True,stdout=subprocess.DEVNULL)
    for attempt in range(60):
        try:
            with urlopen(base+'/api/v4/system/ping',timeout=2) as response:
                if json.load(response).get('status')=='OK':break
        except OSError:pass
        time.sleep(1)
    else: raise SystemExit('Fixture did not start.')
for asset,desired,_ in changes:
    with urlopen(base+'/static/'+asset.name,timeout=10) as response:
        if response.read()!=desired:raise SystemExit(f'Served file differs for {asset.name}.')
    print(mode,asset.name,hashlib.sha256(desired).hexdigest())
