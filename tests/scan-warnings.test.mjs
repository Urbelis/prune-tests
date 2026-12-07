import assert from 'node:assert/strict'
import test from 'node:test'
import ts from 'typescript'
import { testWarnings } from '../scripts/scan-warnings.mjs'

function scan(text, runner = 'jest', filename = 'cases/example.spec.ts') {
  const source = ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true)
  return testWarnings(source, runner)
}

test('reports focus only when a logical expression can register the test', () => {
  const conditions = [
    ['false &&', false], ['true &&', true], ['enabled &&', true], ['(false as const) &&', false],
    ['true ||', false], ['false ||', true], ['enabled ||', true],
    ['true ??', false], ['false ??', false], ['null ??', true], ['value ??', true],
    ["'' &&", false], ['0 ||', true],
  ]
  for (const [condition, reachable] of conditions) {
    const source = `${condition} test.only('example', () => {})`
    assert.deepEqual(scan(source).map((w) => w.kind), reachable ? ['focused-test'] : [], source)
  }
  assert.deepEqual(scan("test.only('left operand', () => {}) || enabled").map((w) => w.kind), ['focused-test'])
})

test('checks only reachable logical operands in Playwright test bodies', () => {
  const source = `import { test } from '@playwright/test'
test('loads the page', async ({page}) => {
  false && await page.waitForTimeout(60000)
  true && await page.waitForTimeout(100)
  enabled && await page.waitForTimeout(200)
})`
  assert.deepEqual(scan(source, 'playwright').map(({kind, line}) => [kind, line]), [
    ['fixed-browser-wait', 4], ['fixed-browser-wait', 5],
  ])
})

test('marks focused Jest suites and tests once, including parameterized declarations and aliases', () => {
  const warnings = scan(`import { fdescribe as group, test as check } from '@jest/globals'
group('fruit', () => {
  check.concurrent.only.each(['plum'])('counts %s', item => expect(count(item)).toBe(1))
  it('counts pears', () => expect(count('pear')).toBe(1))
})`)
  assert.deepEqual(warnings.map(({ kind, level, line, column }) => [kind, level, line, column]), [
    ['focused-test', 'high', 2, 1], ['focused-test', 'high', 3, 3],
  ])
  assert.match(warnings[0].message, /suite/)
})

test('marks discarded Jest promise matchers while preserving the ways Jest can await them', () => {
  const warnings = scan(`import { expect as verify, it as scenario } from '@jest/globals'
const rejects = () => { verify(fail()).rejects.toThrow() }
scenario('rejects', rejects)
scenario('rejects again', rejects)
scenario('resolves', async () => {
  verify(get()).resolves.not.toBe(0)
  await verify(get()).resolves.toBe(1)
  await Promise.all([verify(get()).resolves.toBe(1)])
  return verify(fail()).rejects.toThrow()
})
scenario('returns implicitly', () => verify(get()).resolves.toBe(1))
scenario('returns later', () => { const result = verify(get()).resolves.toBe(1); return result })
scenario('synchronous', () => { verify(1).toBe(1) })`)
  assert.deepEqual(warnings.map(({ kind, level, line }) => [kind, level, line]), [
    ['discarded-async-assertion', 'high', 2], ['discarded-async-assertion', 'high', 6],
  ])
})

test('compares binding identity for Jest globals, imports, and value shadows', () => {
  const unrelated = `import { test, expect } from 'other-runner'
test.only('other', () => { expect(Promise.resolve()).resolves.toBe(1) })`
  assert.deepEqual(scan(unrelated), [])
  assert.deepEqual(scan(`const fit = () => {}; fit('local', () => {})
function unused() { test.only('not registered', () => {}) }
describe('scoped', function () {
  const test = helper; test.only('local', () => {})
  it('local assertion', () => { const expect = customExpect; expect(answer()).resolves.toBe(1) })
})`), [])
  assert.deepEqual(scan(`test.only('case', () => {})`, 'unknown'), [])
  assert.deepEqual(scan(unrelated, 'vitest'), [])
})

