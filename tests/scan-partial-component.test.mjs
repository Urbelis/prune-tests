import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildIndex, queryIndex } from '../scripts/scan.mjs'

const archive = fileURLToPath(new URL('../benchmarks/pruning/layer/inputs.zip', import.meta.url))
const spec = 'tests/account-access.spec.ts'
const app = 'webapp/channels'
const src = app + '/src'
const input = src + '/components/widgets/inputs/input/input.tsx'
const recovery = src + '/components/password_reset_send_link/password_reset_send_link.tsx'
const login = src + '/components/login/login.tsx'
const formatter = src + '/utils/i18n.tsx'
let snapshot

before(() => {
  snapshot = fs.mkdtempSync(path.join(os.tmpdir(), 'original-layer-inputs-'))
  execFileSync('python3', ['-m', 'zipfile', '-e', archive, snapshot])
})
after(() => fs.rmSync(snapshot, {recursive: true, force: true}))

// Use the original checkout for every case. Only the supplied source changes differ.
function traces(t, changes = {}) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-partial-'))
  // Removal can meet a directory that the system is still writing to while other test files run.
  t.after(() => fs.rmSync(repo, {recursive: true, force: true, maxRetries: 5}))
  fs.cpSync(path.join(snapshot, 'mattermost'), repo, {recursive: true})
  for (const [file, change] of Object.entries(changes)) {
    const target = path.join(repo, file)
    if (change === null) {
      fs.unlinkSync(target)
    } else {
      const contents = typeof change === 'function' ? change(fs.readFileSync(target, 'utf8')) : change
      fs.mkdirSync(path.dirname(target), {recursive: true})
      fs.writeFileSync(target, contents)
    }
  }
  execFileSync('git', ['init', '-q', repo])
  execFileSync('git', ['add', '-f', '.'], {cwd: repo})
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'core.hooksPath=/dev/null', 'commit', '--no-gpg-sign', '-qm', 'inputs'], {cwd: repo})
  const index = buildIndex(repo)
  assert.deepEqual(index.diagnostics, [])
  const {rows, more} = queryIndex(index, {runner: 'e2e', kind: 'layer-review', paths: [spec], limit: 100})
  assert.equal(more, false)
  const byLine = new Map(rows.map(row => [row.evidence.assertionLine, row.evidence.trace]))
  assert.equal(byLine.size, rows.length, 'only one component trace per assertion')
  return byLine
}

function replace(before, after) {
  return source => {
    assert.ok(source.includes(before), 'counterexample must change the pinned source')
    return source.replaceAll(before, after)
  }
}

test('the original source separates conditional component checks from browser journeys', t => {
  const byLine = traces(t)
  assert.deepEqual([...byLine.keys()].sort((a, b) => a - b), [21, 28, 34, 35, 45, 51])
  const missing = new Map([
    [21, ['components/save_button', 'components/alert_banner', 'i18n/en.json']],
    [28, ['components/save_button', 'components/alert_banner']],
    [34, ['utils/i18n']], [45, ['utils/i18n', 'components/widgets/inputs/input/input']],
    [51, ['components/widgets/inputs/input/input']],
  ])
  for (const [line, dependencies] of missing) {
    const {requirements} = byLine.get(line)
    assert.ok(Array.isArray(requirements) && requirements.every(item => typeof item === 'string' && item.trim()))
    for (const name of dependencies)
      assert.ok(requirements.some(item => item.includes(name)), `line ${line} omits ${name}`)
  }
  for (const line of [21, 28]) assert.equal(byLine.get(line).nativeControl, undefined)
  assert.deepEqual(byLine.get(35).requirements ?? [], [], 'the local button label has a complete trace')
})

