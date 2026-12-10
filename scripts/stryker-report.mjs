// @ts-check

/** @typedef {{path: string, name: string}} StrykerTest */
/** @typedef {StrykerTest & {kills: Set<string>}} TestResult */
/** @typedef {'Killed'|'Survived'|'NoCoverage'|'CompileError'|'RuntimeError'|'Timeout'|'Ignored'} MutantStatus */
/** @typedef {{id: string, status: MutantStatus, killers: Set<string>}} MutantResult */
/** @typedef {{tests: Map<string, TestResult>, mutants: Map<string, MutantResult>, sources: Map<string, string>,
 * frameworkVersion: string, config: Record<string, unknown>}} StrykerReport */

export class StrykerReportError extends Error {}

/** @param {unknown} condition @param {string} message @returns {asserts condition} */
function requireReport(condition, message) {
  if (!condition) throw new StrykerReportError(message)
}

/** @param {unknown} value @param {string} field @returns {Record<string, unknown>} */
function record(value, field) {
  requireReport(value !== null && typeof value === 'object' && !Array.isArray(value), 'Expected an object for ' + field + '.')
  return /** @type {Record<string, unknown>} */ (value)
}

/** @param {unknown} value @param {string} field */
function text(value, field) {
  requireReport(typeof value === 'string' && value.trim().length > 0, 'Expected a nonempty string for ' + field + '.')
  return value
}

