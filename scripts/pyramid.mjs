// @ts-check
export const pyramidLayers = Object.freeze(/** @type {const} */ (['e2e', 'integration', 'component', 'unit']))
const labels = ['E2E', 'Integration', 'Component', 'Unit', 'Total']

/** @typedef {Partial<Record<typeof pyramidLayers[number], number | null>>} LayerCounts */

/** @param {LayerCounts} counts @param {string} side */
function measuredCounts(counts, side) {
  if (!counts || typeof counts !== 'object' ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(counts)))
    throw new Error('Provide an object with the ' + side + ' counts.')
  for (const layer of Object.keys(counts))
    if (!pyramidLayers.some(name => name === layer)) throw new Error('Unknown layer in ' + side + ' counts: ' + layer)

  return pyramidLayers.map(layer => {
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

/** @param {{scope: string, before: LayerCounts, after: LayerCounts}} report */
export function renderPyramid({ scope, before, after }) {
  if (typeof scope !== 'string' || !scope.trim()) throw new Error('Give the measured scope a name.')
  const start = measuredCounts(before, 'before'), end = measuredCounts(after, 'after')
  let peak = 0n
  for (const value of [...start, ...end]) if (value !== null && value > peak) peak = value
  start.push(total(start))
  end.push(total(end))

  const rows = start.map((old, i) => {
    const current = end[i], delta = old !== null && current !== null ? current - old : null
    return [labels[i], old?.toString() ?? '?', current?.toString() ?? '?',
      delta === null ? '?' : delta > 0n ? '+' + delta : String(delta)]
  })
  const headings = ['Layer', 'Before', 'After', 'Change']
  const widths = headings.map((heading, i) => Math.max(heading.length, ...rows.map(row => row[i].length)))
  // Allow for three separators and a space between each count and its bar.
  const available = 80 - widths.reduce((a, b) => a + b) - 11
  const limit = BigInt(Math.max(1, Math.min(16, Math.floor(available / 2))))
  const scale = peak > limit ? (peak + limit - 1n) / limit : 1n
  const barWidth = Number((peak + scale - 1n) / scale)

  /** @param {bigint | null | undefined} count */
  function bar(count) {
    const size = count ? Number((count + scale - 1n) / scale) : 0
    const left = Math.floor((barWidth - size) / 2)
    return (' '.repeat(left) + '#'.repeat(size)).padEnd(barWidth)
  }

  /** @param {string[]} cells @param {bigint | null} [old] @param {bigint | null} [current] */
  function format(cells, old, current) {
    return [
      cells[0].padEnd(widths[0]),
      cells[1].padStart(widths[1]) + ' ' + bar(old),
      cells[2].padStart(widths[2]) + ' ' + bar(current),
      cells[3].padStart(widths[3]),
    ].join(' | ')
  }

  const safeScope = scope.trim().replace(/[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu,
    char => '\\u{' + char.codePointAt(0)?.toString(16) + '}')
  const lines = ['Test pyramid - ' + safeScope, format(headings)]
  for (const [i, row] of rows.entries()) {
    const layer = i < pyramidLayers.length
    lines.push(format(row, layer ? start[i] : null, layer ? end[i] : null))
  }
  if (peak) lines.push(scale === 1n ? 'Each # represents one test.' : 'Bars use one # per ' + scale + ' tests, rounded up.')
  if (start.includes(null) || end.includes(null)) lines.push('? = unknown')
  return lines.join('\n')
}
