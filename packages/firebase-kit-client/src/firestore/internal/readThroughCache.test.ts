import type { GetSetDelStoreToken } from 'getsetdel'
import { createStore, GetSetDelResetError } from 'getsetdel'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  ConnectionStatus,
  ConnectivityError,
} from '../../connectivity/index.js'
import type { ReadThroughCacheOptions } from './readThroughCache.js'
import { readThroughCache } from './readThroughCache.js'

interface CacheCall {
  written: string[]
  dropped: string[]
  fetches: number
  reads: number
  /** Every token openStore handed back, in open order. */
  opened: GetSetDelStoreToken[]
  /** Every token a cache closure was called with, in call order. */
  tokens: GetSetDelStoreToken[]
}

let caseCount = 0

const createOptions = (
  calls: CacheCall,
  overrides: Partial<ReadThroughCacheOptions<string>> = {},
): ReadThroughCacheOptions<string> => ({
  isOnline: true,
  openStore: async () => {
    // A store of its own per open, so a case can tell which open's token a
    // closure was handed rather than comparing two interchangeable ones.
    const storeToken = await createStore({
      name: `read-through-${String(caseCount)}-${String(calls.opened.length + 1)}`,
    })

    calls.opened.push(storeToken)

    return storeToken
  },
  readCache: (storeToken) => {
    calls.reads += 1
    calls.tokens.push(storeToken)

    return Promise.resolve(undefined)
  },
  fetch: () => {
    calls.fetches += 1

    return Promise.resolve('fresh')
  },
  writeCache: (storeToken, value) => {
    calls.tokens.push(storeToken)
    calls.written.push(value)

    return Promise.resolve()
  },
  dropCache: (storeToken, value) => {
    calls.tokens.push(storeToken)
    calls.dropped.push(value)

    return Promise.resolve()
  },
  ...overrides,
})

const createCalls = (): CacheCall => ({
  written: [],
  dropped: [],
  fetches: 0,
  reads: 0,
  opened: [],
  tokens: [],
})

const createResetError = () => new GetSetDelResetError('store reset', 'entries')

/** A `readCache` that resets on the first call and then resolves to `value`. */
const resetFirstRead = (
  calls: CacheCall,
  value: Awaited<ReturnType<ReadThroughCacheOptions<string>['readCache']>>,
): ReadThroughCacheOptions<string>['readCache'] => {
  return (storeToken) => {
    calls.reads += 1
    calls.tokens.push(storeToken)

    return calls.reads === 1
      ? Promise.reject(createResetError())
      : Promise.resolve(value)
  }
}

/** A `readCache` that resets on every call. */
const resetEveryRead = (
  calls: CacheCall,
): ReadThroughCacheOptions<string>['readCache'] => {
  return (storeToken) => {
    calls.reads += 1
    calls.tokens.push(storeToken)

    return Promise.reject(createResetError())
  }
}

beforeEach(() => {
  caseCount += 1
})

afterEach(() => {
  vi.useRealTimers()
})

it('serves a fresh cache without touching the network', async () => {
  const calls = createCalls()

  const result = await readThroughCache(
    createOptions(calls, {
      readCache: () => Promise.resolve({ value: 'cached', fresh: true }),
    }),
  )

  // Verify: the saved value comes back and no fetch is issued — the whole point
  // of the fresh path
  expect(result).toEqual('cached')
  expect(calls.fetches).toEqual(0)
})

it('serves a stale cache while offline rather than failing', async () => {
  const calls = createCalls()

  const result = await readThroughCache(
    createOptions(calls, {
      isOnline: false,
      readCache: () => Promise.resolve({ value: 'cached', fresh: false }),
    }),
  )

  // Verify: offline with something saved shows the stale copy, and still makes
  // no network call
  expect(result).toEqual('cached')
  expect(calls.fetches).toEqual(0)
})

it('throws ConnectivityError when offline with nothing cached', async () => {
  const calls = createCalls()

  const failing = readThroughCache(createOptions(calls, { isOnline: false }))

  // Verify: nothing to show means the offline page, not an empty result the
  // caller would render as "no data"
  await expect(failing).rejects.toThrowErrorMatchingInlineSnapshot(
    `[ConnectivityError: Connectivity issue: offline]`,
  )
})

