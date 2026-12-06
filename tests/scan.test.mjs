import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildIndex, queryIndex } from '../scripts/scan.mjs'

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
test('play cue', async ({page}) => { await page.press('A'); await page.press('B'); await page.press('B') })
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

test('CLI starts through a symlinked scripts directory', () => {
  const alias = path.join(workspace, 'linked scripts')
  fs.symlinkSync(path.dirname(cli), alias, 'dir')
  const help = execFileSync(process.execPath, [path.join(alias, 'scan.mjs'), '--help'], { encoding: 'utf8' })
  assert.match(help, /scan\.mjs index --repo DIR --out FILE/)
})

test('CLI indexes a clean checkout, pages from a path list, and preserves existing files and Git metadata', () => {
  const output = path.join(workspace, 'review.json')
  const args = ['index', '--repo', repo, '--out']
  const run = (...values) => spawnSync(process.execPath, [cli, ...values], { encoding: 'utf8' })
  const result = run(...args, output)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(result.stdout).trackedChanges, false)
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
