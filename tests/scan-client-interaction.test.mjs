import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSourceIndex, queryIndex } from '../scripts/scan.mjs'

const playwright = "import { test, expect } from '@playwright/test'"
const filename = 'src/Signup.tsx'
const localHandler = 'event => setError(event.target.value.length < 8)'
const passwordMessage = 'Password too short'
const route = "await page.route('**/validate', route => route.fulfill({ status: 422 }))"

function signup({ label = 'Password', message = passwordMessage, event = 'onBlur', handler = localHandler } = {}) {
  return `import { useState } from 'react'
export default function Signup() {
  const [error, setError] = useState(false)
  return <>
    <input aria-label="${label}" ${event}={${handler}} />
    {error && <p role="alert">${message}</p>}
  </>
}`
}

function passwordSpec(label = 'Password', message = passwordMessage) {
  return `test('shows the field error', async ({ page }) => {
  await page.goto('/signup')
  const field = page.getByLabel('${label}')
  await field.fill('abc')
  await field.blur()
  await expect(page.getByText('${message}')).toBeVisible()
})`
}

function reviews(scenario, files) {
  const sources = new Map(Object.entries(files))
  sources.set('signup.spec.ts', playwright + '\n' + scenario)
  const index = buildSourceIndex(sources)
  assert.deepEqual(index.diagnostics, [])
  return queryIndex(index, { kind: 'layer-review' }).rows
}

test('a mixed journey nominates each local assertion and keeps the URL check', () => {
  const scenario = passwordSpec()
    .replace("  await field.fill('abc')", "  await expect(field).toBeVisible()\n  await field.fill('abc')")
    .replace("  await expect(page.getByText", "  await expect(page).toHaveURL('/signup')\n  await expect(page.getByText")
    .replace("\n})", "\n  await expect(page.getByRole('alert')).toHaveText('Password too short')\n})")
  const rows = reviews(scenario, { [filename]: signup() })
  assert.deepEqual(rows.map(row => row.evidence.observation.matcher), ['toBeVisible', 'toHaveText'])
  assert.deepEqual(rows.map(row => row.evidence.assertionLine), [9, 10])
})

test('the same traced password behavior qualifies with English and Lithuanian copy', () => {
  for (const [label, message] of [
    ['Password', passwordMessage],
    ['Slaptažodis', 'Įveskite dar kelis simbolius'],
  ]) {
    const [row] = reviews(passwordSpec(label, message), { [filename]: signup({ label, message }) })
    assert.ok(row)
    assert.deepEqual([row.fromLayer, row.toLayer, row.reviewOnly], ['e2e', 'component', true])
    assert.equal(row.lower, undefined)
    assert.equal(row.evidence.pattern, 'client-interaction')
    assert.equal(row.evidence.action, 'blur')
    assert.equal(row.evidence.assertionLine, 7)
    assert.equal(row.evidence.trace.path, filename)
    assert.equal(row.evidence.trace.handlerLine, 5)
    assert.equal(row.evidence.trace.renderLine, 6)
  }
})

test('an input pattern can select its alert without validation words in the copy', () => {
  const label = 'Code', message = '✕'
  const scenario = passwordSpec(label, message)
    .replace("  await field.blur()\n", '')
    .replace("page.getByText('✕')).toBeVisible()", "page.getByRole('alert')).toHaveText('✕')")
  const form = signup({
    label, message, event: 'onChange',
    handler: 'event => setError(!/^\\d+$/.test(event.target.value))',
  })
  const rows = reviews(scenario, { [filename]: form })
  assert.deepEqual(rows.map(row => row.evidence.action), ['fill'])
})

test('a role assertion can trace a visible alert whose text is translated at runtime', () => {
  const app = "import { t } from './locale'\n" + signup().replace(
    '>Password too short</p>', ">{t('signup.password')}</p>")
  const scenario = passwordSpec().replace("getByText('Password too short')", "getByRole('alert')")
  const files = { [filename]: app }
  assert.deepEqual(reviews(scenario, files).map(row => row.toLayer), ['component'])
  assert.deepEqual(reviews(scenario.replace("toBeVisible()", "toHaveText('Password too short')"), files), [])
  const copy = `const strings = {'signup.password':'入力を確認してください'}
    export function t(key) { return strings[key] }`
  const translated = scenario.replace('toBeVisible()', "toHaveText('入力を確認してください')")
  assert.deepEqual(reviews(translated, { ...files, 'src/locale.ts': copy }).map(row => row.toLayer), ['component'])
})