test('detects an actual Playwright page fixture and locates multiple warnings on one line', () => {
  const warnings = scan(`import * as pw from 'playwright/test'
pw.test.describe.parallel.only('cart', () => {
  pw.test.only('waits', async ({ page: tab }) => { await tab.waitForTimeout(2_000); await tab.waitForTimeout(delay) })
})`, 'playwright')
  assert.deepEqual(warnings.map(({ kind, level, line }) => [kind, level, line]), [
    ['focused-test', 'high', 2], ['focused-test', 'high', 3],
    ['fixed-browser-wait', 'medium', 3], ['fixed-browser-wait', 'medium', 3],
  ])
  assert.match(warnings[2].message, /2000 ms/)
  assert.match(warnings[3].message, /a fixed time/)
  assert.ok(warnings[2].column < warnings[3].column)
})

test('reports focus in a skipped Playwright suite and ignores waits in its test bodies', () => {
  const text = `import { test as scenario, expect } from '@playwright/test'
scenario('deadline', async ({ page: tab, service: page }) => {
  await tab.clock.fastForward(2_000)
  await expect(tab.getByText('Done')).toBeVisible({ timeout: 2_000 })
  await page.waitForTimeout(2_000)
  await tab[someProperty](2_000)
  const later = async () => { await tab.waitForTimeout(1_000) }
})
scenario.describe.skip('disabled', () => {
  scenario.only('disabled wait', async ({page}) => { await page.waitForTimeout(50) })
})`
  assert.deepEqual(scan(text, 'playwright').map(({kind, line}) => [kind, line]), [['focused-test', 10]])
})

test('reports a shared Playwright registration once when skipped and live suites both call it', () => {
  const setup = `import { test } from '@playwright/test'
function register() {
  test.fail.only('known issue', async ({page}) => { await page.waitForTimeout(100) })
  test('ordinary', async ({page}) => { await page.waitForTimeout(200) })
}
`
  const skipped = "test.describe.fixme('disabled', register)"
  const live = "test.describe('live', register)"
  const mocked = `test.describe('mock page', () => {
    ['mock'].forEach(() => test.use({page: override}))
    test.describe('same tests', register)
  })`
  const rows = (code) => scan(setup + code, 'playwright').map(({kind, line}) => [kind, line])
  assert.deepEqual(rows(skipped), [['focused-test', 3]])
  assert.deepEqual(rows([skipped, mocked].join('\n')), [['focused-test', 3]])
  for (const suites of [[skipped, mocked, live], [live, mocked, skipped]]) {
    assert.deepEqual(rows(suites.join('\n')), [
      ['focused-test', 3], ['fixed-browser-wait', 3], ['fixed-browser-wait', 4],
    ])
  }
})

test('recognizes destructured CommonJS framework imports and ignores a local require function', () => {
  const code = `const { test: scenario } = require('@playwright/test')
scenario.only('wait', async ({ page }) => { await page.waitForTimeout(100) })`
  assert.deepEqual(scan(code, 'playwright', 'case.spec.js').map((w) => w.kind), ['focused-test', 'fixed-browser-wait'])
  assert.deepEqual(scan(`const require = loadCustomDSL\n${code}`, 'playwright'), [])
})

test('finds parameterized registrations in literal arrays and ignores callbacks that never run', () => {
  const text = `import { test } from '@playwright/test'
function register(name) {
  test.only(name, async ({page}) => { await page.waitForTimeout(100) })
}
;['red', 'blue'].forEach(register)
;['green'].forEach(register)
;[].forEach(() => test.only('empty', () => {}))
const custom = { forEach() {} }
custom.forEach(() => test.only('unused', () => {}))
test('ordinary', async () => {})`
  assert.deepEqual(scan(text, 'playwright').map(({kind, line}) => [kind, line]), [
    ['focused-test', 3], ['fixed-browser-wait', 3],
  ])
})

