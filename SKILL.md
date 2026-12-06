---
name: prune-tests
description: Find duplicated JavaScript and TypeScript tests, review backend rules exercised through a web UI, and verify proposed cuts with Jest reports.
---

Run `node <skill-dir>/scripts/scan.mjs index --repo <checkout> --out <temporary-index.json>`. Use `query --index <temporary-index.json> --view candidates` to page through the results. For a repository audit, review shared test declarations, identical bodies, and body prefixes across all pages. Compare setup, inputs, assertions, and the behavior of the survivor before recommending a cut. Use the inventory view to review browser tests for misplaced service checks.

For each proposed move, follow the actual input through client validation and the outgoing request to the code that decides the result. Name the outcomes for each actor or state and the browser assertion that must survive. If equivalent service coverage is missing, keep the current test until the replacement passes.

Review `observed-navigation` candidates before cutting assertions on a stubbed response. Remove only comparisons with the status or data the stub supplies. Keep assertions on rendered output. Preserve the request for the same action, method, and URL. Arm the wait, perform the action, and await the match. A refetch after reload needs its own observation.

For Jest evidence, use `scripts/check_cuts.py --help` and `scripts/check_fault.py --help`.
