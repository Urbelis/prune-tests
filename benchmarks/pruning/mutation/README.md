# Grafana inputs

The five source files come from Grafana commit `0660b0004d9ac23ca44fa73a697c8584a9ae65ff`. They preserve the upstream paths and file contents. Grafana licenses the `packages/grafana-data` directory under Apache 2.0. [Upstream source](https://github.com/grafana/grafana/tree/0660b0004d9ac23ca44fa73a697c8584a9ae65ff/packages/grafana-data) · [License scope](https://github.com/grafana/grafana/blob/0660b0004d9ac23ca44fa73a697c8584a9ae65ff/LICENSING.md)

The reports record experiments with Jest 29.7.0 and StrykerJS 8.7.1 on the two complete test files. Each Stryker run used per-test coverage, ran all selected tests, and disabled incremental reuse. The files retain the native JSON fields. Local paths use `/fixture` for the working copy and `/runtime` for dependencies.

| Run | Inputs |
| --- | --- |
| A | Original source and tests |
| B | Omit the test that starts at line 60 of the plugin ID suite |
| C | Omit the tests that start at lines 29 and 60 |
| D | Use the B test set and the source edit recorded in `reports/D.patch` |
| E | Use the A test set and the source edit recorded in `reports/E.patch` |

The healthy Jest report for B comes from the source restoration after D.
