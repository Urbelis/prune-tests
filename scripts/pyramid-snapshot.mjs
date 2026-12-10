// @ts-check
import fs from 'node:fs'
import path from 'node:path'
import { git } from './scan-git.mjs'
import { parseSource } from './scan-source.mjs'
import { pyramidLayers } from './pyramid.mjs'

/** @typedef {typeof pyramidLayers[number]} Layer */
/** @typedef {{scope: string, files: Record<string, Layer>}} PyramidManifest */
/** @typedef {PyramidManifest & {version: 1, counts: Record<Layer, number>, missing: string[]}} PyramidSnapshot */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** @param {string} name */
function validSourcePath(name) {
  return /\.[cm]?[jt]sx?$/i.test(name) && !/[\\\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(name) &&
    !path.win32.parse(name).root && path.posix.normalize(name) === name &&
    !name.split('/').some(part => part === '..' || part.toLowerCase() === '.git')
}

/** @param {string} root @param {string} name @param {boolean} [discovered] */
function readSource(root, name, discovered = false) {
  const absolute = path.join(root, name)
  let current = root
  for (const segment of name.split('/')) {
    current = path.join(current, segment)
    const stat = fs.lstatSync(current, { throwIfNoEntry: false })
    if (!stat || (discovered && (stat.isSymbolicLink() ||
        (current === absolute ? !stat.isFile() : !stat.isDirectory())))) return
    if (stat.isSymbolicLink()) throw new Error('Selected path crosses a symbolic link: ' + name)
    if (current !== absolute && !stat.isDirectory()) throw new Error('Expected a directory: ' + current)
  }
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
  const fd = fs.openSync(current, flags)
  try {
    const stat = fs.fstatSync(fd, {bigint: true})
    const resolved = fs.realpathSync(current)
    const relative = path.relative(root, resolved)
    if (!stat.isFile() || path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep))
      throw new Error('Expected a regular source file inside the selected directory: ' + name)
    const bytes = fs.readFileSync(fd)
    const end = fs.lstatSync(current, {bigint: true})
    if (end.dev !== stat.dev || end.ino !== stat.ino || end.ctimeNs !== stat.ctimeNs ||
        BigInt(bytes.length) !== stat.size || fs.realpathSync(current) !== resolved)
      throw new Error('Selected file changed while reading: ' + name)
    try {
      return {id: stat.dev + ':' + stat.ino, text: new TextDecoder('utf-8', {fatal: true}).decode(bytes)}
    } catch {
      throw new Error('Expected UTF-8 test source: ' + name)
    }
  } finally {
    fs.closeSync(fd)
  }
}

/** @param {unknown} manifest @returns {PyramidManifest} */
export function normalizePyramidManifest(manifest) {
  if (!isObject(manifest) || typeof manifest.scope !== 'string' || !manifest.scope.trim() ||
      !isObject(manifest.files) || Object.keys(manifest.files).length === 0)
    throw new Error('Provide a scope and a nonempty files mapping from repository paths to test layers.')
  /** @type {Record<string, Layer>} */
  const files = {}
  for (const name of Object.keys(manifest.files).sort()) {
    if (!validSourcePath(name)) throw new Error('Expected a normalized repository-relative JS/TS path: ' + name)
    const assignment = manifest.files[name]
    const layer = pyramidLayers.find(layer => layer === assignment)
    if (!layer) throw new Error('Choose one of ' + pyramidLayers.join(', ') + ' for ' + name)
    files[name] = layer
  }
  return {scope: manifest.scope.trim(), files}
}

/**
 * Count scanner-recognized declarations in the selected working-tree files.
 * @param {string} repo
 * @param {unknown} manifest
 * @returns {PyramidSnapshot}
 */
export function capturePyramidSnapshot(repo, manifest) {
  const {scope, files} = normalizePyramidManifest(manifest)
  const root = fs.realpathSync(repo)
  if (!fs.statSync(root).isDirectory()) throw new Error('Expected a repository directory: ' + repo)

  const counts = {e2e: 0, integration: 0, component: 0, unit: 0}
  const missing = []
  const selected = new Map()
  for (const [name, layer] of Object.entries(files)) {
    const source = readSource(root, name)
    if (!source) {
      missing.push(name)
      continue
    }
    const previous = selected.get(source.id)
    if (previous) throw new Error('Selected paths refer to the same file: ' + previous + ' and ' + name)
    selected.set(source.id, name)
    const {cases, errors} = parseSource(name, source.text, undefined)
    if (errors.length) throw new Error('Could not parse ' + name + ':' + errors[0].line + ' (TS' + errors[0].code + ').')
    counts[layer] += cases.length
  }
  return {version: 1, scope, files, counts, missing}
}

