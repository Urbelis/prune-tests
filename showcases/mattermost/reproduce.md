# Reproduce the Mattermost showcase

The recorded run used Mattermost Team Edition 11.1.1, e2e 0.26.1, its web engine 0.17.2, and Prune Tests 0.4.1 at `3189008`. We ran Chromium on macOS ARM64 with Node 25.9.0. Docker ran the Linux ARM64 Mattermost release and PostgreSQL. The fixture script also lists the AMD64 release checksum. We tested the ARM64 setup. [Prune Tests revision](https://github.com/Urbelis/prune-tests/tree/31890087d6cd6d5097018cdeb91ceacf563347ee) · [Mattermost revision](https://github.com/mattermost/mattermost/tree/317025c411ec8c34381fdd4f137a17c63895a4f2)

## Run the generated tests and scan them

From the Prune Tests repository root, install its dependencies. Use a fresh directory for the generated suite so the scanner sees only the files under review. Use Git, npm, Bash, Python 3, and Docker with a Linux engine. e2e requires Node 22.22.3 or later on the 22.x line, or Node 24.8.0 or later.

```sh
npm ci --ignore-scripts
scanner="$PWD/scripts/scan.mjs"
showcase="$PWD/showcases/mattermost"
suite=$(mktemp -d)
cp -R "$showcase/tests" "$showcase/e2e.config.ts" "$showcase/package.json" "$showcase/package-lock.json" "$suite/"
MATTERMOST_PORT=18066 bash "$showcase/start-fixture.sh"
cd "$suite"
git init -q -b chore/mattermost-replay
git add tests e2e.config.ts package.json
git -c user.name=Replay -c user.email=replay@example.invalid -c commit.gpgSign=false commit -qm 'Original generated suite'
npm ci
export APP_URL='http://127.0.0.1:18066'
export MM_PASSWORD='PruneDemo42!'
npx e2e run --workers 1 --retries 0 --action-timeout 5000 --reporter list,junit --output measurements/original
```

The fixture creates a local team named `prune-demo` and a test member named `prune-member`. The password above belongs to that disposable account. The setup script prints the fixture directory at startup.

```sh
index=$(mktemp -d)/index.json
node "$scanner" index --repo . --out "$index"
node "$scanner" query --index "$index" --view inventory --details
node "$scanner" query --index "$index" --view candidates
node "$scanner" query --index "$index" --view warnings
```

The original inventory contains seven declarations and labels the runner `unknown`. Both candidate and warning views are empty. Apply the showcase patch and run the six-test suite.

```sh
git apply "$showcase/combine-recovery.patch"
npx e2e run --workers 1 --retries 0 --action-timeout 5000 --reporter list,junit --output measurements/combined
```

## Try the three product faults

Use the same fixture on port 18066. The script checks the original bundle hash before editing the recovery form. It restarts Mattermost after each edit and checks the JavaScript served over HTTP. All changes apply to the temporary local release.

The following Bash block runs both suites on each fault. Each run must exit with status 1 and produce one failed assertion. The final two runs use the restored app. The JSON reports name the failed test, locator, and observed result.

```bash
(
  set -eu
  restore() { python3 "$showcase/recovery-fault.py" restore; }
  trap restore EXIT
  for fault in heading email validation; do
    python3 "$showcase/recovery-fault.py" "$fault"
    for variant in original combined; do
      git show HEAD:tests/account-access.spec.ts > tests/account-access.spec.ts
      if [ "$variant" = combined ]; then git apply "$showcase/combine-recovery.patch"; fi
      output="measurements/$fault-$variant"
      status=0
      npx e2e run --workers 1 --retries 0 --action-timeout 5000 --reporter list,junit --output "$output" || status=$?
      test "$status" -eq 1
      python3 - "$output/report.json" "$fault" <<'PY'
import json, sys
with open(sys.argv[1]) as source:
    run = json.load(source)['run']
failed = [case for case in run['results'] if case['status'] == 'failed']
assert run['summary']['passed'] + 1 == run['summary']['selected']
assert len(failed) == 1
error = failed[0]['attempts'][0]['error']
expected = {'heading': 'Password Reset', 'email': 'editable', 'validation': 'Please enter a valid email address.'}
assert error['code'] == 'ASSERTION_FAILED' and expected[sys.argv[2]] in error['message']
print(error['message'])
PY
    done
  done
  restore
  trap - EXIT
  for variant in original combined; do
    git show HEAD:tests/account-access.spec.ts > tests/account-access.spec.ts
    if [ "$variant" = combined ]; then git apply "$showcase/combine-recovery.patch"; fi
    npx e2e run --workers 1 --retries 0 --action-timeout 5000 --reporter list,junit --output "measurements/restored-$variant"
  done
)
```

For timings, use healthy Mattermost and run four pairs. Start with the original suite in pairs one and three. Start with the combined suite in pairs two and four. Read `run.durationMs` from each `report.json` and take the median for each suite. The JUnit `time` field measures a different interval.

The evidence archive contains the full JSON and JUnit reports for the sixteen measured runs. The six expected failures also include browser screenshots and the visible elements at failure. The archive groups files by suite variant and run. [Download the reports](evidence/browser-reports.zip)

## Stop the fixture

Remove the two containers and their private network. The database is temporary. To reclaim the downloaded release files, remove the fixture directory printed by the setup script.

```sh
docker rm -fv prune-mm-18066-app prune-mm-18066-db
docker network rm prune-mm-18066
```
