import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSourceIndex } from '../scripts/scan.mjs'

const fixture = `import { test as base } from '@playwright/test'
export { expect } from '@playwright/test'
import Report from './report'
export const scenario = base.extend({ report: async ({ page }, use) => {
  const report = new Report(page)
  await use(report)
} })`
const pageObject = `import { expect, scenario } from './fixture'
export default class Report {
  constructor(private readonly page) {}
  readonly result = this.page.getByTestId('invoice-summary')
  async open() { await this.page.goto('/invoices') }
  async invoice() { await scenario.step('check the amount', async () => {
    await expect(this.result).toContainText('Total: 42')
  }) }
}`
const helper = `export const payload = { amount: 'Total: 42' }
const endpoint = (url: URL) => url.pathname === '/api/invoices'
export async function mockInvoice(tab) {
  await tab.route(endpoint, async reply => {
    if (reply.request().method() !== 'GET') return reply.fallback()
    await reply.fulfill({ json: payload })
  })
}`
const spec = (body, prefix = '', params = '{ page: tab, report }') =>
  `import { scenario as test, expect } from './fixture'\n${prefix}\ntest('scenario', async (${params}) => {\n${body}\n})`

function reviews(specs, extra = {}) {
  const files = new Map(Object.entries({ 'fixture.ts': fixture, 'report.ts': pageObject, ...extra, ...specs }))
  const index = buildSourceIndex(files)
  assert.deepEqual(index.diagnostics, [])
  return index.candidates.filter(row => row.kind === 'layer-review' && row.evidence.scope === 'assertion')
}

const mock = `import { mockInvoice as stub } from './mock'
  test.beforeEach(async ({ page: renamed }) => { await stub(renamed) })`
const inspectInvoice = 'await report.open(); await test.step("Check invoice", async () => { await report.invoice() })'

test('follows a live hook, imported route helper, fixture alias and UI assertion', () => {
  const [row] = reviews({ 'invoice.spec.ts': spec(inspectInvoice, mock) }, { 'mock.ts': helper })
  assert.equal(row.evidence.pattern, 'mocked-route-render')
  assert.equal(row.evidence.assertion.implementation.path, 'report.ts')
  const [route] = row.evidence.routes
  assert.deepEqual([route.route, route.methods, route.path, route.setup.path], ['/api/invoices', ['GET'], 'mock.ts', 'invoice.spec.ts'])
  assert.equal(row.toLayer, 'integration')
  assert.equal(row.reviewOnly, true)
})

test('leaves unrelated routes, unawaited setup, fixture overrides, and native browser behavior alone', () => {
  for (const [prefix, testBody, mockSource] of [
    [mock, inspectInvoice, helper.replace('/api/invoices', '/analytics').replace('Total: 42', 'irrelevant')],
    [mock, inspectInvoice, helper.replace('/api/invoices', '/invoices')],
    [mock.replace('await stub', 'stub'), inspectInvoice, helper],
    [mock + '\ntest.use({ page: override })', inspectInvoice, helper],
    [mock, inspectInvoice + '; await tab.goBack()', helper],
    [mock, inspectInvoice + '; await test.skip()', helper],
    [mock, inspectInvoice, helper.replace('await reply.fulfill', 'other.fulfill')],
  ]) assert.deepEqual(reviews({ 'invoice.spec.ts': spec(testBody, prefix) }, { 'mock.ts': mockSource }), [])
})

test('finds static link checks and portable hover assertions but leaves DOM click journeys alone', () => {
  const render = `export function Help() { return <><a href="/report.xlsx" data-testid="annual-report">Report</a>
    <Bubble testId="fee-explanation"/><Badge testId="success"/></> }`
  const go = `await tab.goto('/help')`
  const assertId = id => `await expect(tab.getByTestId('${id}')).toBeVisible()`
  const hovered = `${go}; await tab.getByTestId('fees').hover(); ${assertId('fee-explanation')}`
  const clicked = `${go}; await tab.getByTestId('pay').click(); ${assertId('success')}`
  const rows = reviews({
    'report.spec.ts': spec(`${go}; ${assertId('annual-report')}`),
    'first.spec.ts': spec(hovered),
    'second.spec.ts': spec(hovered),
    'payment.spec.ts': spec(clicked),
    'other-payment.spec.ts': spec(clicked),
    'history.spec.ts': spec(`${go}; await tab.goBack(); ${assertId('annual-report')}`),
  }, { 'Help.tsx': render })
  assert.deepEqual(rows.map(row => [row.path, row.evidence.pattern]).sort(), [
    ['first.spec.ts', 'shared-rendered-check'], ['report.spec.ts', 'rendered-link-check'],
    ['second.spec.ts', 'shared-rendered-check'],
  ])
})

