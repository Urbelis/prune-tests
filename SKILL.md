---
name: prune-tests
description: Find duplicated JavaScript and TypeScript tests, review backend rules exercised through a web UI, and verify proposed cuts with Jest reports.
---

From the checkout, run `node "<skill-dir>/scripts/scan.mjs" index --repo .`. The scanner creates a fresh temporary index. Use its returned `indexPath` in `query --index "<indexPath>" --view candidates` to page through the results. For a repository audit, review shared test declarations, identical bodies, and body prefixes across all pages. Compare setup, inputs, assertions, and the behavior of the survivor before recommending a cut. Use the inventory view to review browser tests for misplaced service checks.

For each proposed move, follow the actual input through client validation and the outgoing request to the code that decides the result. Name the outcomes for each actor or state and the browser assertion that must survive. If equivalent service coverage is missing, keep the current test until the replacement passes.

For each `observed-navigation` finding, use its `editBoundary`. Keep the caller, rendered assertions, and the original sequence. Arm the wait, perform the action, and await the same method and URL. A reload must still observe its own request. For a shared helper, check every caller. Remove only the listed comparisons you can trace to the active mock at each call. Keep uncertain comparisons. Check the proposed patch in an isolated checkout with `node <skill-dir>/scripts/scan.mjs check-edit --index <before-index> --repo <edited-checkout> --path <candidate-path> --line <call-line>`. A rejected edit needs revision.

For Jest evidence, use `scripts/check_cuts.py --help` and `scripts/check_fault.py --help`.

## Run overview

Before editing, note existing changes in the files you will touch. End each run with a short review in chat.

- State what you reviewed, what this run changed, and any limits. For a read-only audit, say that no tests changed.
- For each cut or move, name the file, the affected assertion, and the test that keeps covering it. Report the checks you ran and their results.
- Identify checks to keep and why. If evidence is missing, say what would establish coverage.

Finish with a separate **Decision** line. For a proposal, say “Approve removing or moving [specific check].” For an applied edit, say “Review the diff in [file] for [specific change]” and link it when available. If there is no action, say “Nothing to approve.”
