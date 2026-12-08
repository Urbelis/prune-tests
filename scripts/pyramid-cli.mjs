// @ts-check
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { pyramidLayers, renderPyramid } from './pyramid.mjs'
import { capturePyramidSnapshot, captureRepositoryPyramidSnapshot, normalizePyramidManifest } from './pyramid-snapshot.mjs'

/** @param {string} filename */
function readJson(filename) {
  return JSON.parse(readFileSync(filename, 'utf8'))
}

/** @param {unknown} value @returns {value is number} */
function isCount(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** @param {string} filename */
function readSnapshot(filename) {
  const data = readJson(filename)
  if (data?.version === 2) {
    if (typeof data.repository !== 'string' || !data.repository.trim() ||
        typeof data.scope !== 'string' || !data.scope.trim() || !isCount(data.testFiles) ||
        ![...pyramidLayers, 'unclassified'].every(layer => isCount(data.counts?.[layer])))
      throw new Error('Expected a complete repository snapshot in ' + filename)
    return { kind: /** @type {const} */ ('repository'), repository: data.repository, scope: data.scope,
      testFiles: data.testFiles, counts: data.counts }
  }
  const manifest = normalizePyramidManifest(data)
  if (data.version !== 1 || !Array.isArray(data.missing) ||
      !data.missing.every(/** @param {unknown} name */ name => typeof name === 'string' && Object.hasOwn(manifest.files, name)) ||
      !pyramidLayers.every(layer => isCount(data.counts?.[layer])))
    throw new Error('Expected a complete pyramid snapshot in ' + filename)
  return { kind: /** @type {const} */ ('selection'), ...manifest, counts: data.counts, missing: new Set(data.missing) }
}

/** @param {string[]} args */
export function pyramidReport(args) {
  if (args[0] === 'snapshot') {
    const { values } = parseArgs({ args: args.slice(1), options: { repo: { type: 'string' }, manifest: { type: 'string' } } })
    const repo = values.repo ?? '.'
    return JSON.stringify(values.manifest === undefined ? captureRepositoryPyramidSnapshot(repo) :
      capturePyramidSnapshot(repo, readJson(values.manifest)))
  }
  const { values } = parseArgs({ args, options: { before: { type: 'string' }, after: { type: 'string' }, counts: { type: 'string' } } })
  if (values.counts && !values.before && !values.after) return renderPyramid(readJson(values.counts))
  if (values.counts || !values.before || !values.after)
    throw new Error('Use --before FILE and --after FILE for snapshots, or --counts FILE for measured counts.')

  const before = readSnapshot(values.before), after = readSnapshot(values.after)
  if (before.kind === 'repository' || after.kind === 'repository') {
    if (before.kind !== 'repository' || after.kind !== 'repository')
      throw new Error('Use two repository snapshots or two snapshots of the same selected files.')
    if (before.repository !== after.repository || before.scope !== after.scope)
      throw new Error('Compare snapshots from the same Git repository and counting scope.')
    return renderPyramid({ scope: before.scope, before: before.counts, after: after.counts }) +
      '\nTest files with recognized declarations: ' + before.testFiles + ' before, ' + after.testFiles + ' after.'
  }
  if (before.scope !== after.scope || JSON.stringify(before.files) !== JSON.stringify(after.files))
    throw new Error('Compare snapshots with the same scope, files, and layer assignments.')
  const paths = Object.keys(before.files)
  const absent = paths.filter(name => before.missing.has(name) && after.missing.has(name))
  if (absent.length === paths.length) throw new Error('None of the selected test files existed in either snapshot.')
  const fileCount = paths.length - absent.length
  const chart = renderPyramid({ scope: before.scope, before: before.counts, after: after.counts })
  return chart + '\nCounted test declarations in ' + fileCount + ' selected ' + (fileCount === 1 ? 'file.' : 'files.') +
    (absent.length ? '\nPaths absent in both snapshots: ' + JSON.stringify(absent) : '')
}
