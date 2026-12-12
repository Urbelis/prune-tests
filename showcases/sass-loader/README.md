# Sass Loader URL coverage

The December 12 review restored coverage for a caller-supplied URL. The original test passed empty options, so it could not catch the loader using the wrong URL to resolve a relative import. The leaderboard excludes the 24 removals from the earlier trial. [Showcase review](../README.md)

## Replay with a conflicting URL

The revised test passes a URL in a different directory and uses a stylesheet with a relative import. It disables webpack's importer so Sass resolves the import using the URL that the loader supplies. The test compares the compiled CSS with direct Sass output, and keeps the warning and error snapshots. [Test patch](url-coverage.patch)

We changed the loader to accept the caller's URL. All eight original URL cases passed on the changed loader. All eight revised cases failed when Sass could not resolve the import. After we restored the loader, all 120 tests in the file passed. The indentation and line-ending cases stay pending a decision on how to cover those options. [URL handling](https://github.com/webpack/sass-loader/blob/bc841d784af64ccb1045847854a8073f174654cf/src/utils.js#L302-L309)

## Earlier timing experiment

Prune Tests found four test definitions with the same body. Each ran eight times. In the earlier experiment, keeping one definition took the file from 120 passing cases to 96. Across eight local pairs, median time fell from 5.002 seconds to 4.113 seconds, a 17.8% reduction. That patch was tested for default CSS compression. The revised URL test covers an additional behavior and uses the full set of 120 cases. [Scanner findings](scanner.json) · [Earlier patch](cuts.patch) · [Timing data](timings.json)

## What the scanner found

