import assert from 'node:assert/strict'
import test from 'node:test'
import ts from 'typescript'
import { unsuppressedWarnings } from '../scripts/warning-suppressions.mjs'

test('only a reasoned comment for the next physical line suppresses its warning kind', () => {
  const directive = '// prune-tests-ignore-next-line fixed-browser-wait -- Sample real elapsed time.'
  const text = [
    directive,
    'test.only("timing", async ({ page }) => { await page.waitForTimeout(100) })',
    '// prune-tests-ignore-next-line fixed-browser-wait -- ',
    'await page.waitForTimeout(150)',
    directive,
    '',
    'await page.waitForTimeout(200)',
    '/*',
    directive,
    '*/ await page.waitForTimeout(250)',
    'const example = `',
    directive + '`',
    'await page.waitForTimeout(300)',
    'async function timed(page) {',
    '  ' + directive,
    '  await page.waitForTimeout(350)',
    '}',
  ].join('\n')
  const source = ts.createSourceFile('timing.spec.ts', text, ts.ScriptTarget.Latest, true)
  const waits = [2, 4, 7, 10, 13, 16].map((line) => ({ kind: 'fixed-browser-wait', line }))
  const focused = { kind: 'focused-test', line: 2 }
  assert.deepEqual(unsuppressedWarnings(source, [focused, ...waits]), [focused, ...waits.slice(1, -1)])
})
