import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { buildIndex, buildSourceIndex, queryIndex } from '../scripts/scan.mjs'

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'test-scan-rspec-'))
const repo = path.join(workspace, 'repo')
let index
const sources = {
  'spec/meter_spec.rb': `
RSpec.describe Meter do
  describe '#read' do
    it 'reads blue' do
      align
      expect(sensor).to eq('blue')
    end
    it('reads again') { align; expect(sensor).to eq "blue" } # same input
    it 'reads twice' do
      align
      expect(sensor).to eq('blue')
      expect(count).to eq(2)
    end
    it('reads red') { align; expect(sensor).to eq('red') }
    it('another order') { expect(sensor).to eq('blue'); align }
    xit('disabled') { align; expect(sensor).to eq('blue') }
    it('skipped', skip: 'later') { align; expect(sensor).to eq('blue') }
    it('tagged', :slow) { align; expect(sensor).to eq('blue') }
    it('safe') { expect(sensor&.unit).to eq(1..2) }
    it('unsafe') { expect(sensor.unit).to eq(1...2) }
    it_behaves_like 'a meter', :blue
    it_behaves_like 'a meter', :blue
    it_should_behave_like 'a meter', :green
    it_behaves_like 'a meter', :green
    it_behaves_like 'a meter', :red do
      it('inside the block') { align; expect(sensor).to eq('blue') }
    end
  end
  context 'spare' do
    it('spare') { align; expect(sensor).to eq('blue') }
    it('spare with parentheses') { align(); expect(sensor).to eq('blue') }
  end
  context 'aliases' do
    it('named') { expect(sensor.unit).to eq(1) }
    specify('specified') { expect(sensor.unit).to eq(1) }
    its(:unit) { is_expected.to eq(1) }
    its(:size) { is_expected.to eq(1) }
  end
  %w[a b].each do |unit|
    it("converts #{unit}") { expect(convert(unit)).to eq(1) }
  end
  it('presses') { press('A'); press('B'); press('B') }
  it 'pending'
  def self.later = it('late') { expect(1).to eq(1) }
end
`,
  'spec/support/shared.rb': "RSpec.shared_examples 'a meter' do |color|\n  it { is_expected.to be_a(Meter) }\nend\n",
  'spec/bytes_spec.rb': `
RSpec.describe Meter do
  it("caf\\xE9") { expect(sensor).to eq('blue') }
  it('plain') { expect(sensor).to eq('blue') }
end
`,
  'spec/pricing_spec.rb': `
RSpec.describe Pricing do
  it_behaves_like 'pricing' do
    let(:currency) { 'USD' }
  end
  it_behaves_like 'pricing' do
    let(:currency) { 'EUR' }
  end
  it_should_behave_like 'pricing' do
    let(:currency) { 'EUR' }
  end
  include_examples 'rounding', 2
  it_behaves_like 'rounding', 2
  it_should_behave_like 'rounding', 2
end
`,
  'spec/forwarded_spec.rb': `
RSpec.describe Meter do
  handler = proc { expect(sensor).to eq('blue') }
  it('uses a proc', &handler)
  it('reads') { expect(sensor).to eq('blue') }
  it('reads again') { expect(sensor).to eq('blue') }
end
`,
  'spec/unfinished_spec.rb': "RSpec.describe Meter do\n  it 'unfinished' do\n",
  'lib/meter.rb': "it('not a spec') { expect(1).to eq(1) }\n",
}

function write(directory, files) {
  for (const [file, text] of Object.entries(files)) {
    const target = path.join(directory, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, text)
  }
}

function commit(directory, files) {
  write(directory, files)
  const git = (...args) => execFileSync('git', ['-C', directory, ...args], { stdio: 'pipe' })
  git('init', '-q')
  git('add', '.')
  git('-c', 'user.name=Tester', '-c', 'user.email=tester@example.invalid', '-c', 'commit.gpgSign=false',
    'commit', '-qm', 'Initial fixture')
}

const pairs = (file, kind) =>
  queryIndex(index, { paths: [file], kind, limit: 100 }).rows.map((row) => row.cases.map((c) => c.title))

before(() => {
  commit(repo, sources)
  index = buildIndex(repo)
})
after(() => fs.rmSync(workspace, { recursive: true, force: true }))

test('RSpec examples match on syntax within one group and one registration', () => {
  assert.deepEqual(pairs('spec/meter_spec.rb', 'identical-body'), [
    ['reads blue', 'reads again'],
    ['spare', 'spare with parentheses'],
    ['named', 'specified'],
    ["it_behaves_like 'a meter', :blue", "it_behaves_like 'a meter', :blue"],
    ["it_should_behave_like 'a meter', :green", "it_behaves_like 'a meter', :green"],
  ])
  assert.deepEqual(pairs('spec/meter_spec.rb', 'body-prefix'), [
    ['reads blue', 'reads twice'],
    ['reads again', 'reads twice'],
  ])
  assert.deepEqual(pairs('spec/meter_spec.rb', 'identical-assertions'), [])
  assert.deepEqual(pairs('spec/meter_spec.rb', 'assertion-prefix'), [])
  const exact = queryIndex(index, { paths: ['spec/meter_spec.rb'], kind: 'identical-body' }).rows[0]
  assert.equal(exact.runner, 'rspec')
  assert.deepEqual(exact.cases[0].suite, ['Meter', '#read'])
  assert.deepEqual([exact.cases[0].line, exact.cases[0].end, exact.cases[1].line], [4, 7, 8])
  assert.deepEqual([exact.matchedStatements, exact.matchedAssertions], [2, 1])
})

