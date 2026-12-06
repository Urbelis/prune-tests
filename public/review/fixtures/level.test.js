const { clampLevel } = require('./level')

test('keeps a level inside the range', () => {
  const result = clampLevel(2)
  expect(result).toBe(2)
})

test('returns an unchanged level', () => {
  const result = clampLevel(2)
  expect(result).toBe(2)
})

test('stops at the upper limit', () => {
  const result = clampLevel(7)
  expect(result).toBe(5)
})

test('stops at zero', () => {
  const result = clampLevel(-2)
  expect(result).toBe(0)
})
