import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const scanner = fileURLToPath(new URL('../scripts/scan.mjs', import.meta.url))

function cli(cwd, ...args) {
  return spawnSync(process.execPath, [scanner, 'pyramid', ...args], {cwd, encoding: 'utf8'})
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pyramid-cli-'))
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  return root
}

test('default CLI snapshots include untouched suites across the repo and untracked replacements', t => {
  const root = fixture(t)
  execFileSync('git', ['init', '-q', root])
  const browser = path.join(root, 'packages/browser/e2e')
  const client = path.join(root, 'packages/client')
  fs.mkdirSync(browser, {recursive: true})
  fs.mkdirSync(client, {recursive: true})
  fs.writeFileSync(path.join(browser, 'signup.spec.ts'), "test('opens signup', () => {})\nit('rejects empty email', () => {})")
  fs.writeFileSync(path.join(client, 'format.unit.test.ts'), "it('formats a label', () => {})")
  fs.writeFileSync(path.join(client, 'legacy.test.ts'), "it('keeps the existing behavior', () => {})")
  execFileSync('git', ['-C', root, 'add', '.'])
  const snapshot = name => {
    const result = cli(browser, 'snapshot', '--repo', '.')
    assert.equal(result.status, 0, result.stderr)
    fs.writeFileSync(path.join(root, name), result.stdout)
    return JSON.parse(result.stdout)
  }
  const before = snapshot('before.json')
  fs.writeFileSync(path.join(browser, 'signup.spec.ts'), "test('opens signup', () => {})")
  fs.writeFileSync(path.join(client, 'signup.component.test.tsx'), "it('rejects empty email', () => {})")
  const after = snapshot('after.json')
  assert.deepEqual(before.counts, {e2e: 2, integration: 0, component: 0, unit: 1, unclassified: 1})
  assert.deepEqual(after.counts, {...before.counts, e2e: 1, component: 1})
  const result = cli(root, '--before', 'before.json', '--after', 'after.json')
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /3 before, 4 after/)
  assert.match(result.stdout, /^Unclassified\s*\|\s*1\s*\|\s*1\s*\|\s*0$/m)
  assert.match(result.stdout, /^Total\s*\|\s*4\s*\|\s*4\s*\|\s*0$/m)
  const selection = {version: 1, scope: before.scope, files: {'signup.ts': 'e2e'},
    counts: {e2e: 0, integration: 0, component: 0, unit: 0}, missing: []}
  for (const [invalid, reason] of [[{...after, repository: 'another repository'}, /same Git repository/],
    [selection, /two repository snapshots/], [{...after, counts: {}}, /complete repository snapshot/]]) {
    fs.writeFileSync(path.join(root, 'invalid.json'), JSON.stringify(invalid))
    const rejected = cli(root, '--before', 'before.json', '--after', 'invalid.json')
    assert.equal(rejected.status, 1)
    assert.match(rejected.stderr, reason)
  }
})

test('the public CLI compares saved snapshots of a move into a newly written component test', t => {
  const root = fixture(t)
  const file = name => path.join(root, name)
  const manifest = {scope: 'Signup', files: {'signup.spec.ts': 'e2e', 'field.test.tsx': 'component'}}
  fs.writeFileSync(file('selected.json'), JSON.stringify(manifest))
  function snapshot(name) {
    const run = cli(root, 'snapshot', '--repo', '.', '--manifest', 'selected.json')
    assert.equal(run.status, 0, run.stderr)
    fs.writeFileSync(file(name), run.stdout)
  }
  fs.writeFileSync(file('signup.spec.ts'), "test('password error', () => {})")
  snapshot('before.json')
  fs.unlinkSync(file('signup.spec.ts'))
  fs.writeFileSync(file('field.test.tsx'), "it('password error', () => {})")
  snapshot('after.json')

  const report = cli(root, '--before', 'before.json', '--after', 'after.json')
  assert.equal(report.status, 0, report.stderr)
  assert.match(report.stdout, /^E2E\s+\|\s*1[ #]*\|\s*0\s*\|\s*-1$/m)
  assert.match(report.stdout, /^Component\s+\|\s*0\s*\|\s*1[ #]*\|\s*\+1$/m)
  assert.match(report.stdout, /^Total\s+\|\s*1\s*\|\s*1\s*\|\s*0$/m)
  assert.match(report.stdout, /Counted test declarations in 2 selected files\./)
})

test('the public CLI rejects incompatible scopes, layer assignments, and entirely absent files', t => {
  const root = fixture(t)
  const snapshot = {version: 1, scope: 'Signup', files: {'signup.spec.ts': 'e2e'},
    counts: {e2e: 0, integration: 0, component: 0, unit: 0}, missing: ['signup.spec.ts']}
  fs.writeFileSync(path.join(root, 'before.json'), JSON.stringify(snapshot))
  for (const [after, error] of [
    [{...snapshot, scope: 'Checkout'}, /same scope/],
    [{...snapshot, files: {'signup.spec.ts': 'unit'}}, /layer assignments/],
    [snapshot, /None of the selected test files existed/],
  ]) {
    fs.writeFileSync(path.join(root, 'after.json'), JSON.stringify(after))
    const result = cli(root, '--before', 'before.json', '--after', 'after.json')
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, error)
  }
})
