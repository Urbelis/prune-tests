// @ts-check
import fs from 'node:fs'
import path from 'node:path'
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

/** @param {string} root @param {string} name */
function readSource(root, name) {
  const absolute = path.join(root, name)
  let current = root
  for (const segment of name.split('/')) {
    current = path.join(current, segment)
    const stat = fs.lstatSync(current, { throwIfNoEntry: false })
    if (!stat) return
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
