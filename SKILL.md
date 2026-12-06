---
name: prune-tests
description: Find duplicate JS/TS tests, review end-to-end and integration checks for lower test layers, and verify proposed cuts with Jest reports.
---

From the checkout, run `node "<skill-dir>/scripts/scan.mjs" index --repo .`. The scanner creates a fresh temporary index. Use its returned `indexPath` in `query --index "<indexPath>" --view candidates` to page through the results. For a repository audit, review shared test declarations, identical bodies, and body prefixes across all pages. Compare setup, inputs, assertions, and the behavior of the survivor before recommending a cut. Use the inventory view to inspect browser and integration suites for moves the scanner missed.

Review the assertion that can move. A unit test can cover a rule in isolation. Use an integration test when the result depends on components working together, such as a request handler and serializer. Keep higher-level checks for wiring, rendered outcomes, navigation, and persistence that the replacement cannot exercise.

A `layer-overlap` row points to an existing lower test. A `layer-review` row suggests where to look for or write one. Trace the input, actor, state, and outcome through the implementation, including client validation and service decisions. Before removing an assertion, run both tests against the same relevant fault. Confirm both catch it and pass after restoration. If the replacement is missing or unverified, keep the original and report the proposed test.

For each `observed-navigation` finding, use its `editBoundary`. Keep the caller, rendered assertions, and the original sequence. Arm the wait, perform the action, and await the same method and URL. A reload must still observe its own request. For a shared helper, check every caller. Remove only the listed comparisons you can trace to the active mock at each call. Keep uncertain comparisons. Check the proposed patch in an isolated checkout with `node <skill-dir>/scripts/scan.mjs check-edit --index <before-index> --repo <edited-checkout> --path <candidate-path> --line <call-line>`. A rejected edit needs revision.

For Jest evidence, use `scripts/check_cuts.py --help` and `scripts/check_fault.py --help`.
