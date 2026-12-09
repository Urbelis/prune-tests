import assert from 'node:assert/strict'
import test from 'node:test'
import { findStrykerCandidates, parseStrykerReport, StrykerReportError, strykerTestKey } from '../scripts/stryker-report.mjs'

const suite = 'test/letters.test.ts', implementation = 'src/letters.ts'
const loc = (a, b) => ({start: {line: 1, column: a}, end: {line: 1, column: b}})
function killed(id, column, killers, coveredBy = killers) {
  return {id, location: loc(column, column + 1), mutatorName: 'StringLiteral', replacement: '',
    static: false, status: 'Killed', testsCompleted: coveredBy.length, killedBy: killers, coveredBy}
}
function rawReport() {
  const tests = ['one', 'two', 'else', 'none'].map((name, i) => ({id: String(i), name: 'letters ' + name}))
  return {
    schemaVersion: '1.0', framework: {name: 'StrykerJS', version: '8.7.1'},
    config: {testRunner: 'jest', disableBail: true, coverageAnalysis: 'perTest', incremental: false, dryRunOnly: false},
    testFiles: {[suite]: {tests}},
    files: {[implementation]: {source: 'abcdefg\n', mutants: [
      killed('10', 1, ['0','1'], ['0','1','2']), killed('11', 2, ['1','0','2']),
      {id: '12', location: loc(3, 4), mutatorName: 'StringLiteral', replacement: '', status: 'Survived',
        testsCompleted: 4, coveredBy: ['0','1','2','3']},
      {id: '13', location: loc(4, 5), mutatorName: 'StringLiteral', replacement: '', status: 'RuntimeError'},
    ]}},
  }
}

test('joins named killers to exact Jest identities and preserves native outcome and original source', () => {
  const report = parseStrykerReport(rawReport())
  const key = strykerTestKey({path: suite, name:'letters one'})
  const identity = JSON.stringify([implementation, 1, 1, 1, 2, 'StringLiteral', ''])
  assert.deepEqual([...report.tests.get(key).kills].sort(), [...report.tests.get(strykerTestKey({path:suite, name:'letters two'})).kills].sort())
  assert.equal(report.mutants.get(identity).id, '10')
  assert.equal(report.mutants.get(identity).killers.has(key), true)
  assert.equal(report.sources.get(implementation), 'abcdefg\n')
  assert.equal(report.frameworkVersion, '8.7.1')
  const result = findStrykerCandidates(report)
  assert.deepEqual(result, {testCount:4, mutantCount:4, groupCount:1, pairCount:1, memberCount:2,
    offset:0, limit:20, more:false, groups:[{groupId:1, testCount:2,pairCount:1,killedMutantCount:2,
      tests:[{path:suite,name:'letters one'}, {path:suite,name:'letters two'}]}]})
})

test('renumbering and reordering the native test IDs and mutant IDs preserves fingerprints and groups', () => {
  const raw = rawReport(), first = parseStrykerReport(raw)
  for (const test of raw.testFiles[suite].tests.reverse()) test.id = 'B' + test.id
  for (const m of raw.files[implementation].mutants.reverse()) {
    m.id = 'B' + m.id
    if (m.killedBy) m.killedBy = m.killedBy.map(id => 'B' + id)
    if (m.coveredBy) m.coveredBy = m.coveredBy.map(id => 'B' + id)
  }
  const next = parseStrykerReport(raw)
  assert.deepEqual(new Set(first.mutants.keys()), new Set(next.mutants.keys()))
  assert.deepEqual(findStrykerCandidates(first), findStrykerCandidates(next))
})

test('static and unfiltered runs can contain skipped tests, with named killers counted among completed tests', () => {
  for (const mode of ['perTest','all','off']) {
    const raw = rawReport()
    raw.config.coverageAnalysis = mode
    for (const mutant of raw.files[implementation].mutants) {
      if (mutant.testsCompleted === undefined) continue
      mutant.static = mode === 'perTest'
      delete mutant.coveredBy
      mutant.testsCompleted = 3 // The fourth test is listed even when Jest skips it.
    }
    assert.equal(findStrykerCandidates(parseStrykerReport(raw)).pairCount, 1)
    raw.files[implementation].mutants[0].testsCompleted = 1
    assert.throws(() => parseStrykerReport(raw), /Incomplete test attribution/)
  }
})

