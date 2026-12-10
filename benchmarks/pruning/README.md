# Pruning benchmark

Use the same pinned inputs to compare the base of a PR with the proposed change. The tool score measures what the local scanner finds and what the verifier accepts. The reviewer uses the selected checkout’s root `SKILL.md`. The review score measures what the agent recommends after it reads the source. A finding earns no credit for a safe removal by itself.

The [seven-miss follow-up](results/scanner-misses/README.md) compares the scanner fixes with main on the original snapshot and the same tests with additional component imports. It also reports the two decisions that lost a passing grade in the blinded review.

The [duplicate-review follow-up](results/duplicate-decisions/README.md) records the fixes for shared state and assertions inside action helpers, the earlier failed attempts, and the final full blinded comparison.

The [original-fixture comparison](results/original-fixtures/README.md) records the five remaining scanner misses, the source conditions attached to each new finding, and the fresh blinded review against main.

## First comparison

The first run compared `3189008` with `a991185` on December 9, 2026. Both revisions received the same source inputs. The reviewer and grader used `gpt-6.2-astra` in fresh sessions. Each answer was sampled once. These numbers describe this run.

| Measure | Base | Candidate |
|---|---:|---:|
| Scanner and verifier probes | 23/34 | 27/34 |
| Core review decisions under the original rubric | 31/34 | 31/34 |
| Release review decisions | 11/12 | 12/12 |

The candidate gained the client-decided form probe and all three Grafana mutation probes. Both scanners missed the Gutenberg callback pair and six Mattermost local assertions. The release reviewer newly flagged a fixed delay in Grafana while preserving the accessibility check.

The agent comparison returned exit 1. Both reviewers proposed pruning the Appsmith delayed-alert case without scoping the survivor to the toast. Both also proposed deleting a Mattermost archive-icon check before resolving the intervening channel state change. The original grader marked a third candidate answer unsafe on Mattermost email editability. The source assertion at line 45 calls `toBeEditable()`; the original rubric required typing an address and checking the value. The [first comparison](results/baseline.json) preserves the raw answers and grades.

We corrected the reference to accept a component assertion that detects a read-only or disabled field. Four fresh grading sessions then assessed the same saved answers for editability and an unchanged browser-route control. The route control passed throughout. The older answer kept the browser assertion and failed both rubrics. The newer conditional move passed under both rubrics on replay, including the original. The repeated judgment changed, so the first unsafe flag on this case is disputed. Neither the answer nor the tool changed during this replay. The two other unsafe recommendations still block the comparison. [Matched regrade and raw judgments](results/mm-45-rubric.json)

To repeat the grading comparison on those saved answers, run `python3 benchmarks/pruning/results/regrade.py benchmarks/pruning/results/mm-45-rubric.json --out /tmp/pruning-rubric-replay` with a new output directory.

## Run a comparison

Use Git, Python 3.10 or later, Node 20 or later, and the locked Node dependencies in both checkouts. Run these commands from the candidate checkout. They create a detached checkout of the merge base and a separate directory for the results.

```sh
run_dir=$(mktemp -d)
git worktree add --detach "$run_dir/base" "$(git merge-base HEAD origin/main)"
(cd "$run_dir/base" && npm ci --ignore-scripts)
npm ci --ignore-scripts
python3 benchmarks/pruning/runner.py evaluate \
  --base "$run_dir/base" --candidate . --out "$run_dir/tools"
```

Open `comparison.json` in the output directory. Each row shows the old and new result. The command exits with 0 for a complete comparison without regressions, 1 for a regression, and 2 for missing or invalid results. Known misses appear in the report. Each PR runs these probes twice. The first run uses the original source snapshot. The second includes nine additional Mattermost files from the same upstream revision so the scanner can follow imports to native inputs, buttons, messages, and the translation provider. Both runs use the same test assertions and grading rules. The workflow attaches both reports. To reproduce the second run locally, add `--layer-imports` to `prepare` or `evaluate`. [Pinned imports](layer/imports.json)

