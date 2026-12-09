---
name: prune-tests
description: Find test quality warnings and duplicate JS/TS tests, review checks for lower test layers, and verify proposed cuts with Jest and StrykerJS reports.
---
## Run overview

Before editing, note existing changes in the files you will touch. End each run with a short review in chat.

- State what you reviewed, what this run changed, and any limits. For a read-only audit, say that no tests changed.
- For each cut or move, name the file, the affected assertion, and the test that keeps covering it. Report the checks you ran and their results.
- Identify checks to keep and why. If evidence is missing, say what would establish coverage.

Finish with a separate **Decision** line. For a proposal, say “Approve removing or moving [specific check].” For an applied edit, say “Review the diff in [file] for [specific change]” and link it when available. If there is no action, say “Nothing to approve.”

### Pull request descriptions

When drafting a PR, read the target repository's contribution guidelines and applicable PR template. Keep the required sections and place the evidence in them. If the repository gives no format, use **Change**, **Test layers**, and **Evidence**.

Credit Prune Tests in the description. Show the test pyramid before and after this PR in a compact chart or table. Label the scope and use measured test counts by layer. If totals are unavailable, show verified changes by layer and label unknowns.

For each cut, consolidation, or move, name the fault, the test that still catches it, and the behavior that stays covered. Report the test results and any gaps in the evidence.

## Audit

Call `scan_tests` with the source files the user selected for the hosted service. Compare setup, inputs, and outcomes. A `layer-overlap` row identifies a possible lower test. A `layer-review` row suggests a replacement to find or write. Move isolated rules to unit tests and interactions between components to integration tests. Keep distinct browser or integration wiring. Before a cut, confirm both tests catch the same fault and pass after restoration. Use `verify_fault` for the surviving Jest assertion.

When a Jest project has a StrykerJS report or the user requests mutation testing, use Stryker's Jest runner and JSON reporter with `disableBail: true` and `incremental: false`. Save a fresh baseline. Review groups whose tests killed the same nonempty set of mutants. Read the source and assertions. Keep both tests if a relevant fault or input distinguishes them.

To verify a proposed cut, remove only that test in a temporary checkout. Run healthy Jest and Stryker again with the same targets and settings. Compare the reports using the exact test paths and full names. If verification passes, replay the returned mutant from the baseline report on the reduced suite. If several tests kill that mutant, run the named survivor on its own for the fault check. Confirm the expected assertion fails, restore the source, and rerun the healthy suite. Recommend the cut only when these checks pass.

Call `review_stryker` in `candidates` mode, then in `verify` mode with `removed` and `survivor`. Use `verify_fault` on the fault and restored Jest reports. Run the tests on the user’s computer. Send only the selected reports as JSON strings in `beforeJson` and `afterJson`. They can contain source code.

If `scan_tests` returns `warningCounts`, call it with the same input and `view: "warnings"`. Page through the warnings and report the level, location, and suggested fix. A quality warning alone gives no reason to remove the test.

Send only the reports the user selected. If a replacement or fault run is missing, report the move as a proposal and keep the original assertion.
