#!/usr/bin/env node
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { git } from './scan-git.mjs'
import { pyramidReport } from './pyramid-cli.mjs'
import ts from 'typescript'
import { layerCandidates } from './scan-layers.mjs'
import { parseSource } from './scan-source.mjs'
import { browserPlacement } from './scan-browser-placement.mjs'
import { partialComponentImports } from './scan-component-import.mjs'
import { messageLookup } from './scan-message-catalog.mjs'
import { runStryker } from './stryker-cli.mjs'
import { createComponentTrace } from './trace-client-component.mjs'
import { testWarnings } from './scan-warnings.mjs'
import { playwrightFixtureResolver } from './scan-fixtures.mjs'
import { unsuppressedWarnings } from './warning-suppressions.mjs'
import { sourceReader, editBoundary, validateSourceEdit } from './scan-edit.mjs'
import { rspecSources, unreadable } from './scan-rspec.mjs'

const sourceFile = /\.[cm]?[jt]sx?$/i
const namedSpec = /\.(?:test|spec)\.[cm]?[jt]sx?$/i
const runners = ['jest', 'vitest', 'playwright']
const strong = ['shared-registration', 'identical-body', 'body-prefix']
const navigationKind = 'observed-navigation'
const reviewKinds = [...strong, navigationKind, 'layer-overlap', 'layer-review']
const indirect = ['identical-assertions', 'assertion-prefix']
export const candidateKinds = [...reviewKinds, ...indirect]
export const warningKinds = ['focused-test', 'discarded-async-assertion', 'fixed-browser-wait']
export const warningLevels = ['high', 'medium', 'review']
const runnerModules = new Map([
  ['@jest/globals', 'jest'],
  ['vitest', 'vitest'],
  ['@playwright/test', 'playwright'],
  ['playwright/test', 'playwright'],
])
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const slash = (name) => name.split(path.sep).join('/')

function trackedFiles(repo) {
  const paths = []
  for (const row of git(repo, 'ls-files', '--stage', '-z').split('\0')) {
    if (!row) continue
    const tab = row.indexOf('\t')
    const [mode, , stage] = row.slice(0, tab).split(' ')
    if (stage !== '0') throw new Error('Resolve conflicted files before scanning.')
    if (mode === '100644' || mode === '100755') paths.push(row.slice(tab + 1))
  }
  return paths.sort(compareText)
}

function resolver(root, tracked) {
  const configs = new Map(),
    directories = new Map()
  return function resolve(specifier, importer) {
    const directory = path.dirname(importer)
    if (!directories.has(directory)) {
      const file = ts.findConfigFile(directory, ts.sys.fileExists)
      const config = file && !path.relative(root, file).startsWith('..' + path.sep) ? file : undefined
      if (!configs.has(config)) {
        let options = {}
        if (config) {
          const data = ts.readConfigFile(config, ts.sys.readFile)
          if (!data.error)
            options = ts.parseJsonConfigFileContent(
              data.config,
              { ...ts.sys, readDirectory: () => [] },
              path.dirname(config),
              {},
              config
            ).options
        }
        configs.set(config, { options, cache: ts.createModuleResolutionCache(root, (x) => x, options) })
      }
      directories.set(directory, configs.get(config))
    }
    const { options, cache } = directories.get(directory)
    const result = ts.resolveModuleName(specifier, importer, options, ts.sys, cache).resolvedModule
    if (!result) return
    const relative = slash(path.relative(root, result.resolvedFileName))
    if (tracked.has(relative)) return relative
  }
}

function runnerDirectory(files, read) {
  const hints = new Map()
  for (const filename of files) {
    const name = path.posix.basename(filename)
    const dir = path.posix.dirname(filename)
    const config = /^(jest|vitest|playwright)(?:\.[\w-]+)?\.config\.[cm]?[jt]s$/.exec(name)
    if (config) {
      if (!hints.has(dir)) hints.set(dir, new Set())
      hints.get(dir).add(config[1])
    } else if (name === 'package.json') {
      let pkg
      try {
        pkg = JSON.parse(read(filename))
      } catch {
        continue
      }
      const script = pkg?.scripts?.test
      if (typeof script !== 'string') continue
      for (const runner of runners) {
        if (new RegExp('(?:^|[^\\w.-])' + runner + '(?:$|[^\\w.-])').test(script)) {
          if (!hints.has(dir)) hints.set(dir, new Set())
          hints.get(dir).add(runner)
        }
      }
    }
  }
  return (filename) => {
    let dir = path.posix.dirname(filename)
    while (true) {
      if (hints.has(dir)) return hints.get(dir).size === 1 ? [...hints.get(dir)][0] : 'unknown'
      if (dir === '.') return 'unknown'
      dir = path.posix.dirname(dir)
    }
  }
}

