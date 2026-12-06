import { expect, test } from 'vitest'

function summary(text: string) {
  const title = text.trim()
  return { title, length: title.length }
}

test('displays the title', () => {
  const card = summary(' Paper ')
  expect(card.title).toBe('Paper')
})

test('displays the title and character count', () => {
  const card = summary(' Paper ')
  expect(card.title).toBe('Paper')
  expect(card.length).toBe(5)
})