it('overwrites the cache with a freshly fetched value', async () => {
  const calls = createCalls()

  const result = await readThroughCache(
    createOptions(calls, {
      readCache: () => Promise.resolve({ value: 'cached', fresh: false }),
    }),
  )

  // Verify: the fetched value is returned and written, and the stale entry is
  // replaced rather than dropped first
  expect(result).toEqual('fresh')
  expect(calls.written).toEqual(['fresh'])
  expect(calls.dropped).toEqual([])
})

it('drops the cache entry when the backend says the entity is gone', async () => {
  const calls = createCalls()

  const result = await readThroughCache(
    createOptions(calls, {
      readCache: () => Promise.resolve({ value: 'cached', fresh: false }),
      fetch: () => Promise.resolve(undefined),
    }),
  )

  // Verify: a confirmed deletion purges the saved copy and reports absence —
  // the dropped value is handed back so an adapter can purge its index entries
  expect(result).toBeUndefined()
  expect(calls.dropped).toEqual(['cached'])
  expect(calls.written).toEqual([])
})

it('serves the stale cache when the fetch fails on connectivity', async () => {
  const calls = createCalls()

  const result = await readThroughCache(
    createOptions(calls, {
      readCache: () => Promise.resolve({ value: 'cached', fresh: false }),
      fetch: () =>
        Promise.reject(new ConnectivityError(ConnectionStatus.Unstable)),
    }),
  )

  // Verify: a failed refresh leaves the saved copy intact and serves it — never
  // a delete-then-restore
  expect(result).toEqual('cached')
  expect(calls.written).toEqual([])
  expect(calls.dropped).toEqual([])
})

it('propagates a connectivity failure when there is nothing cached', async () => {
  const calls = createCalls()

  const failing = readThroughCache(
    createOptions(calls, {
      fetch: () =>
        Promise.reject(new ConnectivityError(ConnectionStatus.Offline)),
    }),
  )

  // Verify: no saved copy means the error reaches the caller, which renders the
  // blocking page
  await expect(failing).rejects.toThrowErrorMatchingInlineSnapshot(
    `[ConnectivityError: Connectivity issue: offline]`,
  )
})

it('propagates a fatal fetch error even with a cache present', async () => {
  const calls = createCalls()

  const failing = readThroughCache(
    createOptions(calls, {
      readCache: () => Promise.resolve({ value: 'cached', fresh: false }),
      fetch: () => Promise.reject(new Error('permission denied')),
    }),
  )

  // Verify: only connectivity failures fall back to stale — a real fault must
  // not be hidden behind a saved copy
  await expect(failing).rejects.toThrowErrorMatchingInlineSnapshot(
    `[Error: permission denied]`,
  )
})

it('hands every cache closure the token from the open that preceded it', async () => {
  const calls = createCalls()

  await readThroughCache(
    createOptions(calls, {
      readCache: (storeToken) => {
        calls.reads += 1
        calls.tokens.push(storeToken)

        return Promise.resolve({ value: 'cached', fresh: false })
      },
    }),
  )

  // Verify that a clean call opens the store once and that the read and the
  // write both work through that one token rather than opening their own
  expect(calls.opened).toHaveLength(1)
  expect(calls.tokens).toHaveLength(2)
  expect(calls.tokens[0]).toBe(calls.opened[0])
  expect(calls.tokens[1]).toBe(calls.opened[0])
})

it('serves a fresh cache from a reopened store after a reset while reading', async () => {
  vi.useFakeTimers()

  const calls = createCalls()

  const result = await readThroughCache(
    createOptions(calls, {
      readCache: resetFirstRead(calls, { value: 'cached', fresh: true }),
    }),
  )

  // Verify that the reset cost one immediate reopen and no network, and that
  // the second read used the new token, because the first one stays dead
  expect(result).toEqual('cached')
  expect(calls.fetches).toEqual(0)
  expect(calls.reads).toEqual(2)
  expect(calls.opened).toHaveLength(2)
  expect(calls.tokens).toHaveLength(2)
  expect(calls.tokens[0]).toBe(calls.opened[0])
  expect(calls.tokens[1]).toBe(calls.opened[1])
  expect(vi.getTimerCount()).toEqual(0)
})

