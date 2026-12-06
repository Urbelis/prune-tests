<h1 align="center">
  <img src="assets/prune-tests.png" width="72" alt=""><br>
  Prune Tests
</h1>

<p align="center">A Codex skill for finding duplicate JavaScript and TypeScript tests and spotting backend rules tested through the browser.</p>

![A pyramid of 48 tests shrinks to 32. Sixteen duplicates disappear, then four end-to-end checks move to integration and four to unit.](assets/test-pyramid.gif)

## Install with your agent

Paste this into Codex, Claude Code, or another agent that supports skills.

```text
Install the prune-tests skill from https://github.com/Urbelis/prune-tests for this agent. Follow INSTALL.md and verify the scanner runs.
```

[Installation steps for agents](INSTALL.md)

## Audit a repository

In the repository you want to review, try this prompt.

> Use prune-tests to find checks we can remove or move to a lower layer. For each cut, show which test still catches the bug.

<details>
<summary>Run the scanner from the command line</summary>

Set `skill_dir` to the installed `prune-tests` folder. Run these commands from the repository under review.

```sh
scanner="$skill_dir/scripts/scan.mjs"
index="$(mktemp -d)/index.json"
node "$scanner" index --repo . --out "$index"
node "$scanner" query --index "$index" --view candidates
```

</details>

[Audit workflow](SKILL.md) · [Runnable examples](tests/test_pruning_examples.py)
