import assert from 'node:assert/strict'
import test from 'node:test'
import { verifyStrykerCut } from '../scripts/stryker-cut.mjs'
import { strykerTestKey } from '../scripts/stryker-report.mjs'

const cut = { path: 'a.test.ts', name: 'handles a missing alias' }
const keep = { path: 'a.test.ts', name: 'rejects an unknown ID' }
const other = { path: 'b.test.ts', name: keep.name }
const source = 'export const value = true'
function mutantKey(column) {
  return JSON.stringify(['a.ts', 1, column, 1, column + 1, 'BooleanLiteral', 'false'])
}
const targets = [mutantKey(1), mutantKey(2), mutantKey(3)]
function report(identities, firstId) {
  const tests = new Map()
  const mutants = new Map(targets.map((key, index) => [key, { id: String(firstId + index), status: 'Killed', killers: new Set() }]))
  for (const identity of identities) {
    const key = strykerTestKey(identity)
    const kills = identity.path === other.path ? [targets[0], targets[2]] : targets.slice(0, 2)
    tests.set(key, { ...identity, kills: new Set(kills) })
    for (const fingerprint of kills) mutants.get(fingerprint).killers.add(key)
  }
  for (const mutant of mutants.values()) if (!mutant.killers.size) mutant.status = 'Survived'
  return {
    frameworkVersion: '8.7.1', sources: new Map([['a.ts', source]]),
    config: { testRunner: 'jest', disableBail: true, coverageAnalysis: 'perTest', incremental: false, jest: { configFile: 'jest.config.cjs' } },
    mutants, tests,
  }
}
function reports() {
  return [report([cut, keep, other], 4), report([other, keep], 60)]
}

test('verifies a single removal and names an exclusive witness by its original report ID', () => {
  const [before, after] = reports()
  after.config.jsonReporter = { fileName: 'reports/second.json' }
  after.config.reporters = ['json', 'progress']
  const result = verifyStrykerCut(before, after, cut, keep)
  assert.equal(result.verified, true)
  assert.deepEqual(result.reasons, [])
  assert.deepEqual(result.counts.before, { tests: 3, mutants: 3, killed: 3 })
  assert.deepEqual(result.counts.after, { tests: 2, mutants: 3, killed: 3 })
  assert.deepEqual(result.witness, {
    mutantId: '5', path: 'a.ts', mutatorName: 'BooleanLiteral',
    location: { start: { line: 1, column: 2 }, end: { line: 1, column: 3 } }, uniqueSurvivingKiller: true,
  })
})

test('returns a shared witness when other retained tests kill every candidate mutant', () => {
  const tests = [cut, keep, { path: cut.path, name: 'a third case' }]
  const result = verifyStrykerCut(report(tests, 0), report(tests.slice(1), 10), cut, keep)
  assert.equal(result.verified, true)
  assert.equal(result.witness.uniqueSurvivingKiller, false)
  assert.equal(result.witness.mutantId, '0')
})

test('requires a nonempty equal baseline signature and exact file and full title', () => {
  const [before, after] = reports()
  const mismatches = [[cut, other], [other, keep], [{ ...cut, path: 'b.test.ts' }, keep], [cut, { ...keep, name: 'unknown ID' }]]
  for (const [removed, survivor] of mismatches) {
    assert.equal(verifyStrykerCut(before, after, removed, survivor).verified, false)
  }
  before.tests.get(strykerTestKey(cut)).kills.clear()
  before.tests.get(strykerTestKey(keep)).kills.clear()
  const result = verifyStrykerCut(before, after, cut, keep)
  assert.equal(result.differences.baselinePair.count, 1)
  assert.equal(result.witness, undefined)
})

test('refuses a second removal, an added case, and the original suite with both named tests', () => {
  const [before] = reports()
  for (const [identities, kind] of [
    [[other], 'missingRetainedTest'],
    [[keep, other, { path: 'extra.test.ts', name: 'extra' }], 'addedTest'],
    [[cut, keep, other], 'cutStillPresent'],
  ]) {
    const result = verifyStrykerCut(before, report(identities, 80), cut, keep)
    assert.equal(result.verified, false)
    assert.equal(result.differences[kind].count, 1)
  }
})

test('detects changed killers on a third test even when the pair and every mutant status match', () => {
  const [before, after] = reports()
  const name = strykerTestKey(other)
  after.tests.get(name).kills.delete(targets[0])
  after.mutants.get(targets[0]).killers.delete(name)
  const result = verifyStrykerCut(before, after, cut, keep)
  assert.equal(result.verified, false)
  assert.deepEqual(result.differences.retainedKills.examples, [other])
  assert.equal(result.counts.before.killed, result.counts.after.killed)
})

test('compares source contents, configuration, framework version, fingerprints, and all statuses', () => {
  const [before, after] = reports()
  after.frameworkVersion = '9.0.0'
  after.config.jest.configFile = 'different.cjs'
  after.sources.set('a.ts', 'export const value = false')
  after.mutants.get(targets[0]).status = 'RuntimeError'
  after.mutants.set(mutantKey(9), after.mutants.get(targets[2]))
  after.mutants.delete(targets[2])
  const result = verifyStrykerCut(before, after, cut, keep)
  assert.equal(result.verified, false)
  for (const kind of ['frameworkVersion', 'runOptions', 'mutatedSources', 'missingMutant', 'addedMutant', 'mutantStatus'])
    assert.equal(result.differences[kind].count, 1, kind)
})

test('counts all differences while limiting the returned examples', () => {
  const extras = Array.from({ length: 12 }, (_, index) => ({
    path: 'many.test.ts', name: index === 0 ? 'long title '.repeat(400) : String(index),
  }))
  const before = report([cut, keep, ...extras], 1)
  const after = report([keep], 1)
  const result = verifyStrykerCut(before, after, cut, keep)
  assert.equal(result.differences.missingRetainedTest.count, 12)
  const { examples } = result.differences.missingRetainedTest
  assert.equal(examples.length, 5)
  assert.equal(examples[0].truncated, true)
  assert.equal(examples[0].preview.length, 1024)
})

test('rejects invalid selectors as input errors', () => {
  const [before, after] = reports()
  for (const selector of [{ ...cut, line: 5 }, { ...cut, path: '../a.test.ts' }, { ...cut, name: ' ' }, cut]) {
    assert.throws(() => verifyStrykerCut(before, after, cut, selector))
  }
})