function comparison(left, right) {
  const n = Math.min(left.length, right.length)
  if (!n) return
  for (let i = 0; i < n; i++) if (left[i] !== right[i]) return
  return left.length === right.length ? 'equal' : 'prefix'
}

function caseRef(c) {
  return { title: c.title, line: c.line, end: c.end, suite: c.scope ?? c.suite, parameterized: c.parameterized }
}

function declaration(c) {
  return {
    ...caseRef(c),
    inactive: c.inactive,
    eager: c.eager,
    resolved: c.resolved,
    statements: c.statements.length,
    assertions: c.assertions.length,
    variedCalls: c.variedCalls,
  }
}

function localCandidates(filename, runner, cases) {
  const contexts = new Map(),
    result = []
  for (const c of cases) {
    if (c.inactive || !c.eager || !c.resolved || !c.statements.length) continue
    if (!contexts.has(c.context)) contexts.set(c.context, [])
    contexts.get(c.context).push(c)
  }
  for (const siblings of contexts.values()) {
    for (let i = 0; i < siblings.length; i++)
      for (let j = i + 1; j < siblings.length; j++) {
        let a = siblings[i],
          b = siblings[j]
        const body = comparison(a.statements, b.statements)
        const matcher = comparison(a.assertions, b.assertions)
        if (!body && !matcher) continue
        const kind = body
          ? body === 'equal'
            ? 'identical-body'
            : 'body-prefix'
          : matcher === 'equal'
            ? 'identical-assertions'
            : 'assertion-prefix'
        if (
          (body && a.statements.length > b.statements.length) ||
          (!body && a.assertions.length > b.assertions.length)
        )
          [a, b] = [b, a]
        const matchedStatements = body ? Math.min(a.statements.length, b.statements.length) : 0
        const matchedAssertions = matcher ? Math.min(a.assertions.length, b.assertions.length) : 0
        // Rank assertion-bearing matches ahead of shared setup. Cap length's influence.
        const strength =
          (matchedAssertions ? 100 : 0) +
          Math.min(matchedAssertions, 4) * 8 +
          Math.min(matchedStatements, 8) -
          (a.parameterized || b.parameterized ? 20 : 0)
        result.push({
          kind,
          path: filename,
          runner,
          cases: [caseRef(a), caseRef(b)],
          matchedStatements,
          matchedAssertions,
          statements: [a.statements.length, b.statements.length],
          assertions: [a.assertions.length, b.assertions.length],
          strength,
        })
      }
  }
  return result
}

function importingSpecs(start, reverse, named) {
  const parent = new Map([[start, null]]),
    queue = [start],
    results = []
  for (let i = 0; i < queue.length; i++)
    for (const importer of reverse.get(queue[i]) ?? []) {
      if (parent.has(importer)) continue
      parent.set(importer, queue[i])
      queue.push(importer)
      if (named.has(importer)) results.push(importer)
    }
  const exampleChain = []
  for (let p = results[0]; p; p = parent.get(p)) exampleChain.push(p)
  return { importers: results.sort(compareText), exampleChain }
}

function navigationCandidates(tests, helpers, reverse, named, bounded = false) {
  const result = []
  const byName = new Map()
  for (const helper of helpers) {
    const key = [helper.member, helper.name].join(':')
    if (!byName.has(key)) byName.set(key, [])
    byName.get(key).push(helper)
  }
  const reachable = new Map()
  for (const { file, facts, imports } of tests) {
    for (const [i, navigation] of facts.entries()) {
      if (!navigation) continue
      const c = file.declarations[i]
      const { observed, invocations, stubs } = navigation
      function add(source, observation, link, callSite) {
        const { observer, trigger, completion, resultAssertions } = observation
        if (bounded && result.length >= 500) throw new RangeError('Too many navigation observations in this scan.')
        const routeStubs = stubs.filter((stub) => stub.routeLine < callSite.line)
        result.push({
          kind: navigationKind,
          path: file.path,
          runner: file.runner,
          cases: [caseRef(c)],
          source,
          link,
          callSite,
          observation,
          routeStubs,
          strength:
            (routeStubs.length ? 8 : 0) + (resultAssertions.length ? 4 : 0) + (link === 'inline' ? 1 : 0),
        })
        c.observedNavigations ??= []
        c.observedNavigations.push({
          source,
          link,
          callLine: callSite.line,
          observerLine: observer.line,
          trigger: trigger.api,
          triggerLine: trigger.line,
          completionLine: completion.line,
        })
      }
      for (const observation of observed) add(file.path, observation, 'inline', observation.trigger)
      for (const call of invocations) {
        const binding = !call.member && imports.get(call.name)
        const key = [call.member, binding?.original ?? call.name].join(':')
        for (const helper of byName.get(key) ?? []) {
          if (call.member) {
            if (!reachable.has(helper.path))
              reachable.set(helper.path, new Set(importingSpecs(helper.path, reverse, named).importers))
            if (file.path !== helper.path && !reachable.get(helper.path).has(file.path)) continue
          } else if (helper.path !== (binding ? binding.path : file.path)) continue
          const link = call.member ? 'possible-member' : binding ? 'named-import' : 'local-name'
          for (const observation of helper.observed) add(helper.path, observation, link, call)
        }
      }
    }
  }
  return result
}