/** @param {unknown} value */
function relativePath(value) {
  const name = text(value, 'file path')
  requireReport(name.length <= 4096 && !/^[a-z]:/i.test(name) && !/[\\\p{Cc}]/u.test(name) &&
    name.split('/').every(part => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git'),
  'Use canonical repository-relative POSIX paths of at most 4096 characters in the report.')
  return name
}

/** @param {StrykerTest} test */
export function strykerTestKey(test) {
  return JSON.stringify([relativePath(test?.path), text(test?.name, 'Jest test name')])
}

/** @param {unknown} value @param {string[]} lines */
function position(value, lines) {
  const {line, column} = record(value, 'mutant position')
  requireReport(typeof line === 'number' && Number.isSafeInteger(line) && line >= 1 && line <= lines.length &&
    typeof column === 'number' && Number.isSafeInteger(column) && column >= 1 && column <= lines[line - 1].length + 1,
  'A mutant location is outside the supplied original source.')
  return {line, column}
}

/** @param {unknown} value @param {Map<string, string>} byId @param {string} field */
function referencedTests(value, byId, field) {
  /** @type {Set<string>} */
  const keys = new Set()
  if (value === undefined) return keys
  requireReport(Array.isArray(value), 'Expected an array of test IDs in ' + field + '.')
  for (const id of value) {
    const key = byId.get(id)
    requireReport(key !== undefined && !keys.has(key), 'Unknown or duplicate test ID in ' + field + '.')
    keys.add(key)
  }
  return keys
}

/** @param {unknown} raw @param {{maxIdentityChars?: number}} [options] @returns {StrykerReport} */
export function parseStrykerReport(raw, {maxIdentityChars = Infinity} = {}) {
  requireReport(maxIdentityChars === Infinity || (Number.isSafeInteger(maxIdentityChars) && maxIdentityChars >= 0),
    'Use a nonnegative identity size limit.')
  const report = record(raw, 'the native StrykerJS JSON report')
  const framework = record(report.framework, 'framework'), config = record(report.config, 'config')
  requireReport(report.schemaVersion === '1.0' && framework.name === 'StrykerJS', 'Use a native StrykerJS report with schemaVersion 1.0.')
  const frameworkVersion = text(framework.version, 'framework version')
  requireReport(config.testRunner === 'jest' && config.disableBail === true, 'Run StrykerJS with the Jest runner and disableBail: true.')
  requireReport(config.incremental === false && (config.dryRunOnly === false || config.dryRunOnly === undefined),
    'Supply a fresh mutation run with incremental: false and dryRunOnly: false.')
  requireReport(['perTest', 'all', 'off'].some(mode => mode === config.coverageAnalysis), 'Expected a supported StrykerJS coverageAnalysis mode.')

  // One file path can occur once in JSON but thousands of times in normalized identities.
  let identityChars = 0
  /** @param {string} key */
  function account(key) {
    identityChars += key.length
    requireReport(identityChars <= maxIdentityChars, 'The report exceeds the normalized identity size limit.')
    return key
  }
  /** @type {Map<string, TestResult>} */
  const tests = new Map()
  /** @type {Map<string, string>} */
  const byId = new Map()
  for (const [path, file] of Object.entries(record(report.testFiles, 'testFiles'))) {
    relativePath(path)
    const definitions = record(file, 'test file').tests
    requireReport(Array.isArray(definitions), 'Expected tests in each testFiles entry.')
    for (const item of definitions) {
      const row = record(item, 'test'), id = text(row.id, 'test ID'), name = text(row.name, 'Jest test name')
      const key = account(strykerTestKey({path, name}))
      requireReport(!tests.has(key) && !byId.has(id), 'Ambiguous test identity. Each test needs a unique ID and a unique path/name pair.')
      byId.set(id, key)
      tests.set(key, {path, name, kills: new Set()})
    }
  }

  /** @type {Map<string, MutantResult>} */
  const mutants = new Map()
  /** @type {Map<string, string>} */
  const sources = new Map()
  const mutantIds = new Set()
  for (const [path, file] of Object.entries(record(report.files, 'files'))) {
    relativePath(path)
    const {source, mutants: rows} = record(file, 'mutated file')
    requireReport(typeof source === 'string' && Array.isArray(rows), 'Each mutated file needs its original source and mutants array.')
    sources.set(path, source)
    const lines = source.split(/\r\n|[\n\r\u2028\u2029]/u)
    for (const item of rows) {
      const row = record(item, 'mutant'), id = text(row.id, 'mutant ID'), operator = text(row.mutatorName, 'mutatorName')
      const {status, replacement, testsCompleted} = row
      requireReport(row.static === undefined || typeof row.static === 'boolean', 'Expected a boolean static flag for the mutant.')
      requireReport(typeof replacement === 'string', 'Every mutant needs its exact replacement text.')
      const location = record(row.location, 'mutant location'), start = position(location.start, lines), end = position(location.end, lines)
      requireReport(start.line < end.line || (start.line === end.line && start.column <= end.column), 'A mutant location ends before it starts.')
      const fingerprint = account(JSON.stringify([path, start.line, start.column, end.line, end.column, operator, replacement]))
      requireReport(!mutantIds.has(id) && !mutants.has(fingerprint), 'Ambiguous mutant. IDs and file/location/operator/replacement fingerprints must be unique.')
      mutantIds.add(id)
      requireReport(status === 'Killed' || status === 'Survived' || status === 'NoCoverage' || status === 'CompileError' ||
        status === 'RuntimeError' || status === 'Timeout' || status === 'Ignored', 'Supply a complete report with final mutant statuses and no pending mutants.')
      const killers = referencedTests(row.killedBy, byId, 'killedBy'), covered = referencedTests(row.coveredBy, byId, 'coveredBy')
      requireReport((status === 'Killed') === (killers.size > 0), 'Killed mutants need named killers. Other statuses cannot claim a killer.')
      requireReport(status !== 'NoCoverage' || !covered.size, 'A NoCoverage mutant cannot name tests that covered it.')
      if (status === 'Killed' || status === 'Survived') {
        // Jest reports skipped tests in the inventory but excludes them from testsCompleted.
        // A per-test run selects the covering tests and can match more tests by name.
        const filtered = config.coverageAnalysis === 'perTest' && covered.size > 0 &&
          (row.static !== true || config.ignoreStatic === true)
        const needed = filtered ? new Set([...covered, ...killers]).size : killers.size
        requireReport(typeof testsCompleted === 'number' && Number.isSafeInteger(testsCompleted) &&
          testsCompleted >= needed && testsCompleted <= tests.size,
        'Incomplete test attribution. Supply a report showing all selected tests completed for each executed mutant.')
      }
      mutants.set(fingerprint, {id, status, killers})
      for (const key of killers) tests.get(key)?.kills.add(fingerprint)
    }
  }
  return {tests, mutants, sources, frameworkVersion, config}
}

/** @param {StrykerReport} report @param {{offset?: number, limit?: number}} options */
export function findStrykerCandidates(report, {offset = 0, limit = 20} = {}) {
  requireReport(Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(limit) && limit >= 1 && limit <= 20,
    'Use a nonnegative offset and a limit from 1 to 20.')
  // Short ordinals keep large replacement strings out of repeated signatures.
  const ordinals = new Map(Array.from(report.mutants.keys(), (key, i) => [key, i]))
  /** @type {Map<string, TestResult[]>} */
  const bySignature = new Map()
  for (const key of [...report.tests.keys()].sort()) {
    const test = report.tests.get(key)
    if (!test?.kills.size) continue
    const signature = Array.from(test.kills, mutant => ordinals.get(mutant)).sort().join(',')
    const members = bySignature.get(signature)
    if (members) members.push(test)
    else bySignature.set(signature, [test])
  }
  let groupCount = 0, pairCount = 0, memberCount = 0
  const groups = []
  for (const members of bySignature.values()) {
    const n = members.length
    if (n < 2) continue
    const pairs = n * (n - 1) / 2
    const start = Math.max(0, offset - memberCount), end = Math.min(n, offset + limit - memberCount)
    groupCount++
    if (start < end) groups.push({
      groupId: groupCount, testCount: n, pairCount: pairs, killedMutantCount: members[0].kills.size,
      tests: members.slice(start, end).map(({path, name}) => ({path, name})),
    })
    memberCount += n
    pairCount += pairs
  }
  return {testCount: report.tests.size, mutantCount: report.mutants.size, groupCount, pairCount, memberCount,
    offset, limit, more: offset + limit < memberCount, groups}
}
