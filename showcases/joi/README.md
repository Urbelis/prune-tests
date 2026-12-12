# Seven repeated schema tests in Joi

Prune Tests found seven pairs that used the same schema, input, and expected result. Five pairs tested the JSON Schema exporter. The other two tested a string-pattern round trip and the values accepted by a default array schema. With one test from each pair, the three complete files went from 368 passing tests to 361. [All seven pairs at the tested revision](summary.json) · [Test patch](cuts.patch)

The December 12 upstream pull request covers the two duplicate cases for one-sided conditions. Both retained cases caught a missing fallback. The full Lab suite passed with 1,846 cases before the change and 1,844 after it. [Joi PR #3184](https://github.com/hapijs/joi/pull/3184)

## What the surviving tests caught

Joi can export a condition that defines only a “then” branch or only an “otherwise” branch. Either condition needs a fallback. We temporarily removed that fallback from the exporter. Both surviving tests caught the missing empty object in the exported `anyOf` array. The two removed copies also failed when present. A neighboring test with both branches still passed. [Surviving conditions](https://github.com/hapijs/joi/blob/7cfb3ce20017a4289f7efdcd8803625d4be889df/test/json-schema.js#L22-L50) · [Exporter helper](https://github.com/hapijs/joi/blob/7cfb3ce20017a4289f7efdcd8803625d4be889df/test/helper.js#L128-L148) · [Injected change](fault.patch)

We used Joi 18.3.2 and its Lab 26.0.1 test runner. All 361 remaining tests passed after we restored the exporter. The injected change exercised two of the seven pairs. The trial measured test outcomes only. [Four native Lab reports](reports.zip) · [Upstream license for patch excerpts](LICENSE.md)
