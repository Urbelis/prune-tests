# Prune tests

Use this skill to find tests you can remove or simplify while keeping coverage for specific failures. It also spots tests that pass when the behavior they claim to protect breaks.

## Quick use

To install the skill, copy `SKILL.md` and the `agents/` folder into `~/.codex/skills/prune-tests/`. Open a new Codex chat and give the skill one feature or test suite to inspect.

> Use $prune-tests to review these tests. For each proposed cut, name a defect and show which remaining test catches it.

For a cleanup, ask it to make and test the changes.

> Use $prune-tests to apply the verified cuts. Run the affected tests before and after the changes.

## Examples

These examples illustrate how to review a test. They use fictional inputs and outcomes.

### Remove a duplicate

One test opens a help panel and checks its heading. Another opens the same panel, checks the same heading, and closes it. Keep the second test. Temporarily prevent the panel from opening and make sure that the remaining test fails.

### Strengthen a test that always passes

A mock keeps a numeric field empty. A test types a letter and expects an empty field. First type a valid digit and make sure it appears. Then type the letter and check that the digit remains. This catches a handler that clears valid input.

### Check the right field

Suppose a dialog shows a start date and an end date. Looking for both dates anywhere in the dialog misses a swap. In a component test, check each date beside its own label.

### Put a calculation in the service that owns it

Suppose a scheduling service calculates the next reminder date. Cover month boundaries in the service tests. In the browser, choose a schedule and check that the returned date appears beside the right reminder.

### Compare requests before moving a check

Two tests can call the same endpoint with different inputs. Check the starting state, request body, and expected result. If one test sends an optional field and the other omits it, verify both cases before removing either one.

### Keep the browser interaction

A service test can show that a job finished. A browser test can show that the completion event enables the download button. Both checks matter if the page can show a stale job state.

### Find out which layer rejects the input

A form can accept a well-formed reference number that the service does not recognize. Test the service decision with that input. Also check that the page displays the returned error.

### Keep test declarations out of shared fixtures

If a fixture declares a test, each suite that imports the fixture can register another copy. Put the declaration in a dedicated spec and verify that the runner lists it once.