test('inclusions pair only with the same arguments, block, and scope', () => {
  const lines = queryIndex(index, { paths: ['spec/pricing_spec.rb'], limit: 100 }).rows
    .map((row) => [row.kind, ...row.cases.map((c) => c.line)])
  assert.deepEqual(lines, [['identical-body', 6, 9], ['identical-body', 13, 14]])
})

test('an example given a forwarded block stays in inventory and keeps its file readable', () => {
  const file = 'spec/forwarded_spec.rb'
  assert.deepEqual(pairs(file, 'identical-body'), [['reads', 'reads again']])
  const [row] = queryIndex(index, { view: 'inventory', paths: [file], details: true }).rows
  assert.equal(row.declarations.find((c) => c.title === 'uses a proc').resolved, false)
})

test('RSpec inventory records skipped, pending, looped, and lazily registered examples', () => {
  const [file] = queryIndex(index, { view: 'inventory', paths: ['spec/meter_spec.rb'], details: true }).rows
  const titled = Object.fromEntries(file.declarations.map((c) => [c.title, c]))
  assert.equal(file.runner, 'rspec')
  assert.equal(file.tableCases, 1)
  assert.ok(titled['inside the block'], 'examples in an inclusion block are inventoried')
  assert.ok(titled.disabled.inactive && titled.skipped.inactive && !titled.tagged.inactive)
  assert.equal(titled['"converts #{unit}"'].parameterized, true)
  assert.equal(titled.pending.resolved, false)
  assert.equal(titled.late.eager, false)
  assert.deepEqual(titled.presses.variedCalls, [{ call: 'press', variants: 2 }])
  const shared = queryIndex(index, { view: 'inventory', paths: ['spec/support/shared.rb'], details: true }).rows[0]
  assert.equal(shared.named, false)
  assert.equal(shared.declarations[0].title, 'is_expected.to be_a(Meter)')
  assert.deepEqual(shared.declarations[0].suite, ['a meter'])
})

test('only test files are read, and a file that fails to parse stays in inventory', () => {
  const inventory = queryIndex(index, { view: 'inventory', limit: 100 })
  assert.deepEqual(inventory.counts, { rspec: 6 })
  const file = 'spec/unfinished_spec.rb'
  const row = inventory.rows.find((item) => item.path === file)
  assert.deepEqual([row.diagnostic, row.caseCount], ['Parse error', 0])
  assert.ok(index.diagnostics.find((item) => item.path === file).errors[0].line > 0)
})

test('a title with bytes that are not valid text keeps its file and the others readable', () => {
  assert.deepEqual(pairs('spec/bytes_spec.rb', 'identical-body'), [['caf\uFFFD', 'plain']])
})

test('a tracked path that leaves the checkout is reported and never read', () => {
  const checkout = path.join(workspace, 'linked')
  const outside = path.join(workspace, 'outside')
  const example = (title) => `RSpec.describe Meter do\n  it('${title}') { expect(1).to eq(1) }\nend\n`
  commit(checkout, {
    'file_spec.rb': example('tracked file'),
    'folder/inner_spec.rb': example('tracked folder'),
    'kept_spec.rb': example('kept'),
  })
  write(outside, { 'secret.rb': example('outside file'), 'folder/inner_spec.rb': example('outside folder') })
  fs.rmSync(path.join(checkout, 'file_spec.rb'))
  fs.symlinkSync(path.join(outside, 'secret.rb'), path.join(checkout, 'file_spec.rb'))
  fs.rmSync(path.join(checkout, 'folder'), { recursive: true })
  fs.symlinkSync(path.join(outside, 'folder'), path.join(checkout, 'folder'))
  const files = Object.fromEntries(buildIndex(checkout).files.map((file) => [file.path, file]))
  for (const name of ['file_spec.rb', 'folder/inner_spec.rb']) {
    assert.equal(files[name].diagnostic, 'Missing or non-regular tracked source')
    assert.deepEqual(files[name].declarations, [])
  }
  assert.deepEqual(files['kept_spec.rb'].declarations.map((c) => c.title), ['kept'])
})

// Builds the index with only Git and the given ruby, if any, on PATH.
function indexWith(name, ruby) {
  const bin = path.join(workspace, name)
  fs.mkdirSync(bin)
  const git = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim()
  fs.symlinkSync(path.join(git, 'git'), path.join(bin, 'git'))
  if (ruby) fs.writeFileSync(path.join(bin, 'ruby'), ruby, { mode: 0o755 })
  const original = process.env.PATH
  process.env.PATH = bin
  try {
    const bare = buildIndex(repo)
    assert.deepEqual(bare.candidates, [])
    return Object.fromEntries(bare.files.map((file) => [file.path, file.diagnostic]))
  } finally {
    process.env.PATH = original
  }
}

test('a missing Ruby is reported per file', () => {
  assert.match(indexWith('no-ruby')['spec/meter_spec.rb'], /^Install Ruby/)
})

test('a Ruby that fails reports its own error', () => {
  const reason = indexWith('failing-ruby', '#!/bin/sh\necho "prism is unavailable" >&2\nexit 1\n')['spec/meter_spec.rb']
  assert.match(reason, /^Ruby could not read the RSpec files\. .* prism is unavailable$/)
})

test('a source snapshot never starts Ruby', () => {
  const snapshot = buildSourceIndex(new Map(Object.entries(sources)))
  assert.deepEqual(snapshot.files, [])
})
