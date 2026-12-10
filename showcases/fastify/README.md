# Eight repeated tests in Fastify

Prune Tests found eight pairs with identical test bodies. Each pair used the same setup, inputs, and assertions in the same suite. Keeping one test from each pair took six complete files from 231 passing tests to 223. The cuts covered async replies, error types, query schemas, router options, response serialization, and route registration. [All eight pairs at the tested revision](cut-plan.json) · [Test patch](cuts.patch)

## What the surviving test caught

With `ignoreTrailingSlash` enabled, a route registered at `/test` should also answer `/test/`. We temporarily made Fastify ignore that setting. Both original tests got HTTP 200 on the first request, then failed when the trailing-slash request returned 404. After all eight cuts, the surviving test caught the same mismatch. A neighboring test for an unmatched path passed in both versions. [Removed test](https://github.com/fastify/fastify/blob/b7e4b84c2da3f90754907ca86f03b5b224214b38/test/router-options.test.js#L13-L32) · [Surviving test](https://github.com/fastify/fastify/blob/b7e4b84c2da3f90754907ca86f03b5b224214b38/test/router-options.test.js#L527-L546) · [Injected change](fault.patch)

The trial used Node’s test runner on Fastify 6.0.0-alpha.6. All 223 remaining tests passed after we restored the router, with no skips. The injected change exercised one of the eight pairs. The trial measured test outcomes only. [Run results](results.json) · [Fourteen native TAP reports](native-reports.zip) · [Upstream license for patch excerpts](LICENSE)
