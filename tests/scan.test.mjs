import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildIndex, buildSourceIndex, checkEdit, queryIndex } from '../scripts/scan.mjs'

const cli = fileURLToPath(new URL('../scripts/scan.mjs', import.meta.url))
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'test-scan-'))
const repo = path.join(workspace, 'repo')
let index
const sources = {
  'package.json': '{"scripts":{"test":"vitest run"}}',
  'optics.test.ts': `
import {it as check, expect} from 'vitest'
import './adapters'
describe('bench', () => {
  check('read beam', () => { align(); expect(sensor()).toBe('blue') })
  check('read again', () => { align(); /* same input */ expect(sensor()).toBe("blue"); })
  check('read twice', () => { align(); expect(sensor()).toBe('blue'); expect(count()).toBe(2) })
  check('read red', () => { align(); expect(sensor()).toBe('red') })
  check('another order', () => { expect(sensor()).toBe('blue'); align() })
  check.skip('disabled', () => { align(); expect(sensor()).toBe('blue') })
})
describe('spare bench', () => {
  check('spare', () => { align(); expect(sensor()).toBe('blue') })
})
check.each([[1]])('narrow table', n => { expect(sensor(n)).toBe(1) })
check.each([[2]])('other table', n => { expect(sensor(n)).toBe(1) })
`,
  'unfinished.test.ts': "it('unfinished', () => {",
  'adapters.ts': "export * from './meter'",
  'meter.ts': `
export type Meter = number
describe('conversion', () => { it('unit', () => expect(convert(1)).toBe(2)) })
export function registerLater() { it('late', () => expect(1).toBe(1)) }
`,
  'second.spec.ts': "import './meter'; it('reads', () => expect(1).toBe(1))",
  'types.spec.ts': "import type {Meter} from './meter'; it('standalone', () => expect(1).toBe(1))",
  'mixed/inline.spec.ts':
    "import { test } from '@playwright/test'; test('keyboard', () => expect(1).toBe(1))",
  'ui/playwright.config.ts': "throw Error('Configuration must never execute')",
  'ui/studio.spec.ts': `
import { test } from '@playwright/test'
test('play cue', async ({page}) => { await page.press('A'); await page.press('B'); await page.press('B') })
test.only('wait for the mixer', async ({ page }) => {
  await page.waitForTimeout(500)
})
`,
}

before(() => {
  for (const [file, text] of Object.entries(sources)) {
    const target = path.join(repo, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, text)
  }
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' })
  git('init', '-q')
  git('add', '.')
  git(
    '-c',
    'user.name=Tester',
    '-c',
    'user.email=tester@example.invalid',
    '-c',
    'commit.gpgSign=false',
    'commit',
    '-qm',
    'Initial fixture'
  )
  index = buildIndex(repo)
})
after(() => fs.rmSync(workspace, { recursive: true, force: true }))

test('equal and prefix matches retain titles, suite, argument values, and order', () => {
  const local = queryIndex(index, { paths: ['optics.test.ts'], limit: 100 }).rows
  const titles = (row) => row.cases.map((c) => c.title)
  const exact = local.find((r) => r.kind === 'identical-body')
  assert.deepEqual(titles(exact), ['read beam', 'read again'])
  assert.deepEqual(exact.cases[0].suite, ['bench'])
  assert.equal(exact.matchedStatements, 2)
  assert.equal(exact.matchedAssertions, 1)
  const longer = local.find((r) => r.kind === 'body-prefix' && r.cases[1].title === 'read twice')
  assert.deepEqual(longer.statements, [2, 3])
  assert.deepEqual(longer.assertions, [1, 2])
  assert.ok(local.some((r) => r.kind === 'identical-assertions' && titles(r).includes('another order')))
  for (const title of ['read red', 'spare', 'disabled', 'narrow table', 'other table']) {
    assert.ok(!local.some((r) => titles(r).includes(title)), title)
  }
})

