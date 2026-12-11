import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { buildSourceIndex, candidateKinds, queryIndex, warningKinds, warningLevels } from './scan.mjs'
import { findStrykerCandidates, parseStrykerReport, StrykerReportError } from './stryker-report.mjs'
import { verifyStrykerCut } from './stryker-cut.mjs'
import { pyramidLayers } from './pyramid.mjs'

const KiB = 1024
const MiB = KiB * KiB
const sourceExtension = /\.[cm]?[jt]sx?$/i
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const string = (description, maxLength) => ({ type: 'string', description, minLength: 1, maxLength })
const pathLabel = string('A canonical repository-relative POSIX path.', 512)
const absolutePath = string('An absolute local path selected by the user.', 4096)
const report = string('A complete native Jest JSON report encoded as a string.', 2 * MiB)
const mutationReport = string('A complete StrykerJS JSON report with test-level coverage and all killers.', 2 * MiB)
const strykerSelector = {
  type: 'object',
  additionalProperties: false,
  required: ['path', 'name'],
  properties: {
    path: { type: 'string', minLength: 1, description: 'Exact test file path in the report.' },
    name: { type: 'string', minLength: 1, description: 'Exact test name in the report.' },
  },
}
const fileArray = {
  type: 'array',
  minItems: 1,
  maxItems: 64,
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['path', 'content'],
    properties: { path: pathLabel, content: { type: 'string', maxLength: 128 * KiB } },
  },
}
const page = {
  view: {
    type: 'string',
    enum: ['candidates', 'warnings', 'inventory'],
    description: 'Defaults to pruning candidates. Select warnings for test quality findings or inventory to inspect suites without candidates.',
  },
  kind: {
    type: 'string',
    enum: [...candidateKinds, ...warningKinds],
    description: 'A finding kind from the selected view.',
  },
  level: { type: 'string', enum: warningLevels, description: 'Show only warnings at this level.' },
  offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  limit: { type: 'integer', minimum: 1, maximum: 20 },
}
const faultFields = {
  restoredRoot: string('Absolute checkout root recorded in the passing report.', 4096),
  faultRoot: string('Absolute checkout root recorded in the fault report.', 4096),
  suite: pathLabel,
  name: string('Exact Jest fullName of the surviving case.', 2048),
  line: { type: 'integer', minimum: 1, maximum: 2147483647 },
  matcher: string('Exact native Jest matcher name.', 256),
  queryError: string('Expected Testing Library query or error category.', 256),
  message: string('Expected matcher message fragment or exact query diagnostic.', 4096),
}
const requiredFault = ['restoredRoot', 'faultRoot', 'suite', 'name', 'line', 'message']
const layerCounts = {
  type: 'object', additionalProperties: false,
  properties: Object.fromEntries([...pyramidLayers, 'unclassified'].map(layer => [
    layer, { type: ['integer', 'null'], minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  ])),
}

function descriptors(hosted) {
  const sources = hosted ? { files: fileArray } : { files: fileArray, repo: absolutePath }
  const reports = { restoredJson: report, faultJson: report }
  if (!hosted) Object.assign(reports, { restoredPath: absolutePath, faultPath: absolutePath })
  const reportSource = (phase) => hosted ? { required: [phase + 'Json'] } : {
    oneOf: [{ required: [phase + 'Json'] }, { required: [phase + 'Path'] }],
  }
  return [
    {
      name: 'render_pyramid',
      description: 'Draw side-by-side Before and After ASCII test pyramids from measured repository-wide counts. Include untouched suites. Include counted tests with an unresolved layer in unclassified. Use null for an unmeasured count. Label the scope and counting unit. Returns plain text.',
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['scope', 'before', 'after'],
        properties: { scope: string('Scope and counting unit of both measurements.', 512), before: layerCounts, after: layerCounts },
      },
      annotations,
    },
    {
      name: 'scan_tests',
      description:
        (hosted
          ? 'Select only files intended for the Prune Tests hosted service. It receives their full contents. '
          : 'Read selected JavaScript or TypeScript files or a local Git checkout. ') +
        'Find duplicates and possible moves from end-to-end to component, integration, or unit tests, or from integration to unit tests. Include related tests and implementation files. Select the warnings view for test quality findings and suggested actions. Findings require review and do not establish fault coverage.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: { ...sources, ...page },
        ...(hosted ? { required: ['files'] } : { oneOf: [{ required: ['files'] }, { required: ['repo'] }] }),
      },
      annotations,
    },
    {
      name: 'verify_fault',
      description:
        (hosted
          ? 'Select only reports intended for the Prune Tests hosted service. It receives both full Jest reports. '
          : 'Read two selected native Jest reports as JSON strings or local files. ') +
        'Verify that the named surviving test passed when restored and failed at the specified assertion under a fault. Supply one matcher or query diagnostic.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: { ...reports, ...faultFields },
        required: [...requiredFault, ...(hosted ? ['restoredJson', 'faultJson'] : [])],
        allOf: [
          { oneOf: [{ required: ['matcher'] }, { required: ['queryError'] }] },
          ...(!hosted
            ? [
                {
                  oneOf: [
                    {
                      required: ['restoredJson', 'faultJson'],
                      not: { anyOf: [{ required: ['restoredPath'] }, { required: ['faultPath'] }] },
                    },
                    {
                      required: ['restoredPath', 'faultPath'],
                      not: { anyOf: [{ required: ['restoredJson'] }, { required: ['faultJson'] }] },
                    },
                  ],
                },
              ]
            : []),
        ],
      },
      annotations,
    },
    {
      name: 'review_stryker',
      description:
        (hosted ? 'The hosted service receives each full report, which can include source code. ' : '') +
        'Use candidates to find Jest tests that killed the same nonempty set of mutants in a StrykerJS report. Page by test. Use verify with reports from before and after removing one test to check the surviving test and every recorded mutant. This tool reads existing reports.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['mode'],
        properties: {
          mode: { type: 'string', enum: ['candidates', 'verify'] },
          beforeJson: mutationReport, afterJson: mutationReport,
          ...(!hosted && { beforePath: absolutePath, afterPath: absolutePath }),
          removed: strykerSelector, survivor: strykerSelector, limit: page.limit, offset: page.offset,
        },
        allOf: [
          reportSource('before'),
          { oneOf: [
            { properties: {
              mode: { const: 'candidates' }, afterJson: false, ...(!hosted && { afterPath: false }), removed: false, survivor: false,
            } },
            { properties: { mode: { const: 'verify' }, limit: false, offset: false },
              required: ['removed', 'survivor'], allOf: [reportSource('after')] },
          ] },
        ],
      },
      annotations,
    },
  ]
}
export const toolDefinitions = descriptors(false)
export const hostedToolDefinitions = descriptors(true)
export class ToolInputError extends Error {}
function requireInput(condition, message) {
  if (!condition) throw new ToolInputError(message)
}
function requirePage(offset, limit) {
  requireInput(
    Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(limit) && limit >= 1 && limit <= 20,
    'Use a nonnegative offset and a limit between 1 and 20.'
  )
}
function keys(value, allowed) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => allowed.includes(key))
  )
}
function relativeName(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    !/[\\:\x00-\x1f\x7f]/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git')
  )
}
function inlineSnapshot(files) {
  requireInput(
    Array.isArray(files) && files.length > 0 && files.length <= 64,
    'Select between 1 and 64 source files.'
  )
  const sources = new Map()
  let bytes = 0
  for (const file of files) {
    requireInput(
      keys(file, ['path', 'content']) &&
        relativeName(file.path) &&
        sourceExtension.test(file.path) &&
        !sources.has(file.path),
      'Supply unique, relative JavaScript or TypeScript paths.'
    )
    requireInput(typeof file.content === 'string', 'Supply source text for each file.')
    const size = Buffer.byteLength(file.content)
    bytes += size
    requireInput(
      size <= 128 * KiB && bytes <= MiB,
      'Select at most 128 KiB per source file and 1 MiB in total.'
    )
    sources.set(file.path, file.content)
  }
  return sources
}

