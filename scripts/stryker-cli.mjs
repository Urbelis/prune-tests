// @ts-check
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { parseStrykerReport, findStrykerCandidates } from './stryker-report.mjs'
import { verifyStrykerCut } from './stryker-cut.mjs'

/** @param {string | undefined} value @param {string} flag */
function required(value, flag) {
  if (!value?.trim()) throw new Error('Supply --' + flag + '.')
  return value
}

/** @param {string} path */
function readReport(path) {
  const contents = readFileSync(path, 'utf8')
  try {
    return parseStrykerReport(JSON.parse(contents))
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('Invalid JSON in ' + path + '.')
    throw error
  }
}

/** @param {string | undefined} value */
function pageNumber(value) {
  if (value === undefined) return undefined
  if (!/^\d+$/.test(value)) throw new Error('Supply whole numbers for --offset and --limit.')
  return Number(value)
}

/** @param {string[]} argv */
export function runStryker([mode, ...args]) {
  const string = { type: /** @type {const} */ ('string') }
  if (mode === 'candidates') {
    const { values } = parseArgs({ args, options: { before: string, offset: string, limit: string } })
    const before = readReport(required(values.before, 'before'))
    console.log(JSON.stringify(findStrykerCandidates(before, {
      offset: pageNumber(values.offset), limit: pageNumber(values.limit),
    })))
  } else if (mode === 'verify') {
    const { values } = parseArgs({ args, options: {
      before: string, after: string, 'remove-file': string, 'remove-name': string, 'keep-file': string, 'keep-name': string,
    } })
    const removed = {
      path: required(values['remove-file'], 'remove-file'),
      name: required(values['remove-name'], 'remove-name'),
    }
    const survivor = {
      path: required(values['keep-file'], 'keep-file'),
      name: required(values['keep-name'], 'keep-name'),
    }
    const before = readReport(required(values.before, 'before'))
    const after = readReport(required(values.after, 'after'))
    const result = verifyStrykerCut(before, after, removed, survivor)
    console.log(JSON.stringify(result))
    if (!result.verified) process.exitCode = 1
  } else throw new Error('Choose stryker candidates or stryker verify. See --help.')
}
