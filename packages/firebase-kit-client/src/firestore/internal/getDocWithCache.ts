import type { DocumentData, DocumentSnapshot } from 'firebase/firestore/lite'
import { createStore, del, get, set } from 'getsetdel'
import { FirestoreVariant } from '../constants.js'
import { reviveTimestamps } from '../reviveTimestamps.js'
import type {
  CachedDocument,
  FirestoreUtilsDependencies,
  GetDocWithCacheOptions,
  WithID,
} from '../types.js'
import { readThroughCache } from './readThroughCache.js'

interface SnapshotRequest {
  /** Position of the request among all those this factory has made. */
  order: number
  snapshot: Promise<DocumentSnapshot>
}

export const createGetDocWithCache = (
  dependencies: FirestoreUtilsDependencies,
) => {
  const requests = new Map<string, SnapshotRequest>()
  let requestCount = 0

  /**
   * Fetches and caches a single Firestore document with offline support.
   *
   * Use this for documents that don't change frequently and when you want
   * to reduce Firestore reads. Automatically handles cache refresh based
   * on your shouldRefresh logic.
   *
   * A Firestore-document adapter over readThroughCache. The cache-aside
   * sequence (serve fresh, serve stale on connectivity/offline, refresh on
   * success) lives there, and this only supplies how to open the store and how
   * to read/fetch/write/drop a single doc.
   *
   * @template DBT - The Firestore document data type
   * @template T - The type of the document with id field
   * @param options - Configuration for fetching and caching the document
   * @returns The document data or undefined if not found
   */
  const getDocWithCache = async <
    DBT extends DocumentData,
    T extends WithID<DBT> = WithID<DBT>,
  >(
    options: GetDocWithCacheOptions<DBT>,
  ): Promise<T | undefined> => {
    const { name, version, tags } = options
    const requestKey = JSON.stringify([name, version, options.id])
    const requestsBefore = requestCount
    let opens = 0

    const requestSnapshot = async (): Promise<DocumentSnapshot> => {
      // No need to revive timestamps as the Firestore lib takes care of it.
      const { getDoc } = await import('firebase/firestore/lite')
      const pending = requests.get(requestKey)

      // Reads that lost a race to reopen a wiped store find nothing cached yet,
      // so they reuse the winner's request. One made before this call started
      // could predate a write the caller expects to see.
      if (opens > 1 && pending && pending.order > requestsBefore) {
        try {
          return await pending.snapshot
        } catch {
          // The request belongs to another caller, so its failure is not ours
          // to report and this read makes its own.
        }
      }

      const fetchSnapshot = async (): Promise<DocumentSnapshot> =>
        getDoc(await options.getRef(options.id))

      requestCount += 1

      const request = { order: requestCount, snapshot: fetchSnapshot() }

      requests.set(requestKey, request)

      try {
        return await request.snapshot
      } finally {
        if (requests.get(requestKey) === request) {
          requests.delete(requestKey)
        }
      }
    }

    return readThroughCache<T>({
      isOnline: navigator.onLine || !!options.inEmulator,

      // Reopened on every call rather than captured, so a reopen after a reset
      // yields a token the current store matches.
      openStore: () => {
        opens += 1

        return createStore({
          name,
          version: (version ?? 0) + dependencies.cacheVersion,
          ...(tags === undefined ? {} : { tags }),
        })
      },

      readCache: async (storeToken) => {
        const cachedEntry = await get<CachedDocument<DBT>>(
          storeToken,
          options.id,
        )

        if (!cachedEntry) {
          return undefined
        }

        const revived = await reviveTimestamps(
          cachedEntry,
          FirestoreVariant.FirestoreLite,
        )

        return {
          value: { ...revived.data, id: options.id } as T,
          // No refresh policy → always stale, so we refresh when online.
          fresh: () =>
            options.shouldRefresh !== undefined &&
            !options.shouldRefresh(revived),
        }
      },

      fetch: () =>
        dependencies.withConnectivityHandling(async () => {
          const snapshot = await requestSnapshot()
          const data = snapshot.data()

          return data === undefined
            ? undefined
            : ({ ...data, id: options.id } as T)
        }),

      writeCache: async (storeToken, value) => {
        // The id is the cache key, not part of the stored document data.
        const { id, ...data } = value

        await set(storeToken, options.id, {
          data: data as unknown as DBT,
          meta: { cachedAt: Date.now() },
        })
      },

      dropCache: (storeToken) => del(storeToken, options.id),
    })
  }

  return getDocWithCache
}