// macOS exposes two system aliases used by temporary workspaces. A stdio client and server
// may have different TMPDIR values, so verify the operating system's target directly.
function selectedPath(name) {
  let absolute = path.resolve(name)
  if (process.platform === 'darwin') {
    for (const alias of ['/var', '/tmp']) {
      if (
        (absolute === alias || absolute.startsWith(alias + '/')) &&
        fs.realpathSync(alias) === '/private' + alias
      ) {
        absolute = '/private' + absolute
        break
      }
    }
  }
  requireInput(fs.realpathSync(absolute) === absolute, 'A selected path traverses a symbolic link.')
  return absolute
}

function regularBytes(filename, limit) {
  requireInput(
    fs.lstatSync(filename).isFile() && fs.realpathSync(filename) === filename,
    'Select a regular file without symbolic links.'
  )
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
  const fd = fs.openSync(filename, flags)
  try {
    const stat = fs.fstatSync(fd)
    requireInput(
      stat.isFile() && stat.size <= limit,
      'A selected file is too large or is not a regular file.'
    )
    const bytes = Buffer.alloc(stat.size + 1)
    let offset = 0
    while (offset < bytes.length) {
      const n = fs.readSync(fd, bytes, offset, bytes.length - offset, offset)
      if (!n) break
      offset += n
    }
    const current = fs.lstatSync(filename)
    requireInput(
      offset === stat.size &&
        current.dev === stat.dev &&
        current.ino === stat.ino &&
        fs.realpathSync(filename) === filename,
      'A selected path changed or traverses a symbolic link.'
    )
    return bytes.subarray(0, offset)
  } finally {
    fs.closeSync(fd)
  }
}

