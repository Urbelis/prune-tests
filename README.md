<h1 align="center">
  <img src="assets/prune-tests.png" width="72" alt=""><br>
  Prune Tests
</h1>

<p align="center">Prune Tests helps your agent decide which checks to keep, remove, or move to a lower test layer. For a proposed cut, it can show which remaining test still catches the bug.</p>

<p align="center">The JavaScript and TypeScript scanner flags browser checks to review at integration or unit level, and integration checks to review at unit level. Two Jest report tools help verify cuts. The Codex plugin lets agents call the scanner and fault checker directly through MCP.</p>

![A pyramid of 48 tests shrinks to 32. Sixteen duplicates disappear, then four end-to-end checks move to integration and four to unit.](assets/test-pyramid.gif)

[Install with your agent](#install-with-your-agent) · [Walk through a review](#audit-a-repository)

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

The plugin exposes two local tools. `scan_tests` finds pruning candidates and test quality warnings. `verify_fault` checks whether a surviving Jest case passed in the restored run and failed at the expected assertion in the fault run.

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

Start with a read-only audit. You can inspect a proposed diff, approve individual edits, or stop after the report.

> **You:** Use prune-tests to audit this repo. Leave my working tree unchanged. Show me what you would change, which test still catches the bug, and what needs to stay.

### Example review for a fictional booking app

**Agent:** I reviewed 200 tests and tried two changes in a temporary copy. Your working tree is unchanged.

| Proposed change | What I checked |
| --- | --- |
| Remove the zero-night test in `tests/stay.test.ts`. | Another test in the same file already checks zero and negative stays. Both tests failed when I made zero nights valid. |
| Move fee rounding from `tests/checkout.spec.ts` to `tests/fees.test.ts`. | The browser test and the replacement unit test both caught a fee rounded down by a cent. The checkout journey would still check the price shown to the guest. |

> **You:** Show me the diff for the zero-night test first.

**Agent:** Here is the proposed edit to `tests/stay.test.ts`.

```diff
-test('rejects a zero-night stay', () => {
-  expect(isValidStay(0)).toBe(false)
-})
-
 test.each([0, -1])('rejects a stay of %i nights', nights => {
   expect(isValidStay(nights)).toBe(false)
 })
```

> **You:** Apply that diff. Leave fee rounding in the browser.

**Final report:** Removed one duplicate from `tests/stay.test.ts`. All 199 remaining tests passed. The checkout suite still covers fee rounding.

**Decision:** Review the applied change with `git diff -- tests/stay.test.ts` before committing.

<details>
<summary>Run the scanner from the command line</summary>

Set `skill_dir` to the installed `prune-tests` folder. Run these commands from the repository under review.

```sh
scanner="$skill_dir/scripts/scan.mjs"
index="$(mktemp -d)/index.json"
node "$scanner" index --repo . --out "$index"
node "$scanner" query --index "$index" --view candidates
node "$scanner" query --index "$index" --view warnings
```

</details>

### Test quality warnings

The scan summary counts warnings by level. Open the warnings view to see each location and suggested fix. In MCP, call `scan_tests` with the same files or checkout and `view: "warnings"`.

| Level | Warning | Suggested fix |
| --- | --- | --- |
| High | `focused-test` | Remove the Jest, Vitest, or Playwright focus marker and rerun the suite so the other tests can run. |
| High | `discarded-async-assertion` | Await or return the Jest promise assertion so the runner observes its result. |
| Medium | `fixed-browser-wait` | Wait for the visible result or event. Keep the delay when elapsed time is part of the test. |

Playwright collects focused tests even inside skipped suites. The scanner reports those focus markers because they can trigger `--forbid-only`.

The MCP tool accepts individual JavaScript and TypeScript files. For tests that use globals such as `it`, include the runner configuration file, such as `jest.config.js`. If only the `test` script in `package.json` identifies the runner, scan the local Git checkout. For a test that imports an extended Playwright runner, include its fixture module.

To keep an intentional exception, place a comment directly above the reported line. Name the warning and give the reason.

```js
// prune-tests-ignore-next-line fixed-browser-wait -- This test samples the UI after real time has elapsed.
await page.waitForTimeout(100)
```

[Audit workflow](SKILL.md) · [Runnable examples](tests/test_pruning_examples.py)