function sharedObserver(row, rows) {
  return rows.some(
    (other) =>
      other !== row &&
      other.kind === navigationKind &&
      other.source === row.source &&
      other.observation.observer.line === row.observation.observer.line
  )
}

export function buildIndex(directory) {
  const root = git(directory, 'rev-parse', '--show-toplevel').trim()
  const tracked = trackedFiles(root),
    pathSet = new Set(tracked)
  const resolve = resolver(root, pathSet)
  const read = (filename) => fs.readFileSync(path.join(root, filename), 'utf8')
  const regular = (filename, maxBytes = Infinity) => {
    const absolute = path.join(root, filename)
    const stat = fs.lstatSync(absolute, { throwIfNoEntry: false })
    return Boolean(stat?.isFile()) && stat.size <= maxBytes &&
      !path.relative(root, fs.realpathSync(absolute)).startsWith('..' + path.sep)
  }
  const readSource = (filename, maxBytes) => (regular(filename, maxBytes) ? read(filename) : undefined)
  const index = indexCatalog(
    tracked, readSource, (specifier, importer) => resolve(specifier, path.join(root, importer)),
    runnerDirectory(tracked, read), false, rspecSources(root, tracked, regular)
  )
  return {
    version: index.version,
    revision: git(root, 'rev-parse', 'HEAD').trim(),
    trackedChanges: Boolean(git(root, 'status', '--porcelain', '--untracked-files=no').trim()),
    ...index,
  }
}

// Resolve relative module names against this snapshot only. Never consult host configuration or packages.
export function buildSourceIndex(files) {
  const tracked = [...files.keys()].sort(compareText)
  const folders = new Set(['/'])
  for (const filename of tracked) {
    let folder = path.posix.dirname('/' + filename)
    while (!folders.has(folder)) {
      folders.add(folder)
      folder = path.posix.dirname(folder)
    }
  }
  const host = {
    fileExists: (name) => files.has(name.slice(1)),
    readFile: (name) => files.get(name.slice(1)),
    directoryExists: (dir) => folders.has(dir),
    getCurrentDirectory: () => '/',
    useCaseSensitiveFileNames: true,
  }
  const options = { moduleResolution: ts.ModuleResolutionKind.Node10, resolveJsonModule: true }
  const cache = ts.createModuleResolutionCache('/', (name) => name, options)
  function resolve(specifier, importer) {
    if (!specifier.startsWith('./') && !specifier.startsWith('../')) return undefined
    const result = ts.resolveModuleName(specifier, '/' + importer, options, host, cache).resolvedModule
    const name = result?.resolvedFileName.slice(1)
    return files.has(name) ? name : undefined
  }
  const read = (name) => files.get(name)
  return indexCatalog(tracked, read, resolve, runnerDirectory(tracked, read), true)
}

