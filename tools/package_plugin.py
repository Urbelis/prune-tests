"""Build the Codex directory ZIP from the marketplace plugin and audit tools."""
import argparse
from pathlib import Path
import zipfile


def build(archive):
    root = Path(__file__).resolve().parents[1]
    plugin = root / ".agents/plugin"
    files = {name: plugin / name for name in (
        "plugin.json", "assets/prune-tests.png", "skills/prune-tests/SKILL.md",
    )}
    for name in ("SKILL.md", "package.json", "package-lock.json"):
        files["runtime/" + name] = root / name
    for path in (root / "scripts").iterdir():
        if path.suffix in {".mjs", ".py"}:
            files["runtime/scripts/" + path.name] = path
    files["PRIVACY.md"] = root / "PRIVACY.md"

    with zipfile.ZipFile(archive, "x") as bundle:
        for name, path in sorted(files.items()):
            if not path.is_file() or path.is_symlink():
                raise ValueError(f"Expected a regular file: {path}")
            entry = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = (0o100755 if path.stat().st_mode & 0o111 else 0o100644) << 16
            bundle.writestr(entry, path.read_bytes(), zipfile.ZIP_DEFLATED, compresslevel=9)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="path for a new ZIP file")
    build(parser.parse_args().archive)
