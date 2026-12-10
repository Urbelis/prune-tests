# One React Hook Form test caught the same field swap bug

Prune Tests flagged “swap into pointed position” and “swap data order” because they had identical bodies. Each started with one field, appended a second, swapped their positions, and checked both IDs and values. The test setup reset the ID counter before each case. [Setup and both tests](https://github.com/react-hook-form/react-hook-form/blob/6a251d19a2c236011689861885c402cea5b60e0c/src/__tests__/useFieldArray/swap.test.tsx#L18-L77)

We changed the hook in a local copy so it swapped the field IDs but left the values in their original order. Both tests caught the mismatch. We removed “swap data order” and reran the file with the same fault. The remaining test still caught it at line 46. Prune Tests verified the failed assertion and its restored pass from the Jest reports. [Swap implementation](https://github.com/react-hook-form/react-hook-form/blob/6a251d19a2c236011689861885c402cea5b60e0c/src/useFieldArray.ts#L280-L287) · [Surviving assertion](https://github.com/react-hook-form/react-hook-form/blob/6a251d19a2c236011689861885c402cea5b60e0c/src/__tests__/useFieldArray/swap.test.tsx#L42-L49)

All 12 tests in the field-array swap file passed before the change. All 11 remaining tests passed after we restored the hook. We used Jest 30.4.2 with the project’s web test configuration. [Four Jest runs](runs.json)
