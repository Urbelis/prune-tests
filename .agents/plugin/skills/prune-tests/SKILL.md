---
name: prune-tests
description: Find duplicated JavaScript and TypeScript tests, review backend rules exercised through a web UI, and verify proposed cuts with Jest reports.
---

Use `scan_tests` for duplicate candidates and `verify_fault` for evidence from two Jest runs. Compare setup, inputs, and assertions before recommending a cut. For a service rule tested through a browser, identify the service coverage and the browser behavior that must survive.

For the full inventory, an edit check, or a Jest cut plan, prepare the command-line tools. Set `plugin_dir` to the absolute plugin root, two directories above this file. The directory package includes the runtime. A Git marketplace install retrieves the same command-line tools from the public release.

```sh
set -e
skill_dir="$(mktemp -d "${TMPDIR:-/tmp}/prune-tests.XXXXXXXX")"
if [ -d "$plugin_dir/runtime" ]; then
  cp -R "$plugin_dir/runtime/." "$skill_dir/"
else
  git clone --quiet --depth 1 --branch v0.1.2 https://github.com/Urbelis/prune-tests.git "$skill_dir"
  test "$(git -C "$skill_dir" rev-parse HEAD)" = "56a95a00d00406585ad684bd00125bc4aa7bc6d3"
fi
(cd "$skill_dir" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
printf '%s\n' "$skill_dir"
```

On Windows, use the same Git and npm commands with a new temporary directory and the equivalent copy and revision checks. Read `SKILL.md` in the printed directory. Use that directory as `<skill-dir>` in the workflow. Run the scanner from the user's Git checkout.