test('an absent producer or a known button or banner contradiction suppresses both login warnings', t => {
  for (const changed of [
    {[login]: null},
    {[src + '/components/save_button.tsx']: 'export default function Control({defaultMessage}) { return <button type="button" onClick={other}>{defaultMessage}</button> }'},
    {[src + '/components/alert_banner/index.tsx']: 'export default function Banner({title}) { return <div hidden>{title}</div> }'},
  ]) {
    const found = traces(t, changed)
    assert.equal(found.has(21), false, Object.keys(changed)[0])
    assert.equal(found.has(28), false, Object.keys(changed)[0])
    assert.equal(found.has(35), true)
  }
})

test('a known formatter or a disconnected label cannot support the observed field name', t => {
  const nativeName = 'const ariaLabel = formatAsString(formatMessage, label || placeholder)'
  for (const changed of [
    {[formatter]: "export function formatAsString() { return 'Another field' }"},
    {[input]: replace(nativeName, "const ariaLabel = formatAsString(formatMessage, 'Another field')")},
  ]) {
    const found = traces(t, changed)
    assert.equal(found.has(34), false)
    assert.equal(found.has(45), false)
    assert.equal(found.has(35), true)
  }
})

test('a configured or ambiguous import cannot establish the native recovery field', t => {
  const stem = src + '/components/widgets/inputs/input/input'
  for (const changed of [
    {[app + '/tsconfig.json']: '{"compilerOptions":{"baseUrl":"./other"}}'},
    {[app + '/tsconfig.json']: JSON.stringify({compilerOptions: {
      baseUrl: './src', paths: {'components/*': ['vendor/*']},
    }})},
    {[stem + '.ts']: 'export default function AnotherField() { return null }'},
    {[app + '/package.json']: '{"dependencies":{"components":"1.0.0"}}'},
  ]) {
    const found = traces(t, changed)
    assert.equal(found.has(45), false)
    assert.equal(found.has(51), false)
  }
})

test('an external result before validation keeps the request in its browser journey', t => {
  const guard = 'if (!email || !isEmail(email))'
  const found = traces(t, {[recovery]: replace(guard, 'await this.props.actions.sendPasswordResetEmail(email); ' + guard)})
  assert.equal(found.has(51), false)
  assert.equal(found.has(45), true, 'initial editability is independent of submission')
})

test('an ambiguous catalog cannot establish the dynamic validation message', t => {
  const sources = {[src + '/i18n/en.json']: source => JSON.stringify({
    ...JSON.parse(source), 'another.message': 'Please enter your email or username',
  })}
  const found = traces(t, sources)
  assert.equal(found.has(21), false)
  assert.equal(found.has(28), true, 'the password warning has its own literal default message')
})

test('supplying the source-root configuration clears the import guess and preserves the other checks', t => {
  const found = traces(t, {[app + '/tsconfig.json']: '{"compilerOptions":{"baseUrl":"./src"}}'})
  assert.deepEqual([...found.keys()].sort((a, b) => a - b), [21, 28, 34, 35, 45, 51])
  assert.deepEqual(found.get(51).requirements ?? [], [], 'the ref reaches a known native field')
  assert.deepEqual(found.get(35).requirements ?? [], [])
  for (const line of [21, 28, 34, 45]) {
    const conditions = found.get(line).requirements ?? []
    assert.ok(conditions.some(item => item.includes('utils/i18n')), 'the name formatter is still absent')
    assert.ok(conditions.every(item => !item.includes('components/widgets/inputs/')), 'the field imports now resolve')
  }
})

test('resolved imports clear the field conditions while the button and banner are still absent', t => {
  const found = traces(t, {
    [app + '/tsconfig.json']: '{"compilerOptions":{"baseUrl":"./src"}}',
    [formatter]: 'export function formatAsString(formatMessage, value) { return value.id ? formatMessage(value) : value }',
  })
  for (const line of [34, 35, 45, 51]) {
    assert.ok(found.has(line), 'the supplied native field should explain line ' + line)
    assert.deepEqual(found.get(line).requirements ?? [], [], 'resolved field at line ' + line)
  }
})