function presentSource(root, name) {
  let current = root
  for (const part of name.split('/')) {
    current = path.join(current, part)
    const stat = fs.lstatSync(current, { throwIfNoEntry: false })
    if (!stat) return false
    requireInput(!stat.isSymbolicLink(), 'A tracked source crosses a symbolic link.')
  }
  return true
}

// Use only the Git index. The disposable metadata directory has no project configuration,
// hooks, attributes, or worktree content. Git never receives the selected checkout as its cwd.
function trackedSnapshot(repo) {
  requireInput(
    typeof repo === 'string' && repo.length <= 4096 && path.isAbsolute(repo),
    'Select an absolute Git checkout root.'
  )
  const root = selectedPath(repo)
  const marker = path.join(root, '.git')
  let metadata = marker
  if (!fs.lstatSync(marker).isDirectory()) {
    const pointer = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(regularBytes(marker, 4096).toString('utf8'))
    requireInput(pointer, 'Select a Git checkout root.')
    metadata = selectedPath(path.resolve(root, pointer[1]))
    requireInput(
      path.basename(path.dirname(metadata)) === 'worktrees',
      'Select a standard or linked Git checkout.'
    )
    const back = regularBytes(path.join(metadata, 'gitdir'), 4096).toString('utf8').trimEnd()
    requireInput(
      selectedPath(path.resolve(metadata, back)) === marker,
      'This Git worktree does not point back to the selected checkout.'
    )
  }
  const indexPath = path.join(metadata, 'index')
  if (!fs.existsSync(indexPath)) {
    requireInput(fs.lstatSync(path.join(metadata, 'HEAD')).isFile(), 'Select a Git checkout root.')
    return { sources: new Map(), missingTrackedSources: 0 }
  }
  const index = regularBytes(indexPath, 16 * MiB)
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prune-index-')))
  try {
    fs.mkdirSync(path.join(temp, 'objects'))
    fs.mkdirSync(path.join(temp, 'refs'))
    fs.writeFileSync(path.join(temp, 'HEAD'), 'ref: refs/heads/main\n')
    fs.writeFileSync(path.join(temp, 'index'), index)
    const result = spawnSync('git', ['--git-dir=' + temp, 'ls-files', '--stage', '-z'], {
      cwd: temp,
      env: {
        PATH: process.env.PATH,
        HOME: temp,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_ATTR_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: os.devNull,
        GIT_OPTIONAL_LOCKS: '0',
      },
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 8 * MiB,
    })
    requireInput(
      !result.error && result.status === 0,
      'Could not enumerate this Git index. For split-index or SHA-256 repositories, supply selected source files.'
    )
    const sources = new Map()
    const manifests = []
    const importConfigs = []
    let bytes = 0,
      missingTrackedSources = 0
    for (const row of result.stdout.split('\0')) {
      if (!row) continue
      const sep = row.indexOf('\t')
      const [mode, , stage] = row.slice(0, sep).split(' ')
      requireInput(stage === '0', 'Resolve conflicted index entries before scanning this checkout.')
      const name = row.slice(sep + 1)
      if (!['100644', '100755'].includes(mode)) continue
      if (!sourceExtension.test(name)) {
        if (/(?:^|\/)(?:ts|js)config\.json$/.test(name) && relativeName(name)) importConfigs.push(name)
        if (path.posix.basename(name) === 'package.json' && relativeName(name) && manifests.length < 4000)
          manifests.push(name)
        continue
      }
      requireInput(relativeName(name), 'This checkout contains an unsupported source path.')
      requireInput(
        sources.size + missingTrackedSources < 4000,
        'Checkout exceeds 4,000 source files. Supply a smaller selection.'
      )
      if (!presentSource(root, name)) {
        missingTrackedSources++
        continue
      }
      const absolute = path.join(root, name)
      const content = regularBytes(absolute, 512 * KiB)
      bytes += content.length
      requireInput(bytes <= 16 * MiB, 'Checkout sources exceed 16 MiB. Supply a smaller selection.')
      sources.set(name, content.toString('utf8'))
    }
    // Package scripts supply optional runner hints. Reserve the scan budget for tracked sources first.
    for (const name of manifests.slice(0, 4000 - sources.size - missingTrackedSources)) {
      if (bytes >= 16 * MiB) break
      let content
      try {
        content = regularBytes(path.join(root, name), Math.min(512 * KiB, 16 * MiB - bytes))
      } catch {
        continue
      }
      bytes += content.length
      sources.set(name, content.toString('utf8'))
    }
    // Their presence rules out guessing an import from the source directory.
    for (const name of importConfigs) sources.set(name, '')
    return { sources, missingTrackedSources }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

function candidate(row) {
  const label = (value) => String(value).slice(0, 160)
  const caseSummary = (c) => ({
    title: label(c.title),
    line: c.line,
    end: c.end,
    suite: Array.isArray(c.suite) ? c.suite.slice(0, 8).map(label) : label(c.suite ?? ''),
    parameterized: c.parameterized,
  })
  const cases = row.cases.map(caseSummary)
  const summary = { kind: row.kind, path: row.path, runner: row.runner, cases }
  if (row.kind === 'layer-overlap' || row.kind === 'layer-review') {
    const { fromLayer, toLayer, lower, evidence, preserve, requirement } = row
    // Keep literal input types intact. For large fixtures, return source lines for inspection.
    const compact = JSON.stringify(evidence).length <= 2400 ? evidence : {
      abbreviated: true, pattern: evidence.pattern,
      higherLine: evidence.higherLine, lowerLine: evidence.lowerLine,
      setupLine: evidence.setupLine, assertionLine: evidence.assertionLine,
      ...(evidence.scope ? { scope: evidence.scope, assertion: evidence.assertion } : {}),
      ...(evidence.trace ? { trace: evidence.trace } : {}),
    }
    return {
      ...summary, fromLayer, toLayer, reviewOnly: true, evidence: compact,
      ...(lower ? { lower: { path: lower.path, runner: lower.runner, ...caseSummary(lower) } } : {}),
      ...(preserve ? { preserve } : {}),
      ...(requirement ? { requirement } : {}),
    }
  }
  if (row.importers)
    return { ...summary, importerCount: row.importers.length, importers: row.importers.slice(0, 5) }
  if (row.observation) {
    const { observer, trigger, completion } = row.observation
    const plan = row.editBoundary
    const location = ({ path, line, end }) => ({ path, line, end })
    const editBoundary = {
      status: plan.status,
      reason: plan.reason,
      provenance: plan.provenance,
      mustKeep: plan.mustKeep.map((item) => ({ ...location(item), operation: item.operation })),
      comparisonCount: plan.permittedComparisons.length,
      comparisons: plan.permittedComparisons.slice(0, 5).map((item) => ({
        ...location(item),
        matcher: item.matcher,
        fixture: location(item.fixture),
      })),
    }
    return {
      ...summary,
      editBoundary,
      source: row.source,
      link: row.link,
      callLine: row.callSite.line,
      observerLine: observer.line,
      trigger: trigger.api,
      triggerLine: trigger.line,
      completionLine: completion.line,
      review:
        'Preserve the observer, trigger, completion, and rendered assertions. Use the local edit guard before changing an echoed assertion.',
    }
  }
  return {
    ...summary,
    matchedStatements: row.matchedStatements,
    matchedAssertions: row.matchedAssertions,
    statements: row.statements,
    assertions: row.assertions,
  }
}

export async function scanTests(args, { allowLocalPaths = true } = {}) {
  requireInput(keys(args, ['files', 'repo', 'view', 'kind', 'level', 'offset', 'limit']), 'Unknown scan argument.')
  const { offset = 0, limit = 20, view = 'candidates', kind, level } = args
  requirePage(offset, limit)
  requireInput(['candidates', 'warnings', 'inventory'].includes(view), 'Select the candidates, warnings, or inventory view.')
  requireInput(view !== 'inventory' || kind === undefined, 'Use kind with the candidates or warnings view.')
  const kinds = view === 'warnings' ? warningKinds : candidateKinds
  requireInput(kind === undefined || kinds.includes(kind), 'Select a supported kind for this view.')
  requireInput(
    level === undefined || (view === 'warnings' && warningLevels.includes(level)),
    'Select high, medium, or review in the warnings view.'
  )
  const local = Object.hasOwn(args, 'repo')
  requireInput(
    local !== Object.hasOwn(args, 'files'),
    'Select exactly one checkout or array of source files.'
  )
  requireInput(!local || allowLocalPaths, 'Local paths are unavailable on this service.')
  try {
    const snapshot = local ? trackedSnapshot(args.repo) : { sources: inlineSnapshot(args.files) }
    const index = buildSourceIndex(snapshot.sources)
    const { total, counts, warningCounts, more, rows } = queryIndex(index, { view, kind, level, offset, limit })
    return {
      sourceMode: local ? 'tracked-checkout' : 'supplied-files',
      parsedSources: index.parsedSources,
      ...(local ? { missingTrackedSources: snapshot.missingTrackedSources } : {}),
      diagnosticFiles: index.diagnostics.length,
      ...(view !== 'candidates' ? { view } : {}),
      ...(warningCounts ? { warningCounts } : {}),
      total,
      counts,
      offset,
      limit,
      more,
      rows: view === 'candidates' ? rows.map(candidate) : rows,
      scope:
        view === 'inventory' ? 'Test files and declaration counts in the selected sources.' : view === 'warnings'
          ? 'Warnings describe patterns in the selected source files. Review each location before editing.'
          : 'Static candidates from selected sources. Component reviews list any import or rendering assumptions to verify.',
    }
  } catch (error) {
    if (error instanceof ToolInputError) throw error
    if (error instanceof RangeError)
      throw new ToolInputError('Scan complexity exceeds the limit. Select fewer or smaller source files.')
    throw new ToolInputError(
      'Could not read or parse the selected inputs. Check the checkout and its tracked regular files.'
    )
  }
}
// The hosted entry point accepts source data only, regardless of caller options.
export async function callScan(args) {
  return scanTests(args, { allowLocalPaths: false })
}

function reportText(args, phase, allowLocalPaths) {
  const inline = Object.hasOwn(args, phase + 'Json'), local = Object.hasOwn(args, phase + 'Path')
  requireInput(!local || allowLocalPaths, 'Local paths are unavailable on this service.')
  requireInput(inline !== local, `Select exactly one source for the ${phase} report.`)
  if (local) {
    const name = args[phase + 'Path']
    requireInput(
      typeof name === 'string' && name.length <= absolutePath.maxLength &&
        path.isAbsolute(name) && path.extname(name).toLowerCase() === '.json',
      'Select an absolute path to each JSON report.'
    )
    try {
      return regularBytes(selectedPath(name), 2 * MiB).toString('utf8')
    } catch (error) {
      if (error instanceof ToolInputError) throw error
      throw new ToolInputError('Could not read the selected regular JSON report.')
    }
  }
  const text = args[phase + 'Json']
  requireInput(
    typeof text === 'string' && text.length > 0 && Buffer.byteLength(text) <= 2 * MiB,
    'Each report must be JSON text of at most 2 MiB.'
  )
  return text
}

export async function reviewStryker(args, { allowLocalPaths = false } = {}) {
  requireInput(args?.mode === 'candidates' || args?.mode === 'verify', 'Select candidates or verify mode.')
  const candidates = args.mode === 'candidates'
  const fields = candidates ? ['offset', 'limit'] : ['afterJson', 'afterPath', 'removed', 'survivor']
  requireInput(keys(args, ['mode', 'beforeJson', 'beforePath', ...fields]), 'Unknown argument for this Stryker mode.')
  const { offset = 0, limit = 20, removed, survivor } = args
  if (candidates) requirePage(offset, limit)
  function read(phase) {
    const text = reportText(args, phase, allowLocalPaths)
    let raw
    try {
      raw = JSON.parse(text)
    } catch {
      throw new ToolInputError(`The ${phase} report contains invalid JSON.`)
    }
    return parseStrykerReport(raw, { maxIdentityChars: 16 * MiB })
  }
  try {
    const before = read('before')
    return candidates ? findStrykerCandidates(before, { offset, limit }) :
      verifyStrykerCut(before, read('after'), removed, survivor)
  } catch (error) {
    if (error instanceof StrykerReportError) throw new ToolInputError(error.message)
    throw error
  }
}

export async function verifyFault(args, { allowLocalPaths = true, pythonDir } = {}) {
  const pair = ['restoredJson', 'faultJson'],
    paths = ['restoredPath', 'faultPath']
  requireInput(
    keys(args, [...Object.keys(faultFields), ...pair, ...paths]),
    'Unknown fault verification argument.'
  )
  const local = paths.some((key) => Object.hasOwn(args, key))
  requireInput(!local || allowLocalPaths, 'Local paths are unavailable on this service.')
  requireInput(
    (local ? paths : pair).every((key) => Object.hasOwn(args, key)) &&
      !(local ? pair : paths).some((key) => Object.hasOwn(args, key)),
    'Supply one complete report pair in the same format.'
  )
  requireInput(
    requiredFault.every((key) => Object.hasOwn(args, key)) &&
      Object.hasOwn(args, 'matcher') !== Object.hasOwn(args, 'queryError'),
    'Supply the case, roots, line, message, and exactly one diagnostic mode.'
  )
  requireInput(
    Number.isSafeInteger(args.line) &&
      args.line > 0 &&
      args.line <= faultFields.line.maximum &&
      relativeName(args.suite),
    'Supply a positive assertion line and a relative suite path.'
  )
  for (const [key, spec] of Object.entries(faultFields)) {
    if (key !== 'line' && Object.hasOwn(args, key))
      requireInput(
        typeof args[key] === 'string' && args[key].length > 0 && args[key].length <= spec.maxLength,
        'A fault verification field is empty, the wrong type, or too long.'
      )
  }
  const input = {
    ...args,
    restoredJson: reportText(args, 'restored', allowLocalPaths),
    faultJson: reportText(args, 'fault', allowLocalPaths),
  }
  delete input.restoredPath
  delete input.faultPath
  const payload = JSON.stringify(input)
  requireInput(Buffer.byteLength(payload) <= 4 * MiB, 'The combined fault request must fit in 4 MiB of JSON.')
  const directory = pythonDir ?? path.dirname(fileURLToPath(import.meta.url))
  const result = spawnSync('python3', ['-I', '-B', path.join(directory, 'mcp_fault.py')], {
    input: payload,
    cwd: directory,
    timeout: 5000,
    maxBuffer: 4096,
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
  })
  if (!result.error && result.status === 2)
    throw new ToolInputError('The selected inputs are not valid fault-verification arguments or reports.')
  if (result.error || result.status !== 0) throw new Error('Fault checker unavailable.')
  const verdict = JSON.parse(result.stdout)
  if (typeof verdict.verified !== 'boolean') throw new Error('Fault checker returned an invalid verdict.')
  return verdict
}
