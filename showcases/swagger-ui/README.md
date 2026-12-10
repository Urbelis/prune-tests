# Swagger UI deep-linking tests

Swagger UI’s complete deep-linking test file took 26.4% less time in local Chromium runs after 28 tests stopped opening their own pages. Median command time fell from 57.42 to 42.28 seconds. The original passed 96 tests and the revised file passed 68. Both skipped the same two upstream cases. [Original run](healthy-base.json) · [Revised run](healthy-after.json) · [Patch](28-cuts.patch)

Prune Tests v0.5.0 indexed 17 test declarations in the file. Playwright expanded them into 98 cases. The scanner reported zero candidate pairs here. A reviewer found the repeated page loads by comparing the functions that generate the operation and tag tests. This was a local experiment on a pinned Swagger UI revision. [Scanner record](source.json) · [Upstream input fixtures](https://github.com/swagger-api/swagger-ui/blob/3ff8bf610f65834bae5df80c2d15c555b229314d/test/e2e-playwright/features/deep-linking.spec.ts#L14-L212)

## What changed

Swagger UI generates deep links to operations and tags in an API document. The original tests often opened the same page several times to inspect the same element. The patch asks several questions on a single page when the starting state, selector, and input match.

| Starting state | Original cases | Revised cases | What the revised test does |
| --- | ---: | ---: | --- |
| Operation on the default page | 20 | 10 | Read the operation ID, click its wrapper, and check the URL fragment. |
| Operation opened by a fragment with document expansion disabled | 20 | 10 | Count open tag sections and open operations on the same page. Both counts must equal one. |
| Tag on the default page | 12 | 4 | Read the link target and tag ID. Collapse the tag, expand it by ID, and check the URL fragment. |

The tests exercise five operation inputs and two tag inputs in each of Swagger 2 and OpenAPI 3. They cover regular names, whitespace, underscores, non-Latin characters, and a missing operation ID. The separate legacy-fragment examples remain. Clicking an operation wrapper and clicking its link still use separate cases. Opening a fragment and reloading immediately also remain separate. [Operation tests](https://github.com/swagger-api/swagger-ui/blob/3ff8bf610f65834bae5df80c2d15c555b229314d/test/e2e-playwright/features/deep-linking.spec.ts#L214-L265) · [Tag tests](https://github.com/swagger-api/swagger-ui/blob/3ff8bf610f65834bae5df80c2d15c555b229314d/test/e2e-playwright/features/deep-linking.spec.ts#L268-L319) · [Before-and-after assertion inventory](equivalence.json)

Two limits matter when interpreting failures. The open-state checks count matches across the page, so they cannot identify which tag or operation opened. A wrong tag ID stops the combined tag test before its first click. Separate tests can give more independent results when several behaviors break at once.

## Fault checks

Each of seven temporary changes broke one product behavior. They changed an operation ID, a tag ID, a tag link target, an open-state class for either element, or the URL fragment set by clicking either element. In all 14 fault runs, the original and revised tests failed at the expected assertion. Neighboring tests passed 16 times across those runs. Each fault ran against a regular Swagger 2 operation or tag. The healthy runs covered all inputs in both API versions. [Faults and assertion failures](fault-controls.json) · [Source patches for each fault](faults/)

## Timings

The revised suite finished sooner in all four pairs. The first run alternated between versions. Each run used one Chromium worker, zero retries, and the complete feature file. The clock included Playwright startup, browser launch, tests, and teardown. Swagger UI’s development and mock API servers were already running. A separate healthy run of each version warmed them first. [Timing data](timings.json)

| Pair | First run | Original | Revised |
| ---: | --- | ---: | ---: |
| 1 | Original | 57.04 s | 42.28 s |
| 2 | Revised | 57.72 s | 42.44 s |
| 3 | Original | 57.36 s | 42.28 s |
| 4 | Revised | 57.48 s | 41.97 s |
| Median | | 57.42 s | 42.28 s |

The 15.14-second difference applies to this file on one machine. The trial used Node 25.9.0, Playwright 1.63.0, and Chromium headless shell 153.0.8010.12 (revision 1243). It used Swagger UI’s webpack server, mock API server, and OAuth setup. [Upstream runner](https://github.com/swagger-api/swagger-ui/blob/3ff8bf610f65834bae5df80c2d15c555b229314d/playwright.config.ts#L36-L93) · [Revision and test fixtures](source.json)

## Reproduce the checks

From the directory that contains this README, run the commands below. The new checkout stays separate from the [replay script](replay.py). Stop any Swagger UI development or mock API servers before replaying the faults so each run serves its own source change.

```sh
EVIDENCE="$(pwd)"
cd "$(mktemp -d)"
git clone --filter=blob:none https://github.com/swagger-api/swagger-ui.git swagger-ui-trial
cd swagger-ui-trial
git checkout --detach 3ff8bf610f65834bae5df80c2d15c555b229314d
npm ci --ignore-scripts --no-audit --no-fund
npx playwright install chromium
python3 "$EVIDENCE/replay.py" . healthy
python3 "$EVIDENCE/replay.py" . faults
```

The replay checks the expected test counts, failing titles, and passing controls. It restores the source between faults. To run one fault, add `--fault tag-href` or another key from the [fault record](fault-controls.json).

For comparable timings, start `npm run e2e:server` and `npm run e2e:mock-api` in two other terminals in the Swagger UI checkout. Wait for webpack to finish building. From the first terminal, run one warmup of each version, then measure four pairs.

```sh
python3 "$EVIDENCE/replay.py" . healthy
python3 "$EVIDENCE/replay.py" . timing --pairs 4 --timings timings-local.json
```

The source excerpts and patch context come from Swagger UI under Apache-2.0. [Upstream commit](https://github.com/swagger-api/swagger-ui/commit/3ff8bf610f65834bae5df80c2d15c555b229314d) · [License](LICENSE) · [Copyright notice](NOTICE)
