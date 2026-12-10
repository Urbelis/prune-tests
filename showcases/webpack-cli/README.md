# Five fewer webpack CLI tests

Five integration tests each started a webpack CLI process and checked output another test already covered. Removing them took the complete help, version, and info suites from **105 passing cases to 100**. The remaining tests caught all five regressions we introduced. Across eight paired local runs, median wall time went from **25.77 s to 24.29 s**, a **5.8% reduction**. [Combined patch](five-cuts.patch) · [Jest reports (ZIP)](jest-reports.zip) · [Timing data](timings.json)

webpack CLI is the command-line interface for webpack. npm recorded 14.48 million downloads of the package during the week ending December 6, 2026. We tested the upstream source and its tests at commit `7de630d`. [Pinned source](https://github.com/webpack/webpack-cli/tree/7de630d80967e4a835b17fe5b899741c05451181) · [npm downloads](https://api.npmjs.org/downloads/point/2026-11-30:2026-12-06/webpack-cli)

## Which tests did we cut?

| Command | Tests removed | What the survivor still checks |
| --- | ---: | --- |
| `--help` and `help` | 2 | One parity test already ran both spellings in the same directory. It compares their raw output and checks the exit status and both output streams for each spelling. [Original and surviving tests](https://github.com/webpack/webpack-cli/blob/7de630d80967e4a835b17fe5b899741c05451181/test/help/help.test.js#L10-L70) |
| `version` | 2 | Three tests launched the same command from the project root. The survivor checks a successful exit, clean stderr, the `webpack:` package entry, and the formatted output. The tests for aliases stay. [Removed cases](https://github.com/webpack/webpack-cli/blob/7de630d80967e4a835b17fe5b899741c05451181/test/version/basic.test.js#L5-L43) · [Survivor](https://github.com/webpack/webpack-cli/blob/7de630d80967e4a835b17fe5b899741c05451181/test/version/output.test.js#L6-L15) |
| `info` | 1 | Two files in the same directory launched the same command and made the same seven assertions. The default-output case keeps all seven. A separate case still runs from the project root. [Removed case](https://github.com/webpack/webpack-cli/blob/7de630d80967e4a835b17fe5b899741c05451181/test/info/basic.test.js#L5-L28) · [Survivor](https://github.com/webpack/webpack-cli/blob/7de630d80967e4a835b17fe5b899741c05451181/test/info/output.test.js#L6-L16) |

Prune Tests v0.5.0 flagged repeated assertions in the two standalone help tests. We found their stronger survivor and the cross-file matches by reviewing the process arguments, working directories, and assertions. All eight deleted snapshot entries matched the ones we kept byte for byte across the committed dev-server 5 and 6 snapshots. The native run used dev-server 6.2.0. The Prune Tests cut checker confirmed the five removals against the two healthy Jest reports. [Scanner release](https://github.com/Urbelis/prune-tests/releases/tag/v0.5.0) · [Scanner findings](scanner-findings.json) · [Snapshot comparison](snapshot-equivalence.json) · [Cut plan](cut-plan.json) · [Process launcher](https://github.com/webpack/webpack-cli/blob/7de630d80967e4a835b17fe5b899741c05451181/test/utils/test-utils.js#L33-L69)

## Which bugs did the remaining tests catch?

We changed one line or branch of product behavior at a time. For each fault we ran the relevant original tests, then ran the same fault with all five cuts applied. The remaining tests passed after we restored the code. [Results by test and assertion](proof.json) · [Fault patches](faults)

| Injected fault | Original behavior | After all five cuts |
| --- | --- | --- |
| Drop the Usage line from `--help` only | The option snapshot and parity test failed. The standalone `help` test passed. | The parity test saw different stdout for the two spellings. |
| Drop the Usage line from `help` only | The command snapshot and parity test failed. The standalone `--help` test passed. | The same parity test caught the reverse mismatch. |
| Remove the version package table | The broad `webpack` check passed on branding alone. Both checks for `webpack:` failed. | The surviving output test caught the missing package entry. |
| Send version output to stderr | All three version tests failed their clean-stderr check. | The surviving output test failed on stderr. |
| Remove the System section from `info` | Both default-output tests failed on the missing `System:` heading. | The surviving output test failed on the same heading. |

The archive includes the two healthy reports and ten focused fault reports. A second run of the packaged replay reproduced all twelve outcomes. It preserves native case names, assertions, and stacks. The archive replaces local paths and omits the machine’s binary and browser inventories from the two `info` fault reports. Prune Tests also verified the exact matcher and line for both help faults. For the other three, Jest omitted the matcher name from its structured metadata. We verified each failure against the matcher, assertion line, and diagnostic in the native message. A failure in the combined help test can stop later assertions in that test from running. [Assertion results](proof.json)

## How much faster did the suites run?

We ran all six upstream Jest files in the three command directories with one worker. We timed each entire `npm run test:base` invocation, including npm, Jest, its child CLI processes, and teardown. Dependency installation, compilation, patching, and fault runs were outside the timer. Both versions used the same checkout, built CLI, lockfile, working directory, and runner settings.

One warmup per version preceded the eight measured pairs. Each version ran first four times. Every original run passed 105 tests and 163 snapshots. Every pruned run passed 100 tests and 159 snapshots. The pruned suite finished sooner in seven of eight pairs. The difference between the two medians was 1.48 seconds. These timings cover the selected command suites on this machine. [All trials and environment](timings.json) · [Timing script](measure.py)

[![The pruned suites ran faster in seven of eight local pairs. Median time fell from 25.77 to 24.29 seconds.](paired-times.svg)](paired-times.svg)

<details>
<summary>Exact timings for each pair</summary>

| Pair | Ran first | Original (s) | Pruned (s) | Seconds saved |
| ---: | --- | ---: | ---: | ---: |
| 1 | Original | 27.178 | 24.102 | +3.076 |
| 2 | Pruned | 25.240 | 24.483 | +0.757 |
| 3 | Original | 25.603 | 23.362 | +2.242 |
| 4 | Pruned | 25.236 | 25.737 | -0.500 |
| 5 | Original | 25.074 | 23.619 | +1.455 |
| 6 | Pruned | 26.231 | 24.787 | +1.445 |
| 7 | Original | 26.326 | 23.856 | +2.470 |
| 8 | Pruned | 25.946 | 24.680 | +1.266 |

</details>

## Reproduce the experiment

Use a disposable checkout of webpack CLI at `7de630d80967e4a835b17fe5b899741c05451181`. The run used macOS on Apple silicon, Node 25.9.0, npm 11.12.1, Yarn 1.22.22, pnpm 10.33.0, Jest 30.5.2, webpack 5.113.0, and webpack-dev-server 6.2.0. Make the four package and runtime commands available on PATH. The `info` tests inspect installed tools. The reproduction scripts use Python 3.10 or later.

From this case study directory, run the commands below. Each script requires a new output directory and restores the tracked source it changes. The fault replay checks the expected tests and failure locations. It keeps the original reports in the output directory and writes a shareable `jest-reports.zip` beside them. The timing script rejects incomplete or failed runs.

```sh
case_dir="$PWD"
trial_dir="$(mktemp -d)"
git clone --filter=blob:none https://github.com/webpack/webpack-cli.git "$trial_dir/webpack-cli"
cd "$trial_dir/webpack-cli"
git checkout --detach 7de630d80967e4a835b17fe5b899741c05451181
npm ci --ignore-scripts --no-audit --no-fund
npm run build
python3 "$case_dir/replay.py" "$PWD" "$trial_dir/proof"
python3 "$case_dir/measure.py" "$PWD" "$case_dir/five-cuts.patch" "$trial_dir/timing"
```

The test and fault patches contain excerpts of MIT-licensed webpack CLI source. [License](WEBPACK-CLI-LICENSE.txt)
