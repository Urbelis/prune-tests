"""Fetch the Mattermost source needed for these component tests."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
from pathlib import Path
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parent
REVISION = '317025c411ec8c34381fdd4f137a17c63895a4f2'
manifest = json.loads((ROOT / 'source-manifest.json').read_text())


def fetch(item):
    name, expected = item
    path = ROOT / 'source' / name
    if path.exists() and sha256(path.read_bytes()).hexdigest() == expected:
        return
    with urlopen(f'https://raw.githubusercontent.com/mattermost/mattermost/{REVISION}/{name}') as response:
        original = response.read()
    if sha256(original).hexdigest() != expected:
        raise RuntimeError(f'Source hash differs at {name}')
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(original)


with ThreadPoolExecutor(max_workers=8) as pool:
    list(pool.map(fetch, manifest.items()))
