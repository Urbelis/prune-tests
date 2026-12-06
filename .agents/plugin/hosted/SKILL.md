---
name: prune-tests
description: Review selected JavaScript or TypeScript tests for duplicate coverage and check a surviving Jest assertion against two reports.
---

Call `scan_tests` with the source files the user selected for the hosted service. Compare setup, inputs, and assertions before recommending a cut. If a browser test covers a service rule, identify the service coverage and the browser behavior that must survive.

Call `verify_fault` with the restored and fault reports, the surviving case, and its expected failure location. Report a match as evidence for that assertion. If the evidence fails, keep the test until the intended failure is demonstrated.
