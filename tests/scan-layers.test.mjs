import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildSourceIndex, queryIndex } from '../scripts/scan.mjs'

const files = new Map(
  Object.entries({
    'north.spec.ts': `import { test, expect } from '@playwright/test'
    test('canvas', async ({page}) => {
      await page.goto('/ticket')
      await page.getByLabel('Code').fill('NORTH-29')
      await expect(page.getByRole('alert')).toHaveText('Unknown ticket code')
      await expect(page).toHaveURL('/ticket')
    })`,
    'east.test.tsx': `import {render, screen} from '@testing-library/react'
    import userEvent from '@testing-library/user-event'
    import {Form} from './form'
    test('panel', async () => {
      const user = userEvent.setup()
      render(<Form />)
      await user.type(screen.getByLabelText('Code'), 'NORTH-29')
      expect(screen.getByText('Unknown ticket code')).toBeInTheDocument()
    })`,
    'south.test.ts': `import {ticketMessage} from './rule'
    test('lookup', () => {
      const result = ticketMessage('NORTH-29')
      expect(result).toBe('Unknown ticket code')
    })`,
    'rule.ts': `export const ticketMessage = value => value === 'NORTH-29' ? 'Unknown ticket code' : ''`,
  })
)

const scan = (sources) => queryIndex(buildSourceIndex(sources), { kind: 'layer-overlap', limit: 100 }).rows

test('joins each pair of levels by an exercised input and asserted outcome', () => {
  const rows = scan(files)
  assert.deepEqual(rows.map((r) => [r.fromLayer, r.toLayer]).sort(), [
    ['e2e', 'integration'],
    ['e2e', 'unit'],
    ['integration', 'unit'],
  ])
  const row = rows.find((r) => r.fromLayer === 'e2e' && r.toLayer === 'unit')
  assert.equal(row.path, 'north.spec.ts')
  assert.equal(row.lower.path, 'south.test.ts')
  assert.equal(row.reviewOnly, true)
  assert.deepEqual(row.evidence, {
    inputs: ['NORTH-29'],
    lowerInputs: ['NORTH-29'],
    higherFields: ['Code'],
    lowerFields: [null],
    outcome: 'Unknown ticket code',
    higherLine: 5,
    lowerLine: 4,
  })
  const selected = queryIndex(buildSourceIndex(files), { kind: 'layer-overlap', paths: ['south.test.ts'] })
  assert.equal(selected.total, 2)
})

test('does not infer equivalence from similar names, lone inputs, or lone expected values', () => {
  const source = files.get('north.spec.ts')
  for (const replacement of [
    source.replace('NORTH-29', 'NORTH-30'),
    source.replace('Unknown ticket code', 'Ticket code expired'),
    source.replace('toHaveText(', 'not.toHaveText('),
    source.replace('test(', 'test.skip('),
    source.replace('await page.getByLabel', 'page.getByLabel'),
    source.replace('await expect(page.getByRole', 'expect(page.getByRole'),
    source.replace('await page.goto', 'test.skip(true); await page.goto'),
    source.replace('await page.getByLabel', 'if (outside) await page.getByLabel'),
    source.replace(
      "await expect(page.getByRole('alert')).toHaveText('Unknown ticket code')",
      "await expect(page.getByText('Unknown ticket code')).toBeHidden()"
    ),
    source.replace('await page.getByLabel', 'return; await page.getByLabel'),
    source.replace(".fill('NORTH-29')", ".click({ description: 'NORTH-29' })"),
  ]) {
    const sources = new Map(files).set('north.spec.ts', replacement)
    assert.deepEqual(
      scan(sources).map((r) => r.fromLayer),
      ['integration']
    )
  }
})

test('supports a direct component prop and an alias for a unit import', () => {
  const sources = new Map(files)
  sources.set(
    'east.test.tsx',
    `import {render as mount, screen} from '@testing-library/react'
    test('panel', () => { mount(<Form code="NORTH-29" />); expect(screen.getByRole('alert')).toHaveTextContent('Unknown ticket code') })`
  )
  sources.set(
    'south.test.ts',
    `const {ticketMessage: explain} = require('./rule'); test('lookup', () => expect(explain('NORTH-29')).toEqual('Unknown ticket code'))`
  )
  assert.equal(scan(sources).length, 3)
})