test('a relative validator can decide whether to show an error for a blank value', () => {
  const scenario = passwordSpec('Name', 'Nurodykite vardą').replace("fill('abc')", "fill('   ')")
  const form = "import { isBlank } from './rules'\n" + signup({
    label: 'Name', message: 'Nurodykite vardą', handler: 'event => setError(isBlank(event.target.value))',
  })
  const files = { [filename]: form, 'src/rules.ts': "export function isBlank(value: string) { return value.trim() === '' }" }
  const [row] = reviews(scenario, files)
  assert.ok(row)
  assert.equal(row.evidence.trace.rulePath, 'src/rules.ts')
  assert.equal(row.evidence.trace.ruleLine, 1)
  const selected = buildSourceIndex(new Map(Object.entries({
    ...files, 'signup.spec.ts': playwright + '\n' + scenario,
  })))
  assert.equal(queryIndex(selected, { kind: 'layer-review', paths: ['src/rules.ts'] }).total, 1)
  assert.deepEqual(reviews(scenario, { ...files, 'src/rules.ts': "export { isBlank } from 'remote-policy'" }), [])
})

test('a partial label must resolve to one control and the text assertion must change', () => {
  const form = signup().replace('<input aria-label="Password"', '<input aria-label="Password hint" /><input aria-label="Password"')
  const files = { [filename]: form }
  assert.deepEqual(reviews(passwordSpec(), files), [])
  const exact = passwordSpec().replace("getByLabel('Password')", "getByLabel('Password', { exact: true })")
  assert.equal(reviews(exact, files).length, 1)
  const text = signup().replace('{error && <p role="alert">Password too short</p>}', "<p>{error ? 'items 2' : 'items 1'}</p>")
  assert.deepEqual(reviews(passwordSpec('Password', 'items'), { [filename]: text }), [])
})

test('the same E2E and copy require a unique local handler and a state-dependent output', () => {
  const app = signup()
  const remote = signup({
    handler: 'async event => { const response = await fetch("/check/" + event.target.value); setError(!response.ok) }',
  })
  const opaque = "import { check } from 'validation-service'\n" + signup({
    handler: 'event => setError(check(event.target.value))',
  })
  const unrelated = app.replace('{error && <p role="alert">Password too short</p>}',
    '<p role="alert">Password too short</p>{error && <span>Try again</span>}')
  const otherPage = `import { usePolicy } from './policy'
    export default function OtherPage() {
      const { check, error } = usePolicy()
      return <><input aria-label="Password" onBlur={check} />{error && <p>Password too short</p>}</>
    }`
  const blur = passwordSpec()
  for (const [reason, files] of [
    ['missing implementation', {}],
    ['server response', { [filename]: remote }],
    ['opaque helper', { [filename]: opaque }],
    ['ambiguous control and output', { [filename]: app, 'src/Preferences.tsx': remote }],
    ['competing JSX with a custom hook', { [filename]: app, 'app/signup/page.tsx': otherPage }],
    ['message independent of the handler', { [filename]: unrelated }],
  ]) {
    assert.deepEqual(reviews(blur, files), [], reason)
  }
})

test('the same UI message can depend on minimum or maximum length in application code', () => {
  for (const [operator, badValue] of [['<', 'ab'], ['>', 'abcd']]) {
    const form = signup({ message: '✕', handler: `event => setError(event.target.value.length ${operator} 3)` })
    const scenario = passwordSpec('Password', '✕')
    const files = { [filename]: form }
    assert.deepEqual(reviews(scenario.replace("fill('abc')", `fill('${badValue}')`), files).map(row => row.toLayer),
      ['component'])
    assert.deepEqual(reviews(scenario, files), [])
  }
})

test('a button can show local content without a form or validation message', () => {
  const app = `import { useState } from 'react'
export default function Details() {
  const [open, setOpen] = useState(false)
  return <>
    <button onClick={() => setOpen(true)}>Daugiau</button>
    {open && <section>Prekės aprašymas</section>}
  </>
}`
  const scenario = `test('opens details', async ({ page }) => {
    await page.goto('/details')
    await page.getByRole('button', { name: 'Daugiau' }).click()
    await expect(page.getByText('Prekės aprašymas')).toBeVisible()
  })`
  const rows = reviews(scenario, { 'src/Details.tsx': app })
  assert.deepEqual(rows.map(row => [row.toLayer, row.evidence.action, row.evidence.trace.path]),
    [['component', 'click', 'src/Details.tsx']])
})

