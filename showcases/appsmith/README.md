# Removing a duplicate delayed-alert test in Appsmith

Prune Tests v0.4.1 flagged cases #3 and #5 in Appsmith’s timer spec. Each created a JavaScript object that resolved a promise after three seconds and called `showAlert`. Both tests then searched the page for `resolved`. We ran Cypress 13.13.0 on macOS against an isolated Linux instance of Appsmith Community Edition. The app and the tests came from the same commit. [Original Appsmith tests](https://github.com/appsmithorg/appsmith/blob/a1abc1fa2d1ebc0fb1dc3854379a7e9141de78f8/app/client/cypress/e2e/Regression/ServerSide/JsFunctionExecution/SetTimeout_spec.ts#L74-L150)

## What did the remaining test catch?

We changed the app to leave the Run button busy after the JavaScript function finished. Both original tests failed at the spinner check. We deleted #5 and ran #3 again. It failed at the same check and passed after we restored the app. [Appsmith’s Run state handler](https://github.com/appsmithorg/appsmith/blob/a1abc1fa2d1ebc0fb1dc3854379a7e9141de78f8/app/client/src/ce/reducers/entityReducers/jsActionsReducer.tsx#L277-L296)

We then made the app display an empty alert. Both original tests passed. Cypress had searched the whole page and found the literal `"resolved"` in the JavaScript editor. [Screenshot of the empty alert and the editor text](blank-alert.png) · [Appsmith’s alert renderer](https://github.com/appsmithorg/appsmith/blob/a1abc1fa2d1ebc0fb1dc3854379a7e9141de78f8/app/client/src/sagas/ActionExecution/ShowAlertActionSaga.ts#L26-L42)

We limited the assertion to `div.Toastify__toast`. Both cases now failed on the empty alert. With #5 removed, #3 failed on each fault separately and passed on the restored app. The patch changes that one assertion and removes #5. [Tested patch](appsmith-delayed-alert.patch)

## How much time did the cut save?

| App state and assertion | Both cases | Only #3 | Time saved | Outcome in both versions |
| --- | ---: | ---: | ---: | --- |
| Healthy app, search inside the alert | 38.121 s | 25.434 s | 12.687 s (33.3%) | Passed on the displayed alert |
| Blank alert, search inside the alert | 158.668 s | 86.306 s | 72.362 s (45.6%) | Failed on the missing message |
| Stuck Run button, original assertion | 61.694 s | 37.218 s | 24.476 s (39.7%) | Failed at the spinner check |

Each row compares the same assertion on the same product state. The times include setup inside the focused Cypress spec. Each version ran once on the local runner with retries disabled. In the healthy two-case run, #5 itself took 11.952 seconds. On the blank alert, each failing case waited 60 seconds for the missing message. [Timings for all eleven runs](timings.json)

## Inspect the evidence

The archive contains the scanner’s before-and-after finding, the Appsmith build identifier, and the original Cypress records for all eleven runs. Each run has a JUnit report (`mocha.xml`) and a browser record (`observations.json`) showing which element matched. Compare `toast-baseline-pair` with `toast-restored-cut` for the healthy timings. Open `alert-fault-pair/observations.json` under `runs/` to see the editor match and the empty alert. [Download the Cypress reports and browser records](cypress-reports.zip)

The patch is a proposed change to Appsmith’s test source. Appsmith’s source is copyright 2021 Appsmith Inc. [Appsmith license](APPSMITH-LICENSE.txt)
