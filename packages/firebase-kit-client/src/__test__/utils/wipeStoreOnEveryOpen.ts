import { createStore } from 'getsetdel'
import { vi } from 'vitest'
import { simulateStoreReset } from '../../__mocks__/getsetdel/index.js'

/**
 * Makes every store open hand back a store another tab just wiped. The calling
 * test file must run `vi.mock('getsetdel')`.
 */
export const wipeStoreOnEveryOpen = () => {
  const openReal = vi.mocked(createStore).getMockImplementation()

  if (!openReal) {
    throw new Error('The getsetdel shim has no createStore implementation')
  }

  vi.mocked(createStore).mockImplementation(async (storeInfo) => {
    const storeToken = await openReal(storeInfo)

    await simulateStoreReset(storeToken)

    return storeToken
  })
}
