# Vinted

Prune Tests helped cut **406 tests** at Vinted, including **404 Jest tests** and **2 Playwright tests**. Files with cuts went from 4,595 registered tests to 4,189.

| Benchmark | Median time saved | Paired runs |
| --- | ---: | ---: |
| Full Jest suite | 2.98% | 4 |
| First local Playwright replay | 3.49% | 4 |
| Second local Playwright replay | 18.64% | 8 |

The full Jest suite passed before and after pruning in every pair. The Playwright replays measured the two browser changes separately. Test outcomes differed between the full browser runs, so a suite-wide Playwright saving remains unconfirmed.

## Static browser review

We compared both scanner versions against the same 44 manually reviewed Playwright cases. Each case had an assertion that could move to a component or integration test. The scanner went from flagging 2 of those cases to flagging all 44. The updated scanner passed all 7 control checks. The review used source code alone.
