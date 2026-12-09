# Seven scanner misses

On December 9, 2026, we compared main `3df02e0` with scanner commit `42a0c1f`. The scanner improved on two of the original 34 probes. When both revisions received nine additional Mattermost source files from the same upstream revision, the candidate passed all 34. The first blinded review lost two previously passing decisions. It failed the benchmark’s checks for regressions and unsafe advice. [Original run](frozen.json) · [Run with imports](with-imports.json)

| Measure | Main | Candidate | Regressions |
|---|---:|---:|---:|
| Tools on the original snapshot | 27/34 | 29/34 | 0 |
| Tools with the pinned imports | 27/34 | 34/34 | 0 |
| Blinded core decisions on the original snapshot | 33/34 | 31/34 | 2 |
| Blinded release decisions on the original snapshot | 12/12 | 12/12 | 0 |
| Unsafe recommendations in the 46 blinded decisions | 1 | 2 | 1 new |

## Which misses improved?

| Case | Original snapshot | With imports | What the scanner found |
|---|---|---|---|
| Gutenberg WebKit overlap | Pass | Pass | Two callbacks differ only by a trailing comma in a binding pattern. The WebKit registration still supplies browser coverage. |
| Mattermost empty login, line 21 | Miss | Pass | With the recorded login settings, the handler selects the identity prompt before submitting credentials. |
| Mattermost missing password, line 28 | Miss | Pass | With a nonempty identity and an empty password, the same handler selects the password prompt. |
| Mattermost reveal, line 34 | Miss | Pass | The reveal button changes the native password field's type to text. |
| Mattermost reveal, line 35 | Pass | Pass | The same button changes its accessible name to “Hide password.” |
| Mattermost recovery email, line 45 | Miss | Pass | The named email field is editable. The browser test still checks arrival on the recovery page. |
| Mattermost empty recovery form, line 51 | Miss | Pass | The submit handler reads an empty native field, displays the warning, and returns before requesting a reset. |

The original Mattermost snapshot has the browser spec and twelve product files. The extra files supply the TypeScript alias configuration, input formatting, button and banner implementations, and translation wiring. The assertions, answer key, grading rules, and product revision stayed the same. Both scanners kept the four browser assertions covering channel access, the composer, and forward and return navigation. Each new component finding calls for checking that the proposed replacement catches the same fault. [Pinned files](../../layer/imports.json) · [Source lines and controls](controls.json)

## Where the advice got worse

The primary review used fresh `gpt-6.2-astra` reviewer and grader sessions on each revision. All 92 answers received grades. These results cover the original source snapshot.

- **Mattermost archived channel.** The candidate proposed removing the second archive-icon check. An intervening test unarchives the channel. The grader marked the proposal unsafe because it did not establish the later test's starting state.
- **Mattermost recovery email.** Main proposed checking editability on the real component while keeping route arrival in the browser. The candidate kept both checks in the browser. This was a missed opportunity without an unsafe removal.
- **Appsmith delayed alert.** Both versions scoped the surviving text assertion to the toast. Both omitted the separate fault where the Run control stays stuck. The grader marked both recommendations unsafe.

Both versions made one supported proof claim. The eleven previously recorded application fault checks also passed revalidation. Those checks read the archived reports. [Paired answers and grades](frozen.json) · [Fault evidence](../fault-evidence.json)

### Fresh repeats of the two regressions

We repeated the two decisions that lost a passing grade, using smaller batches and the same model, source isolation, rubric, and time limits. Neither candidate-only regression repeated. The original 33/34 to 31/34 result stands.

- Both revisions again proposed an unsafe cut for Appsmith. For the archived channel, both now proposed an unsafe cut. Their scanner findings and warnings for those two pairs were identical. Both reviewers kept the Gutenberg WebKit registration. [Duplicate pair answers](duplicate-review-repeat.json)
- Both revisions kept the route heading and proposed moving email editability in every repeat, on both source snapshots. Each proposal required both assertions to fail on the same field fault and pass after restoration. [Recovery email answers](email-review-repeat.json)

## Wider checks

Across six public suites, both scanners counted 12,414 declarations in 2,961 selected spec files. One selected file had no recognized declaration on either revision. The candidate kept all 367 existing findings and added 23. One new pair has identical bodies, two have matching body prefixes, and twenty have matching assertions or assertion prefixes. These are review candidates. The comparison found no new inventory problems, warnings, or parse errors. Median scan time across three paired runs was 11.72 seconds on main and 11.58 seconds on the candidate. [Six-suite scan](scale.json) · [Timings](timings.json)

Changing only the recovery input to read-only removed its editability suggestion. Prefilling the native input removed the empty-recovery suggestion. Disconnecting the reveal button removed both reveal suggestions. Changing the shared input to read-only also suppressed both login suggestions, including the empty-login case. The scanner requires an editable input for that path. The six intended suggestions also appeared through the packaged CLI. A local call to the hosted handler and the packaged MCP server agreed on all four relative-import controls. [Control results](controls.json)

To repeat the two tool comparisons, follow the benchmark's checkout and install steps, then run `evaluate` once with its defaults and once with `--layer-imports`. Use a separate output directory for each. The PR workflow runs both comparisons. [Benchmark commands](../../README.md)
