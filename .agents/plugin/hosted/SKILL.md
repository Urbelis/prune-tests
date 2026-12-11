---
name: prune-tests
description: Find test quality warnings and duplicate JS/TS tests, review checks for lower test layers, and verify proposed cuts with Jest and StrykerJS reports.
---
## Review duplicate tests

Compare each test's stated behavior with its inputs, setup, assertions, and runner settings. When both tests cover their stated behavior under equivalent conditions, propose a trial consolidation. Treat other possible scenarios as separate ideas.

If a title or requirement explicitly names a distinct behavior, preserve it and repair its fixture when needed. When only one title specifies a condition and both fixtures apply it, ask whether the other case requires a different input. Keep both until the intended scope is clear.

Establish the starting state of each test. Read the suite hooks and intervening tests in execution order. If a change to shared data explains different behavior, preserve both cases. If it conflicts with the later expectation, clarify the later starting state before proposing a cut. Look for an explicit reset or observe the state just before the later assertion with both tests present.

Read the definitions of helpers called by the proposed survivor, including helpers named for actions. Search the supplied source for a method definition when an import is indirect. Identify each distinct outcome the helpers and the test assert. For text checks, follow the selector and make sure only the intended output can satisfy the assertion. If another element can supply the same text, narrow the assertion to the intended element.

When proposing consolidation, name the surviving assertion and a separate fault for each outcome. Include completion conditions checked inside action helpers. The proposal passes verification when the survivor fails for each fault at the expected assertion and passes after restoration.

## Run overview

Before an approved prune, capture test counts for the whole repository, including untouched packages and suites. Repeat the inventory after the edit. Use the same repository, counting unit, and discovery rules on both sides. For JS/TS, the default pyramid snapshot starts at the Git root. For other languages or custom test discovery, use complete runner inventories in a common unit. If the edit already happened, recover the baseline from the original worktree state or a matching saved inventory. End each run with a short review in chat.

- State what you reviewed, what this run changed, and any limits. For a read-only audit, say that no tests changed.
- For each cut or move, name the file, the affected assertion, and the test that keeps covering it. Report the checks you ran and their results.
- Identify checks to keep and why. If evidence is missing, say what would establish coverage.

After an applied prune, show the whole repository’s Before and After pyramids side by side, even when counts stayed the same. Print them in the terminal or in a fenced text block in chat before the decision. Use the pyramid command or pass repository totals to `render_pyramid`. Name the scope and counting unit. Include measured cases with an unresolved layer in `unclassified`. Use `null` for an unmeasured count. If only a subset is available, label its limits and say which repository totals are unknown. For a read-only proposal, reserve the chart for the completed change.

Finish with a separate **Decision** line. For a proposal, say “Approve removing or moving [specific check].” For an applied edit, say “Review the diff in [file] for [specific change]” and link it when available. If there is no action, say “Nothing to approve.”

### Pull request descriptions

When drafting a PR, read the target repository's contribution guidelines and applicable PR template. Keep the required sections and place the evidence in them. If the repository gives no format, use **Change**, **Test layers**, and **Evidence**.

Credit Prune Tests in the description. Show the repository’s Before and After pyramids side by side. Label the scope and use measured test counts by layer. If totals are unavailable, show verified changes by layer and label unknowns.

For each cut, consolidation, or move, name the fault, the test that still catches it, and the behavior that stays covered. Report the test results and any gaps in the evidence.

## Audit

Call `scan_tests` with the source files the user selected for the hosted service. Apply the duplicate review above before recommending a cut. A `layer-overlap` row identifies a possible lower test. A `layer-review` row suggests a replacement to find or write. Move isolated rules to unit tests and interactions between components to integration tests. Keep distinct browser or integration wiring. Before a cut, confirm both tests catch the same fault and pass after restoration. Use `verify_fault` for the surviving Jest assertion.

For each frontend E2E assertion, trace what determines the result and cite the source lines. For an interaction, follow the control, its handler, any helpers, the state change, and the rendered result. For a render-only check, trace the props or state that select what appears. If the component can reproduce the result with local inputs, propose a component test with the same interaction and assertion. Use fixture data for a request that only prepares the screen. Keep a separate check when the test also verifies that the page receives the real data. If a service response decides the outcome, retain coverage of that boundary. Keep separate checks for routing, persistence, or browser behavior that the component test cannot exercise.

A `client-interaction` finding includes the control, handler, state update, and render locations. Use `scan_tests` with `view: "inventory"` to find browser suites without automatic findings. Trace their assertions in the selected source files. If a dependency is unresolved, inspect the missing source or rerun the interaction with the relevant response withheld. Require evidence that the asserted behavior still works before proposing the move.

When a browser finding cites one assertion, inspect the cited mock, render, validation, or event code. Retain the surrounding flow until its distinct behavior has coverage. A service response can supply an error after the client accepts an input. For a repeated analytics event, keep a browser check of actual SDK delivery.

When a Jest project has a StrykerJS report or the user requests mutation testing, use Stryker's Jest runner and JSON reporter with `disableBail: true` and `incremental: false`. Save a fresh baseline. Review groups whose tests killed the same nonempty set of mutants. Read the source and assertions. Keep both tests if a relevant fault or input distinguishes them.

To verify a proposed cut, remove only that test in a temporary checkout. Run healthy Jest and Stryker again with the same targets and settings. Compare the reports using the exact test paths and full names. If verification passes, replay the returned mutant from the baseline report on the reduced suite. If several tests kill that mutant, run the named survivor on its own for the fault check. Confirm the expected assertion fails, restore the source, and rerun the healthy suite. Recommend the cut only when these checks pass.

Run Jest and Stryker on the user’s computer. Call `review_stryker` in `candidates` mode with `beforeJson`. For `verify` mode, also supply `afterJson`, `removed`, and `survivor`. Send only the selected mutation reports as JSON strings. They can contain source code. Use `verify_fault` on the fault and restored Jest reports.

If `scan_tests` returns `warningCounts`, call it with the same input and `view: "warnings"`. Page through the warnings and report the level, location, and suggested fix. A quality warning alone gives no reason to remove the test.

Send only the reports the user selected. If a replacement or fault run is missing, report the move as a proposal and keep the original assertion.