it.each([
  ['stale', { value: 'cached', fresh: false }],
  ['absent', undefined],
])(
  'writes through the reopened store when its value is %s',
  async (_, value) => {
    vi.useFakeTimers()

    const calls = createCalls()

    const result = await readThroughCache(
      createOptions(calls, { readCache: resetFirstRead(calls, value) }),
    )

    // Verify that the rest of the call uses the second token, so the fetched
    // value is actually saved
    expect(result).toEqual('fresh')
    expect(calls.fetches).toEqual(1)
    expect(calls.written).toEqual(['fresh'])
    expect(calls.opened).toHaveLength(2)
    expect(calls.tokens).toHaveLength(3)
    expect(calls.tokens[2]).toBe(calls.opened[1])
    expect(vi.getTimerCount()).toEqual(0)
  },
)

it('propagates a reset raised by the freshness check after one read', async () => {
  const calls = createCalls()
  const resetError = createResetError()

  const failing = readThroughCache(
    createOptions(calls, {
      readCache: () => {
        calls.reads += 1

        return Promise.resolve({
          value: 'cached',
          fresh: () => {
            throw resetError
          },
        })
      },
    }),
  )

  // Verify that the caller's own reset is not taken for a reset of this cache
  await expect(failing).rejects.toBe(resetError)
  expect(calls.reads).toEqual(1)
  expect(calls.fetches).toEqual(0)
})

it('serves a cache its freshness check calls fresh', async () => {
  const calls = createCalls()

  const result = await readThroughCache(
    createOptions(calls, {
      readCache: () => Promise.resolve({ value: 'cached', fresh: () => true }),
    }),
  )

  expect(result).toEqual('cached')
  expect(calls.fetches).toEqual(0)
})

it('refreshes a cache its freshness check calls stale', async () => {
  const calls = createCalls()

  const result = await readThroughCache(
    createOptions(calls, {
      readCache: () => Promise.resolve({ value: 'cached', fresh: () => false }),
    }),
  )

  expect(result).toEqual('fresh')
  expect(calls.fetches).toEqual(1)
})

it('drops through the reopened store when the entity is gone', async () => {
  vi.useFakeTimers()

  const calls = createCalls()

  const result = await readThroughCache(
    createOptions(calls, {
      readCache: resetFirstRead(calls, { value: 'cached', fresh: false }),
      fetch: () => Promise.resolve(undefined),
    }),
  )

  // Verify that the drop uses the second token, because a drop on the dead one
  // would be ignored and leave the entry behind
  expect(result).toBeUndefined()
  expect(calls.dropped).toEqual(['cached'])
  expect(calls.opened).toHaveLength(2)
  expect(calls.tokens).toHaveLength(3)
  expect(calls.tokens[2]).toBe(calls.opened[1])
  expect(vi.getTimerCount()).toEqual(0)
})

it('treats a third reset while reading as a miss', async () => {
  vi.useFakeTimers()

  const calls = createCalls()

  const result = await readThroughCache(
    createOptions(calls, { readCache: resetEveryRead(calls) }),
  )

  // Verify that a store that keeps resetting is bounded at two reopens and then
  // costs a single fetch rather than failing the read
  expect(result).toEqual('fresh')
  expect(calls.opened).toHaveLength(3)
  expect(calls.reads).toEqual(3)
  expect(calls.fetches).toEqual(1)
  expect(vi.getTimerCount()).toEqual(0)

  // Verify that the write still went through the third token
  expect(calls.tokens).toHaveLength(4)
  expect(calls.tokens[3]).toBe(calls.opened[2])
})

it('throws ConnectivityError when offline and every read resets', async () => {
  vi.useFakeTimers()

  const calls = createCalls()

  const failing = readThroughCache(
    createOptions(calls, { isOnline: false, readCache: resetEveryRead(calls) }),
  )

  // Verify that a miss caused by resets looks like any other miss offline
  await expect(failing).rejects.toThrowErrorMatchingInlineSnapshot(
    `[ConnectivityError: Connectivity issue: offline]`,
  )
  expect(calls.fetches).toEqual(0)
  expect(vi.getTimerCount()).toEqual(0)
})

