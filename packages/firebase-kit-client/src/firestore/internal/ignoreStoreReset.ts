import { GetSetDelResetError } from 'getsetdel'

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