test('a button click must change the ARIA attribute that the test observes', () => {
  const app = `import { useState } from 'react'
    export default function Menu() {
      const [open, setOpen] = useState(false)
      return <button aria-expanded={open} onClick={() => setOpen(!open)}>Menu</button>
    }`
  const scenario = `test('expands the menu', async ({ page }) => {
    const menu = page.getByRole('button', { name: 'Menu' })
    await menu.click()
    await expect(menu).toHaveAttribute('aria-expanded', 'true')
  })`
  const rows = reviews(scenario, { 'src/Menu.tsx': app })
  assert.deepEqual(rows.map(row => [row.toLayer, row.evidence.observation.matcher, row.evidence.trace.renderLine]),
    [['component', 'toHaveAttribute', 4]])
  assert.deepEqual(reviews(scenario, { 'src/Menu.tsx': app.replace('aria-expanded={open}', 'aria-expanded="true"') }), [])
})

test('a button can show its panel independently of a request, or wait for the response', () => {
  const fixture = `import { useState } from 'react'
    export default function Menu() {
      const [open, setOpen] = useState(false)
      return <><button onClick={HANDLER}>Menu</button>{open && <div>Account</div>}</>
    }`
  const scenario = `test('opens the menu', async ({ page }) => {
    await page.getByRole('button', { name: 'Menu' }).click()
    await expect(page.getByText('Account')).toBeVisible()
  })`
  for (const [handler, layers] of [
    ["() => { void fetch('/events'); setOpen(true) }", ['component']],
    ["() => { fetch('/events').then(r => setOpen(r.ok)) }", []],
    ["async () => { const r = await fetch('/events'); setOpen(r.ok) }", []],
    ['() => setOpen(false)', []],
  ]) {
    const rows = reviews(scenario, { 'src/Menu.tsx': fixture.replace('HANDLER', handler) })
    assert.deepEqual(rows.map(row => row.toLayer), layers, handler)
  }
})

test('network waits, mismatched controls, and inactive Playwright cases do not qualify', () => {
  const scenario = passwordSpec()
  const files = { [filename]: signup() }
  for (const source of [
    scenario.replace('await field.fill', "const reply = page.waitForResponse('**/validate'); await field.fill")
      .replace('await field.blur()', 'await field.blur(); await reply'),
    scenario.replace("getByLabel('Password')", "getByLabel('Email')"),
    scenario.replace('test(', 'test.skip('),
    "test.skip(true, 'pending')\n" + scenario,
    scenario.replace('await expect(', 'expect('),
  ]) {
    assert.deepEqual(reviews(source, files), [], source)
  }
})

test('a validation response from a stub keeps the existing integration review', () => {
  const scenario = `test('shows a validation response', async ({ page }) => {
    ${route}
    await page.getByLabel('Password').fill('abc')
    await expect(page.getByText('Password too short')).toBeVisible()
  })`
  const rows = reviews(scenario, { [filename]: signup({ event: 'onChange' }) })
  assert.deepEqual(rows.map(row => [row.toLayer, row.evidence.pattern]), [['integration', 'mock-response-ui']])
})

test('a hook that installs a stub only affects tests in its suite', () => {
  const scenario = passwordSpec()
  const source = `test.describe('server validation', () => {
    test.beforeEach(async ({ page }) => { ${route} })
    test.describe('nested', () => { ${scenario} })
  })
  test.describe('local validation', () => { ${scenario} })`
  const rows = reviews(source, { [filename]: signup() })
  assert.deepEqual(rows.map(row => row.cases[0].suite), [['local validation']])
})

test('file setup can open the form, but a helper can hide a server response', () => {
  const scenario = passwordSpec().replace("  await page.goto('/signup')\n", '')
  const visit = "test.beforeEach(async ({ page }) => { await page.goto('/signup') })"
  const setup = "test.beforeEach(async ({ page }) => { await configureSignup(page) })"
  const files = { [filename]: signup() }
  assert.deepEqual(reviews(visit + '\n' + scenario, files).map(row => row.toLayer), ['component'])
  assert.deepEqual(reviews(setup + '\n' + scenario, files), [])
})
