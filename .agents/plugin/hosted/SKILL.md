---
name: prune-tests
description: Find duplicate JS/TS tests, review end-to-end and integration checks for lower test layers, and verify proposed cuts with Jest reports.
---

Call `scan_tests` with the source files the user selected for the hosted service. Compare setup, inputs, and outcomes. A `layer-overlap` row identifies a possible lower test. A `layer-review` row suggests a replacement to find or write. Move isolated rules to unit tests and interactions between components to integration tests. Keep distinct browser or integration wiring. Before a cut, confirm both tests catch the same fault and pass after restoration. Use `verify_fault` for the surviving Jest assertion.

Send only the reports the user selected. If a replacement or fault run is missing, report the move as a proposal and keep the original assertion.
