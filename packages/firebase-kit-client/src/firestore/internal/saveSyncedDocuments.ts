import type { GetSetDelStoreToken } from 'getsetdel'
import { clear, GetSetDelResetError, keys, setMany, setMeta } from 'getsetdel'
import type { DocumentData } from 'firebase/firestore/lite'
import type { CachedDocument, ID } from '../types.js'
import { ignoreStoreReset } from './ignoreStoreReset.js'
import type { SyncMetadata } from './types.js'

interface SaveSyncedDocumentsOptions<DBT extends DocumentData> {
  storeToken: GetSetDelStoreToken
  /** The documents this sync fetched. */
  documents: [ID, CachedDocument<DBT>][]
  /** Ids of the documents the store already held and should still hold. */
  heldIds: ID[]
  /** When the sync completed (milliseconds since epoch). */
  syncedAt: number
}

/**
 * Saves the documents and the time of a successful sync. A store that resets
 * before the write is left alone.
 */
export const saveSyncedDocuments = async <DBT extends DocumentData>(
  options: SaveSyncedDocumentsOptions<DBT>,
): Promise<void> => {
  const { storeToken, documents, heldIds, syncedAt } = options

  // An empty cache is never fresh, so it has no sync time to record.
  if (documents.length === 0 && heldIds.length === 0) {
    return
  }

  if (documents.length > 0) {
    try {
      await setMany(storeToken, documents)
    } catch (error) {
      if (error instanceof GetSetDelResetError) {
        return
      }

      throw error
    }
  }

  await ignoreStoreReset(() => setMeta<SyncMetadata>(storeToken, { syncedAt }))

  const writtenIds = new Set(documents.map(([id]) => id))
  const unwrittenIds = heldIds.filter((id) => !writtenIds.has(id))

  if (writtenIds.size === 0 || unwrittenIds.length === 0) {
    return
  }

  // getsetdel checks the token and writes in separate transactions, so a wipe
  // can land in between and leave only the documents written here. Their
  // timestamps would hide the older ones from every later incremental query.
  let storedIds: Set<IDBValidKey> | undefined

  await ignoreStoreReset(async () => {
    storedIds = new Set(await keys(storeToken))
  })

  if (!unwrittenIds.some((id) => storedIds?.has(id))) {
    await clear(storeToken)
  }
}
