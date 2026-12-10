import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { capturePyramidSnapshot, captureRepositoryPyramidSnapshot, normalizePyramidManifest } from '../scripts/pyramid-snapshot.mjs'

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

test('repository snapshots include untouched files, new suites, and real working-tree deletions', t => {
  const root = checkout(t)
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), {recursive: true})
    fs.writeFileSync(path.join(root, name), text)
  }
  const git = (...args) => execFileSync('git', ['-c', 'core.fsmonitor=false', '-C', root, ...args], {encoding: 'utf8'})
  git('init', '-q')
  const one = "it('observes the state', () => {})"
  write('.gitignore', '/ignored/\n')
  write('e2e/signup.spec.ts', one)
  write('unit/existing.test.ts', "test.each([1,2])('count %s', n => {})\nit.skip('todo', () => {})")
  write('api/cart.integration.test.ts', one)
  write('unit/legacy.integration.spec.ts', one)
  write('src/components/other.test.tsx', one)
  write('features/wallet.mts', "import { test as scenario } from 'node:test'; scenario('fee', () => {})")
  write('packages/build/tests/unit/resolve.test.mjs', one)
  write('packages/build/dist/copied.test.mjs', one)
  write('features/orders.js', "function apply(test) { test('local predicate', () => true) }\ntest('global runner suite', () => {})")
  write('src/discount.ts', "function test(amount, predicate) { return predicate(amount) }\ntest(amount, a => a < 100)")
  write('src/predicate.ts', "const test = (label, fn) => fn(label); test('discount', () => true)")
  write('features/big.unit.test.js', one + '/*' + 'x'.repeat(1024 * 1024) + '*/')
  write('jest.config.js', "throw Error('The scanner must not execute this file')")
  git('add', '.')
  write('ignored/extra.spec.ts', one)
  write('node_modules/examples/extra.test.tsx', one)
  write('dist/app.test.js', one)
  write('bundle/vendor.min.js', one)
  write('bundle/pack.js', one + '/*' + 'x'.repeat(1024 * 1024) + '*/')
  fs.symlinkSync(path.join(root, 'e2e/signup.spec.ts'), path.join(root, 'alias.spec.ts'))

  const baseline = captureRepositoryPyramidSnapshot(path.join(root, 'features'))
  assert.deepEqual(baseline, {
    version: 2, scope: 'Repository-wide recognized JS/TS test declarations',
    repository: fs.realpathSync(path.join(root, '.git')),
    counts: {e2e: 1, integration: 1, component: 0, unit: 4, unclassified: 4}, testFiles: 9,
  })
  fs.unlinkSync(path.join(root, 'e2e/signup.spec.ts'))
  write('tests/component/widget.tsx', one)
  const after = captureRepositoryPyramidSnapshot(root)
  assert.deepEqual(after, {...baseline, counts: {...baseline.counts, e2e: 0, component: 1}})
})

test('linked worktrees share the repository identity and count each checkout independently', t => {
  const root = checkout(t), sibling = path.join(checkout(t), 'tree')
  const git = (...args) => execFileSync('git', ['-c', 'core.fsmonitor=false', '-c', 'commit.gpgSign=false',
    '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-C', root, ...args], {encoding: 'utf8'})
  git('init', '-q')
  fs.writeFileSync(path.join(root, 'old.unit.test.js'), "it('before', () => {})")
  git('add', '.')
  git('commit', '-qm', 'Fixture')
  git('worktree', 'add', '-q', '--detach', sibling)
  fs.writeFileSync(path.join(sibling, 'new.component.test.js'), "it('after', () => {})")

  const before = captureRepositoryPyramidSnapshot(root), after = captureRepositoryPyramidSnapshot(sibling)
  assert.equal(after.repository, before.repository)
  assert.equal(after.scope, before.scope)
  assert.deepEqual(after.counts, {...before.counts, component: 1})
})

test('a malformed declared suite fails a repository snapshot', t => {
  const root = checkout(t)
  execFileSync('git', ['init', '-q', root])
  fs.writeFileSync(path.join(root, 'broken.spec.ts'), 'const =')
  assert.throws(() => captureRepositoryPyramidSnapshot(root), /Could not parse broken\.spec\.ts:1/)
})

test('refuses to report repository totals when eligible source is missing from a sparse checkout', t => {
  const root = checkout(t)
  const git = (...args) => execFileSync('git', ['-c', 'core.fsmonitor=false', '-C', root, ...args])
  git('init', '-q')
  const name = 'excluded.unit.test.ts'
  fs.writeFileSync(path.join(root, name), "it('outside sparse checkout', () => {})")
  git('add', name)
  git('update-index', '--skip-worktree', name)
  fs.unlinkSync(path.join(root, name))
  assert.throws(() => captureRepositoryPyramidSnapshot(root), /sparse checkout: excluded.unit.test.ts.*full checkout/)
  git('update-index', '--no-skip-worktree', name)
  assert.equal(captureRepositoryPyramidSnapshot(root).testFiles, 0)
})
