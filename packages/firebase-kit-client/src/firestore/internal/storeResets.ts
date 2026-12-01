import type { GetSetDelStoreToken } from 'getsetdel'
import { GetSetDelResetError } from 'getsetdel'

interface StoreRead<T> {
  /** Undefined when opening the store reset, so nothing can be written. */
  storeToken: GetSetDelStoreToken | undefined
  cached: T | undefined
}

/**
 * Opens a store and reads from it, reopening it once when the read hits a
 * reset. A reset token stays dead, so only a new open can read again. Any
 * further reset counts as a miss.
 */
export const readStore = async <T>(
  openStore: () => Promise<GetSetDelStoreToken>,
  read: (storeToken: GetSetDelStoreToken) => Promise<T>,
): Promise<StoreRead<T>> => {
  let storeToken: GetSetDelStoreToken | undefined

  for (let opens = 0; opens < 2; opens++) {
    // A failed reopen must not leave the dead token from the first open.
    storeToken = undefined

    try {
      storeToken = await openStore()

      return { storeToken, cached: await read(storeToken) }
    } catch (error) {
      if (!(error instanceof GetSetDelResetError)) {
        throw error
      }

      if (storeToken === undefined) {
        break
      }
    }
  }

  return { storeToken, cached: undefined }
}

/** Runs a cache write or drop, ignoring a store reset it hits. */
export const ignoreStoreReset = async (
  operation: () => Promise<void>,
): Promise<void> => {
  try {
    await operation()
  } catch (error) {
    if (!(error instanceof GetSetDelResetError)) {
      throw error
    }
  }
}