test('destructured callbacks ignore trailing separators and retain distinct bindings', () => {
  const source = `
import { test, expect } from '@playwright/test'
test('menu', async ({ page, helper }) => { await expect(helper(page)).toBeVisible() })
test('menu (@webkit)', async ({ page, helper, }) => { await expect(helper(page)).toBeVisible() })
test('alternate fixture', async ({ page, mobile: helper }) => { await expect(helper(page)).toBeVisible() })
test('default fixture', async ({ page, helper = fallback }) => { await expect(helper(page)).toBeVisible() })
`
  const table = `
import { it, expect } from 'vitest'
it.each([[[1, 2]]])('first element', ([value]) => expect(value).toBe(1))
it.each([[[1, 2]]])('first with separator', ([value,]) => expect(value).toBe(1))
it.each([[[1, 2]]])('consume another element', ([value,,]) => expect(value).toBe(1))
`
  const index = buildSourceIndex(new Map([['menu.spec.ts', source], ['table.test.ts', table]]))
  assert.deepEqual(index.diagnostics, [])
  assert.deepEqual(index.candidates.map(row => [row.kind, ...row.cases.map(item => item.title)]), [
    ['identical-body', 'menu', 'menu (@webkit)'],
    ['identical-body', 'first element', 'first with separator'],
  ])
})

test('an imported registration identifies transitive consumers and ignores type-only imports and lazy callbacks', () => {
  const rows = queryIndex(index, { kind: 'shared-registration', paths: ['optics.test.ts'] }).rows
  assert.equal(rows.length, 1)
  assert.equal(rows[0].path, 'meter.ts')
  assert.equal(rows[0].cases[0].title, 'unit')
  assert.deepEqual(rows[0].importers, ['optics.test.ts', 'second.spec.ts'])
  assert.equal(rows[0].exampleChain.at(-1), 'meter.ts')
  assert.equal(queryIndex(index, { kind: 'shared-registration', paths: ['types.spec.ts'] }).total, 0)
})

test('inventory uses runner context and distinguishes tables and calls with different arguments', () => {
  const web = queryIndex(index, { view: 'inventory', runner: 'playwright', details: true })
  assert.equal(web.total, 2)
  assert.equal(web.rows[0].path, 'ui/studio.spec.ts')
  assert.deepEqual(web.rows[0].declarations[0].variedCalls, [{ call: 'page.press', variants: 2 }])
  const file = queryIndex(index, { view: 'inventory', paths: ['optics.test.ts'] }).rows[0]
  assert.equal(file.runner, 'vitest')
  assert.equal(file.tableCases, 2)
  const incomplete = queryIndex(index, { view: 'inventory', paths: ['unfinished.test.ts'] }).rows[0]
  assert.equal(incomplete.diagnostic, 'Parse error')
  assert.equal(incomplete.caseCount, 0)
})

test('pages retain all eligible results and separate weaker assertion-only leads', () => {
  const all = queryIndex(index, { limit: 100 })
  const pages = all.rows.flatMap((_, offset) => queryIndex(index, { offset, limit: 1 }).rows)
  assert.deepEqual(pages, all.rows)
  assert.equal(all.rows[0].kind, 'shared-registration')
  assert.equal(all.more, false)
  assert.equal(queryIndex(index, { paths: [] }).total, 0)
  assert.throws(() => queryIndex(index, { limit: -2 }), /positive limit/)
})

