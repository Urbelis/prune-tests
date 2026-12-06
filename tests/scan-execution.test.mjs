import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSourceIndex } from '../scripts/scan.mjs'

function warnings(source) {
  const index = buildSourceIndex(new Map([['cart.spec.ts', source]]))
  assert.deepEqual(index.diagnostics, [])
  return index.warnings.map(({ kind, line }) => [kind, line])
}

test('test.use overrides the page throughout its own suite and its descendants', () => {
  const source = `import { test as scenario } from '@playwright/test'
scenario.describe('custom page', () => {
  scenario.only('focused', async ({page}) => { await page.waitForTimeout(60000) })
  scenario.describe('child', () => {
    scenario.beforeEach(async ({page}) => { await page.waitForTimeout(200) })
  })
  scenario.use({page: async ({}, use) => use({waitForTimeout: async () => 1})})
})
scenario.describe('browser', () => {
  scenario.use({ locale: 'lt' })
  other.use({page: fake})
  scenario('waits', async ({page}) => { await page.waitForTimeout(150) })
})`
  assert.deepEqual(warnings(source), [['focused-test', 3], ['fixed-browser-wait', 12]])
  assert.deepEqual(warnings(source + '\nscenario.use({page: fake})'), [['focused-test', 3]])
  for (const options of ['({ locale: "lt" })', '{ locale: "lt" } as const', '{ locale: "lt" } satisfies Options']) {
    assert.deepEqual(warnings(source.replace("{ locale: 'lt' }", options)), warnings(source))
  }
})

test('Jest warnings skip unreachable statements and retain conditional assertions', () => {
  const source = `import { test, expect } from '@jest/globals'
test('checks the result', () => {
  if (false) { expect(read()).resolves.toBe(1) }
  if (condition) return
  expect(read()).resolves.toBe(2)
  return expect(read()).resolves.toBe(3)
  expect(read()).resolves.toBe(4)
})`
  assert.deepEqual(warnings(source), [['discarded-async-assertion', 5]])
})

test('only an unconditional Playwright skip ends the current execution path', () => {
  const source = `import { test } from '@playwright/test'
test('conditionally skipped', async ({page}) => {
  test.skip(condition, 'browser support')
  if (otherCondition) test.skip()
  await page.waitForTimeout(100)
  test.skip()
  await page.waitForTimeout(200)
})
test('shadowed skip', async ({page}) => {
  const test = otherRunner
  test.skip()
  await page.waitForTimeout(300)
})`
  assert.deepEqual(warnings(source), [['fixed-browser-wait', 5], ['fixed-browser-wait', 12]])
})
