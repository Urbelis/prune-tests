// @ts-check
export const pyramidLayers = Object.freeze(/** @type {const} */ (['e2e', 'integration', 'component', 'unit']))
const countKeys = /** @type {const} */ ([...pyramidLayers, 'unclassified'])
const labels = ['E2E', 'Integration', 'Component', 'Unit']

/** @typedef {Partial<Record<typeof countKeys[number], number | null>>} LayerCounts */

/** @param {LayerCounts} counts @param {string} side */
function measuredCounts(counts, side) {
  if (!counts || typeof counts !== 'object' ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(counts)))
    throw new Error('Provide an object with the ' + side + ' counts.')
  for (const layer of Object.keys(counts))
    if (!countKeys.some(name => name === layer)) throw new Error('Unknown layer in ' + side + ' counts: ' + layer)

  return countKeys.map(layer => {
    if (!Object.hasOwn(counts, layer) || counts[layer] === null) return null
    const count = counts[layer]
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0)
      throw new Error('Use a nonnegative safe integer or null for ' + side + '.' + layer + '.')
    return BigInt(count)
  })
}

/** @param {(bigint | null)[]} counts */
function total(counts) {
  let sum = 0n
  for (const count of counts) {
    if (count === null) return null
    sum += count
  }
  return sum
}

/** @param {string} text @param {number} width */
function centered(text, width) {
  return (' '.repeat(Math.floor((width - text.length) / 2)) + text).padEnd(width)
}

/** @param {{scope: string, before: LayerCounts, after: LayerCounts}} report */
export function renderPyramid({ scope, before, after }) {
  if (typeof scope !== 'string' || !scope.trim()) throw new Error('Give the measured scope a name.')
  const start = measuredCounts(before, 'before'), end = measuredCounts(after, 'after')
  const rowLabels = [...labels]
  if (Object.hasOwn(before, 'unclassified') || Object.hasOwn(after, 'unclassified')) rowLabels.push('Unclassified')
  else {
    start.pop()
    end.pop()
  }

  let peak = 0n
  for (let i = 0; i < pyramidLayers.length; i++) {
    for (const count of [start[i], end[i]]) if (count !== null && count > peak) peak = count
  }
  const scale = peak > 23n ? (peak + 22n) / 23n : 1n
  const panel = Math.max('Before'.length, Number((peak + scale - 1n) / scale) + 2)
  /** @param {bigint | null} count */
  function tier(count) {
    if (count === null) return centered('?', panel)
    if (count === 0n) return centered('', panel)
    const size = Number((count + scale - 1n) / scale)
    return centered('/' + '#'.repeat(size) + '\\', panel)
  }

  const safeScope = scope.trim().replace(/[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu,
    char => '\\u{' + char.codePointAt(0)?.toString(16) + '}')
  const lines = [
    'Test pyramid - ' + safeScope, '',
    (centered('Before', panel) + '      ' + centered('After', panel)).trimEnd(),
  ]
  for (const [i, label] of labels.entries()) lines.push(tier(start[i]) + '      ' + tier(end[i]) + '    ' + label)

  rowLabels.push('Total')
  start.push(total(start))
  end.push(total(end))
  const rows = rowLabels.map((label, i) => {
    const old = start[i], current = end[i], delta = old !== null && current !== null ? current - old : null
    return [label, old?.toString() ?? '?', current?.toString() ?? '?',
      delta === null ? '?' : delta > 0n ? '+' + delta : String(delta)]
  })
  rows.unshift(['Layer', 'Before', 'After', 'Change'])
  const widths = rows[0].map((_, i) => Math.max(...rows.map(row => row[i].length)))
  lines.push('', ...rows.map(row => row.map((cell, i) =>
    i === 0 ? cell.padEnd(widths[i]) : cell.padStart(widths[i])
  ).join(' | ')))
  if (peak) lines.push(scale === 1n ? 'Each # represents one test.' : 'Tiers use one # per ' + scale + ' tests, rounded up.')
  if (start.includes(null) || end.includes(null)) lines.push('? = unknown')
  return lines.join('\n')
}
