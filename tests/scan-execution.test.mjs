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
  const baseline = warnings(source)
  assert.deepEqual(baseline, [['focused-test', 3], ['fixed-browser-wait', 12]])
  assert.deepEqual(warnings(source + '\nscenario.use({page: fake})'), [['focused-test', 3]])
  for (const options of ['({ locale: "lt" })', '{ locale: "lt" } as const', '{ locale: "lt" } satisfies Options']) {
    assert.deepEqual(warnings(source.replace("{ locale: 'lt' }", options)), baseline)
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

test('a Playwright suite annotation skips earlier tests and descendants while preserving focus', () => {
  for (const annotation of ['scenario.skip()', "scenario.skip(true, 'disabled')", "scenario.fixme(true, 'disabled')"]) {
    const source = `import {test as scenario} from '@playwright/test'
scenario.describe('disabled', () => {
  scenario('earlier', async ({page}) => { await page.waitForTimeout(60000) })
  scenario.describe('child', () => {
    scenario.only('focused', async ({page}) => { await page.waitForTimeout(60000) })
  })
  ${annotation}
})
scenario('sibling', async ({page}) => { await page.waitForTimeout(10) })`
    assert.deepEqual(warnings(source), [['focused-test', 5], ['fixed-browser-wait', 9]])
    assert.deepEqual(warnings(source + '\n' + annotation), [['focused-test', 5]])
  }
})

test('conditional annotations, skipped test declarations, and shadowed names leave sibling tests active', () => {
  const source = `import {test} from '@playwright/test'
test.describe('conditional', () => {
  test.skip(false, 'runs')
  test.skip(({browserName}) => browserName === 'webkit', 'browser support')
  test.skip('one skipped test', () => {})
  test.fixme('one unfinished test', {}, () => {})
  if (enabled) test.skip()
  enabled && test.skip(true)
  { const test = otherRunner; test.skip(true) }
  test('live', async ({page}) => { await page.waitForTimeout(10) })
  if (keepSuite) return
  test.skip(true)
})`
  assert.deepEqual(warnings(source), [['fixed-browser-wait', 10]])
})

test('only logical operands that must run can skip a whole suite', () => {
  const source = `import {test} from '@playwright/test'
test('wait', async ({page}) => { await page.waitForTimeout(60000) })
`
  for (const expression of ['true && test.skip()', 'false || test.skip()', 'null ?? test.skip()', 'test.skip() && enabled']) {
    assert.deepEqual(warnings(source + expression), [], expression)
  }
  for (const expression of ['false && test.skip()', 'enabled && test.skip()', 'enabled ||= test.skip()']) {
    assert.deepEqual(warnings(source + expression), [['fixed-browser-wait', 2]], expression)
  }
})
