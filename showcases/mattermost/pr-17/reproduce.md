# Replay the PR #17 comparison

Use the showcase branch for the experiment files. Use the two pinned Prune Tests revisions for the scanner comparison. The browser fixture requires Docker with a Linux engine, Bash, curl, tar, and SHA-256 tooling. The tests use Node 22.22.3 or later on Node 22, or Node 24.8.0 or later, plus npm, Python 3, Git, and `patch`. We tested on macOS ARM64.

## Compare the scanners

From the Prune Tests repository root, create temporary checkouts for the two revisions. Install each scanner’s locked dependencies.

```sh
repo="$PWD"
show="$repo/showcases/mattermost"
retry="$show/pr-17"
work=$(mktemp -d)
git clone -q --no-checkout "$repo" "$work/base"
git -C "$work/base" checkout -q --detach 31890087d6cd6d5097018cdeb91ceacf563347ee
git clone -q --no-checkout "$repo" "$work/pr17"
git -C "$work/pr17" fetch -q https://github.com/Urbelis/prune-tests.git eff193814a57b23eba2060423d0b5799e918b8cf
git -C "$work/pr17" checkout -q --detach eff193814a57b23eba2060423d0b5799e918b8cf
(cd "$work/base" && npm ci --ignore-scripts)
(cd "$work/pr17" && npm ci --ignore-scripts)
python3 "$retry/compare-scans.py" "$work/base" "$work/pr17" > "$work/scans.json"
```

The script scans a fresh Git snapshot of the original generated suite. It then adds twelve product files from the pinned Mattermost release, checks their hashes, and repeats both scans. The expected counts in all four scans are seven tests, ten assertions, zero automatic candidates, and zero warnings. [Recorded CLI results](evidence/scans.json)

## Run the five component tests

Install the component harness and run it once on the healthy source. Replay the six product changes and pass the PR’s fault verifier to the proof script. It compares each failed test with its restored result.

```sh
(cd "$retry/component" && npm ci && npm test)
(cd "$retry/component" && npm run prove -- --checker "$work/pr17/scripts/check_fault.py")
```

`npm test` downloads and verifies fourteen source files from the pinned release. The harness renders the real React forms in jsdom, uses fixture state for Redux, and replaces unrelated dependencies. The fault script changes only temporary source copies. [Tests, fixtures, and patches](component/README.md)

## Run the browser comparisons

Start the same local Team Edition release. Install the original suite’s dependencies. Set the disposable member password created by the fixture.

```sh
MATTERMOST_PORT=18066 bash "$show/start-fixture.sh"
(cd "$show" && npm ci)
export MM_PASSWORD='PruneDemo42!'
python3 "$retry/browser/replay-browser.py" \
  --project "$show" \
  --original "$show/tests/account-access.spec.ts" \
  --retained "$retry/browser/retained.spec.ts" \
  --recovery-fault "$show/recovery-fault.py" \
  --component-project "$retry/component" \
  --output "$work/browser-rerun"
```

The replay warms the installed runners, alternates the order of four healthy timing pairs, runs the faults one at a time, and restores both product bundles. It saves e2e JSON, JUnit XML, failure screenshots, healthy Jest reports, and elapsed times. On the revised side, the elapsed time includes the two browser cases followed by all five component cases.

The archived browser evidence also includes the previous six-case consolidation rerun and intermediate fault checks. The final replay above is the basis for the reported times. [All executed browser cases](evidence/browser-matrix.json) · [JSON and JUnit reports](evidence/browser-reports.zip)

After the run, use the teardown commands printed by `start-fixture.sh` to remove its two containers, network, and release directory. [Fixture setup](../start-fixture.sh)
