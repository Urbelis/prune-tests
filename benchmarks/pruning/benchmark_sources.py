"""Stage pinned upstream bytes from the local cache, a checkout, or GitHub."""

from hashlib import sha1
import os
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import quote
from urllib.request import urlopen


def blob_id(data: bytes) -> str:
    return sha1(f"blob {len(data)}\0".encode() + data).hexdigest()


def stage_file(destination: Path, project: str, repository: str, revision: str, path: str, blob: str) -> None:
    """Write one verified blob to its destination file, creating parents as needed."""
    cache_home = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache"))
    cache = cache_home / "prune-tests" / "public-blobs"
    cached = cache / blob
    sources = [cached]
    if source_dir := os.environ.get("PRUNE_BENCH_SOURCE_DIR"):
        sources.append(Path(source_dir) / project / path)
    for source in sources:
        if source.is_file():
            data = source.read_bytes()
            if blob_id(data) == blob:
                break
    else:
        url = f"https://raw.githubusercontent.com/{repository}/{revision}/{quote(path)}"
        with urlopen(url, timeout=30) as response:
            data = response.read()
        if blob_id(data) != blob:
            raise ValueError(f"Git blob ID differs for {repository}/{path} at {revision}")
        source = None
    if source != cached:
        cache.mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(dir=cache, delete=False) as temp:
            temp.write(data)
        Path(temp.name).replace(cached)
    destination.parent.mkdir(exist_ok=True, parents=True)
    destination.write_bytes(data)
