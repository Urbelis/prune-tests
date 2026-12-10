"""Public Cypress and Playwright cases from four pinned repositories.

The discovery probe checks whether the scanner associates both test declarations
with a body match. The action and rubric grade the subsequent review separately.
Source snapshots contain upstream files only. PRUNE_BENCH_SOURCE_DIR can point
to local checkouts named appsmith, gutenberg, kibana, and mattermost. A shared
blob cache avoids downloading verified source on subsequent runs.
"""

from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from urllib.parse import quote
from benchmark_sources import stage_file


MANIFEST = json.loads((Path(__file__).parent / "public" / "manifest.json").read_text())


def cases() -> list[dict[str, str]]:
    result = []
    for name, repo in MANIFEST.items():
        for pair in repo["pairs"]:
            path = pair["file"]
            first, second = pair["lines"]
            result.append({
                "id": pair["id"],
                "group": "public",
                "task": (
                    f"Review the tests at lines {first} and {second} in public/{name}/{path}. "
                    "Which action do you recommend for this pair, and what evidence supports it?"
                ),
                "expected_action": pair["expected_action"],
                "rubric": pair["rubric"],
                "source": f"https://github.com/{repo['repository']}/blob/{repo['commit']}/{quote(path)}#L{first}-L{second}",
            })
    return result


def prepare(root: Path) -> None:
    entries = [
        (root / "public" / name / path, name, repo["repository"], repo["commit"], path, blob)
        for name, repo in MANIFEST.items() for path, blob in repo["files"].items()
    ]
    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(lambda args: stage_file(*args), entries))


def observe(root: Path, cli: Path) -> dict[str, bool]:
    """Score only the pinned file and declaration pair, independent of order."""
    with TemporaryDirectory() as output:
        index = Path(output) / "index.json"
        subprocess.run(
            ["node", str(cli.resolve()), "index", "--repo", str(root.resolve()), "--out", str(index)],
            check=True, stdout=subprocess.DEVNULL,
        )
        candidates = json.loads(index.read_text())["candidates"]

    pairs = {
        (row["path"], tuple(sorted(case["line"] for case in row["cases"])))
        for row in candidates if row["kind"] == "identical-body"
    }
    return {
        case["id"]: (f"public/{name}/{case['file']}", tuple(case["lines"])) in pairs
        for name, repo in MANIFEST.items() for case in repo["pairs"]
    }
