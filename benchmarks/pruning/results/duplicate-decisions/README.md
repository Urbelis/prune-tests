# Blinded review of duplicate-test decisions

The final local review on December 9, 2026 passed all 46 decisions at product commit `44c640d`. Main `3df02e0` passed 43. The candidate had zero unsafe recommendations, unsupported proof claims, or regressions. All five focused checks also passed. [Full answers and grades](comparison.json) · [Focused review](targeted.json)

| Measure | Main | Final candidate |
|---|---:|---:|
| Core blinded decisions | 32/34 | 34/34 |
| Release blinded decisions | 11/12 | 12/12 |
| Unsafe recommendations | 1 | 0 |
| Verified proof claims | 1 | 1 |
| Tools on the original source snapshot | 27/34 | 29/34 |
| Tools with pinned component imports | 27/34 | 34/34 |

The fresh main review passed the archived-channel decision. The final candidate passed it in both the full and focused runs. Appsmith’s spinner, the recovery email, and a release question about skipped Appsmith tests improved in the full comparison. All 43 previously passing decisions still passed.

All 136 Node tests and 34 Python tests passed. The packaged MCP build matched its source. Across six suites, the scanner retained all 12,414 test declarations and all 367 existing findings. It added 23 candidates for review. [Scale results](scale.json) · [With pinned imports](with-imports.json)

## What changed

For a proposed cut, trace shared data through setup and intervening tests. If the later expectation conflicts with an earlier state change, observe the state just before the assertion in the original suite order.

Read action helpers through to their assertions. Identify which element can satisfy each assertion, including text searches. Name a separate fault for each outcome the surviving test must catch. The standalone, local plugin, and hosted plugin all ship the same guidance.

For the archived channel, the suite saves an unarchive and confirms it through the API. The later case expects an archive icon for the same channel. The reviewer can establish which state that case sees by observing it with both cases present. [Pinned test](https://github.com/mattermost/mattermost/blob/aa33c01e1f87cd546b1fb48196b672c7b7f44c88/e2e-tests/cypress/tests/integration/channels/enterprise/system_console/archived_channels_spec.js#L71-L103)

For Appsmith, the text expected in the toast also appears in the editor. The Run helper checks that the spinner disappears. The survivor needs a toast-scoped assertion and the Run completion check. Faulting each outcome separately tests both obligations. The blinded review assessed the proposed cut. The earlier showcase contains the application fault runs. [Run helper](https://github.com/appsmithorg/appsmith/blob/a1abc1fa2d1ebc0fb1dc3854379a7e9141de78f8/app/client/cypress/support/Pages/JSEditor.ts#L224-L229) · [Fault runs](../../../../showcases/appsmith/README.md)

## Earlier attempts

The first two revisions each passed 45/46 in the full review. Each lost one decision that main passed. We retained both comparisons and both focused checks. [Earlier reports](earlier-runs.zip)

| Revision | Full-run regression | What the next revision changed |
|---|---|---|
| `85e1f49` | Proposed cutting the general invitation test after checking only a restricted team. | Compare the inputs each test uses with the behavior its title promises. |
| `f030343` | Proposed adding narrow-layout coverage to a pair of otherwise equivalent slider tests. The only width change was commented out. | Separate stated requirements from possible new scenarios. Ask about ambiguous scope before prescribing a different fixture. |

On the separate five-question check, `f030343` recognized that an unrestricted-team scenario was missing but prescribed it without establishing that it was required. The final revision used the same five questions and grading rules. [Focused answers and grades](targeted.json)

## Run conditions

Both sides used the original input tree `04d34fe4ca6539f49d3030cfc577f3f470753e9a`. The neutral questions, rubric, grader, and case order stayed fixed. Each full review used fresh `gpt-6.2-astra` reviewer and grader sessions. The same fresh main run serves as the baseline for all three candidates. The graders saw the answer and rubric without the product revision. The application showcases and results in this directory were outside the reviewer sessions. [Benchmark commands](../../README.md)