const generatedDirs = new Set(['node_modules', 'vendor', 'coverage', 'dist', 'build', 'out', 'generated',
  '__generated__', '.next', '.nuxt', '.output', '.cache', '.yarn', 'storybook-static', 'playwright-report', 'test-results'])
const packageRoots = new Set(['packages', 'apps', 'modules'])
const generatedFile = /(?:\.d\.[cm]?ts|[.-](?:min|bundle|generated)\.[cm]?[jt]sx?)$/i
const suiteName = /\.(?:test|spec|cy)\.[cm]?[jt]sx?$/i
const suiteDir = /(?:^|\/)(?:__tests__|tests?|specs?)\//i
const runnerModules = new Set(['node:test', 'bun:test', '@playwright/test', 'playwright/test', '@jest/globals', 'vitest', 'mocha', 'ava', 'tape'])
const registration = /(?<![\w$.])(?:test|it|fit|xit|xtest|specify)\b/

/** @param {string} name */
function generatedSource(name) {
  const dirs = name.toLowerCase().split('/').slice(0, -1)
  return generatedFile.test(name) || dirs.some((dir, i) => generatedDirs.has(dir) &&
    (dir === 'node_modules' || !packageRoots.has(dirs[i - 1])))
}

/** @param {string} name @returns {Layer|'unclassified'} */
function repositoryLayer(name) {
  const segments = name.toLowerCase().replace(/end[-_]to[-_]end/g, 'e2e').split('/')
  const file = segments.pop() ?? ''
  const markers = new Set(segments.map(segment =>
    segment.replace(/^(?:tests?|specs?)[-_.]|[-_.](?:tests?|specs?)$/g, '')))
  const fileParts = file.split('.').slice(0, -1)
  if (['spec', 'test', 'cy'].includes(fileParts.at(-1) ?? '')) fileParts.pop()
  markers.add(fileParts.at(-1) ?? '')
  const layers = pyramidLayers.filter(layer => markers.has(layer))
  return layers.length === 1 ? layers[0] : 'unclassified'
}

/**
 * Count recognized test declarations across the working tree, including new, nonignored files.
 * @param {string} repo
 */
export function captureRepositoryPyramidSnapshot(repo) {
  const root = fs.realpathSync(git(repo, 'rev-parse', '--show-toplevel').replace(/\r?\n$/, ''))
  const repository = fs.realpathSync(git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir').replace(/\r?\n$/, ''))
  const paths = git(root, 'ls-files', '-t', '-z', '--cached', '--others', '--exclude-standard', '--deduplicate').split('\0')
  /** @type {Map<string, {layer: Layer|'unclassified', count: number}>} */
  const tests = new Map()
  for (const entry of paths) {
    const name = entry.slice(2)
    if (!validSourcePath(name) || generatedSource(name)) continue
    const source = readSource(root, name, true)
    if (!source) {
      if (entry.startsWith('S ')) throw new Error('Missing source in a sparse checkout: ' + name +
        '. Use a full checkout or a repository-wide test runner inventory.')
      continue
    }
    const layer = repositoryLayer(name)
    const previous = tests.get(source.id)
    if (previous) {
      if (previous.layer !== layer) previous.layer = 'unclassified'
      continue
    }
    const named = suiteName.test(name)
    const explicit = named || suiteDir.test(name) || layer !== 'unclassified'
    if (!named && source.text.length > 1024 * 1024 && source.text.split('\n').some(line => line.length > 16384)) continue
    if (!explicit && !registration.test(source.text)) continue
    const parsed = parseSource(name, source.text, undefined)
    if (parsed.errors.length && (explicit || /['"](?:@playwright\/test|@jest\/globals|vitest|node:test)['"]/.test(source.text)))
      throw new Error('Could not parse ' + name + ':' + parsed.errors[0].line + ' (TS' + parsed.errors[0].code + ').')
    if (!parsed.cases.length) continue
    const suite = explicit || parsed.imports.some(module => runnerModules.has(module))
    const count = suite ? parsed.cases.length : parsed.cases.filter(declaration => declaration.globalLiteral).length
    if (count) tests.set(source.id, {layer, count})
  }
  const counts = {e2e: 0, integration: 0, component: 0, unit: 0, unclassified: 0}
  for (const {layer, count} of tests.values()) counts[layer] += count
  return {version: /** @type {const} */ (2), scope: 'Repository-wide recognized JS/TS test declarations',
    repository, counts, testFiles: tests.size}
}