test('warning pages preserve candidate counts and support indexes from earlier scans', () => {
  const { warnings, ...oldIndex } = index
  assert.equal(warnings.length, 2)
  const { warningCounts, ...previousFields } = queryIndex(index)
  assert.deepEqual(warningCounts, { high: 1, medium: 1 })
  assert.deepEqual(queryIndex(oldIndex), previousFields)
  assert.equal(queryIndex(oldIndex, { view: 'inventory' }).total, index.files.length)
  assert.throws(() => queryIndex(oldIndex, { view: 'warnings' }), /Rebuild the index/)
  const page = { view: 'warnings', limit: 1 }
  const first = queryIndex(index, page)
  assert.equal(first.total, 2)
  assert.equal(first.more, true)
  assert.deepEqual(first.counts, { 'focused-test': 1, 'fixed-browser-wait': 1 })
  assert.equal(first.rows[0].level, 'high')
  const second = queryIndex(index, { ...page, offset: 1 })
  assert.equal(second.more, false)
  assert.equal(second.rows[0].kind, 'fixed-browser-wait')
  assert.deepEqual(queryIndex(index, { ...page, level: 'medium' }).warningCounts, { medium: 1 })
  assert.deepEqual(queryIndex(index, { ...page, kind: 'focused-test' }).rows, first.rows)
  assert.equal(queryIndex(index, { ...page, paths: ['optics.test.ts'] }).total, 0)
  assert.equal(queryIndex(index, { ...page, runner: 'vitest' }).total, 0)
  assert.throws(() => queryIndex(index, { level: 'high' }), /warnings view/)
})

test('CLI starts through a symlinked scripts directory', () => {
  const alias = path.join(workspace, 'linked scripts')
  fs.symlinkSync(path.dirname(cli), alias, 'dir')
  const help = execFileSync(process.execPath, [path.join(alias, 'scan.mjs'), '--help'], { encoding: 'utf8' })
  assert.match(help, /scan\.mjs index --repo DIR \[--out FILE\]/)
})

test('successive audits get distinct, queryable indexes in the temporary directory', () => {
  const tmp = fs.mkdtempSync(path.join(workspace, 'audits with spaces-'))
  const existing = path.join(tmp, 'test-index.json')
  fs.writeFileSync(existing, 'earlier audit')
  const env = { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp }
  const scan = (...args) => {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd: repo, env, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  const first = scan('index', '--repo', '.').indexPath
  const second = scan('index', '--repo', '.').indexPath
  assert.notEqual(first, second)
  for (const file of [first, second]) {
    assert.equal(path.dirname(fs.realpathSync(file)), fs.realpathSync(tmp))
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o077, 0)
    assert.ok(scan('query', '--index', file, '--kind', 'identical-body').total > 0)
  }
  assert.equal(fs.readFileSync(existing, 'utf8'), 'earlier audit')
})

test('CLI indexes a clean checkout, pages from a path list, and preserves existing files and Git metadata', () => {
  const output = path.join(workspace, 'review.json')
  const args = ['index', '--repo', repo, '--out']
  const run = (...values) => spawnSync(process.execPath, [cli, ...values], { encoding: 'utf8' })
  const result = run(...args, output)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(result.stdout).trackedChanges, false)
  assert.deepEqual(JSON.parse(result.stdout).warningCounts, { high: 1, medium: 1 })
  const advisories = run('query', '--index', output, '--view', 'warnings', '--level', 'medium')
  assert.equal(advisories.status, 0, advisories.stderr)
  assert.deepEqual(JSON.parse(advisories.stdout).rows, index.warnings.filter(row => row.level === 'medium'))
  const paths = path.join(workspace, 'paths.json')
  fs.writeFileSync(paths, JSON.stringify(['optics.test.ts']))
  const selected = run('query', '--index', output, '--paths', paths, '--kind', 'identical-body')
  assert.equal(selected.status, 0, selected.stderr)
  assert.equal(JSON.parse(selected.stdout).total, 1)
  assert.match(run(...args, output).stderr, /already exists/)
  assert.match(run(...args, path.join(repo, 'meter.ts')).stderr, /already exists/)
  assert.match(run(...args, path.join(repo, '.git', 'new-index')).stderr, /Git metadata/)
  const alias = path.join(workspace, 'alias')
  fs.symlinkSync(path.join(repo, '.git'), alias, 'dir')
  assert.match(run(...args, path.join(alias, 'new-index')).stderr, /Git metadata/)
  assert.equal(fs.existsSync(path.join(repo, '.git', 'new-index')), false)
  const repoAlias = path.join(workspace, 'repo-alias')
  fs.symlinkSync(repo, repoAlias, 'dir')
  const tracked = path.join(repo, 'meter.ts')
  fs.unlinkSync(tracked)
  try {
    assert.match(run(...args, path.join(repoAlias, 'meter.ts')).stderr, /untracked output file/)
    assert.equal(fs.existsSync(tracked), false)
  } finally {
    fs.writeFileSync(tracked, sources['meter.ts'])
  }
  const worktree = path.join(workspace, 'second-checkout')
  execFileSync('git', ['-C', repo, 'worktree', 'add', '--detach', '--quiet', worktree])
  assert.match(
    run('index', '--repo', worktree, '--out', path.join(repo, '.git', 'new-index')).stderr,
    /Git metadata/
  )
})

