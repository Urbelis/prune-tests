# One Excalidraw cursor test caught three faults

Prune Tests flagged a shared assertion in two cursor tests. The first, “sends the first move right away,” checked that the first position went out immediately with the correct coordinates and timestamp. The second, “drops pending samples on reset,” checked that a queued second move never went out. [First movement](https://github.com/excalidraw/excalidraw/blob/02fbf77ded170d9405ca7c4b94f30c4652d8278a/packages/excalidraw/tests/pointerBatcher.test.ts#L35-L39) · [Reset](https://github.com/excalidraw/excalidraw/blob/02fbf77ded170d9405ca7c4b94f30c4652d8278a/packages/excalidraw/tests/pointerBatcher.test.ts#L272-L280)

We moved the first movement and both of its assertions into the reset test. The combined test starts at x = 10, moves another 10 pixels after 20 milliseconds, and resets before the queued sample goes out. We introduced three faults separately. [Movement and delivery](https://github.com/excalidraw/excalidraw/blob/02fbf77ded170d9405ca7c4b94f30c4652d8278a/packages/excalidraw/pointerBatcher.ts#L120-L146) · [Reset implementation](https://github.com/excalidraw/excalidraw/blob/02fbf77ded170d9405ca7c4b94f30c4652d8278a/packages/excalidraw/pointerBatcher.ts#L226-L239)

| Product change | What failed in the original and combined tests |
| --- | --- |
| Delay the first movement | The test expected one immediate delivery and saw none. |
| Record the wrong first coordinate | The first sample contained x = 11 instead of x = 10. |
| Send the queued movement during reset | The test expected one delivery and counted two. |

All 15 original cases and all 14 revised cases passed on healthy code. Each fault run targeted the affected case. After restoring the module, we reran all 14 revised cases. We used Vitest 3.0.6 in an isolated Node environment with the upstream cursor module and test file. [Nine Vitest runs](runs.json)
