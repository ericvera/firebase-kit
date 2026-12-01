import type { GetSetDelStoreToken } from 'getsetdel'
import {
  ConnectionStatus,
  ConnectivityError,
} from '../../connectivity/index.js'
import { ignoreStoreReset } from './ignoreStoreReset.js'
import { readStore } from './readStore.js'

/**
 * A cached value paired with whether it is still fresh enough to serve without
 * refetching.
 */
interface CachedValue<T> {
  value: T
  fresh: boolean
}

/**
 * Configuration for a single-entity read-through cache. The caller supplies how
 * to open its store, how to read/write/drop it, and how to fetch, while
 * readThroughCache owns the cache-aside sequence so no caller can reintroduce a
 * delete-before-fetch.
 */
export interface ReadThroughCacheOptions<T> {
  /** True when the network is reachable (navigator online, or emulator). */
  isOnline: boolean

  /**
   * Open the backing store and hand back its token. Called once, and once more
   * when reading the cache hits a store reset. A reset it throws counts as a
   * miss, and nothing is written to the cache.
   */
  openStore: () => Promise<GetSetDelStoreToken>

  /** Read the cached value, or undefined when absent. */
  readCache: (
    storeToken: GetSetDelStoreToken,
  ) => Promise<CachedValue<T> | undefined>

  /**
   * Fetch the fresh value from the backend. Must throw a ConnectivityError on a
   * connectivity failure (e.g. by wrapping in withConnectivityHandling) so it
   * can be told apart from a fatal error. Returns undefined when the entity
   * does not exist on the backend.
   */
  fetch: () => Promise<T | undefined>

  /** Persist a freshly fetched value. */
  writeCache: (storeToken: GetSetDelStoreToken, value: T) => Promise<void>

  /**
   * Remove the cached entry (entity confirmed absent on the backend). Receives
   * the dropped value so adapters can also purge secondary index entries
   * derived from it.
   */
  dropCache: (storeToken: GetSetDelStoreToken, value: T) => Promise<void>
}

/**
 * Reads a single entity through a cache, cache-aside style.
 *
 * The cache is only ever written on a definitive outcome, so it is set on a
 * successful fetch and dropped on a confirmed server-side deletion. It is never
 * deleted speculatively, so a failed refresh always leaves the saved copy
 * intact (no delete-then-restore).
 *
 * The store is opened here rather than by the caller, because getsetdel
 * validates a token against its inventory on every call and only a fresh open
 * rewrites that inventory after a reset. A caller that opened once and closed
 * over the token could not recover the read.
 *
 * Outcomes:
 * - fresh cache             → serve it, no network
 * - offline + cache         → serve stale (the app surfaces the state)
 * - offline + no cache      → throw ConnectivityError (nothing to show)
 * - fetch ok                → overwrite cache, return fresh value
 * - fetch ok, entity gone   → drop cache, return undefined
 * - connectivity + cache    → serve stale, cache untouched
 * - connectivity, no cache  → throw ConnectivityError (blocking page)
 * - fatal error             → propagate
 * - store reset on read     → reopen once, then treat as a miss
 * - store reset on write    → ignore, return the result
 * - store reset on drop     → ignore, return the result
 */
export const readThroughCache = async <T>(
  options: ReadThroughCacheOptions<T>,
): Promise<T | undefined> => {
  const { storeToken, cached } = await readStore(
    () => options.openStore(),
    (openedToken) => options.readCache(openedToken),
  )

  // A fresh cache needs no network.
  if (cached?.fresh) {
    return cached.value
  }

  // While offline, serve the saved copy if we have one, because otherwise there
  // is nothing to show.
  if (!options.isOnline) {
    if (cached) {
      return cached.value
    }

    throw new ConnectivityError(ConnectionStatus.Offline)
  }

  // The cache is stale or absent, so fetch a fresh value.
  let data: T | undefined

  try {
    data = await options.fetch()
  } catch (error) {
    // A connectivity failure serves the saved copy and leaves the cache
    // untouched. With no saved copy, or on a fatal error, propagate.
    if (error instanceof ConnectivityError && cached) {
      return cached.value
    }

    throw error
  }

  // The entity no longer exists on the backend, so drop the stale cache entry.
  if (data === undefined) {
    if (cached && storeToken) {
      await ignoreStoreReset(() => options.dropCache(storeToken, cached.value))
    }

    return undefined
  }

  // Overwrite the cache with the fresh value and return it.
  if (storeToken) {
    const value = data

    await ignoreStoreReset(() => options.writeCache(storeToken, value))
  }

  return data
}