test('corroborates canonical form numbers without discarding raw input types or the HTTP status assertion', () => {
  const ui = `import { test, expect } from '@playwright/test'; test('display', async ({page}) => {
    await page.getByLabel('Category').selectOption('regular');
    await page.getByLabel('Batch size').fill('9');
    await page.getByRole('button', {name:'Send'}).click();
    await expect(page.getByRole('alert')).toHaveText('Maximum batch size exceeded');
  })`
  const api = `import request from 'supertest'; test('handler', async () => {
    const response = await request(app).post('/submit').send({category:'regular', size:9});
    expect(response.status).toBe(422);
    expect(response.body.reason).toBe('Maximum batch size exceeded');
  })`
  const pairs = (higher, lower) =>
    scan(
      new Map([
        ['a.spec.ts', higher],
        ['b.test.ts', lower],
      ])
    )
  const [match] = pairs(ui, api)
  assert.deepEqual(match.evidence.inputs, ['regular', '9'])
  assert.deepEqual(match.evidence.lowerInputs, ['regular', 9])
  for (const [hi, lo] of [
    [ui.replace("'9'", "'09'"), api],
    [ui.replace('Batch size', 'Reference ID'), api],
    [ui.replace('Category', 'Tier'), api],
    [ui, api.replace('size:9', 'postalCode:9')],
    [ui.replace(".fill('9')", ".selectOption('9')"), api],
    [ui, api.replace("category:'regular', size:9", "size:'regular', category:9")],
    [ui.replace('await expect(', 'await page.reload(); await expect('), api],
    [ui, api.replace('response.body.reason', 'staticFixture.body.reason')],
  ])
    assert.equal(pairs(hi, lo).length, 0)
})

test('skips widely repeated value pairs before expanding matches', () => {
  const input = new Map(files)
  for (let i = 0; i < 20; i++) input.set(`another-${i}.test.ts`, files.get('south.test.ts'))
  assert.equal(scan(input).length, 0)
})

test('avoids module mocks and never reads an action option as form input', () => {
  const lower = files.get('south.test.ts')
  const upper = files.get('north.spec.ts')
  assert.equal(
    scan(new Map(files).set('south.test.ts', `jest.mock('./rule');\n${lower}`)).filter(
      (row) => row.toLayer === 'unit'
    ).length,
    0
  )
  assert.equal(
    scan(
      new Map(files).set('north.spec.ts', upper.replace("fill('NORTH-29')", "fill('NORTH-29', {timeout:1000})"))
    ).length,
    3
  )
  assert.equal(
    scan(
      new Map(files).set(
        'north.spec.ts',
        upper.replace("fill('NORTH-29')", "fill('other', {description:'NORTH-29'})")
      )
    ).length,
    1
  )
})

test('requires known form inputs and returns from unresolved circular bindings', () => {
  const ui = files
    .get('north.spec.ts')
    .replace(
      "await expect(page.getByRole('alert'))",
      "await page.getByLabel('Policy').fill(otherPolicy); await expect(page.getByRole('alert'))"
    )
  const cases = new Map(files).set('north.spec.ts', ui)
  cases.set('circle.test.js', "test('circle', () => { const x = x.y; expect(x.z).toBe('Unknown ticket code') })")
  assert.deepEqual(
    scan(cases).map((r) => r.fromLayer),
    ['integration']
  )
})

test('requires a parsed implementation for a paired unit candidate', () => {
  const partial = new Map(files)
  partial.delete('rule.ts')
  for (const sources of [
    partial,
    new Map(partial).set('rule.d.ts', 'export function ticketMessage(v:string):string'),
    new Map(files).set('rule.ts', 'export function ticketMessage( {'),
  ]) {
    assert.deepEqual(
      scan(sources).map((row) => row.toLayer),
      ['integration']
    )
  }
})
