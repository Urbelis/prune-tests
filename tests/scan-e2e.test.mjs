import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSourceIndex, queryIndex } from '../scripts/scan.mjs'
import { parseSource } from '../scripts/scan-source.mjs'
import { messageLookup } from '../scripts/scan-message-catalog.mjs'

const imports = "import { credentials, expect as check, test as scenario } from 'e2e'"
const run = body => `${imports}\nscenario('opens preferences', async ({screen: ui}) => {\n${body}\n})`
const click = "await ui.getByRole('button', 'Expand').tap()"
const visible = "await check(ui.getByText('More options')).toBeVisible()"
const editable = "await check(ui.getByRole('textbox', 'Name')).toBeEditable()"
const heading = "await check(ui.getByRole('heading', 'Preferences')).toBeVisible()"
const observations = source => parseSource('account.spec.ts', source).cases.flatMap(item => item.interactions)

function index(spec, app = '') {
  return buildSourceIndex(new Map([
    ['account.spec.ts', spec], ['src/Preferences.tsx', app],
    ['package.json', '{"scripts":{"test":"npm run e2e"}}'],
  ]))
}

test('e2e tap can nominate a local disclosure only when its handler explains the result', () => {
  const source = run(`${click}\n${visible}`)
  const component = `import {useState} from 'react'
    export function Preferences() {
      const [open, setOpen] = useState(false)
      return <><button onClick={() => setOpen(true)}>Expand</button>{open && <span>More options</span>}</>
    }`
  const local = index(source, component)
  assert.deepEqual(queryIndex(local, { runner: 'e2e', view: 'inventory' }).rows.map(row => row.path), ['account.spec.ts'])
  const rows = queryIndex(local, {kind: 'layer-review', runner: 'e2e'}).rows
  assert.deepEqual(rows.map(row => [row.evidence.assertionLine, row.evidence.trace.path]), [[4, 'src/Preferences.tsx']])
  const remote = component.replace('() => setOpen(true)', "async () => {const r = await fetch('/session'); setOpen(r.ok)}")
  assert.deepEqual(queryIndex(index(source, remote), {kind: 'layer-review'}).rows, [])
  assert.deepEqual(queryIndex(index(source), {kind: 'layer-review'}).rows, [])
})

test('hook navigation and heading provide independent context for an editable field', () => {
  const scenario = `${imports}
scenario.beforeEach(async ({app}) => { await app.open('/account') })
scenario.describe('settings', () => {
  scenario.beforeEach(async ({screen}) => { await screen.getByRole('link','Preferences').tap() })
  scenario('shows the form', async ({screen: ui}) => {
    ${heading}
    ${editable}
  })
})`
  const [row] = observations(scenario)
  assert.deepEqual([row.action, row.entryLink.label, row.route, row.pageHeading.label,
    row.control.label, row.setupLine, row.assertionLine], ['inspect','Preferences',undefined,'Preferences','Name',4,7])
  assert.deepEqual(observations(run(editable)), [])
  assert.deepEqual(observations(run(`${click}\n${heading}\n${editable}`)), [])
  assert.deepEqual(observations(scenario.replace("await app.open('/account')", 'await app.seedUser()')), [])
})

test('e2e source names, fixture fills and selector pairs retain binding identity', () => {
  const fill = "await ui.getByRole('textbox', 'Member').fill(credentials.user('account').username)"
  const original = run(`${fill}\n${click}\n${visible}`)
  const [row] = observations(original)
  assert.deepEqual(row.fields, [{control:{kind:'getByRole',role:'textbox',label:'Member'},populated:true}])
  for (const variant of [
    original.replace("from 'e2e'", "from './e2e'"),
    original.replace("{screen: ui}", "{screen: ui, check}"),
    original.replace("{screen: ui}", "{screen: ui, credentials}"),
    original.replace("{screen: ui}", "{screen: ui = globalScreen}"),
    original.replace("credentials.user('account').username", 'opaqueValue()'),
    original.replace('await check(', 'check('),
    original.replace("'Expand').tap()", "'Expand').tap({position:{x:1,y:2}})"),
    original.replace("'opens preferences', async", "'opens preferences', {skip:true}, async"),
  ]) assert.deepEqual(observations(variant), [])
  const cypress = "describe('e2e', () => { it('opens the page', () => cy.visit('/')) })"
  assert.equal(queryIndex(index(cypress), {view:'inventory'}).rows[0].runner, 'unknown')
})


test('message fixtures require a unique text in a catalog imported by the same package', () => {
  const file = 'apps/report/i18n/messages.json'
  const importer = 'apps/report/src/translations.ts'
  const component = 'apps/report/src/Panel.tsx'
  const sources = new Set([importer, component])
  const tracked = new Set([file, 'apps/report/tsconfig.json', 'apps/other/package.json'])
  const refs = new Map([[file, new Set([importer])]])
  function lookup(read, imports = refs) { return messageLookup(tracked, imports, sources, () => read) }
  const find = lookup('{"email.required":"Enter an address"}')
  assert.deepEqual(find('Enter an address', component), {key:'email.required', path:file, importer})
  assert.equal(find('Enter an address','apps/other/Form.tsx'), undefined)
  assert.equal(lookup('{"notice":"Ready","button":"Ready"}')('Ready', component), undefined)
  assert.equal(lookup('{"notice":"Ready"}', new Map())('Ready', component), undefined)
  assert.equal(lookup('invalid JSON')('Ready', component), undefined)
})
