import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  callScan,
  hostedToolDefinitions,
  scanTests,
  ToolInputError,
  verifyFault,
} from '../scripts/mcp-handlers.mjs'

const file = (name, content) => ({ path: name, content })
const names = (rows) => rows.map((row) => row.cases.map((c) => c.title))
const suite = [
  "import { test, expect } from '@jest/globals'",
  "describe('waveform', () => {",
  "  test('center', () => { expect(volume(4)).toBe(4) })",
  "  test('middle', () => { expect(volume(4)).toBe(4) })",
  "  test('low', () => { expect(volume(1)).toBe(1) })",
  '})',
].join('\n')

test('local and hosted tool interfaces return both ends of a proposed layer move', async () => {
  const files = [
    file('meter.spec.ts', `import { test, expect } from '@playwright/test'
      test('enter a reading', async ({ page }) => {
        await page.getByLabel('Meter').fill('orange')
        await expect(page.getByRole('alert')).toHaveText('Use a numeric reading')
      })`),
    file('rules.ts', "export const message = (value: string) => isNaN(Number(value)) ? 'Use a numeric reading' : ''"),
    file('rules.test.ts', `import { test, expect } from '@jest/globals'
      import { message } from './rules'
      test('rejects a word', () => { expect(message('orange')).toBe('Use a numeric reading') })`),
  ]
  for (const scan of [scanTests, callScan]) {
    const result = await scan({ files, kind: 'layer-overlap' })
    assert.equal(result.total, 1)
    const [row] = result.rows
    assert.equal(row.path, 'meter.spec.ts')
    assert.equal(row.fromLayer, 'e2e')
    assert.equal(row.toLayer, 'unit')
    assert.equal(row.lower.path, 'rules.test.ts')
    assert.equal(row.lower.title, 'rejects a word')
    assert.equal(row.evidence.outcome, 'Use a numeric reading')
    assert.equal(row.reviewOnly, true)
  }
})

test('a hosted review lead asks for a replacement without naming a survivor', async () => {
  const files = [file('desk.spec.ts', `import { test, expect } from '@playwright/test'
    test('shows an offline notice', async ({ page }) => {
      await page.route('**/open', route => route.fulfill({ status: 503 }))
      await page.goto('/desk')
      await expect(page.getByText('Temporarily offline')).toBeVisible()
    })`)]
  const { rows } = await callScan({ files, kind: 'layer-review' })
  assert.equal(rows.length, 1)
  const [row] = rows
  assert.equal(row.reviewOnly, true)
  assert.equal(row.toLayer, 'integration')
  assert.equal(row.evidence.status, 503)
  assert.ok(row.preserve && row.requirement)
  assert.equal(row.lower, undefined)
})

function temp(t) {
  const result = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prune-handler-')))
  t.after(() => fs.rmSync(result, { recursive: true, force: true }))
  return result
}

test('supplied content shares the CLI ranking, resolves relative imports, and pages results', async () => {
  const files = [
    file('nested/chart.spec.ts', "import '../register'\n" + suite),
    file('register.ts', "test('register chart', () => expect(1).toBe(1))"),
  ]
  const result = await callScan({ files, limit: 1 })
  assert.equal(result.parsedSources, 2)
  assert.equal(result.diagnosticFiles, 0)
  assert.equal(result.total, 2)
  assert.equal(result.more, true)
  const next = await callScan({ files, offset: 1, limit: 1 })
  assert.equal(next.more, false)
  assert.notEqual(result.rows[0].kind, next.rows[0].kind)
  const duplicate = await callScan({ files, kind: 'identical-body' })
  assert.deepEqual(names(duplicate.rows), [['center', 'middle']])
  assert.deepEqual(
    duplicate.rows[0].cases.map((c) => [c.line, c.suite]),
    [
      [4, ['waveform']],
      [5, ['waveform']],
    ]
  )
  assert.equal(duplicate.rows[0].runner, 'jest')
  const shared = await callScan({ files, kind: 'shared-registration' })
  assert.deepEqual(shared.rows[0].importers, ['nested/chart.spec.ts'])
  const outside = await callScan({
    files: [file('register.ts', files[1].content), file('chart.test.ts', "import 'register'")],
  })
  assert.equal(outside.total, 0)
})

