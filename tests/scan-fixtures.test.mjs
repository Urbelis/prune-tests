import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSourceIndex } from '../scripts/scan.mjs'

test('a verified Playwright fixture coexists with Jest globals in a Jest directory', () => {
  const files = new Map([
    ['jest.config.js', 'export default {}'],
    ['fixtures.ts', "import { test as base } from '@playwright/test'; export const browser = base.extend({})"],
    ['mixed.spec.ts', `import { browser } from './fixtures'
      it('keeps its Jest assertion', () => { expect(load()).resolves.toBe(1) })
      browser.only('waits', async ({page}) => { await page.waitForTimeout(100) })
      it('copies a check', () => { expect(read()).toBe(1) })
      it('copies it again', () => { expect(read()).toBe(1) })`],
  ])
  const index = buildSourceIndex(files)
  assert.deepEqual(index.warnings.map(({runner, kind, line}) => [runner, kind, line]).sort(), [
    ['jest', 'discarded-async-assertion', 2],
    ['playwright', 'fixed-browser-wait', 3],
    ['playwright', 'focused-test', 3],
  ])
  assert.equal(index.files.find(file => file.path === 'mixed.spec.ts').runner, 'jest')
  assert.deepEqual(index.candidates.map(({runner, kind}) => [runner, kind]), [['jest', 'identical-body']])
})

test('inline and exported Playwright bindings preserve the same page provenance', () => {
  const testBody = "scenario.only('wait', async ({page}) => { await page.waitForTimeout(100) })"
  const cases = [
    ["import * as pw from '@playwright/test'; const scenario = pw.test.extend({})", ['focused-test', 'fixed-browser-wait']],
    ["import {test as base} from '@playwright/test'; const scenario = base", ['focused-test', 'fixed-browser-wait']],
    ["import * as pw from '@playwright/test'; const scenario = pw.test.extend({page: custom})", ['focused-test']],
    ["import * as pw from './other'; const scenario = pw.test.extend({})", []],
  ]
  for (const [declaration, expected] of cases) {
    const inline = new Map([['play.spec.ts', declaration + '\n' + testBody]])
    const external = new Map([
      ['fixture.ts', declaration + '\nexport { scenario }'],
      ['play.spec.ts', "import { scenario } from './fixture'\n" + testBody],
    ])
    for (const files of [inline, external]) {
      assert.deepEqual(buildSourceIndex(files).warnings.map(row => row.kind), expected, declaration)
    }
  }
})

test('mixed runner imports label each finding once and leave ambiguous globals alone', () => {
  const index = buildSourceIndex(new Map([['mixed.spec.ts', `import { test as jestTest, expect } from '@jest/globals'
    import { test as vitestTest } from 'vitest'
    import { test as browser } from '@playwright/test'
    jestTest('asserts', () => { expect(load()).resolves.toBe(1) })
    vitestTest.only('focuses', () => {})
    browser.only('waits', async ({page}) => { await page.waitForTimeout(100) })
    test.only('unknown global', () => {})`]]))
  assert.deepEqual(index.warnings.map(({runner, kind}) => [runner, kind]).sort(), [
    ['jest', 'discarded-async-assertion'],
    ['playwright', 'fixed-browser-wait'],
    ['playwright', 'focused-test'],
    ['vitest', 'focused-test'],
  ])
})

test('traces an extended Playwright test through a relative import without a runner config', () => {
  const files = new Map([
    ['fixtures.ts', `import { test as base } from '@playwright/test'
      export const editor = base.extend({ draft: [1, { option: true }] })
      export default editor
      export { editor as scenario }
      export const replaced = base.extend({ page: async () => ({}) })
      export const unknown = base.extend({ ...overrides })
      export const other = unrelated.extend({})`],
    ['editor.spec.ts', `import test, { scenario, replaced, unknown, other } from './fixtures'
      test('opens the editor', async ({ page }) => { await page.waitForTimeout(100) })
      scenario.only('edits a draft', () => {})
      replaced.only('uses its own page', async ({ page }) => { await page.waitForTimeout(100) })
      unknown('uses unknown fixtures', async ({ page }) => { await page.waitForTimeout(100) })
      other('uses its own runner', async ({ page }) => { await page.waitForTimeout(100) })`],
  ])
  const rows = buildSourceIndex(files).warnings
  assert.deepEqual(rows.map(({ path, runner, kind, line }) => [path, runner, kind, line]), [
    ['editor.spec.ts', 'playwright', 'fixed-browser-wait', 2],
    ['editor.spec.ts', 'playwright', 'focused-test', 3],
    ['editor.spec.ts', 'playwright', 'focused-test', 4],
  ])
})
