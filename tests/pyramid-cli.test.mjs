import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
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