function indexCatalog(tracked, read, resolve, selectRunner, bounded = false, native = []) {
  const deadline = bounded ? Date.now() + 5000 : Infinity
  const isFixtureTest = playwrightFixtureResolver(read, resolve)

  let pairBudget = 50000
  const layerCases = [],
    interactions = [],
    components = [],
    implementationFiles = new Set(),
    parsedSources = new Set()
  const tests = [],
    helpers = [],
    files = [],
    candidates = [],
    warnings = [],
    diagnostics = [],
    reverse = new Map(),
    named = new Set()
  const placements = browserPlacement(read, resolve, () => {
    if (Date.now() > deadline) throw new RangeError('Scan exceeded its processing budget.')
  }, file => [...(reverse.get(file) ?? [])].filter(path => implementationFiles.has(path)))
  let parsed = 0
  for (const filename of tracked.filter((p) => sourceFile.test(p))) {
    const content = read(filename)
    if (content === undefined) {
      diagnostics.push({ path: filename, reason: unreadable })
      continue
    }
    if (bounded && Date.now() > deadline) throw new RangeError('Scan exceeded its processing budget.')
    const result = parseSource(filename, content, bounded ? deadline : undefined)
    if (bounded) {
      const count = result.cases.length
      pairBudget -= count * (count - 1) / 2
      if (pairBudget < 0) throw new RangeError('Too many test comparisons in this scan.')
    }
    parsed++
    if (result.errors.length) {
      diagnostics.push({ path: filename, reason: 'Parse error', errors: result.errors })
      continue
    }
    parsedSources.add(filename)
    const targets = new Map()
    for (const specifier of result.imports) {
      const target = resolve(specifier, filename)
      if (!target) continue
      targets.set(specifier, target)
      if (!reverse.has(target)) reverse.set(target, new Set())
      reverse.get(target).add(filename)
    }
    for (const helper of result.navigationHelpers) helpers.push({ ...helper, path: filename })
    const isNamed = namedSpec.test(filename)
    if (isNamed) named.add(filename)
    const importedRunners = new Set(result.imports.map((name) => runnerModules.get(name)).filter(Boolean))
    if (result.cases.some(c => c.e2eTest)) importedRunners.add('e2e')
    if (!isNamed && !result.cases.length && !importedRunners.size &&
        !/(?:^|\/)(?:__tests__|__mocks__|__fixtures__|fixtures|node_modules|tests?|e2e|stories|\.storybook)(?:\/|$)|\.(?:stories|story|spec|test|cy|d)\.[^.]+$/i.test(filename)) {
      implementationFiles.add(filename)
      placements.renderIds(result.source)
      if (/<(?:input|textarea|button|form)\b/.test(content)) components.push(filename)
    }
    if (!isNamed && !result.cases.length && !importedRunners.size) continue
    const runner = importedRunners.size === 1 ? [...importedRunners][0] : selectRunner(filename)
    const warningRunners = new Set(importedRunners)
    if (runner !== 'unknown') warningRunners.add(runner)
    // A project fixture can identify a Playwright test even in a directory configured for Jest.
    if (targets.size) warningRunners.add('playwright')
    const fixtureTest = (moduleName, name, requireStandardPage) =>
      isFixtureTest(filename, moduleName, name, requireStandardPage)
    for (const warningRunner of warningRunners) {
      const observed = testWarnings(result.source, warningRunner, fixtureTest, warningRunner === runner)
      for (const warning of unsuppressedWarnings(result.source, observed))
        warnings.push({ ...warning, path: filename, runner: warningRunner })
    }
    if (bounded && Date.now() > deadline) throw new RangeError('Scan exceeded its processing budget.')
    if (!isNamed && !result.cases.length) continue
    const declarations = result.cases.map(declaration)
    const file = { path: filename, runner, named: isNamed, declarations }
    files.push(file)
    const imports = new Map(
      [...result.namedImports].map(([local, binding]) => [
        local,
        { original: binding.original, path: targets.get(binding.module) },
      ])
    )
    for (const c of result.cases) {
      if ((runner === 'playwright' || warningRunners.has('playwright')) && c.placement)
        placements.index({ path: filename, runner: 'playwright', cases: [caseRef(c)] }, c.placement.registration, c.placement.fn)
      if (c.e2eTest || runner === 'playwright') {
        for (const interaction of c.interactions)
          interactions.push({ path: filename, runner: c.e2eTest ? 'e2e' : runner, cases: [caseRef(c)], interaction })
      }
      const facts = c.layerFacts.filter((fact) => fact.layer !== 'e2e' || runner === 'playwright')
      for (const fact of facts) if (fact.unitModule) fact.implementation = targets.get(fact.unitModule)
      if (facts.length) layerCases.push({ path: filename, runner, declaration: caseRef(c), facts })
      for (const review of c.layerReviews) {
        if (review.fromLayer === 'e2e' && runner !== 'playwright') continue
        candidates.push({
          ...review, kind: 'layer-review', path: filename, runner, cases: [caseRef(c)], reviewOnly: true, strength: 1,
        })
      }
    }
    tests.push({ file, facts: result.cases.map((c) => c.navigation), imports })
    candidates.push(...localCandidates(filename, runner, result.cases))
  }
  for (const { path: filename, runner, named: isNamed, cases, reason, errors } of native) {
    parsed++
    if (!cases) {
      diagnostics.push({ path: filename, reason, errors })
      if (isNamed) files.push({ path: filename, runner, named: true, diagnostic: reason, declarations: [] })
    } else if (isNamed || cases.length) {
      files.push({ path: filename, runner, named: isNamed, declarations: cases.map(declaration) })
      // RSpec examples reach their assertions through an implicit subject or response, so examples that
      // differ only in setup are distinct tests that share their assertion text.
      candidates.push(...localCandidates(filename, runner, cases).filter((row) => !indirect.includes(row.kind)))
    }
  }
  for (const diagnostic of diagnostics) {
    if (namedSpec.test(diagnostic.path)) {
      files.push({
        path: diagnostic.path,
        runner: selectRunner(diagnostic.path),
        named: true,
        diagnostic: diagnostic.reason,
        declarations: [],
      })
    }
  }
  for (const file of files.filter((f) => !f.named)) {
    const { importers, exampleChain } = importingSpecs(file.path, reverse, named)
    if (!importers.length) continue
    for (const c of file.declarations.filter((c) => c.eager && !c.inactive)) {
      candidates.push({
        kind: 'shared-registration',
        path: file.path,
        runner: file.runner,
        cases: [c],
        importers,
        exampleChain,
        strength: importers.length,
      })
    }
  }
  for (const entry of layerCases) {
    entry.facts = entry.facts.filter(
      (fact) => fact.layer !== 'unit' || (parsedSources.has(fact.implementation) && !/\.d\.[cm]?ts$/i.test(fact.implementation))
    )
  }
  for (const row of layerCandidates(layerCases, bounded)) candidates.push(row)
  if (interactions.length && components.length) {
    const getSource = filename => {
      if (bounded && Date.now() > deadline) throw new RangeError('Scan exceeded its processing budget.')
      if (!implementationFiles.has(filename)) return
      const text = read(filename)
      if (text === undefined) return
      const source = ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true)
      if (!source.parseDiagnostics.length) return source
    }
    const findMessageId = messageLookup(new Set(tracked), reverse, implementationFiles, read)
    const traceComponent = createComponentTrace(components, getSource, resolve, findMessageId, partialComponentImports(tracked, read))
    for (const { interaction, ...test } of interactions) {
      if (bounded && Date.now() > deadline) throw new RangeError('Scan exceeded its processing budget.')
      const trace = traceComponent(interaction)
      if (!trace) continue
      const { action, control, observation, setupLine, assertionLine } = interaction
      candidates.push({
        ...test, kind: 'layer-review', fromLayer: 'e2e', toLayer: 'component', reviewOnly: true, strength: 1,
        evidence: {
          pattern: action === 'inspect' ? 'client-render' : 'client-interaction',
          action, control, observation, setupLine, assertionLine, trace,
          ...(interaction.entryLink ? { entryLink: interaction.entryLink } : {}),
          ...(interaction.pageHeading ? { pageHeading: interaction.pageHeading } : {}),
          ...(interaction.fields?.length ? { filledControls: interaction.fields.map(field => field.control) } : {}),
        },
        requirement: (trace.requirements?.length ? trace.requirements.join(' ') + ' ' : '') +
          'Render this component and repeat the interaction and assertion. Verify the replacement catches the same fault before moving the check.',
        preserve: 'Keep any independent checks for routing, persistence, browser behavior, or a real service response.',
      })
    }
  }
  for (const review of placements.rows())
    candidates.push({ ...review, kind: 'layer-review', strength: 1 })
  const sources = sourceReader(read, resolve)
  const navigation = navigationCandidates(tests, helpers, reverse, named, bounded)
  for (const row of navigation) {
    if (bounded && Date.now() > deadline) throw new RangeError('Scan exceeded its processing budget.')
    row.editBoundary = editBoundary(row, sources, sharedObserver(row, navigation))
    candidates.push(row)
  }
  return {
    version: 1,
    compiler: ts.version,
    trackedFiles: tracked.length,
    parsedSources: parsed,
    files,
    candidates,
    warnings,
    diagnostics,
  }
}

