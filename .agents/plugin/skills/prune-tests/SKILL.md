---
name: prune-tests
description: Find duplicate JS/TS tests, review end-to-end and integration checks for lower test layers, and verify proposed cuts with Jest reports.
---

Use `scan_tests` on the selected checkout or files. Compare setup, inputs, and outcomes. A `layer-overlap` row identifies a possible lower test. A `layer-review` row suggests a replacement to find or write. Move isolated rules to unit tests and interactions between components to integration tests. Keep distinct browser or integration wiring. Before a cut, confirm both tests catch the same fault and pass after restoration. Use `verify_fault` for the surviving Jest assertion.

For a full repository audit, run the bundled scanner. Set `plugin_dir` to the absolute plugin root that contains `plugin.json`. From the user's checkout, run:

```sh
node "$plugin_dir/server/index.cjs" scan index --repo .
node "$plugin_dir/server/index.cjs" scan query --index "<returned indexPath>" --view inventory
```

Page through the inventory and inspect browser and integration suites even when no pair appears. For an `observed-navigation` edit, keep the observer, action, completion, and rendered behavior. Remove only comparisons traced to the active mock. Use the bundled `scan check-edit` command to check the patch. Run `python3 "$plugin_dir/server/check_cuts.py" --help` for Jest cut plans.
