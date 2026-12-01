import { Buffer } from 'node:buffer'
import { Timestamp } from 'firebase-admin/firestore'
import { expect, it } from 'vitest'
import { getTypeToken } from './getTypeToken.js'

it('builds a plain type token without a label', () => {
  expect(getTypeToken('value')).toBe('/String/')
  expect(getTypeToken({ nested: true })).toBe('/Map/')
})

it('adds the label inside the type token', () => {
  expect(getTypeToken('value', 'before')).toBe('/String (before)/')
  expect(getTypeToken(null, 'after')).toBe('/Null (after)/')
  expect(getTypeToken([1], 'before')).toBe('/Array (before)/')
  expect(getTypeToken(7, 'after')).toBe('/Number (after)/')
  expect(getTypeToken(true, 'before')).toBe('/Boolean (before)/')
  expect(getTypeToken({ nested: true }, 'after')).toBe('/Map (after)/')
})

it('names a raw Timestamp by its class', () => {
  expect(getTypeToken(Timestamp.fromMillis(0))).toBe('/Timestamp/')
  expect(getTypeToken(Timestamp.fromMillis(0), 'after')).toBe(
    '/Timestamp (after)/',
  )
})

it('renders a raw Buffer as the string token', () => {
  expect(getTypeToken(Buffer.from('x'))).toBe('/String/')
})
