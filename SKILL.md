---
name: prune-tests
description: Audit and remove low-value tests, find duplicate checks across layers, and spot backend rules tested through a web UI. Use for test pruning, suite cleanup, or moving end-to-end checks to component, API, or service tests.
---

# Prune tests

Find the smallest set of tests that still catches the failures the team cares about. Match the user's scope. For a review or trial, report findings. For a cleanup request, apply supported changes and run the affected tests.

## Find the behavior

1. Identify the revision, test commands, and suites in scope. For a sample, name the feature and files inspected.
2. Look for repeated inputs, assertions about fixtures or mocks, broad snapshots, and browser journeys that repeat local rules. Use these signals to find candidates.
3. Read the assertions, setup, shared helpers, and relevant product code. Include implicit checks such as a render that throws or a locator that waits for navigation.
4. Describe each check in plain terms. Under what conditions does the user or caller act, what result do they observe, and what defect makes the check fail?
5. Find the strongest surviving test for that defect. Compare inputs, expectations, real dependencies, mock boundaries, and which CI jobs actually run it. Follow the history of a narrow regression when its purpose is unclear.

For a whole repository, compare tracked specs with the test runner's discovery list. Look for tests declared in shared fixtures or helpers. An import can register the same test in many suites. Compare the inputs when two test bodies match but their titles promise different behavior.

## Find backend rules tested through the web

Start at the final assertion. Follow page helpers, intercepted responses, and the request to the code that decides the result. An API call that creates test data tells you little about what the assertion protects.

- If the service decides a fee, eligibility, or status, list the distinct inputs and expected outputs the browser repeats. Find the service test or API test for each row. Compare roles, starting state, thresholds, currency, rounding, and negative cases as applicable.
- If the browser supplies a fake response, it can prove how the page handles that response. Rereading the fake response cannot prove the service's rule. Check what the user sees, which request the page sends, or how the page recovers.
- If the web app calculates a value or its server adapts a service response, keep a test for that web-owned behavior. Preserve a browser journey for any distinct failure in selection, routing, rendering, or persistence.

For each proposed move, name the rule owner, the exact lower-layer test, and the browser assertion to retain. If the owner or its tests are unavailable, record that gap. If the lower test covers only some rows, name the missing rows and keep their current coverage until the replacement passes.

## Decide what to change

| Action | Evidence |
| --- | --- |
| Remove | A named surviving test catches the same defect under the relevant conditions, or the assertion can pass independently of any product behavior. Explain which applies. |
| Trim | Part of a test repeats a surviving check. Identify the specific assertion or table row and preserve the rest of the scenario. |
| Move | A cheaper layer can reproduce the defect, but equivalent coverage is missing there. Name the replacement and what the higher layer still needs to exercise. |
| Strengthen | A useful rule has a test that passes even when the rule breaks. Change the setup or assertion so the test detects that defect. |
| Keep | Name a distinct failure this test can catch. Similar assertions can protect different routes, access roles, persistence, browser behavior, or service contracts. |
| Unresolved | Name the missing evidence and leave the check in place. |

Use the cheapest layer that can observe the real failure. For example, suppose a password allows up to 50 characters. A component test can enter 50 and 51 characters and observe the form's response. A validator test alone cannot catch a form that ignores the validator. If the browser journey proves that the server accepts the form or returns an error the user can see, preserve that interaction.

For an empty field or an absent error, show that the setup can also produce the opposite result. A frozen fixture can keep the field empty for every input. When a test searches a whole dialog, check whether swapped labels or values still pass.

Treat copy, styling, and mock calls as behavior when they carry a contract, such as an accessible name, a legal disclosure, or an API request. For table rows, look for distinct thresholds, encodings, and branches. Cost, flakiness, and line coverage alone do not establish redundancy.

## Apply and verify

For each proposed cut, cite the candidate and the surviving assertion, or explain why the candidate cannot detect a product defect. Recheck the proposed cuts together so every named survivor remains active.

For a change, run the focused baseline. For a move, add or strengthen the replacement first. Where equivalence is uncertain, temporarily introduce the suspected defect in an isolated checkout. Make sure that the surviving test fails for the expected reason. Restore the code and rerun. If verification is blocked, report the gap and leave the original coverage in place.

Remove only the proven overlap. Run the affected surviving suites and inspect the diff for changes to shared fixtures, test selection, and product code. Report the scope, decisions, and commands with their results. Claim time savings only when comparable runs measure them.
