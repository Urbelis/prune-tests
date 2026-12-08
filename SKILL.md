---
name: prune-tests
description: Find test quality warnings and duplicate JS/TS tests, review checks for lower test layers, and verify proposed cuts with Jest reports.
---

From the checkout, run `node "<skill-dir>/scripts/scan.mjs" index --repo .`. The scanner creates a fresh temporary index. Use its returned `indexPath` in `query --index "<indexPath>" --view candidates` to page through the results. For a repository audit, review shared test declarations, identical bodies, and body prefixes across all pages. Compare setup, inputs, assertions, and the behavior of the survivor before recommending a cut. Use the inventory view to inspect browser and integration suites for moves the scanner missed.

If the scan returns `warningCounts`, query `--view warnings`. Page through the warnings and report the level, location, and suggested fix. A quality warning alone gives no reason to remove the test.

Review the assertion that can move. A unit test can cover a rule in isolation. Use an integration test when the result depends on components working together, such as a request handler and serializer. Keep higher-level checks for wiring, rendered outcomes, navigation, and persistence that the replacement cannot exercise.

A `layer-overlap` row points to an existing lower test. A `layer-review` row suggests where to look for or write one. Trace the input, actor, state, and outcome through the implementation, including client validation and service decisions. Before removing an assertion, run both tests against the same relevant fault. Confirm both catch it and pass after restoration. If the replacement is missing or unverified, keep the original and report the proposed test.

For each `observed-navigation` finding, use its `editBoundary`. Keep the caller, rendered assertions, and the original sequence. Arm the wait, perform the action, and await the same method and URL. A reload must still observe its own request. For a shared helper, check every caller. Remove only the listed comparisons you can trace to the active mock at each call. Keep uncertain comparisons. Check the proposed patch in an isolated checkout with `node <skill-dir>/scripts/scan.mjs check-edit --index <before-index> --repo <edited-checkout> --path <candidate-path> --line <call-line>`. A rejected edit needs revision.

For a terminal report, run `pyramid snapshot --repo . --manifest FILE` with the scanner before and after the prune. Save each JSON result outside the reviewed checkout. Use one manifest with a `scope` label and a `files` object that maps each affected path to its verified layer. Run `pyramid --before BEFORE.json --after AFTER.json` with the same scanner. For mixed-layer files, use verified counts from the tests or runner reports.

For Jest evidence, use `scripts/check_cuts.py --help` and `scripts/check_fault.py --help`.

## Run overview

Before an approved prune, record the affected test files, their verified layers, and the count per layer. Include planned additions and deletions. Use the same scope and counting unit before and after the edit. Existing runner reports or scanner records can supply either measurement. End each run with a short review in chat.

- State what you reviewed, what this run changed, and any limits. For a read-only audit, say that no tests changed.
- For each cut or move, name the file, the affected assertion, and the test that keeps covering it. Report the checks you ran and their results.
- Identify checks to keep and why. If evidence is missing, say what would establish coverage.

After an applied prune, include the before-and-after ASCII test pyramid in the terminal summary or a fenced text block in chat. Use the pyramid command or call `render_pyramid` with the before and after counts. Include the counting unit in the scope label. Place the chart before the decision. Include it when an assertion moved but the test counts stayed the same. Mark unmeasured counts with `?` (pass `null` to the tool). Use zero only for a measured zero. For a read-only audit or proposed cut, describe the proposal and reserve the chart for the completed change.

Finish with a separate **Decision** line. For a proposal, say “Approve removing or moving [specific check].” For an applied edit, say “Review the diff in [file] for [specific change]” and link it when available. If there is no action, say “Nothing to approve.”

### Pull request descriptions

When drafting a PR, read the target repository's contribution guidelines and applicable PR template. Keep the required sections and place the evidence in them. If the repository gives no format, use **Change**, **Test layers**, and **Evidence**.

Credit Prune Tests in the description. Show the test pyramid before and after this PR in a compact chart or table. Label the scope and use measured test counts by layer. If totals are unavailable, show verified changes by layer and label unknowns.

For each cut, consolidation, or move, name the fault, the test that still catches it, and the behavior that stays covered. Report the test results and any gaps in the evidence.
