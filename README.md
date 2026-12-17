<h1 align="center">
  <img src="assets/prune-tests.png" width="72" alt=""><br>
  Prune Tests
</h1>

Remove unnecessary tests and shorten your CI runs. Prune Tests helps you prove that the tests you keep still catch the same bugs.

[Website](https://prunetests.com/) · [Release notes](https://prunetests.com/releases/)

![A pyramid of 48 tests shrinks to 32. Sixteen duplicates disappear, then four end-to-end checks move to integration and four to unit.](assets/test-pyramid.gif)

> Can I remove the zero-night test? Which other test would fail if a guest could book zero nights?

Prune Tests helps your agent review JavaScript and TypeScript tests. In this fictional booking app, the agent proposes one deletion.

```diff
-test('rejects a zero-night stay', () => {
-  expect(isValidStay(0)).toBe(false)
-})
-
 test.each([0, -1])('rejects a stay of %i nights', nights => {
   expect(isValidStay(nights)).toBe(false)
 })
```

The second test covers both `0` and `-1`. In a temporary copy, the agent changes the booking rule to allow zero nights. The standalone test and the `0` row both fail. After the deletion, the `0` row still catches the bug.

[See the duplicate tests in Appsmith](#appsmith-showcase) · [See which Mattermost checks moved to component tests](#mattermost-showcase)

## What does a warning look like?

Prune Tests also flags problems in the tests you keep. This Jest assertion from SWR checks the result of a cache update.

```js
expect(globalMutate(key, Promise.resolve('data'))).resolves.toBe('data')
```

> High · `discarded-async-assertion` · `test/use-swr-local-mutation.test.tsx:320:5`
>
> This code discards the assertion promise. Await or return it so Jest waits for the result.

Here, add `await` before `expect` so Jest waits for the result and the test continues to its next assertion. [See the original SWR test.](https://github.com/vercel/swr/blob/8148ef012fd5b317d1e8ec2da4b2ca0673f63c0f/test/use-swr-local-mutation.test.tsx#L317-L326)

## Install with your agent

Paste this into Codex, Claude Code, or another agent that supports skills.

```text
Install Prune Tests and scan this repo for duplicate tests.
Record the current Git root. Follow INSTALL.md at https://github.com/Urbelis/prune-tests to install the skill.
Use the installed scanner to index the original Git root and query the candidates as described in SKILL.md.
Review the strongest matches. Show both test names and file:line locations, what they both check, and which test could stay.
If none look redundant, say so. Leave the tests unchanged.
```

[Full installation instructions](INSTALL.md)

<details>
<summary>Install as a Codex plugin</summary>

```sh
codex plugin marketplace add Urbelis/prune-tests
codex plugin add prune-tests@urbelis
```

The plugin runs four tools on your computer.

- `scan_tests` finds tests to review and reports warnings.
- `review_stryker` finds Jest tests that killed the same mutants and compares mutation reports after a cut.
- `verify_fault` checks that the surviving test passed on healthy code and failed at the expected assertion when the bug was present.
- `render_pyramid` draws a before-and-after chart from measured counts.

Other MCP clients can start the same tools from a clone of this repository with `node /absolute/path/to/prune-tests/.agents/plugin/server/index.cjs`.

</details>

<details>
<summary>Connect to the hosted MCP tools</summary>

The hosted scanner receives the files you select. To check a proposed test removal, send the hosted fault checker two Jest reports and the assertion details. Connect an MCP client to `https://prune-tests-mcp.vercel.app/mcp` over Streamable HTTP. Use this command in Codex.

```sh
codex mcp add prune-tests-hosted --url https://prune-tests-mcp.vercel.app/mcp
```

[Privacy policy](https://prune-tests-mcp.vercel.app/privacy) · [Terms of service](https://prune-tests-mcp.vercel.app/terms)

</details>

## Appsmith showcase

Prune Tests flagged two Cypress tests for the same delayed alert in Appsmith. In a local copy, we made the alert blank. Both tests still passed because Cypress found the expected word, `resolved`, in the code editor.

We changed the assertion to look inside the alert and removed one test. The remaining test caught the blank alert and a stuck Run button in separate runs. It passed when we restored Appsmith.

| Spec with both tests | Spec with one test | Time saved |
| ---: | ---: | ---: |
| 38.121 s | 25.434 s | 12.687 s (33.3%) |

These are times for the selected tests on healthy Appsmith. Both versions used the same alert assertion, with one local run per version. [See the tested patch, timings, and Cypress reports.](showcases/appsmith/README.md)

## Mattermost showcase

A coding agent used e2e to generate seven Mattermost browser tests with ten assertions. In the original experiment, Prune Tests 0.4.1 and the scanner from PR #17 indexed all seven tests and reported zero pruning candidates or warnings, even with the relevant Mattermost source. [Scanner results](showcases/mattermost/pr-17/evidence/scans.json)

The agent followed the review instructions from PR #17 and traced the assertions to the code that controls the UI. It moved six checks into five component tests. They cover both missing-field messages at login, the revealed password’s field type and button label, the editable recovery email field, and the warning after an empty reset request. Two browser tests still cover signing in to Town Square and navigating to password recovery and back.

The original browser tests and the replacement component tests caught the same six faults. Across four paired local runs, median time for the full suite fell from 7.27 to 4.30 seconds. [Read the Mattermost case study](showcases/mattermost/pr-17/README.md) · [Watch the 39-second walkthrough](showcases/mattermost/pr-17/walkthrough.webm)

Prune Tests 0.5.0 flags all six assertions for component review when the scan includes the relevant Mattermost source files. [See the later scanner results](benchmarks/pruning/results/original-fixtures/README.md)

## Audit a repository

Open your repository and ask for a read-only review.

> Review my tests and leave my working tree unchanged. Show me one test I can remove, which other test catches the same bug, and any warnings I should review.

You can also ask which checks belong in integration or unit tests. In the booking app, the agent tries moving fee rounding from a browser test to a unit test. Rounding a fee down by one cent makes both tests fail. The browser test can still check the price shown to the guest.

After reviewing both proposals, you can approve just one.

> Apply the zero-night diff. Leave the fee-rounding check in the browser test.

Ask the agent to rerun the affected tests, then inspect the edit with `git diff -- tests/stay.test.ts`.

Which frontend checks need a full E2E test? A button that opens a panel and a form that rejects an input can both be tested at the component level when local state determines what the user sees. A username availability message that depends on a service reply still needs coverage of that service interaction.

For supported Playwright and React cases, the scanner matches the tested control to its JSX event handler, follows the state update, and locates the element the test checks. It can follow supported synchronous helpers in relative imports. The finding links those steps to source lines. Changing the language of the UI does not change the rule. Include the browser test, component source, and relevant helpers when scanning selected files. If the scanner cannot connect the assertion to component code, the agent can investigate the test from the inventory.

For tests that import `test` and `expect` from `e2e`, the scanner can follow a screen tap through a React form or widget to the visible result. It can also identify an editable field after a browser test checks the page heading. Use the repository checkout when a component depends on TypeScript path aliases or an imported translation catalog. On a partial snapshot, a suggestion can identify the local decision and list what still needs verification, such as a field name, a button handler, or a message renderer. Check those details in the complete component. Keep the browser journey until the replacement catches the same fault.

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

### Find duplicate candidates with StrykerJS

In a Jest project that uses StrykerJS, ask your agent to “find tests that kill the same mutants and verify one proposed cut.” Prune Tests reads the native StrykerJS JSON report. Set `testRunner` to `"jest"`, include `"json"` in `reporters`, set `disableBail` to `true`, and set `incremental` to `false`. Run your project’s Stryker command and save its report as `before.json`. [StrykerJS configuration](https://stryker-mutator.io/docs/stryker-js/configuration/#disablebail-boolean)

From the repository under review, point `scanner` at the installed skill.

```sh
scanner="/path/to/prune-tests/scripts/scan.mjs"
node "$scanner" stryker candidates --before before.json
```

Each group contains tests with the same nonempty set of kills in `killedBy`. Use `--offset` and `--limit` to page through group members. Read their inputs and assertions before choosing a cut. Two tests can detect the same generated faults and still protect different behavior.

Remove one test in a temporary checkout, rerun healthy Jest and the same mutation command, and save the new report as `after.json`. Use the paths and full test names from the group.

```sh
node "$scanner" stryker verify --before before.json --after after.json \
  --remove-file tests/stay.test.ts --remove-name 'booking rejects a zero-night stay' \
  --keep-file tests/stay.test.ts --keep-name 'booking rejects a stay of 0 nights'
```

The check requires that only the named test disappeared, all mutation targets and mutant outcomes stayed the same, and every remaining test killed the same mutants as before. A failed comparison exits with status 1. A successful comparison returns a mutant ID and source location. Apply its replacement from the baseline report and confirm the surviving Jest assertion fails. If several tests catch that mutant, run the survivor alone for this check. Restore the code and confirm the suite passes. Use `verify_fault` or `scripts/check_fault.py` to check the fault and restored Jest reports.

In MCP, call `review_stryker` with `mode: "candidates"` or `mode: "verify"`. For verification, identify `removed` and `survivor` by `{path, name}`. The local tool accepts `beforePath` and `afterPath`. The hosted tool accepts report contents as JSON strings in `beforeJson` and `afterJson`. These reports can include the source under test. The local and hosted MCP servers accept up to 2 MiB per report. Use the local CLI for larger reports.

### See how the test pyramid changed

After a prune, the agent shows the whole repository’s Before and After pyramids side by side. In this four-package example, two E2E declarations were removed and one component test was added. The other packages stayed in the count.

```text
Test pyramid - Repository-wide recognized JS/TS test declarations

Before      After
/####\       /##\     E2E
 /##\        /##\     Integration
/###\       /####\    Component
/####\      /####\    Unit

Layer        | Before | After | Change
E2E          |      4 |     2 |     -2
Integration  |      2 |     2 |      0
Component    |      3 |     4 |     +1
Unit         |      4 |     4 |      0
Unclassified |      1 |     1 |      0
Total        |     14 |    13 |     -1
Each # represents one test.
Test files with recognized declarations: 8 before, 8 after.
```

<details>
<summary>Print the repository pyramids in a terminal</summary>

Set `scanner` to the path to `scripts/scan.mjs` in your Prune Tests installation. Start anywhere inside a Git checkout. Save one snapshot before the prune and another after it.

```sh
report="$(mktemp -d)"
node "$scanner" pyramid snapshot --repo . > "$report/before.json"
# Apply the approved prune.
node "$scanner" pyramid snapshot --repo . > "$report/after.json"
node "$scanner" pyramid --before "$report/before.json" --after "$report/after.json"
```

Each snapshot counts recognized JS/TS test declarations from the Git root. It includes untouched packages and new, nonignored tests. It skips dependencies and generated output. Skipped tests count once, and each parameterized declaration counts once. An explicit layer in a test path, such as `tests/unit/` or `.component.test.tsx`, assigns its layer. Ambiguous cases appear under `Unclassified` and count toward the total.

For other languages or custom test discovery, use complete runner inventories with the same counting unit before and after. Pass the counts to `pyramid --counts counts.json` or the agent tool `render_pyramid`. Include the scope and unit, and use `null` for an unmeasured count. For a selected-file comparison, pass the same `--manifest FILE` to both snapshots. The manifest contains a `scope` label and a `files` object that maps each JS/TS path to its layer.

</details>

### Browser assertions that can move

A `layer-review` finding can point to an assertion inside a Playwright scenario. The scanner can follow tracked fixture helpers to mocked responses. It can trace a click to local render state, or tie a request-count check to a controlled network failure. It can also match repeated visibility checks for each case in a table to a shared React component used on two surfaces. Other findings cover rendered links, repeated hover checks, validation paths, and SDK event counts. Read the cited source and preserve the browser behavior that the focused test cannot exercise.

### Test quality warnings

The scan summary counts warnings by level. Ask your agent to show the warnings to see each location and suggested fix. With an MCP client, call `scan_tests` with the same files or checkout and `view: "warnings"`.

| Level | Warning | Suggested fix |
| --- | --- | --- |
| High | `focused-test` | Remove the Jest, Vitest, or Playwright focus marker and rerun the suite so the other tests can run. |
| High | `discarded-async-assertion` | Await or return the Jest promise assertion so the runner observes its result. |
| Medium | `fixed-browser-wait` | Wait for the visible result or event. Keep the delay when elapsed time is part of the test. |

Playwright collects focused tests even inside skipped suites. The scanner reports those focus markers because they can trigger `--forbid-only`.

When supplying individual JavaScript or TypeScript files, include the runner configuration for tests that use globals such as `it`. If only the `test` script in `package.json` identifies the runner, scan the local Git checkout. If a test imports an extended Playwright runner, include its fixture module.

To keep an intentional exception, place a comment directly above the reported line. Name the warning and give the reason.

```js
// prune-tests-ignore-next-line fixed-browser-wait -- This test samples the UI after real time has elapsed.
await page.waitForTimeout(100)
```

[Audit workflow](SKILL.md) · [Runnable examples](tests/test_pruning_examples.py)

## RSpec

A local scan also reads RSpec files (`*_spec.rb` and Ruby files under `spec/`). It parses them with Ruby's Prism, so `ruby` 4.0 or later must be on `PATH`. The parser does not load the project. Without Ruby, the files appear in inventory with a diagnostic.

These rows use the runner `rspec` and the kinds `identical-body` and `body-prefix`. Examples that share only their assertions are not reported, since RSpec examples usually differ in setup alone. Examples are compared within one example group and with the same metadata. Two `it_behaves_like` inclusions in a group form a pair when their arguments and blocks match. Hosted tools, warnings, layer findings, the pyramid, and mutation checks cover JS/TS only.

## Evaluate a change

Compare a change with its base on 34 labeled pruning decisions. Each PR runs the scanner and verifier on the same pinned inputs. The benchmark also supports blind agent reviews, twelve release questions, and a separate scan of six public test suites. [Run the benchmark](benchmarks/pruning/README.md)
