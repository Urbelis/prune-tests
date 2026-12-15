import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import handleMcp from '../api/mcp.js'
import { removed, strykerJson, survivor } from './fixtures/stryker.mjs'

const project = fileURLToPath(new URL('../', import.meta.url))

async function checkStryker(client, localDirectory) {
  const call = (args) => client.callTool({ name: 'review_stryker', arguments: args })
  const beforeJson = strykerJson([removed, survivor]), afterJson = strykerJson([survivor])
  const candidates = { mode: 'candidates', beforeJson, offset: 1, limit: 1 }
  const verify = { mode: 'verify', beforeJson, afterJson, removed, survivor }
  const found = await call(candidates)
  assert.ok(!found.isError, JSON.stringify(found.content))
  assert.equal(found.structuredContent.pairCount, 1)
  assert.deepEqual(found.structuredContent.groups[0].tests, [survivor])
  const verified = await call(verify)
  assert.ok(!verified.isError, JSON.stringify(verified.content))
  assert.equal(verified.structuredContent.verified, true)
  assert.equal((await call({ ...verify, afterJson: beforeJson })).structuredContent.verified, false)
  assert.equal((await call({ ...candidates, beforeJson: '{' })).isError, true)
  assert.equal((await call({ ...candidates, beforeJson: '{}' })).isError, true)
  if (localDirectory) {
    const beforePath = path.join(localDirectory, 'before.json'), afterPath = path.join(localDirectory, 'after.json')
    await Promise.all([writeFile(beforePath, beforeJson), writeFile(afterPath, afterJson)])
    const paths = await call({ mode: 'verify', beforePath, afterPath, removed, survivor })
    assert.deepEqual(paths.structuredContent, verified.structuredContent)
  } else {
    const denied = await call({ mode: 'candidates', beforePath: '/private/report.json' })
    assert.equal(denied.isError, true)
    assert.match(denied.content[0].text, /Local paths/)
    const { tools } = await client.listTools()
    const spec = tools.find(tool => tool.name === 'review_stryker')
    assert.equal(spec.annotations.readOnlyHint, true)
    assert.doesNotMatch(JSON.stringify(spec.inputSchema), /beforePath|afterPath/)
  }
}

