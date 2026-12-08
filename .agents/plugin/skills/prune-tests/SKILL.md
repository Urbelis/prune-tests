---
name: prune-tests
description: Find test quality warnings and duplicate JS/TS tests, review checks for lower test layers, and verify proposed cuts with Jest reports.
---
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

## Audit

Use `scan_tests` on the selected checkout or files. Compare setup, inputs, and outcomes. A `layer-overlap` row identifies a possible lower test. A `layer-review` row suggests a replacement to find or write. Move isolated rules to unit tests and interactions between components to integration tests. Keep distinct browser or integration wiring. Before a cut, confirm both tests catch the same fault and pass after restoration. Use `verify_fault` for the surviving Jest assertion.

If `scan_tests` returns `warningCounts`, call it with the same input and `view: "warnings"`. Page through the warnings and report the level, location, and suggested fix. A quality warning alone gives no reason to remove the test.

For a full repository audit, run the bundled scanner. Set `plugin_dir` to the absolute plugin root that contains `plugin.json`. From the user's checkout, run:

```sh
node "$plugin_dir/server/index.cjs" scan index --repo .
node "$plugin_dir/server/index.cjs" scan query --index "<returned indexPath>" --view inventory
```

Page through the inventory and inspect browser and integration suites even when no pair appears. For an `observed-navigation` edit, keep the observer, action, completion, and rendered behavior. Remove only comparisons traced to the active mock. Use the bundled `scan check-edit` command to check the patch. Run `python3 "$plugin_dir/server/check_cuts.py" --help` for Jest cut plans.

Use the bundled `scan pyramid snapshot --repo . --manifest FILE` command for before-and-after declaration counts. The manifest contains a `scope` label and a `files` object mapping affected paths to verified layers. Pass the saved snapshots to `scan pyramid --before BEFORE.json --after AFTER.json`.
