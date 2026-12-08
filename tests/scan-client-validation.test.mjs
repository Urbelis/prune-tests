import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSourceIndex, queryIndex } from '../scripts/scan.mjs'

const playwright = "import { test, expect } from '@playwright/test'"
const shortPassword = `test('rejects a short password', async ({ page }) => {
  await page.goto('/signup')
  const password = page.getByLabel('Password')
  await password.fill('abc')
  await password.blur()
  await expect(page.getByText('Password too short')).toBeVisible()
})`
const route = "await page.route('**/validate', route => route.fulfill({ status: 422 }))"

function reviews(source) {
  const index = buildSourceIndex(new Map([['signup.spec.ts', playwright + '\n' + source]]))
  assert.deepEqual(index.diagnostics, [])
  return queryIndex(index, { kind: 'layer-review' }).rows
}

test('a short password and a visible field error prompt a component review', () => {
  const [row] = reviews(shortPassword)
  assert.ok(row)
  assert.deepEqual([row.fromLayer, row.toLayer, row.reviewOnly], ['e2e', 'component', true])
  assert.equal(row.lower, undefined)
  assert.deepEqual(row.evidence, {
    pattern: 'client-validation',
    field: 'Password',
    trigger: 'blur',
    message: 'Password too short',
    setupLine: 5,
    assertionLine: 7,
  })
  assert.match(row.requirement, /trace|confirm|verify/i)
  assert.match(row.requirement, /network|request|server|backend/i)
})

test('validation on input can show its message in an alert', () => {
  const source = `test('checks the password on input', async ({ page }) => {
    await page.getByLabel('Password').fill('abc')
    await expect(page.getByRole('alert')).toHaveText('Password must be at least 8 characters')
  })`
  assert.deepEqual(reviews(source).map(row => row.toLayer), ['component'])
})

test('a component review skips server responses, unrelated errors, and assertions that do not run', () => {
  for (const source of [
    shortPassword.replace('await password.fill', "const reply = page.waitForResponse('**/validate'); await password.fill")
      .replace('await password.blur()', 'await password.blur(); await reply'),
    shortPassword.replace('Password too short', 'Account created'),
    shortPassword.replace("fill('abc')", "fill('')").replace('too short', 'too long'),
    shortPassword.replace("getByLabel('Password')", "getByLabel('Email')"),
    shortPassword.replace("fill('abc')", "fill('longenough')")
      .replace('Password too short', 'Password must be at least 8 characters'),
    shortPassword.replace('test(', 'test.skip('),
    "test.skip(true, 'pending')\n" + shortPassword,
    shortPassword.replace('await expect(', 'expect('),
  ]) {
    assert.deepEqual(reviews(source).filter(row => row.toLayer === 'component'), [], source)
  }
})

test('a validation response from a stub keeps the existing integration review', () => {
  const source = `test('shows a validation response', async ({ page }) => {
    ${route}
    await page.getByLabel('Password').fill('abc')
    await expect(page.getByText('Password too short')).toBeVisible()
  })`
  assert.deepEqual(reviews(source).map(row => [row.toLayer, row.evidence.pattern]),
    [['integration', 'mock-response-ui']])
})

test('a network stub in an enclosing hook only affects tests in that suite', () => {
  const source = `test.describe('server validation', () => {
    test.beforeEach(async ({ page }) => { ${route} })
    test.describe('nested', () => { ${shortPassword} })
  })
  test.describe('local validation', () => { ${shortPassword} })`
  const components = reviews(source).filter(row => row.toLayer === 'component')
  assert.deepEqual(components.map(row => row.cases[0].suite), [['local validation']])
})

test('file setup can open the form, but a helper can hide a server response', () => {
  const scenario = shortPassword.replace("  await page.goto('/signup')\n", '')
  const visit = "test.beforeEach(async ({ page }) => { await page.goto('/signup') })"
  const setup = "test.beforeEach(async ({ page }) => { await configureSignup(page) })"
  assert.deepEqual(reviews(visit + '\n' + scenario).map(row => row.toLayer), ['component'])
  assert.deepEqual(reviews(setup + '\n' + scenario), [])
})

test('an input at the stated minimum or maximum length satisfies the constraint', () => {
  for (const constraint of ['at least', 'at most']) {
    const source = shortPassword.replace('Password too short', `Password must be ${constraint} 3 characters`)
    assert.deepEqual(reviews(source), [], constraint)
  }
})

test('empty required fields and values above a maximum prompt component review', () => {
  for (const [value, message] of [
    ['', 'Password is required'],
    ['abcd', 'Password must be at most 3 characters'],
  ]) {
    const source = shortPassword.replace("fill('abc')", `fill('${value}')`).replace('Password too short', message)
    assert.deepEqual(reviews(source).map(row => row.toLayer), ['component'])
  }
})
