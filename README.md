<h1 align="center">
  <img src="assets/prune-tests.png" width="72" alt=""><br>
  Prune Tests
</h1>

<p align="center">Prune Tests helps your agent decide which checks to keep, remove, or move to a lower test layer. For a proposed cut, it can show which remaining test still catches the bug.</p>

<p align="center">The JavaScript and TypeScript scanner flags browser checks to review at integration or unit level, and integration checks to review at unit level. Two Jest report tools help verify cuts. The Codex plugin lets agents call the scanner and fault checker directly through MCP.</p>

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

The plugin exposes two local tools. `scan_tests` finds candidates for review. `verify_fault` checks whether a surviving Jest case passed in the restored run and failed at the expected assertion in the fault run.

Other MCP clients can start the same tools with `node /absolute/path/to/prune-tests/.agents/plugin/server/index.cjs` from a clone of this repository.

</details>

<details>
<summary>Connect to the hosted MCP tools</summary>

The hosted scanner receives the files you select. The hosted fault checker receives the two Jest reports and the assertion details. Connect an MCP client to `https://prune-tests-mcp.vercel.app/mcp` over Streamable HTTP. In Codex, run this command.

```sh
codex mcp add prune-tests-hosted --url https://prune-tests-mcp.vercel.app/mcp
```

[Privacy policy](https://prune-tests-mcp.vercel.app/privacy) · [Terms of service](https://prune-tests-mcp.vercel.app/terms)

</details>

## Audit a repository

In the repository you want to review, try this prompt.

> Use prune-tests to find checks we can remove or move to a lower layer. For each cut, show which test still catches the bug.

Your agent reports what changed, which test still covers each cut, and which checks ran. Look for the **Decision** line at the end. It names the proposal to approve, links the edit to review when available, or says “Nothing to approve.”

### Example final report for a fictional booking app

The review branch removes eight duplicate tests and moves eight checks to a lower layer. All 192 remaining tests passed.

| Test layer | Before | Review branch |
| --- | ---: | ---: |
| Browser (end-to-end) | 30 | 20 |
| Integration | 50 | 48 |
| Unit | 120 | 124 |
| **Total** | **200** | **192** |

- Removed four browser tests and four integration tests that repeated booking or cancellation checks. Both journeys still run in the browser.
- Moved four availability checks from browser to integration tests. When a sold-out room appeared available, the old browser test and its replacement both failed.
- Moved two fee-rounding checks from browser to unit tests and two date-boundary checks from integration to unit tests. The replacements caught the same faults as the originals, including a fee rounded down by a cent and a checkout date before arrival. The browser still checks the price on the booking confirmation.

**Decision:** Approve the eight deletions and the eight moves with their replacements. Keep the double-click browser test. It was the only test that caught a second booking request.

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