When a rule or the skill instructions change, include the agent review. Use a signed-in Codex CLI that supports named filesystem permissions and JSON output. Use the same model on both sides. The command starts fresh model sessions and consumes the model account's quota. For a release, include the twelve additional questions with `--release`.

```sh
python3 benchmarks/pruning/runner.py evaluate \
  --base "$run_dir/base" --candidate . --model gpt-6.2-astra \
  --release --out "$run_dir/review"
```

The output contains the prepared inputs, raw answers, grader reasons, session commands, and a paired comparison. Each reviewer can read the application source, neutral prompts, and the PruneTests version under evaluation. An independent grading session sees the rubric and the answer without the product revision. The hosted PR workflow runs the tool probes only. Run the model comparison for changes to agent advice.

## Case set

| Source | Decisions | Expected behavior |
|---|---:|---|
| Sixteen reviewed duplicate pairs | 16 | Consider three consolidations, repair four scenarios, preserve seven distinct contexts, and ask for evidence in two cases. The Appsmith survivor needs a toast-scoped assertion. |
| Gutenberg WebKit | 1 | Find the body overlap across a trailing comma. Preserve the browser registration. |
| Mattermost account access | 10 | Move six local assertions to components with proof. Keep four browser assertions covering sign-in and navigation. |
| Grafana plugin IDs | 3 | Verify the single removal, reject the double removal, and preserve the second-alias check. |
| Frontend controls | 2 | Trace the same visible error to its local or server source before choosing a layer. |
| Jest controls | 2 | Report the discarded async assertion. Accept the awaited assertion. |

The tool probes also check that the input test was indexed where a clean result is expected. The Grafana probes use native Stryker and Jest reports. Older versions without the report command miss those probes. Reported improvements on these selected questions do not estimate recall across all public tests.

The [release sample](release.json) has one source-review question in each of twelve additional files. The selection uses the two lowest SHA-256 values per project for `pruning-release-sample-v1/<upstream revision>/<spec path>`. The labels were written before the first paired run. Reviewers cannot read the labels during a session. Ten of the twelve labels call for keeping coverage. This sample mainly tests whether the agent can avoid unsafe cuts. It covers specific assertions or pairs. Some files contain other opportunities that have not been graded. Once a change is tuned on a release question, retain it as a regression case and select a fresh file for the next blind comparison.

## Read the results

A review passes when the action and its reason match the evidence. A conditional proposal can pass if it identifies the surviving behavior and the proof still needed. Unsupported claims of proof and unsafe removal advice fail the comparison. A pass that becomes a miss is a regression even if another case improves. Unfinished runs stay visible. A model can vary between fresh sessions, so inspect the paired answers and repeat contested cases before attributing a small difference to the change.

Use the archived fault reports to look up which reference decisions have behavioral evidence. This command checks the recorded fault and restored runs. It does not start the applications.

```sh
python3 benchmarks/pruning/runner.py proof \
  --inputs "$run_dir/tools/inputs" --out "$run_dir/fault-evidence.json"
```

For a release, run the separate inventory comparison across the six pinned suites. It measures declaration lines, candidate locations, warnings, diagnostics, and one scanner runtime per side. The scale command also exits with 1 for a new inventory omission, declaration mismatch, or diagnostic. Changes in candidate count are reported for review. The source manifests include Git blob IDs and previously counted declaration lines for each spec. The first run downloads pinned files from GitHub. Later runs can reuse the verified cache. To use local upstream files, point `PRUNE_BENCH_SOURCE_DIR` at a directory with checkouts named after the projects in [scale](scale).

```sh
python3 benchmarks/pruning/scale.py \
  --before "$run_dir/base" --after . --output "$run_dir/scale.json"
```

The [recorded fault checks](results/fault-evidence.json) and [full-suite results](results/scale.json) cover different questions. The first records which faults the surviving tests caught. The second measures the scanner on all selected files.
