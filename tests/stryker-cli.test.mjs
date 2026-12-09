import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { removed, survivor, strykerJson } from './fixtures/stryker.mjs'

test('the CLI lists candidates and signals whether the named cut was verified', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'prune-stryker-cli-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const scanner = fileURLToPath(new URL('../scripts/scan.mjs', import.meta.url))
  const run = (...args) => spawnSync(process.execPath, [scanner, 'stryker', ...args], { cwd, encoding: 'utf8' })
  writeFileSync(join(cwd, 'before.json'), strykerJson([removed, survivor]))
  writeFileSync(join(cwd, 'after.json'), strykerJson([survivor]))
  const candidates = run('candidates', '--before', 'before.json', '--limit', '1')
  assert.equal(candidates.status, 0, candidates.stderr)
  assert.equal(JSON.parse(candidates.stdout).more, true)
  const verify = after => run('verify', '--before', 'before.json', '--after', after,
    '--remove-file', removed.path, '--remove-name', removed.name, '--keep-file', survivor.path, '--keep-name', survivor.name)
  const valid = verify('after.json')
  assert.equal(valid.status, 0, valid.stderr)
  assert.equal(JSON.parse(valid.stdout).witness.mutantId, '1')
  const unchanged = verify('before.json')
  assert.equal(unchanged.status, 1)
  assert.equal(JSON.parse(unchanged.stdout).verified, false)
  const badPage = run('candidates', '--before', 'before.json', '--offset', '-0.5')
  assert.equal(badPage.status, 1)
  assert.equal(badPage.stdout, '')
})
