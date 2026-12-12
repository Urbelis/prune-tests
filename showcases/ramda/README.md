# Four fewer tests across four Ramda functions

Four complete Mocha files went from 65 passing tests to 61. Prune Tests found two identical test bodies and two short tests whose checks also ran at the start of a longer test. We kept one test from each pair and tried five separate changes to Ramda. [Test patch](proposed-cuts.patch) · [Native results and fault edits](runs.json)

| Function | What ran twice | What the surviving test caught |
| --- | --- | --- |
| [clone](https://github.com/ramda/ramda/blob/f4b2e35ff433e18c751326b82acc3c6ab3585e18/test/clone.js#L172-L214) | Cloning the same unsigned 16-bit array | Returning the original array |
| [curry](https://github.com/ramda/ramda/blob/f4b2e35ff433e18c751326b82acc3c6ab3585e18/test/curry.js#L6-L27) | Passing the first argument to a curried function | Requiring an extra argument, or calling the function one argument too early |
| [indexOf](https://github.com/ramda/ramda/blob/f4b2e35ff433e18c751326b82acc3c6ab3585e18/test/indexOf.js#L29-L35) | Finding the first item in the same list | Skipping index zero |
| [sum](https://github.com/ramda/ramda/blob/f4b2e35ff433e18c751326b82acc3c6ab3585e18/test/sum.js#L6-L14) | Adding the same four numbers | Starting the sum at one |

The longer curry test caught both argument-count changes. The shorter test passed when the function ran one argument too early. The trial used Mocha 10.2.0 with the upstream Babel configuration and measured test outcomes only. [Tested revision](https://github.com/ramda/ramda/tree/f4b2e35ff433e18c751326b82acc3c6ab3585e18) · [Upstream license for patch excerpts](LICENSE.txt)

## Upstream pull request

The December 12 replay covered one change in `test/clone.js`. The entire Mocha suite passed with 1,264 cases before the change and 1,263 after it. The retained test caught both faults: a clone that returned the input array and a clone that returned the wrong values. [Ramda PR #3602](https://github.com/ramda/ramda/pull/3602)