const sdk = `import { expect } from './fixture'
export default class Report {
  async eventCount(name, count) {
    const sent = this.requestsForEvent(name)
    expect(sent).toBe(count)
  }
  requestsForEvent(name) { return this.tracker.finishedRequests().filter(req => req.postDataJSON().name === name).length }
}`
const variants = `export const inputs = [{ name: 'title', edit: form => form.editTitle() }, { name: 'price', edit: form => form.editPrice() }]
export const events = { Editing: 'form_editing_started' }`
const eventTest = `import { scenario as test, expect } from './fixture'
import { inputs, events } from './variants'
inputs.forEach(({ name, edit }) => {
  test(name, async ({ report }) => {
    await edit(report)
    await report.eventCount(events.Editing, 1)
  })
})`

test('retains the independent SDK observation and counts imported case inputs', () => {
  const [row] = reviews({ 'events.spec.ts': eventTest }, { 'report.ts': sdk, 'variants.ts': variants })
  assert.equal(row.evidence.pattern, 'event-delivery-assertion')
  assert.deepEqual(row.evidence.variants, ['title', 'price'])
  assert.equal(row.evidence.event, 'form_editing_started')
  assert.equal(row.evidence.requestReader.path, 'report.ts')
  assert.deepEqual(reviews({ 'events.spec.ts': eventTest.replace('await edit(report)', '') }, { 'report.ts': sdk, 'variants.ts': variants }), [])
  for (const source of [sdk.replace('postDataJSON()', 'liveState()'), sdk.replace('expect(sent).toBe(count)', 'return sent'),
    sdk.replace('expect(sent).toBe(count)', 'expect(otherCount).toBe(count)')])
    assert.deepEqual(reviews({ 'events.spec.ts': eventTest }, { 'report.ts': source, 'variants.ts': variants }), [])
})

const field = `import { NUMBER } from './rules'
export default function Field({ issue, setIssue }) {
  const failure = value => {
    const normalized = value.trim()
    if (normalized.length === 0) return { text: 'required' }
    if (!NUMBER.test(normalized)) return { text: 'invalid' }
    return undefined
  }
  const blur = event => {
    const problem = failure(event.target.value)
    if (problem) { setIssue(problem.text); return }
  }
  return <Input testId="number" onBlur={blur} validation={issue ?? undefined} />
}`
const view = `import Field from './Field'
import { save } from './api'
export function Editor() {
  const [issue, setIssue] = useState(null)
  const submit = async () => {
    if (issue) return
    const result = await save()
    if (result && 'errors' in result) { setIssue(result.errors[0]); return }
  }
  return <><Field issue={issue} setIssue={setIssue} /><Button testId="continue" onClick={submit} /></>
}`
const save = `export const save = () => client.put('/contact', {})`
const invalid = value => spec(`await tab.getByTestId('number--input').fill('${value}');
  await tab.getByTestId('continue').click();
  await expect(tab.locator('[data-testid="number"] ~ .input-validation')).toBeVisible()`)
const validate = (value, page = view, input = field) => reviews({ 'contact.spec.ts': invalid(value) }, {
  'Field.tsx': input, 'Editor.tsx': page, 'api.ts': save, 'rules.ts': 'export const NUMBER = /^\\+\\d{9,18}$/' })

test('distinguishes rejection before submit from validation returned by the API', () => {
  const accepted = '+111111111111111111'
  const [service] = validate(accepted)
  assert.equal(service.evidence.trace.decision, 'service-response')
  assert.equal(service.toLayer, 'integration')
  assert.deepEqual(service.evidence.trace.request, { path: 'api.ts', line: 1, method: 'PUT', route: '/contact' })
  const [client] = validate(accepted + '8')
  assert.equal(client.evidence.trace.decision, 'client-rejects')
  assert.equal(client.toLayer, 'component')
  assert.deepEqual(validate(accepted, view.replace('setIssue(result.errors[0])', 'notify(result.errors[0])')), [])
  assert.deepEqual(validate(accepted, view.replace('<Field issue={issue}', '<Other issue={issue}')), [])
  assert.deepEqual(validate(accepted, view, field.replace('NUMBER.test', 'unchecked.test')), [])
})
