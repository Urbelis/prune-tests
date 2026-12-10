export const removed = { path: 'level.test.js', name: 'keeps the input' }
export const survivor = { path: 'level.test.js', name: 'returns the level' }
export function strykerJson(cases) {
  const tests = cases.map(({name}, i) => ({ name, id: String(i) }))
  const ids = tests.map(test => test.id)
  return JSON.stringify({
    schemaVersion: '1.0', framework: { name: 'StrykerJS', version: '8.7.1' },
    config: { testRunner: 'jest', disableBail: true, coverageAnalysis: 'perTest', incremental: false, dryRunOnly: false },
    testFiles: { [removed.path]: { tests } },
    files: { 'level.js': { source: 'true', mutants: [{
      id: '1', mutatorName: 'BooleanLiteral', replacement: 'false', status: 'Killed',
      location: { start: { line: 1, column: 1 }, end: { line: 1, column: 5 } },
      killedBy: ids, coveredBy: ids, testsCompleted: tests.length,
    }] } },
  })
}