function roundRobin(buckets) {
  const out = []
  for (let i = 0, any = true; any; i++) {
    any = false
    for (const rows of buckets)
      if (i < rows.length) {
        out.push(rows[i])
        any = true
      }
  }
  return out
}

function rankedByKind(rows) {
  rows.sort(
    (a, b) => b.strength - a.strength || compareText(a.path, b.path) || a.cases[0].line - b.cases[0].line
  )
  const files = new Map()
  for (const row of rows) {
    if (!files.has(row.path)) files.set(row.path, [])
    files.get(row.path).push(row)
  }
  return roundRobin([...files.values()])
}

function countBy(rows, key) {
  const counts = {}
  for (const row of rows) counts[row[key]] = (counts[row[key]] ?? 0) + 1
  return counts
}

export function queryIndex(index, options = {}) {
  if (index.version !== 1) throw new Error('Unsupported index version.')
  const { view = 'candidates', runner, kind, level, paths, offset = 0, limit = 20, details = false } = options
  if (!['candidates', 'inventory', 'warnings'].includes(view)) throw new Error('Unknown view.')
  if (runner && ![...runners, 'rspec', 'e2e', 'unknown'].includes(runner)) throw new Error('Unknown runner.')
  if (kind && view === 'inventory') throw new Error('--kind applies to candidates or warnings.')
  if (kind && !(view === 'warnings' ? warningKinds : candidateKinds).includes(kind))
    throw new Error(`Unknown kind for the ${view} view.`)
  if (level && (view !== 'warnings' || !warningLevels.includes(level)))
    throw new Error('Select high, medium, or review in the warnings view.')
  if (view === 'warnings' && !Array.isArray(index.warnings))
    throw new Error('Rebuild the index to scan for warnings.')
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1)
    throw new Error('Use a nonnegative offset and a positive limit.')
  if (paths && (!Array.isArray(paths) || !paths.every((p) => typeof p === 'string')))
    throw new Error('Expected an array of repository-relative paths.')
  const selected = paths ? new Set(paths) : null
  const warnings = (index.warnings ?? []).filter((row) => {
    if (runner && row.runner !== runner) return false
    if (selected && !selected.has(row.path)) return false
    if (view === 'warnings' && kind && row.kind !== kind) return false
    return !level || row.level === level
  })
  let rows, counts
  if (view === 'warnings') {
    rows = warnings.sort(
      (a, b) =>
        warningLevels.indexOf(a.level) - warningLevels.indexOf(b.level) ||
        compareText(a.path, b.path) || a.line - b.line || a.column - b.column || compareText(a.kind, b.kind)
    )
    counts = countBy(rows, 'kind')
  } else if (view === 'candidates') {
    const eligible = index.candidates.filter((c) => {
      if (runner && c.runner !== runner) return false
      if (!selected || selected.has(c.path) || selected.has(c.lower?.path) || c.importers?.some(p => selected.has(p))) return true
      const trace = c.evidence?.trace
      return trace && [trace.path, trace.rulePath, trace.handlerPath, trace.setterPath].some(p => selected.has(p))
    })
    counts = countBy(eligible, 'kind')
    const buckets = new Map([...reviewKinds, ...indirect].map((k) => [k, []]))
    for (const row of eligible) if (!kind || row.kind === kind) buckets.get(row.kind).push(row)
    for (const [k, items] of buckets) buckets.set(k, rankedByKind(items))
    rows = [
      ...roundRobin(reviewKinds.map((k) => buckets.get(k))),
      ...roundRobin(indirect.map((k) => buckets.get(k))),
    ]
  } else {
    rows = index.files
      .filter((f) => (!runner || f.runner === runner) && (!selected || selected.has(f.path)))
      .map((file) => {
        const active = file.declarations.filter((c) => !c.inactive && c.eager)
        const variedCalls = active.reduce((count, c) => count + c.variedCalls.length, 0)
        const tableCases = active.filter((c) => c.parameterized).length
        return {
          path: file.path,
          runner: file.runner,
          named: file.named,
          caseCount: file.declarations.length,
          ...(file.diagnostic ? { diagnostic: file.diagnostic } : {}),
          tableCases,
          variedCalls,
          ...(active.some(c => c.observedNavigations) ? { observedNavigations: active.reduce((n,c) => n + (c.observedNavigations?.length ?? 0), 0) } : {}),
          ...(details ? { declarations: file.declarations } : {}),
        }
      })
    rows.sort(
      (a, b) =>
        b.tableCases - a.tableCases || b.variedCalls - a.variedCalls || compareText(a.path, b.path)
    )
    counts = countBy(rows, 'runner')
  }
  return {
    view,
    ...(view === 'warnings' || warnings.length ? { warningCounts: countBy(warnings, 'level') } : {}),
    total: rows.length,
    counts,
    offset,
    limit,
    more: offset + limit < rows.length,
    rows: rows.slice(offset, offset + limit),
  }
}

