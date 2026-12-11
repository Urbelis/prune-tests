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

const variantReport = `import { expect, scenario } from './fixture'
import { Status } from './values'
export default class Report {
  private readonly low = this.page.getByTestId('cost-band-low-value')
  private readonly high = this.page.getByTestId('cost-band-high-value')
  private readonly labels = { [Status.Low]: this.low, [Status.High]: this.high }
  constructor(private readonly page) {}
  async open() { await this.page.goto('/reports') }
  async compare(user) {
    if (typeof user === 'number') { await this.page.goto(\`/comparison/\${user}\`) }
    else { await this.page.goto(\`/comparison/\${user.id}\`) }
  }
  async shows(band) {
    await scenario.step('cost band', async () => {
      await expect(this.labels[band]!).toBeVisible()
    })
  }
}`
const variantSpec = `import { scenario as test } from './fixture'
import { Status } from './values'
const examples = [{ band: Status.Low }, { band: Status.High }]
examples.forEach(row => {
  const { band: value } = row
  test(\`renders cost band \${value}\`, async ({ report, page }) => {
    await seedReport(value)
    await report.open()
    await report.shows(value)
    await report.compare(user)
    await report.shows(value)
  })
})`
const variantSources = {
  'values.ts': "export { Status } from './enums'",
  'enums.ts': "export enum Status { Low = 'low', High = 'high' }",
  'report.ts': variantReport,
  'Band.tsx': 'export default function Band({ cost, compact }) { return <span data-testid={`cost-band-${cost.band}-value`}>{cost.title}</span> }',
  'Reports.tsx': "import Band from './Band'; export const Reports = ({ invoice }) => <Band cost={invoice} compact />",
  'Comparison.tsx': "import Band from './Band'; export const Comparison = ({ invoice }) => <Band cost={invoice} compact={false} />",
}

test('cites both visibility checks for every resolved input in a shared renderer', () => {
  const [row] = reviews({ 'variant.spec.ts': variantSpec }, variantSources)
  assert.equal(row.evidence.pattern, 'repeated-variant-render')
  assert.deepEqual(row.evidence.variants, ['low', 'high'])
  assert.equal(row.evidence.caseInput, 'band')
  assert.equal(row.evidence.rendererInput, 'cost.band')
  assert.deepEqual(row.evidence.contexts.map(context => [context.prop, context.value]).sort(), [['compact', false], ['compact', true]])
  assert.deepEqual(row.evidence.variantAssertions.map(({ variant, assertions }) =>
    [variant, assertions.map(assertion => [assertion.line, assertion.selector.label])]), [
    ['low', [[9, 'cost-band-low-value'], [11, 'cost-band-low-value']]],
    ['high', [[9, 'cost-band-high-value'], [11, 'cost-band-high-value']]],
  ])
  assert.equal(row.toLayer, 'component')
  assert.equal(row.reviewOnly, true)
  const inline = variantSpec.replace('forEach(row => {\n  const { band: value } = row', 'forEach(({ band: value }) => {')
  assert.equal(reviews({ 'variant.spec.ts': inline }, variantSources)[0].evidence.pattern, 'repeated-variant-render')
})

