# Five scanner misses on the original fixtures

On December 9, 2026, the scanner improved from 29/34 probes on main `58be0b1` to 34/34 on `3314d6b`. The original Mattermost snapshot supplied the same files to both revisions. With the nine additional pinned imports, both scanners passed 34/34. [Original comparison](comparison.json) · [Comparison with imports](with-imports.json)

| Original browser assertion | What the source shows | What the partial snapshot leaves to verify |
|---|---|---|
| Empty login, line 21 | The form selects the identity warning and returns before submitting credentials. | Check the field imports and label, the button and banner, and the catalog used with email and username sign-in enabled. Start with an empty identity. |
| Missing password, line 28 | After a nonempty identity, the next guard selects the password warning and returns. | Check the field imports and identity label. Confirm that the login button calls the handler and the banner displays the warning. |
| Reveal password, line 34 | The toggle changes the native field type from `password` to `text`. | Check that the missing label formatter names the revealed field “Password.” |
| Recovery email, line 45 | The recovery form supplies an email field. The matching input implementation renders an editable native input. | Confirm the import and the field’s accessible name. Keep the route heading in the browser. |
| Empty recovery form, line 51 | The handler reads the empty field, sets the warning, and returns before requesting a reset. | Confirm that the field import resolves to the implementation that forwards the native ref. |

Each finding identifies an assertion to review. Before moving it, run the browser assertion and its component replacement against the same fault and after restoring the code. The existing reveal-button name at line 35 still has a complete source trace. The scanner kept the four browser assertions covering the channel menu, composer, and forward and return navigation. The expanded source tree resolves the missing edges for all six component suggestions. [Source traces](traces.json) · [Counterexample tests](../../../../tests/scan-partial-component.test.mjs)

## Full blinded review

A fresh paired review on the original fixtures improved from 45/46 to 46/46. Recovery email editability was the only decision that changed grade. Main kept the field check in the browser. The candidate proposed testing the real email input in the component, kept route arrival in the browser, and required both editability assertions to catch a read-only fault and pass after restoration.

| Measure | Main | Candidate |
|---|---:|---:|
| Core review decisions | 33/34 | 34/34 |
| Release review decisions | 12/12 | 12/12 |
| Unsafe recommendations | 0 | 0 |
| Unsupported proof claims | 0 | 0 |
| Verified proof claims | 1 | 1 |

Both revisions used the same original input tree `04d34fe4ca6539f49d3030cfc577f3f470753e9a`, questions, and grading rules. Fresh `gpt-6.2-astra` reviewer and grader sessions assessed each side. Each decision received one grade per revision. The comparison passed every gate. [Paired answers and grades](comparison.json)

## Wider scan and repository tests

Across six public suites, both revisions found the same 390 candidates and all 12,414 expected test declarations. The input covered 2,961 spec files, including one with no recognized declarations on either revision. Neither scan reported warnings or parse errors. The candidate passed all 144 Node tests and all 34 Python tests. The packaged MCP server matched its build. A broader TypeScript check reported the same 57 existing diagnostics on both revisions. [Six-suite comparison](scale.json)

Eight counterexample tests ran against both revisions. Main passed four, and the candidate passed eight. They cover conflicting paths, ambiguous catalogs, contradictory field labels, disconnected controls, and a service call before validation. A matching source-root configuration clears the import condition for the native recovery field. [Counterexample tests](../../../../tests/scan-partial-component.test.mjs)

The packaged CLI produced the same six Mattermost component findings as the checkout CLI. The packaged MCP server and the hosted handler, tested locally, returned five of those six with the same conditions. Their source selection excludes the JSON catalog needed to identify the empty-login message at line 21. [Entry-point comparison](entrypoints.json)
