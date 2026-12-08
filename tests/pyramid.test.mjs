import assert from 'node:assert/strict'
import test from 'node:test'
import { renderPyramid } from '../scripts/pyramid.mjs'

test('both pyramids use the same scale and show the signed change for every tier', () => {
  const before = { e2e: 3, integration: 4, component: 5, unit: 6 }
  const after = { e2e: 2, integration: 4, component: 5, unit: 7 }
  assert.equal(renderPyramid({ scope: 'Signup', before, after }), [
    'Test pyramid - Signup',
    'Layer       | Before         | After         | Change',
    'E2E         |      3   ###   |     2   ##    |     -1',
    'Integration |      4  ####   |     4  ####   |      0',
    'Component   |      5  #####  |     5  #####  |      0',
    'Unit        |      6 ######  |     7 ####### |     +1',
    'Total       |     18         |    18         |      0',
    'Each # represents one test.',
  ].join('\n'))
})

test('zero is measured, and missing counts keep each affected change and total unknown', () => {
  const result = renderPyramid({ scope: 'Alert', before: { e2e: 7, unit: null }, after: {
    e2e: 6, integration: 0, component: 0, unit: 0,
  } })
  assert.match(result, /^E2E\s+\|\s+7 #######\s+\|\s+6 ######\s+\|\s+-1$/m)
  assert.match(result, /^Unit\s+\|\s+\?\s+\|\s+0\s+\|\s+\?$/m)
  assert.match(result, /^Total\s+\|\s+\?\s+\|\s+6\s+\|\s+\?$/m)
  assert.match(result, /\? = unknown$/)
})

test('large suites retain exact sums and deltas within eighty columns', () => {
  const n = Number.MAX_SAFE_INTEGER
  const side = { e2e: n, integration: n, component: n, unit: n }
  const text = renderPyramid({ scope: 'Whole suite', before: side, after: { ...side, e2e: n - 1 } })
  const total = BigInt(n) * 4n
  assert.ok(text.includes(total.toString()) && text.includes((total - 1n).toString()))
  assert.match(text, /^Total\s+.*\|\s+-1$/m)
  assert.match(text, /rounded up\./)
  assert.ok(text.split('\n').every(row => row.length <= 80))
})

test('accepts a measured zero change and keeps scope text on a single safe line', () => {
  const side = { e2e: 0, integration: 0, component: 0, unit: 0 }
  const text = renderPyramid({ scope: 'Žinutės\n\u001b[31m\u202E', before: side, after: side })
  assert.equal(text.split('\n')[0], 'Test pyramid - Žinutės\\u{a}\\u{1b}[31m\\u{202e}')
  assert.match(text, /^Total\s+\|\s+0\s+\|\s+0\s+\|\s+0$/m)
  assert.doesNotMatch(text, /[#?]/)
})

test('rejects invalid counts, unknown layer names, and an unnamed scope', () => {
  for (const e2e of ['3', -1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => renderPyramid({ scope: 'A', before: { e2e }, after: {} }), /before.e2e/)
  for (const after of [[], null, new Date()])
    assert.throws(() => renderPyramid({ scope: 'A', before: {}, after }), /after counts/)
  assert.throws(() => renderPyramid({ scope: 'A', before: {}, after: { misc: 3 } }), /Unknown layer/)
  assert.throws(() => renderPyramid({ scope: ' ', before: {}, after: {} }), /scope/)
})