test('requires a complete variant trace and leaves separate browser journeys alone', () => {
  for (const spec of [
    variantSpec.replace('band: Status.High', 'band: nextBand()'),
    variantSpec.replace('band: Status.High', 'band: Status.Low'),
    variantSpec.replace('band: Status.High', 'band: Status.High, ...override'),
    variantSpec.replace('await report.compare(user)', 'await report.open()'),
    variantSpec.replace('await report.compare(user)', 'await report.compare(user); await page.goBack()'),
    variantSpec.replace('await report.compare(user)', 'await page.getByRole(role).click(); await report.compare(user)'),
    variantSpec.replace('await report.compare(user)', "await page.goto('/comparison')"),
  ]) assert.deepEqual(reviews({ 'variant.spec.ts': spec }, variantSources), [])
  for (const overrides of [
    { 'enums.ts': "export enum Status { Low = 'low', High = 'missing' }",
      'report.ts': variantReport.replace('[Status.High]', 'high') },
    { 'report.ts': variantReport.replace('[Status.High]: this.high', '[unknown]: this.high, [Status.High]: this.high') },
    { 'report.ts': variantReport.replace('this.labels[band]!', 'this.labels[band]!.filter({ hasText: user })') },
    { 'report.ts': variantReport.replaceAll('/comparison/', '/reports?user=') },
    { 'report.ts': variantReport.replace('/comparison/\${user.id}', '/elsewhere/\${user.id}') },
    { 'Comparison.tsx': '' },
    { 'Comparison.tsx': variantSources['Comparison.tsx'].replace('{false}', '{true}') },
    { 'Band.tsx': variantSources['Band.tsx'].replace('cost.band', 'unknown.band') },
    { 'Other.tsx': variantSources['Band.tsx'] },
    { 'Other.tsx': 'export default function Other() { return <span data-testid="cost-band-low-value" /> }' },
  ]) assert.deepEqual(reviews({ 'variant.spec.ts': variantSpec }, { ...variantSources, ...overrides }), [])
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

const dialog = `export default function InfoDialog({ visible }) {
  return <Dialog show={visible} testId="info-dialog" />
}`
const panel = `import { useState } from 'react'
import InfoDialog from './InfoDialog'
export function Panel() {
  const [visible, setVisible] = useState(false)
  const open = () => setVisible(true)
  return <section data-testid="public-panel"><button type="button" data-testid="info-link" onClick={open} />
    <InfoDialog visible={visible} />
  </section>
}`

test('resolves a scoped click to state in the right component and its imported dialog', () => {
  const browser = `await tab.goto('/settings');
  await tab.getByTestId('public-panel').getByTestId('info-link').click();
  await expect(tab.getByTestId('info-dialog')).toBeVisible()`
  const other = panel.replace('function Panel()', 'function Other()').replace('public-panel', 'private-panel')
  const files = { 'InfoDialog.tsx': dialog, 'Panel.tsx': panel, 'Other.tsx': other }
  const [row] = reviews({ 'browser.spec.ts': spec(browser) }, files)
  assert.equal(row.evidence.pattern, 'local-render-transition')
  assert.deepEqual(row.evidence.controlScope, ['public-panel'])
  assert.equal(row.evidence.handler.path, 'Panel.tsx')
  assert.equal(row.evidence.render.path, 'InfoDialog.tsx')
  for (const [body, app] of [
    [browser.replace('public-panel', 'unknown-panel'), files],
    [browser.replace('await expect', "await tab.goto('/confirmation'); await expect"), files],
    [browser, { ...files, 'Panel.tsx': panel.replace('setVisible(true)', 'fetch("/subscribe")') }],
    [browser, { ...files, 'InfoDialog.tsx': dialog.replace('show={visible}', 'show={!visible}') }],
  ]) assert.deepEqual(reviews({ 'browser.spec.ts': spec(body) }, app), [])
})

const link = `import { useState } from 'react'
export function Warning({ href }) {
  const [target, setTarget] = useState()
  const intercept = (event, url) => { event.preventDefault(); setTarget(url) }
  return <><a href={href} onClick={event => intercept(event, href)}>Learn more</a>
    <Dialog testId="link-warning" show={!!target} />
  </>
}`

test('finds an intercepted link only when that link supplies the dialog state', () => {
  const browser = `await tab.getByRole('link', { name: 'Learn more' }).click();
  await expect(tab.getByTestId('link-warning')).toBeVisible()`
  const run = text => reviews({ 'browser.spec.ts': spec(browser) }, { 'Warning.tsx': text })
  assert.equal(run(link)[0].evidence.pattern, 'local-render-transition')
  assert.deepEqual(run(link.replace('event.preventDefault();', '')), [])
  assert.deepEqual(run(link.replace('intercept(event, href)', 'intercept(event, other)')), [])
})

test('finds conditional visibility through a fixture method with shorthand options', () => {
  const browser = `await report.open(); await report.invoice({ visible: false })`
  const page = pageObject.replace('async invoice()', 'async invoice({ visible })')
    .replace("toContainText('Total: 42')", 'toBeVisible({ visible })')
  const app = 'export function Report({ enabled }) { return <>{!!enabled && <b data-testid="invoice-summary">Report</b>}</> }'
  const files = { 'report.ts': page, 'Report.tsx': app }
  assert.equal(reviews({ 'invoice.spec.ts': spec(browser) }, files)[0].evidence.pattern, 'conditional-render-check')
  assert.deepEqual(reviews({ 'invoice.spec.ts': spec(browser.replace('false', 'true')) }, files), [])
})

test('finds a DOM snapshot after a local expansion with the button nested in the same scope', () => {
  const browser = `await tab.getByTestId('content--content').getByTestId('expand').click();
    expect(await tab.getByTestId('content--content').innerHTML()).toMatchSnapshot()`
  const app = `import { useState } from 'react'
  export function Expandable() {
    const [expanded, setExpanded] = useState(false)
    const toggle = () => setExpanded(old => !old)
    return <Card testId="content"><button type="button" onClick={toggle}><span data-testid="expand">More</span></button>
      {expanded ? 'Full text' : 'Excerpt'}</Card>
  }`
  const specs = { 'content.spec.ts': spec(browser) }
  const [row] = reviews(specs, { 'Expandable.tsx': app })
  assert.equal(row.evidence.assertion.matcher, 'toMatchSnapshot')
  assert.equal(row.evidence.pattern, 'local-render-transition')
  assert.deepEqual(reviews(specs, { 'Expandable.tsx': app.replace("{expanded ? 'Full text' : 'Excerpt'}", 'Fixed text') }), [])
})

test('separates dismissal from the live operation that made the dialog visible', () => {
  const browser = `await tab.getByTestId('purchase').click();
  await tab.waitForResponse('**/payment');
  await expect(tab.getByTestId('failure')).toBeVisible();
  await tab.getByTestId('dismiss').click();
  await expect(tab.getByTestId('failure')).toBeHidden()`
  const app = `export function FailureNotice({ visible, close }) {
    return <Dialog testId="failure" show={visible} actions={[{ testId: 'dismiss', callback: close }]} />
  }
  export function Purchase({ error, clear, refresh }) {
    const close = () => { clear(); refresh() }
    return <FailureNotice visible={error} close={close} />
  }`
  const [row] = reviews({ 'payment.spec.ts': spec(browser) }, { 'Purchase.tsx': app })
  assert.equal(row.evidence.pattern, 'dialog-dismissal')
  assert.equal(row.evidence.assertion.matcher, 'toBeHidden')
  assert.match(row.preserve, /live request outcomes/)
  assert.deepEqual(reviews({ 'payment.spec.ts': spec(browser.replace('toBeVisible()', 'toBeHidden()')) }, { 'Purchase.tsx': app }), [])
})

const failingRoute = `export async function failStub(page) {
  let count = 0
  await page.route('**/api/widget', async reply => {
    count += 1
    return reply.fulfill({ status: 500 })
  })
  return { calls: () => count }
}`
const assertRetry = `import { expect } from './fixture'
export async function inspect({ getCount }) {
  const last = await sample(getCount)
  expect(last).toBeLessThanOrEqual(4)
}
async function sample(getCount) {
  let previous = getCount()
  await expect.poll(() => {
    const current = getCount()
    if (previous !== current) previous = current
    return previous
  }).toBeGreaterThan(0)
  return previous
}`

test('ties a sampled request count to the awaited stub and leaves page usability in the browser', () => {
  const browser = `const failed = await failStub(tab);
  await tab.goto('/dashboard'); await tab.goto('/inbox');
  await inspect({ getCount: () => failed.calls() })`
  const imports = "import { failStub } from './network'\nimport { inspect } from './request-count'"
  const specs = { 'resilience.spec.ts': spec(browser, imports) }
  const run = (network, requestCount) => reviews(specs, { 'network.ts': network, 'request-count.ts': requestCount })
  const [row] = run(failingRoute, assertRetry)
  assert.equal(row.evidence.pattern, 'mocked-request-count')
  assert.equal(row.evidence.assertion.path, 'request-count.ts')
  assert.equal(row.evidence.matcher, 'toBeLessThanOrEqual')
  assert.equal(row.evidence.expected, 4)
  assert.equal(row.evidence.sample.path, 'request-count.ts')
  assert.equal(row.evidence.route.route, '**/api/widget')
  const hanging = failingRoute.replace('return reply.fulfill({ status: 500 })', 'await new Promise(() => {})')
  assert.equal(run(hanging, assertRetry)[0].evidence.responses[0].operation, 'pending')
  assert.deepEqual(run(failingRoute.replace('status: 500', 'status: 200'), assertRetry), [])
  assert.deepEqual(run(failingRoute, assertRetry.replace('previous = current', 'previous = 99')), [])
  assert.deepEqual(run(failingRoute.replace('count += 1', 'let count = 0; count += 1'), assertRetry), [])
})
