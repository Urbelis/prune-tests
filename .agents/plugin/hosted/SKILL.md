---
name: prune-tests
description: Review selected JavaScript or TypeScript tests for duplicate coverage and check a surviving Jest assertion against two reports.
---
## Run overview

Before editing, note existing changes in the files you will touch. End each run with a short review in chat.

- State what you reviewed, what this run changed, and any limits. For a read-only audit, say that no tests changed.
- For each cut or move, name the file, the affected assertion, and the test that keeps covering it. Report the checks you ran and their results.
- Identify checks to keep and why. If evidence is missing, say what would establish coverage.

Finish with a separate **Decision** line. For a proposal, say “Approve removing or moving [specific check].” For an applied edit, say “Review the diff in [file] for [specific change]” and link it when available. If there is no action, say “Nothing to approve.”

## Audit

Call `scan_tests` with the source files the user selected for the hosted service. Compare setup, inputs, and assertions before recommending a cut. If a browser test covers a service rule, identify the service coverage and the browser behavior that must survive.

Call `verify_fault` with the restored and fault reports, the surviving case, and its expected failure location. Report a match as evidence for that assertion. If the evidence fails, keep the test until the intended failure is demonstrated.
