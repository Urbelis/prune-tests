<img src="assets/prune-tests.png" width="100" alt="Prune Tests logo: three offset pyramid tiers">

# Prune tests

Find overlapping test behavior, review service rules exercised through a browser, and check which tests still catch a defect after a cut.

![Five E2E checks move to unit tests and seven to integration. The pyramid ends with 3 E2E, 17 integration, and 105 unit checks.](assets/test-pyramid.gif)

In this example, 12 of 15 end-to-end tests exercise behavior that a lower layer can verify. Five move to unit tests and seven to integration. Three stay end to end. The suite keeps all 125 checks.

## Install

The scanner uses Node.js 20 or later and the TypeScript parser shipped with the skill. The Jest report checkers use Python 3. Run the following commands from a clone of this repository.

```sh
skill_dir="${CODEX_HOME:-$HOME/.codex}/skills/prune-tests"
mkdir -p "$skill_dir/scripts" "$skill_dir/agents" "$skill_dir/assets"
cp SKILL.md package.json package-lock.json "$skill_dir/"
cp scripts/*.mjs scripts/*.py "$skill_dir/scripts/"
cp agents/openai.yaml "$skill_dir/agents/"
cp assets/prune-tests.png "$skill_dir/assets/"
(cd "$skill_dir" && npm ci --omit=dev --ignore-scripts)
```

Open a new chat and ask `$prune-tests` to audit a repository.

## Scan a checkout

```sh
index_dir=$(mktemp -d)
node "$skill_dir/scripts/scan.mjs" index --repo . --out "$index_dir/index.json"
node "$skill_dir/scripts/scan.mjs" query --index "$index_dir/index.json" --view candidates
node "$skill_dir/scripts/scan.mjs" query --index "$index_dir/index.json" --view inventory
```

The scanner reads tracked JavaScript and TypeScript. Its output can contain private paths and test titles. The candidate view locates shared registrations and repeated statements or assertions. Compare setup and inputs before removing a case. Use the inventory view to find browser checks whose outcome is decided by a service.

This query finds request or response waits around a navigation.

```sh
node "$skill_dir/scripts/scan.mjs" query --index "$index_dir/index.json" --kind observed-navigation
```

A reload can prove that the page asks for a resource again. Keep its caller and rendered assertions. Arm the same request or response wait, perform the reload, then await the match. Use the candidate’s `editBoundary` to locate possible mock comparisons. Trace their expected status and values to the active route fixture at every call site before removing them.

Apply the proposed cut in a checkout of the indexed revision. Pass the original index, the candidate’s test path, and the reported call line to the checker.

```sh
node "$skill_dir/scripts/scan.mjs" check-edit --index "$index_dir/index.json" \
  --repo "$edited_checkout" --path "$candidate_path" --line "$call_line"
```

The check compares the actual patch against the allowed removals. Run the edited browser test with the refetch suppressed to confirm the retained observation still fails.

## Verify a cut or a deliberate fault

Capture each Jest run with `jest --json --outputFile=<file>`. Run the checkers from the reported checkout or pass the corresponding checkout roots.

```sh
python3 "$skill_dir/scripts/check_cuts.py" --before before.json --after after.json --plan cuts.json
python3 "$skill_dir/scripts/check_fault.py" --help
```

The cut checker verifies that a named survivor passed after the change. The fault checker verifies a single expected failure from its suite, test name, source line, and diagnostic. Use `--matcher` for a native Jest matcher or `--query-error` for a Testing Library query failure. If the stack omits the query name, pass `--query-error missing` or `--query-error multiple` to verify the error category and source line. See the command help for the exact message format.

[Runnable coverage examples](tests/test_pruning_examples.py)