test('checkout mode reads only tracked regular sources and avoids project execution and Git settings', async (t) => {
  const root = temp(t)
  const git = (...args) => execFileSync('git', args, { cwd: root })
  git('init', '-q')
  fs.writeFileSync(path.join(root, 'chart.spec.ts'), suite)
  const marker = path.join(root, 'marker.cjs')
  fs.writeFileSync(
    marker,
    "#!/usr/bin/env node\nrequire('node:fs').writeFileSync(" +
      JSON.stringify(path.join(root, 'executed')) +
      ", 'yes')"
  )
  fs.chmodSync(marker, 0o755)
  fs.writeFileSync(path.join(root, 'later.test.ts'), suite)
  fs.symlinkSync('later.test.ts', path.join(root, 'linked.test.ts'))
  fs.mkdirSync(path.join(root, 'omitted'))
  fs.writeFileSync(path.join(root, 'omitted', 'empty.ts'), '')
  git('add', 'chart.spec.ts', 'marker.cjs', 'linked.test.ts', 'omitted/empty.ts')
  fs.rmSync(path.join(root, 'omitted'), { recursive: true })
  git('config', 'core.fsmonitor', path.join(root, 'marker.cjs'))
  // Read the working-tree version of a tracked source even when it differs from its index blob.
  fs.writeFileSync(path.join(root, 'chart.spec.ts'), suite.replace("'center'", "'current working tree'"))
  const result = await scanTests({ repo: root, kind: 'identical-body' })
  assert.equal(result.sourceMode, 'tracked-checkout')
  assert.equal(result.parsedSources, 2)
  assert.equal(result.missingTrackedSources, 1)
  assert.deepEqual(names(result.rows), [['current working tree', 'middle']])
  assert.equal(fs.existsSync(path.join(root, 'executed')), false)
  fs.unlinkSync(path.join(root, 'chart.spec.ts'))
  fs.symlinkSync('later.test.ts', path.join(root, 'chart.spec.ts'))
  await assert.rejects(scanTests({ repo: root }), ToolInputError)
})

test('hosted tools reject host paths, ambiguous input, and input over their budgets', async () => {
  assert.equal(hostedToolDefinitions.length, 2)
  for (const spec of hostedToolDefinitions) {
    for (const name of ['repo', 'restoredPath', 'faultPath'])
      assert.ok(!(name in spec.inputSchema.properties))
  }
  await assert.rejects(callScan({ repo: '/some/project' }, { allowLocalPaths: true }), /Local paths/)
  const f = file('a.test.js', suite)
  for (const args of [
    { files: [f], repo: '/some/project' },
    { files: [f, f] },
    { files: [file('../a.test.js', '')] },
    { files: [file('/abs.js', '')] },
    { files: [file('.git/hooks/run.js', '')] },
    { files: [file('data.json', '')] },
    { files: [f], limit: 21 },
    { files: [f], kind: 'delete' },
    { files: [file('a.js', 'é'.repeat(65537))] },
    { files: [file('a.test.js', "test('a',()=>expect(1).toBe(1));".repeat(319))] },
  ])
    await assert.rejects(callScan(args), ToolInputError)
  const invalid = await callScan({ files: [file('broken.test.ts', 'test((')] })
  assert.equal(invalid.diagnosticFiles, 1)
  assert.equal(invalid.total, 0)
})

const identity = {
  suite: 'read.test.ts',
  name: 'reads tempo',
  line: 9,
  matcher: 'toBe',
  message: 'Expected: 4',
  restoredRoot: '/baseline',
  faultRoot: '/changed',
}
function report(fault = false) {
  const status = fault ? 'failed' : 'passed'
  const name = (fault ? identity.faultRoot : identity.restoredRoot) + '/' + identity.suite
  const result = { fullName: identity.name, status }
  if (fault) {
    const message = 'Expected: 4\nReceived: hidden payload from the report'
    result.failureDetails = [{ matcherResult: { name: 'toBe', message, pass: false } }]
    result.failureMessages = [message + '\n    at Object.toBe (' + name + ':9:17)']
  }
  return JSON.stringify({ success: !fault, testResults: [{ name, status, assertionResults: [result] }] })
}