test('navigation evidence follows an awaited result through an imported helper and keeps local stubs separate', () => {
  const directory = path.join(workspace, 'navigation')
  fs.mkdirSync(directory)
  const files = {
    'playwright.config.ts': '',
    'fixtures.ts': "export {test} from '@playwright/test'; export {MapPanel} from './map-panel'",
    'map-panel.ts': `export class MapPanel {
  async refreshLegend() {
    await test.step('read the legend', async () => {
      const pending = this.page.waitForResponse(response =>
        response.url().includes('/legend') && response.request().method() === 'GET')
      await this.page.reload()
      const answer = await pending
      expect(answer.status()).toBe(200)
      const content = (await answer.json()) as Legend
      expect(content.symbol).toBe('ridge')
      expect(this.title).toBeVisible()
      expect('ridge').toBe('ridge')
    })
  }
}`,
    'traffic.ts': `export async function goNorth(page) {
  const [request] = await Promise.all([
    page.waitForRequest(req => req.method() === 'PUT'),
    page.goto('/north')
  ])
  expect(request.url()).not.toContain('/closed')
}`,
    'unused.ts': `export class Unrelated {
  async refreshLegend() {
    const stale = this.page.waitForResponse('/elsewhere')
    await this.page.reload()
    await stale
  }
}`,
    'desk.spec.ts': `import {test} from './fixtures'
import {goNorth as openMap} from './traffic'
test('reads the legend after refresh', async ({ panel, page }) => {
  await page.route('**/legend', route => route.fulfill({ status: 200, json: { symbol: 'ridge' } }))
  await panel.refreshLegend()
})
test('opens a map', async ({page}) => { await openMap(page) })
test('observes directly', async ({page}) => {
  const next = page.waitForRequest('/rivers')
  await page.goBack()
  await next
})
test('reads a fixture and reloads without observing traffic', async ({page, panel}) => {
  const mock = {symbol:'ridge'}
  await page.route('**/legend', route => route.fulfill({json:mock}))
  expect(mock.symbol).toBe('ridge')
  await page.reload()
})
test('different page, wrong waiter or late observer', async ({page, spare}) => {
  const other = page.waitForRequest('/labels')
  await spare.reload()
  await other
  const unfinished = page.waitForResponse('/labels')
  await page.reload()
  await other
  await Promise.all([page.reload(), page.waitForRequest('/labels')])
  const neverCalled = async () => {
    const pending = page.waitForRequest('/labels')
    await page.reload()
    await pending
  }
})
test('fulfills through another object', async ({page, cache}) => {
  await page.route('/unused', route => cache.fulfill({status:200}))
  await openMap(page)
  return page.route('/late', route => route.fulfill({status:200}))
})
test.skip('disabled at registration', async ({page}) => { await openMap(page) })
test('runtime skip', async ({page}) => { test.skip(true); await openMap(page) })
test('conditionally observes', async ({page, online}) => {
  if (online) {
    const next = page.waitForRequest('/rivers')
    await page.reload()
    await next
    await openMap(page)
  }
  await openMap?.(page)
  const pending = page?.waitForRequest('/river')
  await page.reload()
  await pending
})
test('unreachable call', async ({page}) => {
  return page.route('/late', route => route.fulfill({status:200}))
  await openMap(page)
})`,
  }
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(directory, file), text)
  const git = (...args) => execFileSync('git', ['-C', directory, ...args], { stdio: 'pipe' })
  git('init', '-q')
  git('add', '.')
  git(
    '-c',
    'user.name=Tester',
    '-c',
    'user.email=tester@example.invalid',
    '-c',
    'commit.gpgSign=false',
    'commit',
    '-qm',
    'Fixture'
  )
  const browser = buildIndex(directory)
  const options = { kind: 'observed-navigation', runner: 'playwright', paths: ['desk.spec.ts'] }
  const { rows } = queryIndex(browser, options)
  assert.equal(rows.length, 4)
  const helper = rows.find((row) => row.cases[0].title === 'reads the legend after refresh')
  assert.equal(helper.source, 'map-panel.ts')
  assert.equal(helper.link, 'possible-member')
  assert.equal(helper.callSite.line, 5)
  assert.equal(helper.observation.form, 'ordered-await')
  assert.deepEqual(helper.observation.trigger, { line: 6, end: 6, api: 'reload' })
  assert.deepEqual(helper.observation.completion, { line: 7, end: 7 })
  assert.equal(helper.observation.observer.line, 4)
  assert.match(helper.observation.observer.condition, /\/legend/)
  assert.match(helper.observation.observer.condition, /method\(\) === 'GET'/)
  assert.deepEqual(
    helper.observation.resultAssertions.map((x) => [x.line, x.from, x.subject]),
    [
      [8, 'status', 'answer.status()'],
      [10, 'body', 'content.symbol'],
    ]
  )
  assert.deepEqual(
    helper.routeStubs.map((x) => [x.line, x.pattern, x.properties]),
    [[4, "'**/legend'", ['status', 'json']]]
  )
  assert.deepEqual(helper.routeStubs[0].supplied, { status: '200', json: "{ symbol: 'ridge' }" })
  assert.deepEqual(helper.observation.resultAssertions[1].matcherArguments, ["'ridge'"])
  const grouped = rows.find((row) => row.cases[0].title === 'opens a map')
  assert.equal(grouped.link, 'named-import')
  assert.equal(grouped.source, 'traffic.ts')
  assert.equal(grouped.observation.form, 'Promise.all')
  assert.equal(grouped.observation.resultAssertions[0].subject, 'request.url()')
  assert.equal(grouped.observation.resultAssertions[0].matcher, 'not.toContain')
  const direct = rows.find((row) => row.link === 'inline')
  assert.equal(direct.observation.trigger.api, 'goBack')
  assert.deepEqual(direct.observation.resultAssertions, [])
  assert.deepEqual(
    rows.find((row) => row.cases[0].title === 'fulfills through another object').routeStubs,
    []
  )
  assert.equal(queryIndex(browser, { ...options, paths: ['unused.ts'] }).total, 0)
  assert.deepEqual(queryIndex(browser, { ...options, offset: 1, limit: 2 }).rows, rows.slice(1, 3))
  const inventory = queryIndex(browser, { view: 'inventory', paths: ['desk.spec.ts'], details: true }).rows[0]
  assert.equal(inventory.observedNavigations, 4)
  assert.equal(inventory.declarations[0].observedNavigations[0].triggerLine, 6)
})

