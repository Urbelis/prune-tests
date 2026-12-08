// @ts-check
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { pyramidLayers, renderPyramid } from './pyramid.mjs'
import { capturePyramidSnapshot, normalizePyramidManifest } from './pyramid-snapshot.mjs'

/** @param {string} filename */
function readJson(filename) {
  return JSON.parse(readFileSync(filename, 'utf8'))
}

/** @param {string} filename */
function readSnapshot(filename) {
  const data = readJson(filename)
  const manifest = normalizePyramidManifest(data)
  if (data.version !== 1 || !Array.isArray(data.missing) ||
      !data.missing.every(/** @param {unknown} name */ name => typeof name === 'string' && Object.hasOwn(manifest.files, name)) ||
      !pyramidLayers.every(layer => Number.isSafeInteger(data.counts?.[layer]) && data.counts[layer] >= 0))
    throw new Error('Expected a complete pyramid snapshot in ' + filename)
  return { ...manifest, counts: data.counts, missing: new Set(data.missing) }
}

/** @param {string[]} args */
export function pyramidReport(args) {
  if (args[0] === 'snapshot') {
    const { values } = parseArgs({ args: args.slice(1), options: { repo: { type: 'string' }, manifest: { type: 'string' } } })
    if (!values.manifest) throw new Error('Select the reviewed test files with --manifest FILE.')
    return JSON.stringify(capturePyramidSnapshot(values.repo ?? '.', readJson(values.manifest)))
  }
  const { values } = parseArgs({ args, options: { before: { type: 'string' }, after: { type: 'string' }, counts: { type: 'string' } } })
  if (values.counts && !values.before && !values.after) return renderPyramid(readJson(values.counts))
  if (values.counts || !values.before || !values.after)
    throw new Error('Use --before FILE and --after FILE for snapshots, or --counts FILE for measured counts.')

  const before = readSnapshot(values.before), after = readSnapshot(values.after)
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