test('recognizes Vitest focus with globals and imported aliases without reporting Jest-only assertions', () => {
  const warnings = scan(`import { suite as group, it as scenario } from 'vitest'
group.only('catalog', () => {
  scenario.only.concurrent('shows item', () => { expect(load()).resolves.toBe(1) })
  test.concurrent.only.for([1])('loads item', () => {})
})`, 'vitest')
  assert.deepEqual(warnings.map(({ kind, line }) => [kind, line]), [
    ['focused-test', 2], ['focused-test', 3], ['focused-test', 4],
  ])
})

test('reports Vitest focus on a test created with test.extend', () => {
  const text = `import { test as base } from 'vitest'
const scenario = base.extend({ value: 1 })
scenario.only('checks the value', ({value}) => {})
scenario('also checks the value', ({value}) => {})`
  assert.deepEqual(scan(text, 'vitest').map(({kind, line}) => [kind, line]), [['focused-test', 3]])
  assert.deepEqual(scan(text.replace("'vitest'", "'other-runner'"), 'vitest'), [])
})

test('reports literal Vitest focus options on tests and suites', () => {
  const text = `import { test, suite } from 'vitest'
test('focus', { only: true }, () => {})
suite('group', { ...settings, 'only': true }, () => { test('member', () => {}) })
test('ordinary', { only: false }, () => {})
test('unknown', { only: true, ...settings }, () => {})
test.only('one finding', { only: true }, () => {})`
  assert.deepEqual(scan(text, 'vitest').map(({kind, line}) => [kind, line]), [
    ['focused-test', 2], ['focused-test', 3], ['focused-test', 6],
  ])
})

test('finds waits in Playwright hooks, branches, loops, and steps with the default test import', () => {
  const warnings = scan(`import scenario from '@playwright/test'
scenario.beforeEach(async ({ page }) => {
  if (loading) await page.waitForTimeout(100)
  for (const item of items) { await page.waitForTimeout(250) }
  { const page = mock; await page.waitForTimeout(300) }
})
scenario('opens cart', async ({page}) => {
  await scenario.step('open', async () => { await page.waitForTimeout(50) })
})`, 'playwright')
  assert.deepEqual(warnings.map(({ kind, line }) => [kind, line]), [
    ['fixed-browser-wait', 3], ['fixed-browser-wait', 4], ['fixed-browser-wait', 8],
  ])
})

test('follows a local test extension if its literal fixture definitions preserve the page', () => {
  const local = `import { test as base } from '@playwright/test'
const custom = base.extend<{ label: string }>({ label: 'cart' })
custom.only('wait', async ({page}) => { await page.waitForTimeout(100) })`
  assert.deepEqual(scan(local, 'playwright').map((w) => w.kind), ['focused-test', 'fixed-browser-wait'])
  for (const options of ["{page: mockPage}", '{...overrides}', '{[name]: unknown}', 'options']) {
    assert.deepEqual(scan(local.replace("{ label: 'cart' }", options), 'playwright').map((w) => w.kind), ['focused-test'])
  }
  assert.deepEqual(scan(local.replace("'@playwright/test'", "'other-library'"), 'playwright'), [])
  assert.deepEqual(scan(local.replace('base.extend', 'custom.extend'), 'playwright'), [])
})

test('asks the supplied resolver about named and default fixture test imports', () => {
  for (const [imports, original] of [['custom', 'default'], ['{ trial as custom }', 'trial']]) {
    const source = ts.createSourceFile('cart.spec.ts', `import ${imports} from './fixture'
custom.only('wait', async ({page}) => { await page.waitForTimeout(100) })`, ts.ScriptTarget.Latest, true)
    const calls = []
    const warnings = testWarnings(source, 'playwright', (module, name, requireStandardPage) => {
      calls.push([module, name, requireStandardPage])
      return module === './fixture' && name === original
    })
    assert.deepEqual(calls, [['./fixture', original, false], ['./fixture', original, true]])
    assert.deepEqual(testWarnings(source, 'playwright', (_, __, requireStandardPage) => !requireStandardPage)
      .map((w) => w.kind), ['focused-test'])
    assert.deepEqual(warnings.map((w) => w.kind), ['focused-test', 'fixed-browser-wait'])
    assert.deepEqual(testWarnings(source, 'playwright', () => false), [])
  }
})

