import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSourceIndex } from '../scripts/scan.mjs'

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
