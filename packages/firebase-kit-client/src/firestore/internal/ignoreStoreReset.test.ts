import { GetSetDelResetError } from 'getsetdel'
import { expect, it, vi } from 'vitest'
import { ignoreStoreReset } from './ignoreStoreReset.js'

it('ignores a reset raised by the operation', async () => {
  const operation = vi.fn(() =>
    Promise.reject(new GetSetDelResetError('store reset', 'set')),
  )

  await expect(ignoreStoreReset(operation)).resolves.toBeUndefined()
  expect(operation).toHaveBeenCalledTimes(1)
})

it('propagates any other error raised by the operation', async () => {
  const storeError = new Error('IndexedDB is unavailable')

  await expect(ignoreStoreReset(() => Promise.reject(storeError))).rejects.toBe(
    storeError,
  )
})