const help = `Review JavaScript, TypeScript, and RSpec tests without running project code.

  node scripts/scan.mjs index --repo DIR [--out FILE]
  node scripts/scan.mjs pyramid snapshot --repo DIR [--manifest FILE] > snapshot.json
  node scripts/scan.mjs pyramid --before before.json --after after.json
  node scripts/scan.mjs pyramid --counts FILE
  node scripts/scan.mjs check-edit --index BASELINE --repo PROPOSED --path TESTFILE --line CALLLINE
  node scripts/scan.mjs query --index FILE [--view candidates|inventory|warnings]
      [--runner jest|playwright|vitest|e2e|rspec|unknown] [--kind KIND] [--level high|medium|review] [--paths FILE]
      [--offset N] [--limit N] [--details]

  node scripts/scan.mjs stryker candidates --before REPORT [--offset N] [--limit N]
  node scripts/scan.mjs stryker verify --before BASELINE --after AFTER
      --remove-file FILE --remove-name TITLE --keep-file FILE --keep-name TITLE

pyramid snapshot counts recognized JS/TS test declarations from the Git root, including new nonignored files.
Use --manifest only to select specific files. Compare snapshots from the same checkout or linked Git worktrees.

--paths takes a JSON array of repository-relative paths. A shared module also matches
its importing specs. --details adds test titles, suite names, lines and calls to inventory.
Candidate kinds: ${candidateKinds.join(', ')}.
Warning kinds: ${warningKinds.join(', ')}.
Warnings list higher levels first. Use --level to show one level. Each warning includes a source location and a suggested action.
Layer overlaps show concrete inputs and asserted outcomes at two test layers. Review the behavior at each boundary.

Observed navigation rows show a request or response waiter, a navigation on the same receiver,
and where the test awaits the waiter. The scanner recognizes adjacent statements or an awaited
two-item Promise.all. Conditional branches, optional calls, and tests with explicit skip/fixme
are omitted from these leads. Stubs require an earlier source line and an awaited route.
A member name in an imported file is a possible call target. A route
fulfillment in the test does not prove which response satisfied the waiter.

The default page alternates structural and observed-navigation kinds before assertion-only matches. Within each kind
it rotates files, starting with longer assertion-bearing matches. Inventory lists case tables
and repeated literal calls first. Runner labels use imports, configuration names, and
package test commands. By default, index creates a temporary file and reports its absolute path in indexPath.
With --out, choose a new file outside Git metadata. Test declarations are static, not expanded runner results. Static
imports can be conditional or type-erased. Pairs share a lexical scope and registration inputs.
Matching assertion text can still exercise different setup or conditions. Follow helpers and
requests before assigning service ownership or removing a check.

RSpec files (*_spec.rb and Ruby files under spec/) need Ruby 4.0 or later on PATH. They report the identical-body
and body-prefix kinds only. An RSpec row can also pair two identical shared-example inclusions. Sibling RSpec
examples share every let and hook of their group. Without Ruby, those files appear in inventory with a
diagnostic.`