test('a fresh stdio client lists the installed tools and verifies positive and negative controls', async t => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'prune tests MCP '))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const archive = path.join(temp, 'plugin.zip')
  const extracted = path.join(temp, 'installed plugin')
  execFileSync('python3', [path.join(project, 'tools/package_plugin.py'), archive])
  execFileSync('python3', ['-m', 'zipfile', '-e', archive, extracted])
  const server = path.join(extracted, 'server/index.cjs')
  const client = new Client({ name: 'integration-test', version: '1' })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], cwd: temp }))
  t.after(() => client.close())

  const { tools } = await client.listTools()
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['render_pyramid', 'review_stryker', 'scan_tests', 'verify_fault'])
  for (const tool of tools) assert.equal(tool.annotations.readOnlyHint, true)

  const measured = { scope: 'Repository tests (declarations)',
    before: { e2e: 7, unclassified: 2 }, after: { e2e: 6, unclassified: 2 } }
  const pyramid = await client.callTool({ name: 'render_pyramid', arguments: measured })
  assert.ok(!pyramid.isError)
  assert.equal(pyramid.content[0].text, pyramid.structuredContent.pyramid)
  assert.match(pyramid.content[0].text, /^\s*Before\s+After$/m)
  assert.match(pyramid.content[0].text, /E2E[^\n]*-1/)
  assert.match(pyramid.content[0].text, /^Unclassified\s*\|\s*2\s*\|\s*2\s*\|\s*0$/m)
  assert.match(pyramid.content[0].text, /\? = unknown/)
  const invalid = await client.callTool({ name: 'render_pyramid', arguments: { ...measured, before: { e2e: -1 } } })
  assert.equal(invalid.isError, true)

  async function call(name, args) {
    const reply = await client.callTool({ name, arguments: args })
    assert.ok(!reply.isError, JSON.stringify(reply.content))
    assert.deepEqual(reply.structuredContent, JSON.parse(reply.content[0].text))
    return reply.structuredContent
  }

  const file = {
    path: 'menu.test.ts',
    content: [
      "import { test, expect } from '@jest/globals'",
      "test('counts choices', () => { expect(menu.count()).toBe(3) })",
      "test('counts choices again', () => { expect(menu.count()).toBe(3) })",
      "test.only('rejects a missing choice', () => { expect(menu.missing()).toBe(false) })",
    ].join('\n'),
  }
  await writeFile(path.join(temp, file.path), file.content)
  execFileSync('git', ['init', '-q'], { cwd: temp })
  execFileSync('git', ['add', file.path], { cwd: temp })
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Fixture'], { cwd: temp })
  for (const input of [{ files: [file] }, { repo: temp }]) {
    const result = await call('scan_tests', { ...input, kind: 'identical-body' })
    assert.equal(result.total, 1)
    assert.equal(result.rows[0].kind, 'identical-body')
    assert.deepEqual(result.rows[0].cases.map(c => c.line), [2, 3])
    assert.deepEqual(result.warningCounts, { high: 1 })
    const warnings = await call('scan_tests', { ...input, view: 'warnings' })
    assert.deepEqual(warnings.rows.map(row => [row.kind, row.line]), [['focused-test', 4]])
  }
  const index = path.join(temp, 'inventory.json')
  const cli = (...args) => JSON.parse(execFileSync(process.execPath, [server, 'scan', ...args], { encoding: 'utf8' }))
  assert.equal(cli('index', '--repo', temp, '--out', index).parsedSources, 1)
  assert.equal(cli('query', '--index', index, '--kind', 'layer-overlap').total, 0)
  assert.equal(cli('query', '--index', index, '--kind', 'identical-body').total, 1)
  assert.equal(cli('query', '--index', index, '--view', 'warnings', '--level', 'high').total, 1)
  await writeFile(path.join(temp, 'menu_spec.rb'), [
    'RSpec.describe Menu do',
    "  it('counts choices') { expect(menu.count).to eq(3) }",
    "  it('counts choices again') { expect(menu.count).to eq(3) }",
    'end',
  ].join('\n'))
  execFileSync('git', ['add', 'menu_spec.rb'], { cwd: temp })
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'RSpec'], { cwd: temp })
  const rspecIndex = path.join(temp, 'rspec.json')
  cli('index', '--repo', temp, '--out', rspecIndex)
  assert.equal(cli('query', '--index', rspecIndex, '--runner', 'rspec', '--kind', 'identical-body').total, 1)
  const rejected = await client.callTool({ name: 'scan_tests', arguments: { files: [file], repo: temp } })
  assert.equal(rejected.isError, true)

  const [restoredJson, faultJson] = JSON.parse(execFileSync('python3', ['-c', [
    "import json, runpy",
    "fixture = runpy.run_path('tests/test_check_fault.py')['jest_report']",
    "print(json.dumps([json.dumps(fixture()), json.dumps(fixture(True))]))",
  ].join('\n')], { cwd: project, encoding: 'utf8' }))
  const identity = {
    suite: 'tests/menu.test.js', name: 'menu counts visible choices', line: 8,
    matcher: 'toBe', message: 'Expected: 3', restoredRoot: '/restored', faultRoot: '/fault',
  }
  const restoredPath = path.join(temp, 'restored.json')
  const faultPath = path.join(temp, 'fault.json')
  await Promise.all([writeFile(restoredPath, restoredJson), writeFile(faultPath, faultJson)])
  for (const pair of [{ restoredJson, faultJson }, { restoredPath, faultPath }]) {
    assert.equal((await call('verify_fault', { ...identity, ...pair })).verified, true)
    assert.equal((await call('verify_fault', { ...identity, ...pair, line: 9 })).verified, false)
  }
  await checkStryker(client, temp)
})

test('the hosted HTTP endpoint reviews inline Stryker reports and rejects local paths', async t => {
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    req.body = Buffer.concat(chunks).toString('utf8')
    await handleMcp(req, res)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const client = new Client({ name: 'hosted-test', version: '1' })
  t.after(async () => {
    await client.close()
    await new Promise(resolve => server.close(resolve))
  })
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.address().port}/mcp`)))
  await checkStryker(client)
})