test('per-test name filters can run extra tests and coverage cannot supply missing killers', () => {
  const raw = rawReport(), m = raw.files[implementation].mutants[0]
  m.testsCompleted = 4 // Jest's name pattern can run additional tests.
  assert.equal(findStrykerCandidates(parseStrykerReport(raw)).pairCount, 1)
  m.killedBy = []
  assert.throws(() => parseStrykerReport(raw), /named killers/)
})

test('rejects stale, partial, ambiguous and malformed reports', () => {
  for (const change of [
    r => { r.schemaVersion = '2.0' },
    r => { r.framework.name = 'Stryker.NET' },
    r => { r.config.testRunner = 'vitest' },
    r => { r.config.disableBail = false },
    r => { r.config.incremental = true },
    r => { r.config.dryRunOnly = true },
    r => { delete r.testFiles },
    r => { r.testFiles[suite].tests[1].id = '0' },
    r => { r.testFiles[suite].tests[1].name = 'letters one' },
    r => { r.testFiles['../bad.test.ts'] = {tests:[]} },
    r => { r.files['C:/bad.ts'] = {source:'',mutants:[]} },
    r => { delete r.files[implementation].source },
    r => { const [m] = r.files[implementation].mutants; m.location = loc(1,99) },
    r => { const [m] = r.files[implementation].mutants; m.location = loc(3,1) },
    r => { r.files[implementation].mutants[1].id = '10' },
    r => { r.files[implementation].mutants[1].location = loc(1,2) },
    r => { delete r.files[implementation].mutants[0].replacement },
    r => { r.files[implementation].mutants[0].status = 'Pending' },
    r => { r.files[implementation].mutants[0].coveredBy = ['unmapped'] },
    r => { r.files[implementation].mutants[0].killedBy = ['unmapped'] },
    r => { r.files[implementation].mutants[0].killedBy = ['0','0'] },
    r => { r.files[implementation].mutants[0].testsCompleted = 2 },
    r => { r.files[implementation].mutants[2].killedBy = ['0'] },
  ]) {
    const raw = rawReport()
    change(raw)
    assert.throws(() => parseStrykerReport(raw), StrykerReportError, String(change))
  }
})

test('a caller can bound repeated identity text when processing a shared report', () => {
  const raw = rawReport()
  assert.throws(() => parseStrykerReport(raw, {maxIdentityChars: 20}), /identity size limit/)
  assert.equal(parseStrykerReport(raw).tests.size, 4)
})

test('pages by membership across large groups without emitting every pair', () => {
  const raw = rawReport()
  const tests = Array.from({length: 28}, (_, i) => ({id: String(i), name: 'case ' + String(i).padStart(2, '0')}))
  raw.testFiles[suite].tests = tests
  raw.files[implementation].mutants = [
    killed('10', 1, tests.slice(0, 24).map(t => t.id)),
    killed('11', 2, tests.slice(24, 27).map(t => t.id)),
  ]
  const report = parseStrykerReport(raw)
  const first = findStrykerCandidates(report), last = findStrykerCandidates(report, {offset:20})
  assert.deepEqual([first.groupCount,first.memberCount,first.pairCount,first.more,last.more], [2,27,279,true,false])
  assert.deepEqual(first.groups.map(g => [g.groupId,g.tests.length]), [[1,20]])
  assert.deepEqual(last.groups.map(g => [g.groupId,g.tests.length]), [[1,4],[2,3]])
  assert.deepEqual([...first.groups, ...last.groups].flatMap(g => g.tests.map(t => t.name)), tests.slice(0,27).map(t=>t.name))
  assert.deepEqual(findStrykerCandidates(report,{offset:27}).groups, [])
  assert.throws(() => findStrykerCandidates(report,{offset:-1}), StrykerReportError)
  assert.throws(() => findStrykerCandidates(report,{limit:21}), StrykerReportError)
})