test('the edit guard permits only literal response echoes and preserves the caller, observer, and fixture', () => {
  const directory = path.join(workspace, 'edits')
  fs.mkdirSync(directory)
  const write = (name, text) => fs.writeFileSync(path.join(directory, name), text)
  const caller = `import {test} from '@playwright/test'
import {readFrame} from './frame'
import {sample} from './sample'
test('loads a frame', async ({page}) => {
  await page.route('**/v2/frame', route => route.fulfill({ status:200, body:JSON.stringify(sample) }))
  await page.goto('/studio')
  await expect(page.getByText('line')).toBeVisible()
  await readFrame(page)
})`
  const helper = `import type {Frame} from './types'
export async function readFrame(page) {
  const pending = page.waitForResponse(r => r.url().includes('/frame') && r.request().method() === 'GET')
  await page.reload()
  const response = await pending
  expect(response.status(), 'status').toBe(200)
  const body = (await response.json()) as Frame
  expect(body.layer.style).toBe('line')
}`
  const fixture = "export const sample = {layer: {style: 'line'}}"
  write('diagram.spec.ts', caller)
  write('frame.ts', helper)
  write('sample.ts', fixture)
  write('types.ts', 'export interface Frame { layer: { style: string } }')
  const git = (...args) => execFileSync('git', ['-C', directory, ...args], { stdio: 'pipe' })
  git('init', '-q')
  git('add', '.')
  git(
    '-c',
    'user.name=Tester',
    '-c',
    'user.email=tester@example.invalid',
    '-c',
    'commit.gpgSign=false',
    'commit',
    '-qm',
    'Fixture'
  )
  const original = buildIndex(directory)
  const row = original.candidates.find((c) => c.kind === 'observed-navigation')
  const { editBoundary: plan } = row
  assert.equal(plan.status, 'bounded')
  assert.deepEqual(
    plan.permittedComparisons.map((a) => [a.line, a.fixture.value, a.fixture.path]),
    [
      [6, 200, 'diagram.spec.ts'],
      [8, 'line', 'sample.ts'],
    ]
  )
  assert.match(plan.provenance, /Independent fixture provenance/)
  assert.deepEqual(
    plan.mustKeep.slice(-3).map((s) => s.line),
    [3, 4, 5]
  )
  const check = () => checkEdit(original, directory, row.path, row.callSite.line)
  const cut = helper
    .split('\n')
    .filter((_, i) => ![0, 5, 6, 7].includes(i))
    .join('\n')
    .replace('const response = await pending', 'await pending')
  write('frame.ts', cut)
  const success = check()
  assert.equal(success.accepted, true, success.reason)
  assert.deepEqual(
    success.removedComparisons.map((x) => x.line),
    [6, 8]
  )
  assert.equal(success.cleanup.length, 3)
  for (const unsafe of [
    cut.replace('page.reload()', "page.goto('/studio')"),
    cut.replace('await page.reload()', 'if (wanted) await page.reload()'),
    cut.replace("=== 'GET'", "=== 'POST'"),
    cut.replace("'/frame'", "'/other'"),
    cut.replace('await pending', 'void pending'),
  ]) {
    write('frame.ts', unsafe)
    assert.equal(check().accepted, false)
  }
  write('frame.ts', cut)
  write('diagram.spec.ts', caller.replace("  await expect(page.getByText('line')).toBeVisible()\n", ''))
  assert.match(check().reason, /caller or another tracked file/)
  write('diagram.spec.ts', caller)
  write('sample.ts', fixture.replace("'line'", "'dot'"))
  assert.equal(check().accepted, false)
  write('sample.ts', fixture)
  write(
    'frame.ts',
    helper
      .replace("expect(response.status(), 'status')", 'expect(response.status(), record())')
      .replace("expect(body.layer.style).toBe('line')", "expect(body.layer.style).not.toBe('line')")
  )
  assert.equal(
    buildIndex(directory).candidates.find((c) => c.kind === 'observed-navigation').editBoundary.status,
    'keep'
  )
  write('frame.ts', helper)
  write('diagram.spec.ts', caller.replace('**/v2/frame', '**/unrelated'))
  assert.equal(
    buildIndex(directory).candidates.find((c) => c.kind === 'observed-navigation').editBoundary.status,
    'keep'
  )
  write('diagram.spec.ts', caller + "\ntest('live', async ({page}) => { await readFrame(page) })")
  const shared = buildIndex(directory).candidates.filter((c) => c.kind === 'observed-navigation')
  assert.equal(shared.length, 2)
  assert.ok(shared.every((c) => c.editBoundary.status === 'keep'))
})