it.each([
  ['a value', 'fresh'],
  ['nothing', undefined],
])(
  'fetches without a cache when opening the store resets and the backend has %s',
  async (_, fetched) => {
    vi.useFakeTimers()

    const calls = createCalls()
    let opens = 0

    const result = await readThroughCache(
      createOptions(calls, {
        openStore: () => {
          opens += 1

          return Promise.reject(createResetError())
        },
        fetch: () => {
          calls.fetches += 1

          return Promise.resolve(fetched)
        },
      }),
    )

    // Verify that a failed open is not itself reopened, and that with no token
    // no cache closure runs at all
    expect(result).toEqual(fetched)
    expect(opens).toEqual(1)
    expect(calls.fetches).toEqual(1)
    expect(calls.tokens).toEqual([])
    expect(vi.getTimerCount()).toEqual(0)
  },
)

it('fetches without a cache when the reopen after a read reset resets', async () => {
  vi.useFakeTimers()

  const calls = createCalls()
  const base = createOptions(calls)
  let opens = 0

  const result = await readThroughCache(
    createOptions(calls, {
      openStore: () => {
        opens += 1

        return opens === 1
          ? base.openStore()
          : Promise.reject(createResetError())
      },
      readCache: resetEveryRead(calls),
    }),
  )

  // Verify that the dead first token is not kept for the write once the reopen
  // failed, so the only closure called is the one read
  expect(result).toEqual('fresh')
  expect(opens).toEqual(2)
  expect(calls.reads).toEqual(1)
  expect(calls.fetches).toEqual(1)
  expect(calls.tokens).toHaveLength(1)
  expect(calls.written).toEqual([])
  expect(calls.dropped).toEqual([])
  expect(vi.getTimerCount()).toEqual(0)
})

it('returns the fetched value when writing it resets', async () => {
  vi.useFakeTimers()

  const calls = createCalls()
  let writes = 0

  const result = await readThroughCache(
    createOptions(calls, {
      writeCache: () => {
        writes += 1

        return Promise.reject(createResetError())
      },
    }),
  )

  // Verify that the reset is ignored, with no reopen, rewrite or refetch
  expect(result).toEqual('fresh')
  expect(writes).toEqual(1)
  expect(calls.fetches).toEqual(1)
  expect(calls.opened).toHaveLength(1)
  expect(vi.getTimerCount()).toEqual(0)
})

it('reports the entity gone when dropping it resets', async () => {
  vi.useFakeTimers()

  const calls = createCalls()
  let drops = 0

  const result = await readThroughCache(
    createOptions(calls, {
      readCache: () => Promise.resolve({ value: 'cached', fresh: false }),
      fetch: () => {
        calls.fetches += 1

        return Promise.resolve(undefined)
      },
      dropCache: () => {
        drops += 1

        return Promise.reject(createResetError())
      },
    }),
  )

  // Verify that the reset is ignored, with no reopen or refetch
  expect(result).toBeUndefined()
  expect(drops).toEqual(1)
  expect(calls.fetches).toEqual(1)
  expect(calls.opened).toHaveLength(1)
  expect(vi.getTimerCount()).toEqual(0)
})

it.each([
  ['with', { value: 'cached', fresh: false }],
  ['without', undefined],
])(
  'propagates a reset raised by the fetch itself %s a cache',
  async (_, cached) => {
    vi.useFakeTimers()

    const calls = createCalls()
    const resetError = createResetError()

    const failing = readThroughCache(
      createOptions(calls, {
        readCache: () => Promise.resolve(cached),
        fetch: () => {
          calls.fetches += 1

          return Promise.reject(resetError)
        },
      }),
    )

    // Verify that a reset of some other store the caller uses is the caller's
    // to handle, so it arrives unwrapped after a single run
    await expect(failing).rejects.toBe(resetError)
    expect(calls.fetches).toEqual(1)
    expect(vi.getTimerCount()).toEqual(0)
  },
)

it.each(['openStore', 'readCache', 'writeCache', 'dropCache'] as const)(
  'propagates an error from %s that is not a reset',
  async (operation) => {
    const calls = createCalls()
    const storeError = new Error('IndexedDB is unavailable')

    const failing = readThroughCache(
      createOptions(calls, {
        readCache: () => Promise.resolve({ value: 'cached', fresh: false }),
        // Only a fetch that finds nothing reaches the drop.
        ...(operation === 'dropCache'
          ? { fetch: () => Promise.resolve(undefined) }
          : {}),
        [operation]: () => Promise.reject(storeError),
      }),
    )

    // Verify that only resets are absorbed, and any other store failure still
    // reaches the caller as is
    await expect(failing).rejects.toBe(storeError)
  },
)