Three test names mentioned a URL, indentation width, and line endings. All three passed the same empty options object as the fourth test. Prune Tests v0.5.0 flagged all six possible pairs. The four definitions ran under the same two Sass implementations, two compiler APIs, and two stylesheet syntaxes. The cut keeps each of those eight combinations. [Pinned test](https://github.com/webpack/sass-loader/blob/bc841d784af64ccb1045847854a8073f174654cf/test/sassOptions-option.test.js#L22-L70) · [Compiler matrix](https://github.com/webpack/sass-loader/blob/bc841d784af64ccb1045847854a8073f174654cf/test/helpers/getImplementationsAndAPI.js#L40-L62)

| What the test name describes | Options actually passed | Change |
| --- | --- | --- |
| [Empty Sass options](https://github.com/webpack/sass-loader/blob/bc841d784af64ccb1045847854a8073f174654cf/test/sassOptions-option.test.js#L52-L70) | `sassOptions: {}` | Keep all eight cases |
| [Ignore a URL](https://github.com/webpack/sass-loader/blob/bc841d784af64ccb1045847854a8073f174654cf/test/sassOptions-option.test.js#L118-L136) | `sassOptions: {}` | Remove eight repeats |
| [Set indentation width](https://github.com/webpack/sass-loader/blob/bc841d784af64ccb1045847854a8073f174654cf/test/sassOptions-option.test.js#L239-L258) | `sassOptions: {}` | Remove eight repeats |
| [Set line endings](https://github.com/webpack/sass-loader/blob/bc841d784af64ccb1045847854a8073f174654cf/test/sassOptions-option.test.js#L282-L301) | `sassOptions: {}` | Remove eight repeats |

For each combination, the surviving test starts a new webpack compiler with caching off. It compiles the same stylesheet through webpack and directly with Sass, then compares the CSS. It also checks saved snapshots of the CSS, warnings, and errors. All 72 removed snapshot values matched the corresponding retained values byte for byte. [Compiler setup](https://github.com/webpack/sass-loader/blob/bc841d784af64ccb1045847854a8073f174654cf/test/helpers/getCompiler.js#L64-L99) · [Direct Sass compilation](https://github.com/webpack/sass-loader/blob/bc841d784af64ccb1045847854a8073f174654cf/test/helpers/getCodeFromSass.js#L170-L180) · [All snapshot comparisons](snapshots.json)

The empty object left one gap visible in the test names. To test how the loader handles a caller-supplied URL, a case must pass a conflicting URL and check that Sass uses the stylesheet’s actual URL. The two formatting cases contain comments that the modern Sass API does not support those options. [URL handling](https://github.com/webpack/sass-loader/blob/bc841d784af64ccb1045847854a8073f174654cf/src/utils.js#L302-L309)

## Would the shorter suite catch a bug?

We changed the loader to compress CSS by default in development. Webpack produced compressed CSS while direct Sass compilation still produced expanded CSS. Before the cut, all 32 affected cases failed at their CSS comparison. After the cut, all eight survivors failed at the same comparison. When we restored the loader, all 96 cases passed, with zero skips. [Bug introduced for the test](regression.patch) · [Results by assertion](proof.json) · [Native test reports](native-reports.zip)

## Timing the full test file

All eight accepted pairs finished sooner after the cut. Median wall time fell from 5.002 seconds to 4.113 seconds. The difference was 0.889 seconds, or 17.77%. Each trial timed a new native Node test process from start through exit. It used the upstream snapshot setup and the complete test file as its only input. We used the TAP reporter so we could verify all test names and results. The timer excluded installation, patch application, report parsing, and the fault runs. [All trials](timings.json) · [Timing reports](timing-reports.zip)

One warmup per version preceded the trials. We excluded the first pair before analysis because an unrelated build stopped near the first warmup. Its timings remain in the data. We ran a replacement pair in the same order. Across the eight accepted pairs, each version ran first four times.

| Accepted pair | First | Original (s) | Pruned (s) | Saved (s) |
| ---: | --- | ---: | ---: | ---: |
| 1 | Pruned | 4.990 | 4.122 | 0.868 |
| 2 | Original | 5.025 | 4.060 | 0.965 |
| 3 | Pruned | 5.194 | 4.143 | 1.050 |
| 4 | Original | 4.968 | 4.112 | 0.856 |
| 5 | Pruned | 4.996 | 4.102 | 0.894 |
| 6 | Original | 5.003 | 4.141 | 0.862 |
| 7 | Pruned | 5.001 | 4.114 | 0.887 |
| 8 | Original | 5.150 | 4.108 | 1.042 |

## Reproduce the experiment

We tested Sass Loader 17.1.1 at commit `bc841d7` on macOS with Apple silicon, Node 24.23.0, webpack 5.113.0, Dart Sass 1.99.0, and Sass Embedded 1.99.0. Upstream’s nine CI test jobs passed on the pinned original commit, across macOS, Linux, and Windows with Node 22, 24, and 26. The timing results in this report cover the local run. [Pinned source](https://github.com/webpack/sass-loader/tree/bc841d784af64ccb1045847854a8073f174654cf) · [Upstream CI](https://github.com/webpack/sass-loader/actions/runs/44740426773) · [CI configuration](https://github.com/webpack/sass-loader/blob/bc841d784af64ccb1045847854a8073f174654cf/.github/workflows/nodejs.yml#L61-L94)

From this case study directory, run the commands below with Node 24.23.0 and Python 3.10 or later. Each run writes to a new directory and reverses the patches it applied. [Reproduction script](run.py)

```sh
case_dir="$PWD"
trial_dir="$(mktemp -d)"
git clone --filter=blob:none https://github.com/webpack/sass-loader.git "$trial_dir/sass-loader"
cd "$trial_dir/sass-loader"
git checkout --detach bc841d784af64ccb1045847854a8073f174654cf
npm ci --ignore-scripts --no-audit --no-fund
python3 "$case_dir/run.py" "$PWD" "$trial_dir/proof"
python3 "$case_dir/run.py" "$PWD" "$trial_dir/timing" --timing
```

npm recorded 20,930,813 downloads of sass-loader in the week ending December 6, 2026. The patch files contain MIT-licensed excerpts from webpack/sass-loader. [npm downloads](https://api.npmjs.org/downloads/point/2026-11-30:2026-12-06/sass-loader) · [Upstream license](LICENSE.txt)
