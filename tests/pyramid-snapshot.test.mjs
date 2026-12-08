import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { capturePyramidSnapshot, normalizePyramidManifest } from '../scripts/pyramid-snapshot.mjs'

function checkout(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pyramid-snapshot-'))
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  return root
}

test('collects declarations from the same selected paths across a deletion and an untracked addition', t => {
  const root = checkout(t)
  const manifest = {scope: ' Registration ', files: {
    'new/form.test.tsx': 'component', 'browser.spec.ts': 'e2e', 'existing.test.ts': 'unit',
  }}
  fs.writeFileSync(path.join(root, 'browser.spec.ts'), "test('error', () => {})")
  fs.writeFileSync(path.join(root, 'existing.test.ts'), [
    "test.each(['a','b','c'])('valid %s', value => {})",
    "test.skip('legacy', () => {})",
  ].join('\n'))
  fs.writeFileSync(path.join(root, 'outside.test.ts'), "test('ignore', () => {})")
  const git = (...args) => execFileSync('git', ['-c', 'core.fsmonitor=false', '-C', root, ...args], {encoding: 'utf8'})
  git('init', '-q')
  git('add', 'browser.spec.ts', 'existing.test.ts')
  const baselineIndex = git('ls-files', '--stage')
  const before = capturePyramidSnapshot(root, manifest)
  assert.deepEqual(before, {
    version: 1, scope: 'Registration', files: {
      'browser.spec.ts': 'e2e', 'existing.test.ts': 'unit', 'new/form.test.tsx': 'component',
    },
    counts: {e2e: 1, integration: 0, component: 0, unit: 2},
    missing: ['new/form.test.tsx'],
  })
  fs.unlinkSync(path.join(root, 'browser.spec.ts'))
  fs.mkdirSync(path.join(root, 'new'))
  fs.writeFileSync(path.join(root, 'new/form.test.tsx'), "it('shows the error', () => {})")
  assert.deepEqual(capturePyramidSnapshot(root, manifest), {
    ...before, counts: {e2e: 0, integration: 0, component: 1, unit: 2}, missing: ['browser.spec.ts'],
  })
  assert.equal(git('ls-files', '--stage'), baselineIndex)
  assert.deepEqual(Object.keys(before.files), Object.keys(before.files).sort())
})

test('rejects two selected paths for the same physical file and names both paths', t => {
  const root = checkout(t)
  const name = 'form.test.ts'
  fs.writeFileSync(path.join(root, name), "it('shows the error', () => {})")
  fs.linkSync(path.join(root, name), path.join(root, 'copy.test.ts'))
  const checkAlias = alias => {
    const manifest = {scope: 'Signup', files: {[alias]: 'e2e', [name]: 'component'}}
    assert.throws(() => capturePyramidSnapshot(root, manifest), error =>
      error.message.includes('same file') && error.message.includes(alias) && error.message.includes(name))
  }
  checkAlias('copy.test.ts')
  if (fs.existsSync(path.join(root, 'FORM.test.ts'))) checkAlias('FORM.test.ts')
})

test('rejects invalid manifests, names, and layers before opening any selected file', () => {
  for (const manifest of [null, [], {scope: 'x', files: {}}, {scope: '\n', files: {'x.ts': 'unit'}},
    {scope: 'x', files: ['x.ts']}, {scope: 'x', files: {'x.ts': 'jest'}}])
    assert.throws(() => normalizePyramidManifest(manifest))
  for (const file of ['../test.js', 'test/../x.js', './test.js', 'e2e//x.ts', '/tmp/test.js',
    'C:/tests/x.js', 'C:x.ts', 'x\\y.ts', '.git/x.js', '.GiT/x.ts', 'x\nrow.ts', 'x\u001b[0m.ts',
    'x\u2028break.ts', 'x\u202eabc.ts', 'x\u2066abc.ts', 'cases.py'])
    assert.throws(() => normalizePyramidManifest({scope: 'x', files: {[file]: 'unit'}}), /repository-relative/)
})

test('rejects invalid source and non-regular paths, including missing children behind a symlink', t => {
  const root = checkout(t), external = checkout(t)
  const capture = name => capturePyramidSnapshot(root, {scope: 'x', files: {[name]: 'unit'}})
  fs.writeFileSync(path.join(root, 'broken.ts'), 'const =')
  assert.throws(() => capture('broken.ts'), /Could not parse broken\.ts:1 \(TS\d+\)/)
  fs.writeFileSync(path.join(root, 'invalid.ts'), Buffer.from([0xff]))
  assert.throws(() => capture('invalid.ts'), /UTF-8/)
  fs.mkdirSync(path.join(root, 'dir.ts'))
  assert.throws(() => capture('dir.ts'), /regular source file/)
  assert.throws(() => capture('broken.ts/child.ts'), /Expected a directory/)
  fs.writeFileSync(path.join(external, 'outside.ts'), "it('external', () => {})")
  fs.symlinkSync(external, path.join(root, 'link'))
  fs.symlinkSync(path.join(external, 'outside.ts'), path.join(root, 'link.ts'))
  for (const name of ['link.ts', 'link/outside.ts', 'link/missing.ts'])
    assert.throws(() => capture(name), /symbolic link/)
})
