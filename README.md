<h1 align="center">
  <img src="assets/prune-tests.png" width="72" alt=""><br>
  Prune Tests
</h1>

<p align="center">Prune Tests helps your agent decide which checks to keep, remove, or move to a lower test layer. For a proposed cut, it can show which remaining test still catches the bug.</p>

<p align="center">The skill includes a scanner for JavaScript and TypeScript tests and two scripts that check proposed cuts against Jest reports.</p>

![A pyramid of 48 tests shrinks to 32. Sixteen duplicates disappear, then four end-to-end checks move to integration and four to unit.](assets/test-pyramid.gif)

## Install with your agent

Paste this into Codex, Claude Code, or another agent that supports skills.

```text
Install this skill for me.
github.com/Urbelis/prune-tests
Follow INSTALL.md and test it.
```

[Installation steps for agents](INSTALL.md)

<details>
<summary>Install as a Codex plugin</summary>

```sh
codex plugin marketplace add Urbelis/prune-tests
codex plugin add prune-tests@urbelis
```

</details>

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
