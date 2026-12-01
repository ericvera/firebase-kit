import { createGetSetDelMock } from 'getsetdel/testing'
import { vi } from 'vitest'

// NOTE: Called once at module scope so every importer shares one fault switch.
const mock = createGetSetDelMock(
  await vi.importActual<typeof import('getsetdel')>('getsetdel'),
)

export const {
  clear,
  clearEntriesFault,
  del,
  failEntriesWith,
  get,
  getMany,
  getMeta,
  GetSetDelResetError,
  handleResetError,
  keys,
  queryInventory,
  resetGetSetDelMock,
  set,
  setMeta,
  simulateStoreReset,
  stubStore,
} = mock

// Spies rather than plain re-exports, so a test can wrap a single call, for
// instance to wipe the store the moment it is opened. `mockReset` restores
// these implementations after each case.
export const createStore = vi.fn(mock.createStore)
export const delMany = vi.fn(mock.delMany)
export const entries = vi.fn(mock.entries)
export const setMany = vi.fn(mock.setMany)
