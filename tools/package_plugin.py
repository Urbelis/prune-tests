"""Build the local plugin, or a hosted plugin for an HTTPS MCP endpoint."""
import argparse
from ipaddress import ip_address
import json
from pathlib import Path
import re
from urllib.parse import urlsplit
import zipfile


def public_endpoint(value):
    """Accept an HTTPS endpoint without embedded credentials or a local host."""
    try:
        if not value.isascii() or any(ch.isspace() or ord(ch) < 32 or ch == "\\" for ch in value):
            raise ValueError()
        url = urlsplit(value)
        host = url.hostname or ""
        if url.scheme != "https" or not host or url.username is not None or url.password is not None:
            raise ValueError()
        if url.query or url.fragment or url.port == 0:
            raise ValueError()
        try:
            address = ip_address(host)
        except ValueError:
            labels = host.split(".")
            valid_label = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
            if len(labels) < 2 or not all(re.fullmatch(valid_label, label) for label in labels):
                raise ValueError()
            if not labels[-1][0].isalpha() or labels[-1] in {"localhost", "local", "internal"}:
                raise ValueError()
        else:
            if not address.is_global:
                raise ValueError()
    except ValueError:
        raise argparse.ArgumentTypeError("Use a public HTTPS endpoint without credentials, query, or fragment.") from None
    return value


def build(archive, mcp_url=None):
    root = Path(__file__).resolve().parents[1]
    plugin = root / ".agents/plugin"
    files = {"assets/prune-tests.png": plugin / "assets/prune-tests.png", "PRIVACY.md": root / "PRIVACY.md"}
    generated = {}
    if mcp_url:
        manifest = json.loads((plugin / "plugin.json").read_bytes())
        # The directory binds a package name to its original set of MCP servers.
        manifest["name"] = "prune-tests-hosted"
        extension = manifest["extensions"]["com.openai"]
        extension.pop("requires_local_executor", None)
        listing = json.loads((root / "tools/hosted-listing.json").read_bytes())
        for section in ("interface", "review", "publication"):
            extension.setdefault(section, {}).update(listing.get(section, {}))
        config = json.loads((plugin / "mcp.json").read_bytes())
        config["mcpServers"] = {"prune-tests": {
            "type": "streamable-http",
            "url": public_endpoint(mcp_url),
            "extensions": {"com.openai": {"auth": {"type": "none"}}},
        }}
        for name, value in (("plugin.json", manifest), ("mcp.json", config)):
            generated[name] = (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode()
        files["skills/prune-tests/SKILL.md"] = plugin / "hosted/SKILL.md"
    else:
        for name in ("plugin.json", "mcp.json", "skills/prune-tests/SKILL.md",
                     "server/index.cjs", "server/THIRD-PARTY-NOTICES.txt", "server/check_cuts.py",
                     "server/check_fault.py", "server/mcp_fault.py", "server/rspec_cases.rb"):
            files[name] = plugin / name
        for name in ("SKILL.md", "package.json", "package-lock.json"):
            files["runtime/" + name] = root / name
        for path in (root / "scripts").iterdir():
            if path.suffix in {".mjs", ".py", ".rb"} and not path.name.startswith(("mcp-", "mcp_")):
                files["runtime/scripts/" + path.name] = path

    entries = {}
    for name, path in files.items():
        if not path.is_file() or path.is_symlink():
            raise ValueError(f"Expected a regular file: {path}")
        entries[name] = (path.read_bytes(), bool(path.stat().st_mode & 0o111))
    entries.update({name: (data, False) for name, data in generated.items()})
    with zipfile.ZipFile(archive, "x") as bundle:
        for name, (contents, executable) in sorted(entries.items()):
            entry = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = (0o100755 if executable else 0o100644) << 16
            bundle.writestr(entry, contents, zipfile.ZIP_DEFLATED, compresslevel=9)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="path for a new ZIP file")
    parser.add_argument("--mcp-url", type=public_endpoint, help="public HTTPS endpoint for the hosted edition")
    args = parser.parse_args()
    build(args.archive, args.mcp_url)
