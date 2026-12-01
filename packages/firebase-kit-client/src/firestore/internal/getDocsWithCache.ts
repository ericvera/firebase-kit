import type { DocumentData } from 'firebase/firestore/lite'
import { createStore, delMany, entries, getMeta } from 'getsetdel'
import { ConnectivityError } from '../../connectivity/index.js'
import { FirestoreVariant } from '../constants.js'
import { reviveTimestamps } from '../reviveTimestamps.js'
import type {
  CachedDocument,
  FirestoreTimestamp,
  FirestoreUtilsDependencies,
  GetDocsWithCacheOptions,
  WithID,
} from '../types.js'
import { mergeDocumentsById } from './mergeDocumentsById.js'
import { ignoreStoreReset } from './ignoreStoreReset.js'
import { readStore } from './readStore.js'
import { saveSyncedDocuments } from './saveSyncedDocuments.js'
import { trackLatestDocumentTimestamp } from './trackLatestDocumentTimestamp.js'
import { trackOldestCacheTime } from './trackOldestCacheTime.js'
import type { SyncMetadata } from './types.js'

export const createGetDocsWithCache = (
  dependencies: FirestoreUtilsDependencies,
) => {
  /**
   * Fetches and caches a Firestore collection with incremental updates.
   *
   * Use this for collections that you query repeatedly and want to reduce
   * Firestore reads. Supports incremental updates using document timestamps
   * to only fetch new/changed documents.
   *
   * @template DBT - The Firestore document data type
   * @template T - The type of documents in the collection with id field
   * @param options - Configuration for fetching and caching the collection
   * @returns Array of documents from the collection
   */
  const getDocsWithCache = async <
    DBT extends DocumentData,
    T extends WithID<DBT> = WithID<DBT>,
  >(
    options: GetDocsWithCacheOptions<DBT, T>,
  ): Promise<T[]> => {
    const { name, version, tags, key } = options

    const { storeToken, cached } = await readStore(
      () =>
        createStore({
          name,
          version: (version ?? 0) + dependencies.cacheVersion,
          ...(tags === undefined ? {} : { tags }),
          ...(key === undefined ? {} : { key }),
        }),
      async (openedToken) => ({
        // Read first, so the sync time is never newer than the documents.
        metadata: await getMeta<SyncMetadata>(openedToken),
        entries: await entries<CachedDocument<DBT>>(openedToken),
      }),
    )
    const cachedEntries = cached?.entries ?? []
    const cachedDocuments: T[] = []
    const itemsToRemove: string[] = []

    let latestDocumentTimestamp: FirestoreTimestamp | undefined
    let oldestCachedAt: number | undefined

    for (const [docId, cachedDoc] of cachedEntries) {
      const revivedData = await reviveTimestamps(
        cachedDoc,
        FirestoreVariant.FirestoreLite,
      )

      const document = {
        ...revivedData.data,
        id: docId,
      } as T

      if (options.shouldRemove?.(document)) {
        itemsToRemove.push(docId)
      } else {
        cachedDocuments.push(document)

        latestDocumentTimestamp = trackLatestDocumentTimestamp(
          latestDocumentTimestamp,
          revivedData.data,
          options.syncProp,
        )

        oldestCachedAt = trackOldestCacheTime(
          oldestCachedAt,
          revivedData.meta.cachedAt,
        )
      }
    }

    if (storeToken && itemsToRemove.length > 0) {
      await ignoreStoreReset(() => delMany(storeToken, itemsToRemove))
    }

    // Avoid network calls entirely while offline. Surfacing the offline state
    // to the user is the app's job, not this layer's.
    if (!navigator.onLine && !options.inEmulator) {
      return cachedDocuments
    }

    // Stores written before syncs were recorded have no sync time.
    const lastCachedAt = cached?.metadata?.syncedAt ?? oldestCachedAt

    if (
      cachedDocuments.length > 0 &&
      options.shouldRefresh !== undefined &&
      !options.shouldRefresh(lastCachedAt)
    ) {
      return cachedDocuments
    }

    try {
      const documents = await dependencies.withConnectivityHandling(
        async () => {
          const { getDocs } = await import('firebase/firestore/lite')

          const query =
            !latestDocumentTimestamp && options.warmupQuery
              ? await options.warmupQuery()
              : await options.getQuery(latestDocumentTimestamp)

          const querySnapshot = await getDocs(query)

          return querySnapshot.docs.map((doc) => ({
            ...doc.data(),
            id: doc.id,
          })) as T[]
        },
      )

      const filteredDocuments: T[] = []
      const additionalItemsToRemove: string[] = []

      for (const doc of documents) {
        if (options.shouldRemove?.(doc)) {
          additionalItemsToRemove.push(doc.id)
        } else {
          filteredDocuments.push(doc)
        }
      }

      if (storeToken && additionalItemsToRemove.length > 0) {
        await ignoreStoreReset(() =>
          delMany(storeToken, additionalItemsToRemove),
        )
      }

      // A removed document may still have an older copy among the cached ones,
      // which the merge would otherwise bring back
      const removedIds = new Set(additionalItemsToRemove)
      const keptDocuments = cachedDocuments.filter(
        (doc) => !removedIds.has(doc.id),
      )

      if (storeToken) {
        const syncedAt = Date.now()
        const cacheEntries: [string, CachedDocument<DBT>][] =
          filteredDocuments.map((doc) => {
            const { id, ...dataWithoutId } = doc

            return [
              id,
              {
                data: dataWithoutId as unknown as DBT,
                meta: { cachedAt: syncedAt },
              },
            ]
          })

        await saveSyncedDocuments({
          storeToken,
          documents: cacheEntries,
          heldIds: keptDocuments.map((doc) => doc.id),
          syncedAt,
        })
      }

      return mergeDocumentsById(keptDocuments, filteredDocuments)
    } catch (error) {
      if (error instanceof ConnectivityError && cachedDocuments.length > 0) {
        return cachedDocuments
      }

      throw error
    }
  }

  return getDocsWithCache
}
