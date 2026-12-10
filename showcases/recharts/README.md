# Five fewer animation tests in Recharts

Five complete animation test files went from 110 passing tests to 105. The median time for the five files fell from 3.706 s to 3.407 s, an 8.1% saving across eight paired local runs. The reduced suite finished sooner in seven pairs. [Eight timing pairs and warmups](timings.json)

Prune Tests found the same pattern in Bar, Funnel, Line, Pie, and RadialBar. Both tests in each pair hid a chart element 30% through an animation and checked that its SVG shapes disappeared. The longer test also showed the element again and checked that the animation restarted. We kept the longer test for each chart type. [Bar test pair](https://github.com/recharts/recharts/blob/cb0226b4bbe51645348a9a3d5f7afa8d17f9e8fc/test/cartesian/Bar.animation.spec.tsx#L531-L570) · [All five pairs](pairs.json) · [Test patch](five-cuts.patch)

## What the surviving tests caught

We temporarily made Recharts ignore an explicit `hide` prop. Every chart element stayed visible after the click. Both tests in each of the five pairs caught the change. After the cuts, all five survivors failed on the same assertions, and five neighboring visibility checks passed. This was one shared regression across five chart types. [Original prop handling](https://github.com/recharts/recharts/blob/cb0226b4bbe51645348a9a3d5f7afa8d17f9e8fc/src/util/resolveDefaultProps.tsx#L39-L47) · [Injected change](hide-default.patch) · [Native results](native-results.json)

We timed the full local Vitest command with one worker in jsdom, a simulated browser environment. One warmup per version preceded the eight pairs. Run order alternated, with the same checkout, dependencies, and caches throughout. The timings cover these five files. [Vitest configuration](https://github.com/recharts/recharts/blob/cb0226b4bbe51645348a9a3d5f7afa8d17f9e8fc/vitest.config.mts#L15-L70) · [Upstream license for patch excerpts](LICENSE)
