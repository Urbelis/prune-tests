<h1 align="center">
  <img src="assets/prune-tests.png" width="72" alt=""><br>
  Prune Tests
</h1>

<p align="center">A Codex skill for finding duplicate JavaScript and TypeScript tests and spotting backend rules tested through the browser.</p>

![A pyramid of 48 tests shrinks to 32. Sixteen duplicates disappear, then four end-to-end checks move to integration and four to unit.](assets/test-pyramid.gif)

## Install

[Download Prune Tests](https://github.com/Urbelis/prune-tests/releases/latest/download/prune-tests.zip) and unpack the `prune-tests` folder into `~/.codex/skills/`. If you set `CODEX_HOME`, use `$CODEX_HOME/skills/` instead.

The scanner needs Git and Node.js 20 or later. The Jest report tools use Python 3.

## Audit a repository

Open a new Codex chat in the repository you want to review and try this prompt.

> `$prune-tests` Which tests can we remove or move to a lower layer? For each cut, show which test still catches the bug.

<details>
<summary>Run the scanner from the command line</summary>

```sh
scanner="${CODEX_HOME:-$HOME/.codex}/skills/prune-tests/scripts/scan.mjs"
index="$(mktemp -d)/index.json"
node "$scanner" index --repo . --out "$index"
node "$scanner" query --index "$index" --view candidates
```

</details>

[Audit workflow](SKILL.md) · [Runnable examples](tests/test_pruning_examples.py)