test('report strings and selected files produce the same bounded verdict without reproducing report contents', async (t) => {
  const root = temp(t)
  const restoredJson = report(),
    faultJson = report(true)
  const restoredPath = path.join(root, 'pass.json'),
    faultPath = path.join(root, 'fault.json')
  fs.writeFileSync(restoredPath, restoredJson)
  fs.writeFileSync(faultPath, faultJson)
  for (const input of [
    { restoredJson, faultJson },
    { restoredPath, faultPath },
  ]) {
    const pass = await verifyFault({ ...identity, ...input })
    assert.deepEqual(pass, { verified: true, diagnosticMode: 'matcher' })
    const wrongLine = await verifyFault({ ...identity, ...input, line: 10 })
    assert.equal(wrongLine.verified, false)
    assert.equal(wrongLine.diagnosticMode, 'matcher')
    assert.doesNotMatch(JSON.stringify(wrongLine), /hidden payload/)
  }
  await assert.rejects(
    verifyFault({ ...identity, restoredPath, faultPath }, { allowLocalPaths: false }),
    /Local paths/
  )
  await assert.rejects(verifyFault({ ...identity, restoredJson, faultJson: '{"x":1,"x":2}' }), ToolInputError)
  await assert.rejects(verifyFault({ ...identity, restoredJson, faultJson, faultPath }), ToolInputError)
  await assert.rejects(
    verifyFault({ ...identity, restoredJson: 'x'.repeat(2 * 1024 * 1024 + 1), faultJson }),
    ToolInputError
  )
  fs.unlinkSync(faultPath)
  fs.symlinkSync(restoredPath, faultPath)
  await assert.rejects(verifyFault({ ...identity, restoredPath, faultPath }), ToolInputError)
})

test('empty standard and verified linked checkouts are valid inputs', async (t) => {
  const root = temp(t)
  const git = (...args) => execFileSync('git', args, { cwd: root })
  git('init', '-q')
  assert.equal((await scanTests({ repo: root })).parsedSources, 0)
  fs.writeFileSync(path.join(root, 'wave.test.ts'), suite)
  git('add', 'wave.test.ts')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Test')
  const linked = path.join(root, 'second worktree')
  git('worktree', 'add', '--quiet', '--detach', linked, 'HEAD')
  const result = await scanTests({ repo: linked })
  assert.equal(result.parsedSources, 1)
  assert.deepEqual(names(result.rows), [['center', 'middle']])
})

test('observer results preserve source evidence and omit response values', async () => {
  const content = [
    "import { test, expect } from '@playwright/test'",
    "test('restores scale', async ({page}) => {",
    "  await page.route('**/scale', route => route.fulfill({status:200,json:{key:'fixture literal'}}))",
    "  const pending = page.waitForResponse(r => r.url().includes('/scale') && r.request().method() === 'GET')",
    '  await page.reload()',
    '  const response = await pending',
    '  const body = await response.json()',
    "  expect(body.key).toBe('fixture literal')",
    "  await expect(page.getByText('private display value')).toBeVisible()",
    '})',
  ].join('\n')
  const result = await callScan({ files: [file('scale.spec.ts', content)], kind: 'observed-navigation' })
  assert.equal(result.total, 1)
  const row = result.rows[0]
  assert.deepEqual([row.observerLine, row.triggerLine, row.completionLine], [4, 5, 6])
  assert.equal(row.editBoundary.status, 'bounded')
  assert.equal(row.editBoundary.comparisonCount, 1)
  assert.equal(row.editBoundary.comparisons[0].line, 8)
  assert.equal(row.editBoundary.comparisons[0].fixture.line, 3)
  assert.doesNotMatch(JSON.stringify(row), /fixture literal|private display value/)
})

test(
  'macOS system aliases accept ordinary temp checkouts and continue to reject nested symlinks',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    for (const directory of ['/var/tmp', '/tmp']) {
      const root = fs.mkdtempSync(path.join(directory, 'prune-alias-'))
      t.after(() => fs.rmSync(root, { recursive: true, force: true }))
      fs.writeFileSync(path.join(root, 'wave.test.ts'), suite)
      execFileSync('git', ['init', '-q'], { cwd: root })
      execFileSync('git', ['add', 'wave.test.ts'], { cwd: root })
      assert.deepEqual(names((await scanTests({ repo: root })).rows), [['center', 'middle']])
      const alias = path.join(root, 'user-link')
      fs.symlinkSync(root, alias)
      await assert.rejects(scanTests({ repo: alias }), /symbolic link/i)
    }
  }
)
