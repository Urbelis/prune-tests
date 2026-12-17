---
name: prune-tests
description: Find test quality warnings and duplicate JS/TS and RSpec tests, review checks for lower test layers, and verify proposed cuts with Jest and StrykerJS reports.
---

From the checkout, run `node "<skill-dir>/scripts/scan.mjs" index --repo .`. The scanner creates a fresh temporary index. Use its returned `indexPath` in `query --index "<indexPath>" --view candidates` to page through the results. For a repository audit, review shared test declarations, identical bodies, and body prefixes across all pages. Apply the duplicate review below before recommending a cut. Use the inventory view to inspect browser and integration suites for moves the scanner missed.

The same index covers RSpec files when `ruby` is on `PATH`. Their rows carry the runner `rspec` and the kinds `identical-body` and `body-prefix` only. Warnings, layer findings, the pyramid, and the Stryker checks remain JS/TS. An RSpec inventory row with a diagnostic was left unread, so report that those tests were outside the review.

For RSpec, read every `let`, `subject`, and hook of the group and its ancestors, since sibling examples share them. A pair of `it_behaves_like` inclusions with the same arguments and block registers the same shared examples twice. Verify a cut by running the surviving example against the fault with `rspec`.

## Review duplicate tests

Compare each test's stated behavior with its inputs, setup, assertions, and runner settings. When both tests cover their stated behavior under equivalent conditions, propose a trial consolidation. Treat other possible scenarios as separate ideas.

If a title or requirement explicitly names a distinct behavior, preserve it and repair its fixture when needed. When only one title specifies a condition and both fixtures apply it, ask whether the other case requires a different input. Keep both until the intended scope is clear.

Establish the starting state of each test. Read the suite hooks and intervening tests in execution order. If a change to shared data explains different behavior, preserve both cases. If it conflicts with the later expectation, clarify the later starting state before proposing a cut. Look for an explicit reset or observe the state just before the later assertion with both tests present.

Read the definitions of helpers called by the proposed survivor, including helpers named for actions. Search the supplied source for a method definition when an import is indirect. Identify each distinct outcome the helpers and the test assert. For text checks, follow the selector and make sure only the intended output can satisfy the assertion. If another element can supply the same text, narrow the assertion to the intended element.

When proposing consolidation, name the surviving assertion and a separate fault for each outcome. Include completion conditions checked inside action helpers. The proposal passes verification when the survivor fails for each fault at the expected assertion and passes after restoration.

## Review scan findings

If the scan returns `warningCounts`, query `--view warnings`. Page through the warnings and report the level, location, and suggested fix. A quality warning alone gives no reason to remove the test.

Review the assertion that can move. A unit test can cover a rule in isolation. Use an integration test when the result depends on components working together, such as a request handler and serializer. Keep higher-level checks for wiring, rendered outcomes, navigation, and persistence that the replacement cannot exercise.

A `layer-overlap` row points to an existing lower test. A `layer-review` row suggests where to look for or write one. Trace the input, actor, state, and outcome through the implementation, including client validation and service decisions. Before removing an assertion, run both tests against the same relevant fault. Confirm both catch it and pass after restoration. If the replacement is missing or unverified, keep the original and report the proposed test.

For each frontend E2E assertion, trace what determines the result and cite the source lines. For an interaction, follow the control, its handler, any helpers, the state change, and the rendered result. For a render-only check, trace the props or state that select what appears. If the component can reproduce the result with local inputs, propose a component test with the same interaction and assertion. Use fixture data for a request that only prepares the screen. Keep a separate check when the test also verifies that the page receives the real data. If a service response decides the outcome, retain coverage of that boundary. Keep separate checks for routing, persistence, or browser behavior that the component test cannot exercise.

A `client-interaction` finding includes the control, handler, state update, and render locations. Apply the same review to browser tests in the inventory when their syntax or framework has no automatic trace. If a dependency is unresolved, inspect the missing source or rerun the interaction with the relevant response withheld. Require evidence that the asserted behavior still works before proposing the move.

When a browser finding cites one assertion, inspect the cited mock, render, validation, or event code. Retain the surrounding flow until its distinct behavior has coverage. A service response can supply an error after the client accepts an input. For a repeated analytics event, keep a browser check of actual SDK delivery.

For each `observed-navigation` finding, use its `editBoundary`. Keep the caller, rendered assertions, and the original sequence. Arm the wait, perform the action, and await the same method and URL. A reload must still observe its own request. For a shared helper, check every caller. Remove only the listed comparisons you can trace to the active mock at each call. Keep uncertain comparisons. Check the proposed patch in an isolated checkout with `node <skill-dir>/scripts/scan.mjs check-edit --index <before-index> --repo <edited-checkout> --path <candidate-path> --line <call-line>`. A rejected edit needs revision.

When a Jest project has a StrykerJS report or the user requests mutation testing, use Stryker's Jest runner and JSON reporter with `disableBail: true` and `incremental: false`. Save a fresh baseline. Review groups whose tests killed the same nonempty set of mutants. Read the source and assertions. Keep both tests if a relevant fault or input distinguishes them.

To verify a proposed cut, remove only that test in a temporary checkout. Run healthy Jest and Stryker again with the same targets and settings. Compare the reports using the exact test paths and full names. If verification passes, replay the returned mutant from the baseline report on the reduced suite. If several tests kill that mutant, run the named survivor on its own for the fault check. Confirm the expected assertion fails, restore the source, and rerun the healthy suite. Recommend the cut only when these checks pass.

Use `node <skill-dir>/scripts/scan.mjs stryker candidates --before REPORT` for groups and `stryker verify` for the cut. See `--help` for selectors. Run `scripts/check_fault.py` on the fault and restored Jest reports.

For a terminal report, run `pyramid snapshot --repo .` with the scanner before and after the prune. Save each JSON result outside the checkout. Compare them with `pyramid --before BEFORE.json --after AFTER.json`.

For Jest evidence, use `scripts/check_cuts.py --help` and `scripts/check_fault.py --help`.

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
