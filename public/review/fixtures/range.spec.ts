import { expect, test } from 'vitest'

function inRange(value: number) {
  return value >= 1 && value <= 5
}

test('includes the upper end', () => {
  expect(inRange(5)).toBe(true)
})

test('rejects a value past the upper end', () => {
  expect(inRange(6)).toBe(false)
})