function newIndexPath(repo, destination) {
  const parent = fs.realpathSync(path.dirname(path.resolve(destination)))
  const out = path.join(parent, path.basename(destination))
  for (const flag of ['--git-dir', '--git-common-dir']) {
    const metadata = fs.realpathSync(path.resolve(repo, git(repo, 'rev-parse', flag).trim()))
    const relative = path.relative(metadata, out)
    if (
      !relative ||
      (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
    )
      throw new Error('Choose an output path outside Git metadata.')
  }
  if (fs.lstatSync(out, { throwIfNoEntry: false }))
    throw new Error('Choose a new output file. The destination already exists.')
  if (trackedFiles(repo).includes(slash(path.relative(repo, out))))
    throw new Error('Choose an untracked output file.')
  return out
}

export function checkEdit(index, directory, filename, callLine) {
  const refuse = (reason) => ({ accepted: false, reason })
  if (index.version !== 1 || index.trackedChanges || !/^[0-9a-f]{40,64}$/.test(index.revision))
    return refuse('A clean committed baseline index is required.')
  const choices = index.candidates.filter(
    (c) => c.kind === navigationKind && c.path === filename && c.callSite.line === callLine
  )
  if (choices.length !== 1)
    return refuse('Choose one unambiguous navigation candidate by its test path and call line.')
  const row = choices[0]
  if (!row.editBoundary) return refuse('Rebuild the baseline index with edit-boundary support.')
  const root = git(directory, 'rev-parse', '--show-toplevel').trim()
  const tracked = new Set(trackedFiles(root))
  if (![row.path, row.source].every((f) => tracked.has(f)))
    return refuse('A protected source file moved or was removed.')
  const changed = git(
    root,
    'diff',
    '--no-ext-diff',
    '--name-only',
    '--no-renames',
    '-z',
    index.revision,
    '--'
  )
    .split('\0')
    .filter(Boolean)
  if (changed.some((f) => f !== row.source))
    return refuse(
      'A protected caller or another tracked file changed: ' + changed.find((f) => f !== row.source)
    )
  const raw = git(
    root,
    'diff',
    '--raw',
    '--no-ext-diff',
    '--no-renames',
    '-z',
    index.revision,
    '--',
    row.source
  )
  if (raw && raw.slice(1, 7) !== raw.slice(8, 14)) return refuse('The tracked helper file mode changed.')
  const abs = path.join(root, row.source)
  if (!fs.lstatSync(abs, { throwIfNoEntry: false })?.isFile() || fs.realpathSync(abs) !== abs)
    return refuse('The proposed helper must be a regular tracked file.')
  const resolve = resolver(root, tracked)
  const sources = sourceReader(
    (f) => git(root, 'show', index.revision + ':' + f),
    (specifier, importer) => resolve(specifier, path.join(root, importer))
  )
  const boundary = editBoundary(row, sources, sharedObserver(row, index.candidates))
  if (JSON.stringify(boundary) !== JSON.stringify(row.editBoundary))
    return refuse('Baseline fixture evidence does not match the stored plan.')
  const before = sources.read(row.source)
  const after = ts.createSourceFile(row.source, fs.readFileSync(abs, 'utf8'), ts.ScriptTarget.Latest, true)
  return validateSourceEdit(row, before, after, boundary)
}

function main(argv) {
  if (!argv.length || argv.includes('--help') || argv.includes('-h')) {
    console.log(help)
    return
  }
  const [command, ...args] = argv
  if (command === 'stryker') return runStryker(args)
  if (command === 'pyramid') {
    console.log(pyramidReport(args))
    return
  }
  const opts = Object.fromEntries(
    ['repo', 'out', 'index', 'view', 'runner', 'kind', 'level', 'paths', 'offset', 'limit', 'path', 'line'].map(
      (name) => [name, { type: 'string' }]
    )
  )
  opts.details = { type: 'boolean' }
  const { values } = parseArgs({ args, options: opts })
  if (command === 'index' && values.repo) {
    const root = git(values.repo, 'rev-parse', '--show-toplevel').trim()
    const destination = values.out ?? path.join(os.tmpdir(), `prune-tests-${randomUUID()}.json`)
    const out = newIndexPath(root, destination)
    const index = buildIndex(root)
    const temp = fs.mkdtempSync(path.join(path.dirname(out), '.scan-'))
    try {
      const file = path.join(temp, 'index.json')
      fs.writeFileSync(file, JSON.stringify(index) + '\n', { mode: values.out === undefined ? 0o600 : 0o666 })
      fs.linkSync(file, out) // Publish atomically and fail if another writer created the destination.
    } finally {
      fs.rmSync(temp, { recursive: true, force: true })
    }
    console.log(
      JSON.stringify({
        ...(values.out === undefined ? { indexPath: out } : {}),
        version: index.version,
        revision: index.revision,
        trackedChanges: index.trackedChanges,
        parsedSources: index.parsedSources,
        inventoryFiles: index.files.length,
        candidates: index.candidates.length,
        diagnosticFiles: index.diagnostics.length,
        byKind: countBy(index.candidates, 'kind'),
        ...(index.warnings.length ? { warningCounts: countBy(index.warnings, 'level') } : {}),
      })
    )
  } else if (
    command === 'check-edit' &&
    values.index &&
    values.repo &&
    values.path &&
    Number.isSafeInteger(Number(values.line)) &&
    Number(values.line) > 0
  ) {
    const report = checkEdit(
      JSON.parse(fs.readFileSync(values.index, 'utf8')),
      values.repo,
      values.path,
      Number(values.line)
    )
    console.log(JSON.stringify(report))
    if (!report.accepted) process.exitCode = 1
  } else if (command === 'query' && values.index) {
    const index = JSON.parse(fs.readFileSync(values.index, 'utf8'))
    const paths = values.paths ? JSON.parse(fs.readFileSync(values.paths, 'utf8')) : undefined
    console.log(
      JSON.stringify(
        queryIndex(index, {
          ...values,
          paths,
          offset: Number(values.offset ?? 0),
          limit: Number(values.limit ?? 20),
        })
      )
    )
  } else throw new Error('Expected index, query, check-edit, pyramid, or stryker. See --help.')
}

const entry = process.argv[1]
if (
  entry &&
  import.meta.url &&
  fs.existsSync(entry) &&
  fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url))
) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

export { main as runScanner }
