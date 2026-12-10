// @ts-check

import { isDeepStrictEqual } from 'node:util'
import { StrykerReportError, strykerTestKey } from './stryker-report.mjs'

/** @typedef {import('./stryker-report.mjs').StrykerReport} StrykerReport */
/** @typedef {import('./stryker-report.mjs').StrykerTest} StrykerTest */

const nonExecutionOptions = new Set([
  'allowConsoleColors', 'cleanTempDir', 'clearTextReporter', 'configFile', 'dashboard', 'eventReporter',
  'fileLogLevel', 'force', 'htmlReporter', 'incrementalFile', 'jsonReporter', 'logLevel',
  'progressBar', 'reporters', 'tempDirName', 'thresholds',
])

/** @param {StrykerTest} selector */
function selectorKey(selector) {
  if (!selector || Object.keys(selector).length !== 2 ||
      !Object.hasOwn(selector, 'path') || !Object.hasOwn(selector, 'name'))
    throw new StrykerReportError('Identify each test by its path and full name.')
  return strykerTestKey(selector)
}

/** @param {StrykerReport} report */
function summary(report) {
  let killed = 0
  for (const mutant of report.mutants.values()) if (mutant.status === 'Killed') killed++
  return { tests: report.tests.size, mutants: report.mutants.size, killed }
}

/** @param {string} fingerprint */
function mutantLocation(fingerprint) {
  /** @type {[string, number, number, number, number, string, string]} */
  const [path, startLine, startColumn, endLine, endColumn, mutatorName] = JSON.parse(fingerprint)
  return {
    path, mutatorName,
    location: { start: { line: startLine, column: startColumn }, end: { line: endLine, column: endColumn } },
  }
}

/** @param {Set<string>} signature @param {StrykerReport} before @param {StrykerReport} after */
function pickWitness(signature, before, after) {
  let best
  let bestWidth = Infinity
  for (const fingerprint of signature) {
    const mutant = mutantLocation(fingerprint)
    const { start, end } = mutant.location
    const width = start.line === end.line ? end.column - start.column : Infinity
    const baselineMutant = before.mutants.get(fingerprint), retainedMutant = after.mutants.get(fingerprint)
    if (!baselineMutant || !retainedMutant) throw new StrykerReportError('The test references an unknown mutant.')
    const uniqueSurvivingKiller = retainedMutant.killers.size === 1
    if (!best || (uniqueSurvivingKiller && !best.uniqueSurvivingKiller) ||
        (uniqueSurvivingKiller === best.uniqueSurvivingKiller && width < bestWidth)) {
      best = { mutantId: baselineMutant.id, ...mutant, uniqueSurvivingKiller }
      bestWidth = width
    }
  }
  return best
}

/** @param {StrykerReport} before @param {StrykerReport} after @param {StrykerTest} removed @param {StrykerTest} survivor */
export function verifyStrykerCut(before, after, removed, survivor) {
  const removedKey = selectorKey(removed)
  const survivorKey = selectorKey(survivor)
  if (removedKey === survivorKey) throw new StrykerReportError('Choose two different tests for the cut.')
  /** @type {string[]} */
  const reasons = []
  /** @type {Record<string, {count:number, examples:unknown[]}>} */
  const differences = {}
  /** @param {string} kind @param {string} reason @param {unknown} detail */
  function record(kind, reason, detail) {
    if (!differences[kind]) {
      differences[kind] = { count: 0, examples: [] }
      reasons.push(reason)
    }
    const group = differences[kind]
    group.count++
    if (group.examples.length < 5) {
      const sample = JSON.stringify(detail)
      group.examples.push(sample.length <= 1024 ? detail : { truncated: true, preview: sample.slice(0, 1024) })
    }
  }

  const original = before.tests.get(removedKey)
  const retained = before.tests.get(survivorKey)
  if (!original) record('missingBaselineTest', 'The baseline must contain both named tests.', removed)
  if (!retained) record('missingBaselineTest', 'The baseline must contain both named tests.', survivor)
  if (original && retained && (!original.kills.size || !isDeepStrictEqual(original.kills, retained.kills)))
    record('baselinePair', 'The two baseline tests must kill the same nonempty set of mutants.', {
      removed: original.kills.size, survivor: retained.kills.size,
    })
  if (after.tests.has(removedKey)) record('cutStillPresent', 'The removed test still appears in the second report.', removed)
  for (const [key, test] of before.tests) {
    if (key === removedKey) continue
    const other = after.tests.get(key)
    const identity = { path: test.path, name: test.name }
    if (!other) record('missingRetainedTest', 'A test that must survive is missing from the second report.', identity)
    else if (!isDeepStrictEqual(test.kills, other.kills))
      record('retainedKills', 'A retained test killed a different set of mutants.', identity)
  }
  for (const [key, { path, name }] of after.tests) {
    if (!before.tests.has(key)) record('addedTest', 'The second report contains an added test.', { path, name })
  }

  if (before.frameworkVersion !== after.frameworkVersion)
    record('frameworkVersion', 'The reports used different StrykerJS versions.', {
      before: before.frameworkVersion, after: after.frameworkVersion,
    })
  for (const key of new Set([...Object.keys(before.config), ...Object.keys(after.config)])) {
    if (!nonExecutionOptions.has(key) && !isDeepStrictEqual(before.config[key], after.config[key]))
      record('runOptions', 'The reports used different mutation or test settings.', key)
  }
  for (const path of new Set([...before.sources.keys(), ...after.sources.keys()])) {
    if (before.sources.get(path) !== after.sources.get(path))
      record('mutatedSources', 'The set or content of the mutation targets changed.', path)
  }
  for (const [key, mutant] of before.mutants) {
    const other = after.mutants.get(key)
    if (!other) record('missingMutant', 'A baseline mutant is missing from the second report.', mutantLocation(key))
    else if (mutant.status !== other.status)
      record('mutantStatus', 'A mutant changed status between reports.', {
        ...mutantLocation(key), before: mutant.status, after: other.status,
      })
  }
  for (const key of after.mutants.keys()) {
    if (!before.mutants.has(key)) record('addedMutant', 'The second report contains a new mutant.', mutantLocation(key))
  }

  const verified = reasons.length === 0
  return {
    verified, removed, survivor, reasons, differences,
    counts: {
      before: summary(before), after: summary(after),
      removedBaselineKills: original?.kills.size ?? null, survivorBaselineKills: retained?.kills.size ?? null,
    },
    ...(verified && original ? { witness: pickWitness(original.kills, before, after) } : {}),
  }
}
