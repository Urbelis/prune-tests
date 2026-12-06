import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSourceIndex, queryIndex } from '../scripts/scan.mjs'

function scan(source) {
  const files = new Map([['jest.config.js', 'export default {}'], ['sample.test.ts', source]])
  return queryIndex(buildSourceIndex(files), { view: 'warnings' }).rows
}

test('flags a dropped Promise.all once and preserves consumed aggregates and unrelated methods', () => {
  const warnings = scan(`import { test, expect as verify } from '@jest/globals'
test('collects results', async () => {
  Promise.all([verify(first()).resolves.toBe(1), verify(second()).rejects.toThrow()])
  await Promise.all([verify(first()).resolves.toBe(1)])
  Promise.all([await verify(first()).resolves.toBe(1)])
  Promise.all([first(), second()])
  return Promise.all([verify(first()).resolves.toBe(1)])
})
test('returns the aggregate implicitly', () => Promise.all([verify(first()).resolves.toBe(1)]))
test('uses a custom aggregator', () => {
  const Promise = customAggregator
  Promise.all([verify(first()).resolves.toBe(1)])
})`)
  assert.deepEqual(warnings.map(({ kind, level, line, column }) => [kind, level, line, column]), [
    ['discarded-async-assertion', 'high', 3, 3],
  ])
  assert.match(warnings[0].message, /Await or return Promise\.all/)
})

test('finds matchers discarded by promise callbacks and preserves returned and awaited matchers', () => {
  const warnings = scan(`test('observes callbacks', async () => {
  const ready = Promise.resolve()
  await ready.then(() => { expect(load()).resolves.toBe(1) })
  await Promise.reject('failed').then(undefined, () => { expect(load()).rejects.toThrow() })
  await new Promise(resolve => resolve(1)).then(() => {}).then(() => { expect(load()).resolves.toBe(1) })
  await ready.then(() => expect(load()).resolves.toBe(1))
  await ready.then(async () => { await expect(load()).resolves.toBe(1) })
  await other.then(() => { expect(load()).resolves.toBe(1) })
  { const Promise = customScheduler; Promise.resolve().then(() => { expect(load()).resolves.toBe(1) }) }
})`)
  assert.deepEqual(warnings.map(({ kind, level, line }) => [kind, level, line]), [
    ['discarded-async-assertion', 'high', 3],
    ['discarded-async-assertion', 'high', 4],
    ['discarded-async-assertion', 'high', 5],
  ])
})

test('checks the callback that Testing Library waitFor executes and ignores helpers with the same name', () => {
  for (const [imports, call] of [
    ["import { waitFor as poll } from '@testing-library/react'", 'poll'],
    ["import * as dom from '@testing-library/dom'", 'dom.waitFor'],
  ]) {
    const source = `${imports}
test('waits for the count', async () => {
  await ${call}(() => { expect(load()).resolves.toBe(1) }, { timeout: 500 })
  await ${call}(() => expect(load()).resolves.toBe(1))
  await ${call}(async () => { await expect(load()).resolves.toBe(1) })
})`
    assert.deepEqual(scan(source).map(({ kind, level, line }) => [kind, level, line]), [
      ['discarded-async-assertion', 'high', 3],
    ])
    assert.deepEqual(scan(source.replace(/@testing-library\/(?:react|dom)/, './other')), [])
  }
  assert.deepEqual(scan(`import {waitFor} from '@testing-library/react'
test('delegates', () => { const waitFor = custom; waitFor(() => { expect(load()).resolves.toBe(1) }) })`), [])
})
