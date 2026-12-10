# Seven Mattermost browser tests became six

The scanner reported zero pruning candidates in the seven generated tests. An agent reviewing its inventory spotted two tests that opened the same password-reset form. One checked that the page had a heading and an editable email field. The other submitted the empty form and checked the error message. We combined those steps into one visit. The six remaining tests kept all ten assertions and caught each of the three faults we tried.

[Watch the walkthrough](walkthrough.webm) · [See the generated tests](tests/account-access.spec.ts) · [See the change](combine-recovery.patch)

[Rerun with PR #17: two browser journeys and five component tests.](pr-17/README.md)

## What the tools did

We asked a coding agent to test account access on a local copy of Mattermost Team Edition 11.1.1. The agent explored the app with `e2e mcp`. Its `test_lines` tool returned browser actions and assertions from that session. The agent organized them into seven tests and ran them with e2e 0.26.1 in Chromium. All seven passed before pruning. [Authoring prompt](evidence/authoring-goal.txt) · [MCP output](evidence/mcp-test-lines.txt) · [e2e authoring workflow](https://e2e.com/docs/coding-agents)

Prune Tests 0.4.1 indexed all seven tests. It reported zero automatic pruning candidates and zero warnings. That version labeled the `e2e` runner `unknown`, which limited its runner-specific warnings. In a separate control, we added an exact copy of one test. The scanner flagged that copy as `identical-body`. Restoring the file returned the count to zero. [Scanner results](evidence/scan.json)

The agent checked the setup of the two recovery tests. They shared the same setup and started on the same blank form. The edit kept the heading and editability assertions before the submit action and the error assertion after it. This saves one browser setup. It also means an early failure in the combined test prevents it from reporting a second problem with submission in the same run. [Test patch](combine-recovery.patch)

| Generated case | After review |
| --- | --- |
| Sign in and reach Town Square | Kept the channel menu and editable composer checks. |
| Submit an empty login form | Kept the email or username prompt. |
| Omit the password | Kept the separate password prompt. |
| Show the password | Kept the field type and the Hide password control. |
| Open the password-reset form | Kept the heading and editable email field in the combined test. |
| Submit an empty reset request | Kept the error message as the last check in the combined test. |
| Go back from password recovery | Kept the return to the login form as a separate test. |

## What still failed when we broke the form?

We changed one behavior at a time in the local Mattermost web app. Each suite ran against the same changed file. Only the expected test failed in each run. After we restored the original bytes, all seven original tests and all six revised tests passed. [Mattermost recovery form](https://github.com/mattermost/mattermost/blob/317025c411ec8c34381fdd4f137a17c63895a4f2/webapp/channels/src/components/password_reset_send_link/password_reset_send_link.tsx) · [Browser reports and failure screenshots](evidence/browser-reports.zip)

| Change to Mattermost | Failing assertion in both suites |
| --- | --- |
| Render the title as a paragraph | The browser could no longer find a heading named `Password Reset`. |
| Make the email field read-only | The `Email` textbox failed the editability check. |
| Suppress the empty-email message | `Please enter a valid email address.` did not appear after submission. |

![Mattermost shows the validation message below the empty email field.](evidence/reset-empty.png)

## How much time did one fewer visit save?

Across four pairs of local runs, median time for the full suite fell from 7.07 s to 5.98 s, a 15.4% reduction. We alternated which suite ran first. Each run used one Chromium worker, zero retries, and the same healthy app. The table uses elapsed time from the e2e JSON reports. The fault and restoration runs are excluded. [Run reports](evidence/browser-reports.zip)

| Healthy run pair | Seven tests | Six tests | Ran first |
| --- | ---: | ---: | --- |
| 1 | 7.346 s | 6.093 s | Seven tests |
| 2 | 7.023 s | 6.216 s | Six tests |
| 3 | 7.111 s | 5.858 s | Seven tests |
| 4 | 6.737 s | 5.855 s | Six tests |

[Reproduce the scan, edit, and fault runs](reproduce.md)
