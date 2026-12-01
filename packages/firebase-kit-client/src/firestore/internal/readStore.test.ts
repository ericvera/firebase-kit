import type { GetSetDelStoreToken } from 'getsetdel'
import { createStore, GetSetDelResetError } from 'getsetdel'
import { beforeEach, expect, it, vi } from 'vitest'
import { readStore } from './readStore.js'

const createResetError = () => new GetSetDelResetError('store reset', 'entries')

let firstToken: GetSetDelStoreToken
let secondToken: GetSetDelStoreToken
let thirdToken: GetSetDelStoreToken

const openStore = vi.fn<() => Promise<GetSetDelStoreToken>>()
const read = vi.fn<(storeToken: GetSetDelStoreToken) => Promise<string>>()

beforeEach(async () => {
  firstToken = await createStore({ name: 'read-store-1' })
  secondToken = await createStore({ name: 'read-store-2' })
  thirdToken = await createStore({ name: 'read-store-3' })

  openStore
    .mockResolvedValueOnce(firstToken)
    .mockResolvedValueOnce(secondToken)
    .mockResolvedValueOnce(thirdToken)
  read.mockResolvedValue('cached')
})

it('reads through the first token when nothing resets', async () => {
  const result = await readStore(openStore, read)

  expect(result.storeToken).toBe(firstToken)
  expect(result.cached).toEqual('cached')
  expect(openStore).toHaveBeenCalledTimes(1)
  expect(read).toHaveBeenCalledTimes(1)
})

it('reads again through a second token after one read reset', async () => {
  read.mockRejectedValueOnce(createResetError())

  const result = await readStore(openStore, read)

  expect(result.storeToken).toBe(secondToken)
  expect(result.cached).toEqual('cached')
  expect(read).toHaveBeenCalledTimes(2)
  expect(read.mock.calls[0]?.[0]).toBe(firstToken)
  expect(read.mock.calls[1]?.[0]).toBe(secondToken)
})

it('reads again through a third token after two read resets', async () => {
  read
    .mockRejectedValueOnce(createResetError())
    .mockRejectedValueOnce(createResetError())

  const result = await readStore(openStore, read)

  expect(result.storeToken).toBe(thirdToken)
  expect(result.cached).toEqual('cached')
  expect(openStore).toHaveBeenCalledTimes(3)
})

it('counts a third read reset as a miss and keeps the third token', async () => {
  read.mockRejectedValue(createResetError())

  const result = await readStore(openStore, read)

  expect(result.storeToken).toBe(thirdToken)
  expect(result.cached).toBeUndefined()
  expect(openStore).toHaveBeenCalledTimes(3)
  expect(read).toHaveBeenCalledTimes(3)
})

it('returns no token after a single open that resets', async () => {
  openStore.mockReset().mockRejectedValue(createResetError())

  const result = await readStore(openStore, read)

  expect(result).toEqual({ storeToken: undefined, cached: undefined })
  expect(openStore).toHaveBeenCalledTimes(1)
  expect(read).not.toHaveBeenCalled()
})

it('does not keep the dead token when the reopen resets', async () => {
  openStore
    .mockReset()
    .mockResolvedValueOnce(firstToken)
    .mockRejectedValueOnce(createResetError())
  read.mockRejectedValue(createResetError())

  const result = await readStore(openStore, read)

  expect(result).toEqual({ storeToken: undefined, cached: undefined })
  expect(openStore).toHaveBeenCalledTimes(2)
  expect(read).toHaveBeenCalledTimes(1)
})

it.each([
  ['opening', openStore],
  ['reading', read],
])('propagates an error from %s that is not a reset', async (_, operation) => {
  const storeError = new Error('IndexedDB is unavailable')

  operation.mockReset().mockRejectedValue(storeError)

  await expect(readStore(openStore, read)).rejects.toBe(storeError)
  expect(openStore).toHaveBeenCalledTimes(1)
})