test('finds voided Jest assertions in registered hooks and traverses conditional or repeated registrations once', () => {
  const warnings = scan(`import { beforeEach as prepare, expect as verify } from '@jest/globals'
if (enabled) {
  prepare(() => { void verify(load()).rejects.toThrow() })
}
for (const language of languages) {
  it.only(language, () => { void verify(load()).resolves.toBe(1) })
}
afterAll(() => void verify(close()).resolves.toBeUndefined())
beforeAll(async () => { void (await verify(load()).resolves.toBe(1)) })
describe('fake hook', () => {
  const afterEach = customHook
  afterEach(() => { verify(load()).rejects.toThrow() })
})`)
  assert.deepEqual(warnings.map(({ kind, line }) => [kind, line]), [
    ['discarded-async-assertion', 3], ['focused-test', 6], ['discarded-async-assertion', 6],
    ['discarded-async-assertion', 8],
  ])
})

test('finds discarded assertions inside act callbacks that React or React Testing Library runs', () => {
  const example = module => `import { act as update } from '${module}'
test('updates the count', async () => {
  await update(async () => { expect(load()).resolves.toBe(2) })
  await update(async () => { await expect(load()).resolves.toBe(2) })
  await update(() => expect(load()).resolves.toBe(2))
})`
  for (const module of ['react', 'react-dom/test-utils', '@testing-library/react']) {
    assert.deepEqual(scan(example(module)).map(({kind, line}) => [kind, line]), [['discarded-async-assertion', 3]])
  }
  assert.deepEqual(scan(example('other-library')), [])
  assert.deepEqual(scan(`import React from 'react'
test('nested updates', async () => {
  await React.act(async () => { await React.act(() => { expect(load()).rejects.toThrow() }) })
})`).map((w) => w.kind), ['discarded-async-assertion'])
  assert.deepEqual(scan(`import { act } from 'react'
test('other act', () => { const act = myHelper; act(() => { expect(load()).resolves.toBe(2) }) })`), [])
})

test('recognizes annotated Playwright pages, type-only imports, and local aliases', () => {
  for (const [imports, annotation] of [
    ['import { Page }', 'Page'], ['import type { Page as Tab }', 'Tab'], ['import { type Page as Tab }', 'Tab'],
    ['import type * as pw', 'pw.Page'],
  ]) {
    const text = `${imports} from '@playwright/test'
import { test } from '@playwright/test'
let current: ${annotation}
test.beforeAll(async ({browser}) => { current = await browser.newPage() })
test('waits', async () => {
  await current.waitForTimeout(100)
  { const current = custom; await current.waitForTimeout(50) }
  const unused = () => current.waitForTimeout(100)
})`
    assert.deepEqual(scan(text, 'playwright').map(({kind, line}) => [kind, line]), [['fixed-browser-wait', 6]])
    assert.deepEqual(scan(text.replace("'@playwright/test'", "'other-browser'"), 'playwright'), [])
  }
  assert.deepEqual(scan(`import {test} from '@playwright/test'
interface Page { waitForTimeout(ms: number): void }
let current: Page
test('other page', () => current.waitForTimeout(100))`, 'playwright'), [])
})

test('checks a shared callback once if any registration supplies the built-in page', () => {
  const prefix = `import { test as base, type Page } from '@playwright/test'
const custom = base.extend({ page: override })
let browserPage: Page
const exercise = async ({page}) => {
  await page.waitForTimeout(100)
  await browserPage.waitForTimeout(200)
}
`
  for (const registrations of [
    "custom('custom', exercise); base('official', exercise)",
    "base('official', exercise); custom('custom', exercise)",
  ]) {
    assert.deepEqual(scan(prefix + registrations, 'playwright').map((w) => w.line), [5, 6])
  }
  assert.deepEqual(scan(prefix + "custom.only('custom', exercise)", 'playwright').map((w) => [w.line, w.kind]), [
    [6, 'fixed-browser-wait'], [8, 'focused-test'],
  ])
})
