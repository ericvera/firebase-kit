import type { DocumentData, Query } from 'firebase/firestore/lite'
import { Timestamp } from 'firebase/firestore/lite'
import {
  createStore,
  delMany,
  GetSetDelResetError,
  entries as readEntries,
  setMany,
} from 'getsetdel'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  clearEntriesFault,
  failEntriesWith,
  resetGetSetDelMock,
  simulateStoreReset,
} from '../../__mocks__/getsetdel/index.js'
import { createTestFirestoreDependencies } from '../../__test__/utils/createTestFirestoreDependencies.js'
import { wipeStoreOnEveryOpen } from '../../__test__/utils/wipeStoreOnEveryOpen.js'
import {
  ConnectionStatus,
  ConnectivityError,
} from '../../connectivity/index.js'
import type {
  CachedDocument,
  FirestoreTimestamp,
  FirestoreUtilsDependencies,
} from '../types.js'
import { createGetDocsWithCache } from './getDocsWithCache.js'

const state = vi.hoisted((): CollectionState => ({
  storeName: 'entries',
  remote: [],
  queriedVia: [],
  querySince: [],
  fetchError: undefined,
}))

vi.mock('getsetdel')

vi.mock('firebase/firestore/lite', async () => {
  // Only `getDocs` is faked — `Timestamp` stays the real class so fixtures are
  // the same objects production stores and reads.
  const actual = await vi.importActual<
    typeof import('firebase/firestore/lite')
  >('firebase/firestore/lite')

  return {
    ...actual,
    getDocs: () => {
      if (state.fetchError !== undefined) {
        return Promise.reject(state.fetchError)
      }

      return Promise.resolve({
        docs: state.remote.map((doc) => ({ id: doc.id, data: () => doc.data })),
      })
    },
  }
})

interface CollectionState {
  /** Store name for the running case, so cases cannot see each other's data. */
  storeName: string
  /** Documents the SDK returns for the next query. */
  remote: { id: string; data: Record<string, unknown> }[]
  /** Whether getQuery or warmupQuery built the query that was run. */
  queriedVia: string[]
  /** The since-timestamp getQuery was called with. */
  querySince: (FirestoreTimestamp | undefined)[]
  /** Set to make the fetch fail instead of resolving. */
  fetchError: Error | undefined
}

const createDependencies = (): FirestoreUtilsDependencies =>
  createTestFirestoreDependencies({
    cacheVersion: 8,
  })

const query = {} as Query

const baseOptions = () => ({
  name: state.storeName,
  syncProp: 'updated' as const,
  getQuery: (since: FirestoreTimestamp | undefined) => {
    state.queriedVia.push('getQuery')
    state.querySince.push(since)

    return Promise.resolve(query)
  },
})

/** Opens the same store the subject opens, to seed it or read it back. */
const openStore = () => createStore({ name: state.storeName, version: 8 })

/** Writes entries into the store the subject will read. */
const seedStore = async (
  seeded: [string, CachedDocument<DocumentData>][],
): Promise<void> => {
  await setMany(await openStore(), seeded)
}

/** Ids the store holds after the case, in key order. */
const storedIds = async (): Promise<string[]> =>
  (await readEntries<CachedDocument<DocumentData>>(await openStore())).map(
    ([id]) => id,
  )

const createResetError = () => new GetSetDelResetError('store reset', 'entries')

/** Seeds one document whose timestamp makes the next query incremental. */
const seedSyncedDocument = () =>
  seedStore([
    [
      'entry-1',
      { data: { updated: new Timestamp(10, 0) }, meta: { cachedAt: 1 } },
    ],
  ])

/**
 * `baseOptions` whose query wipes the store, which lands the reset between the
 * cache read and the writes.
 */
const wipeDuringQueryOptions = () => {
  const options = baseOptions()

  return {
    ...options,
    getQuery: async (since: FirestoreTimestamp | undefined) => {
      await simulateStoreReset(await openStore())

      return options.getQuery(since)
    },
  }
}

let caseCount = 0

beforeEach(() => {
  caseCount += 1

  // A distinct store per case, so nothing a case writes can be reached
  // through another case's store token.
  state.storeName = `entries-${String(caseCount)}`
  state.remote = []
  state.queriedVia = []
  state.querySince = []
  state.fetchError = undefined
  resetGetSetDelMock()
  vi.stubGlobal('navigator', { onLine: true })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('fetches through the warmup query when the cache is empty', async () => {
  // Plain, because it is written to the store — structured clone drops the
  // methods a Firestore Timestamp keeps on its prototype.
  state.remote = [{ id: 'entry-1', data: { updated: new Timestamp(10, 0) } }]

  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  await getDocsWithCache({
    ...baseOptions(),
    warmupQuery: () => {
      state.queriedVia.push('warmupQuery')

      return Promise.resolve(query)
    },
  })

  // Verify: with nothing cached there is no since-timestamp, so the unbounded
  // warmup query runs instead of the incremental one
  expect(state.queriedVia).toEqual(['warmupQuery'])
})

it('queries incrementally from the latest cached timestamp', async () => {
  // Newest first on purpose: `maxTimestamp` compares with `>`, which on two
  // un-revived plain objects is always false and would then return whichever
  // came last. Ordering it this way means only a real comparison picks 30.
  await seedStore([
    [
      'entry-1',
      { data: { updated: new Timestamp(30, 0) }, meta: { cachedAt: 1 } },
    ],
    [
      'entry-2',
      { data: { updated: new Timestamp(10, 0) }, meta: { cachedAt: 2 } },
    ],
  ])

  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  await getDocsWithCache(baseOptions())

  // Verify: the since-timestamp is the newest across the cache, not the first
  // or last entry read — anything older would re-fetch documents already held
  expect(state.querySince[0]?.seconds).toEqual(30)
})

it('merges fetched documents over the cached ones', async () => {
  await seedStore([
    ['entry-1', { data: { total: 100 }, meta: { cachedAt: 1 } }],
  ])
  state.remote = [
    { id: 'entry-1', data: { total: 999 } },
    { id: 'entry-2', data: { total: 250 } },
  ]

  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  const result = await getDocsWithCache(baseOptions())

  // Verify: the refetched entry-1 wins over its cached copy rather than
  // appearing twice, and the new entry-2 is appended
  expect(result).toMatchInlineSnapshot(`
    [
      {
        "id": "entry-1",
        "total": 999,
      },
      {
        "id": "entry-2",
        "total": 250,
      },
    ]
  `)
})

it('drops cached documents the caller wants removed', async () => {
  await seedStore([
    ['entry-1', { data: { cancelled: true }, meta: { cachedAt: 1 } }],
    ['entry-2', { data: { cancelled: false }, meta: { cachedAt: 1 } }],
  ])

  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  const result = await getDocsWithCache({
    ...baseOptions(),
    shouldRemove: (doc) => Boolean((doc as { cancelled?: boolean }).cancelled),
  })

  // Verify: the removed entry is purged from the store and never reaches the
  // caller, while the kept one does
  expect(await storedIds()).toEqual(['entry-2'])
  expect(result.map((doc) => doc.id)).toEqual(['entry-2'])
})

it('drops fetched documents the caller wants removed', async () => {
  state.remote = [
    { id: 'entry-1', data: { cancelled: true } },
    { id: 'entry-2', data: { cancelled: false } },
  ]

  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  const result = await getDocsWithCache({
    ...baseOptions(),
    shouldRemove: (doc) => Boolean((doc as { cancelled?: boolean }).cancelled),
  })

  // Verify: a document that arrives already removable is purged rather than
  // cached, so it cannot come back on the next read
  expect(await storedIds()).toEqual(['entry-2'])
  expect(result.map((doc) => doc.id)).toEqual(['entry-2'])
})

it('drops a cached document whose fetched version the caller wants removed', async () => {
  await seedStore([
    ['entry-1', { data: { cancelled: false }, meta: { cachedAt: 1 } }],
    ['entry-2', { data: { cancelled: false }, meta: { cachedAt: 1 } }],
  ])
  state.remote = [{ id: 'entry-1', data: { cancelled: true } }]

  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  const result = await getDocsWithCache({
    ...baseOptions(),
    shouldRemove: (doc) => Boolean((doc as { cancelled?: boolean }).cancelled),
  })

  // Verify that the outdated cached copy is not returned in place of the
  // fetched version that was removed
  expect(result.map((doc) => doc.id)).toEqual(['entry-2'])
  expect(await storedIds()).toEqual(['entry-2'])
})

it('serves the cache without fetching while offline', async () => {
  vi.stubGlobal('navigator', { onLine: false })
  await seedStore([
    ['entry-1', { data: { total: 100 }, meta: { cachedAt: 1 } }],
  ])

  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  const result = await getDocsWithCache(baseOptions())

  // Verify: the offline shortcut returns before any query is built
  expect(state.queriedVia).toEqual([])
  expect(result.map((doc) => doc.id)).toEqual(['entry-1'])
})

it('serves the cache without fetching when shouldRefresh says no', async () => {
  await seedStore([
    ['entry-1', { data: { total: 100 }, meta: { cachedAt: 5 } }],
  ])

  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  const result = await getDocsWithCache({
    ...baseOptions(),
    shouldRefresh: () => false,
  })

  // Verify: a cache the caller calls fresh short-circuits the network entirely
  expect(state.queriedVia).toEqual([])
  expect(result.map((doc) => doc.id)).toEqual(['entry-1'])
})

it('passes the oldest cache time when no sync was recorded', async () => {
  await seedStore([
    ['entry-1', { data: { total: 100 }, meta: { cachedAt: 500 } }],
    ['entry-2', { data: { total: 200 }, meta: { cachedAt: 100 } }],
  ])

  const seen: (number | undefined)[] = []
  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  await getDocsWithCache({
    ...baseOptions(),
    shouldRefresh: (cachedAt) => {
      seen.push(cachedAt)

      return false
    },
  })

  // Verify that a store with no recorded sync is judged by its stalest
  // document, not its newest
  expect(seen).toEqual([100])
})

it.each([
  ['no documents', []],
  [
    'one new document',
    [{ id: 'entry-2', data: { updated: new Timestamp(20, 0) } }],
  ],
])(
  'passes the last sync time after a refresh that fetched %s',
  async (_, remote) => {
    vi.useFakeTimers()
    vi.setSystemTime(5000)
    await seedSyncedDocument()
    state.remote = remote

    const seen: (number | undefined)[] = []
    const getDocsWithCache = createGetDocsWithCache(createDependencies())

    await getDocsWithCache(baseOptions())
    vi.setSystemTime(6000)
    await getDocsWithCache({
      ...baseOptions(),
      shouldRefresh: (cachedAt) => {
        seen.push(cachedAt)

        return false
      },
    })

    // Verify that entry-1, cached at 1 and never refetched, does not keep the
    // collection looking stale after a successful refresh
    expect(seen).toEqual([5000])
    expect(state.queriedVia).toEqual(['getQuery'])
  },
)

it('does not record a sync when the fetch fails', async () => {
  await seedSyncedDocument()
  state.fetchError = new ConnectivityError(ConnectionStatus.Unstable)

  const seen: (number | undefined)[] = []
  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  await getDocsWithCache(baseOptions())
  await getDocsWithCache({
    ...baseOptions(),
    shouldRefresh: (cachedAt) => {
      seen.push(cachedAt)

      return false
    },
  })

  expect(seen).toEqual([1])
})

it('keeps the Firestore id of documents with an id field of their own', async () => {
  state.remote = [
    { id: 'entry-1', data: { id: 'x', cancelled: true } },
    { id: 'entry-2', data: { id: 'x', cancelled: false } },
  ]

  await seedStore([
    ['entry-3', { data: { id: 'x', cancelled: false }, meta: { cachedAt: 1 } }],
  ])

  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  const result = await getDocsWithCache({
    ...baseOptions(),
    shouldRemove: (doc) => Boolean((doc as { cancelled?: boolean }).cancelled),
  })

  // Verify that removing entry-1 takes neither of the other documents with it
  expect(result.map((doc) => doc.id)).toEqual(['entry-3', 'entry-2'])
  expect(await storedIds()).toEqual(['entry-3', 'entry-2'])
})

it('falls back to the cache when the fetch fails on connectivity', async () => {
  await seedStore([
    ['entry-1', { data: { total: 100 }, meta: { cachedAt: 1 } }],
  ])
  state.fetchError = new ConnectivityError(ConnectionStatus.Unstable)

  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  const result = await getDocsWithCache(baseOptions())

  // Verify: a failed refresh serves what is held rather than surfacing an error
  expect(result.map((doc) => doc.id)).toEqual(['entry-1'])
})

it('propagates a connectivity failure when the cache is empty', async () => {
  state.fetchError = new ConnectivityError(ConnectionStatus.Offline)

  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  // Verify: with nothing to fall back on the caller gets the offline error
  await expect(
    getDocsWithCache(baseOptions()),
  ).rejects.toThrowErrorMatchingInlineSnapshot(
    `[ConnectivityError: Connectivity issue: offline]`,
  )
})

it('propagates a fatal fetch error even with a cache present', async () => {
  await seedStore([
    ['entry-1', { data: { total: 100 }, meta: { cachedAt: 1 } }],
  ])
  state.fetchError = new Error('permission denied')

  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  // Verify: only connectivity failures fall back — a real fault is not masked
  // by serving stale data
  await expect(
    getDocsWithCache(baseOptions()),
  ).rejects.toThrowErrorMatchingInlineSnapshot(`[Error: permission denied]`)
})

it('reads the cache again from a reopened store after a reset', async () => {
  vi.useFakeTimers()
  await seedSyncedDocument()

  vi.mocked(readEntries).mockRejectedValueOnce(createResetError())

  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  const result = await getDocsWithCache({
    ...baseOptions(),
    shouldRefresh: () => false,
  })

  // Verify that one reset costs one immediate reopen, after which the saved
  // documents are served without any query
  expect(result.map((doc) => doc.id)).toEqual(['entry-1'])
  expect(readEntries).toHaveBeenCalledTimes(2)
  expect(state.queriedVia).toEqual([])
  expect(vi.getTimerCount()).toEqual(0)
})

it('runs one full query when every cache read resets', async () => {
  vi.useFakeTimers()
  await seedSyncedDocument()

  failEntriesWith(createResetError())
  state.remote = [{ id: 'entry-2', data: { total: 250 } }]

  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  const result = await getDocsWithCache(baseOptions())

  // Verify that a third reset is a miss, so the query has no since-timestamp
  // and only the fetched documents come back
  expect(result.map((doc) => doc.id)).toEqual(['entry-2'])
  expect(readEntries).toHaveBeenCalledTimes(3)
  expect(state.querySince).toEqual([undefined])
  expect(vi.getTimerCount()).toEqual(0)

  clearEntriesFault()

  // Verify that the miss still saved what it fetched
  expect(await storedIds()).toEqual(['entry-1', 'entry-2'])
})

it('runs the warmup query when every cache read resets', async () => {
  vi.useFakeTimers()
  await seedSyncedDocument()

  failEntriesWith(createResetError())
  state.remote = [{ id: 'entry-2', data: { total: 250 } }]

  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  const result = await getDocsWithCache({
    ...baseOptions(),
    warmupQuery: () => {
      state.queriedVia.push('warmupQuery')

      return Promise.resolve(query)
    },
  })

  // Verify that a miss caused by resets warms up like an empty cache does
  expect(result.map((doc) => doc.id)).toEqual(['entry-2'])
  expect(state.queriedVia).toEqual(['warmupQuery'])
  expect(vi.getTimerCount()).toEqual(0)
})

it('resolves to nothing when offline and every cache read resets', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('navigator', { onLine: false })
  await seedSyncedDocument()

  failEntriesWith(createResetError())

  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  const result = await getDocsWithCache(baseOptions())

  // Verify that a miss caused by resets looks like an empty cache offline
  expect(result).toEqual([])
  expect(state.queriedVia).toEqual([])
  expect(vi.getTimerCount()).toEqual(0)
})

it('fetches once when the store is wiped on every open', async () => {
  vi.useFakeTimers()
  state.remote = [{ id: 'entry-1', data: { total: 250 } }]
  wipeStoreOnEveryOpen()

  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  const result = await getDocsWithCache(baseOptions())

  // Verify that a store that can never be used costs nothing but the cache
  expect(result.map((doc) => doc.id)).toEqual(['entry-1'])
  expect(state.queriedVia).toEqual(['getQuery'])
  expect(vi.getTimerCount()).toEqual(0)
})

it('leaves the cache alone when opening the store resets', async () => {
  vi.useFakeTimers()
  await seedSyncedDocument()
  state.remote = [
    { id: 'entry-1', data: { cancelled: true } },
    { id: 'entry-2', data: { cancelled: false } },
  ]

  vi.mocked(createStore).mockRejectedValueOnce(createResetError())

  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  const result = await getDocsWithCache({
    ...baseOptions(),
    shouldRemove: (doc) => Boolean((doc as { cancelled?: boolean }).cancelled),
  })

  // Verify that with no token the call fetches everything and skips both the
  // drop and the write
  expect(result.map((doc) => doc.id)).toEqual(['entry-2'])
  expect(state.querySince).toEqual([undefined])
  expect(await storedIds()).toEqual(['entry-1'])
  expect(vi.getTimerCount()).toEqual(0)
})

it('leaves the store empty when it is wiped during an incremental fetch', async () => {
  vi.useFakeTimers()
  await seedSyncedDocument()
  state.remote = [{ id: 'entry-2', data: { updated: new Timestamp(20, 0) } }]

  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  const result = await getDocsWithCache(wipeDuringQueryOptions())

  // Verify that the documents read before the wipe are merged with the new one
  expect(result.map((doc) => doc.id)).toEqual(['entry-1', 'entry-2'])
  expect(state.querySince.map((since) => since?.seconds)).toEqual([10])
  expect(vi.getTimerCount()).toEqual(0)

  // Verify that the new document alone was not saved, because its timestamp
  // would hide entry-1 from every later incremental query
  expect(await storedIds()).toEqual([])

  state.remote = [
    { id: 'entry-1', data: { updated: new Timestamp(10, 0) } },
    { id: 'entry-2', data: { updated: new Timestamp(20, 0) } },
  ]

  const nextResult = await getDocsWithCache(baseOptions())

  // Verify that the next call starts over with a full query and caches it
  expect(nextResult.map((doc) => doc.id)).toEqual(['entry-1', 'entry-2'])
  expect(state.querySince.map((since) => since?.seconds)).toEqual([
    10,
    undefined,
  ])
  expect(await storedIds()).toEqual(['entry-1', 'entry-2'])
})

it('ignores a reset while dropping cached documents', async () => {
  vi.useFakeTimers()
  await seedStore([
    [
      'entry-1',
      { data: { updated: new Timestamp(10, 0) }, meta: { cachedAt: 1 } },
    ],
    ['entry-2', { data: { cancelled: true }, meta: { cachedAt: 1 } }],
  ])
  state.remote = [{ id: 'entry-3', data: { updated: new Timestamp(20, 0) } }]

  vi.mocked(readEntries).mockImplementationOnce(async (storeToken) => {
    // A once-implementation is dequeued before it runs, so this call reaches
    // the shim's delegate instead of recursing into this wrapper.
    const cachedEntries = await readEntries(storeToken)

    await simulateStoreReset(storeToken)

    return cachedEntries
  })

  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  const result = await getDocsWithCache({
    ...baseOptions(),
    shouldRemove: (doc) => Boolean((doc as { cancelled?: boolean }).cancelled),
  })

  // Verify that the documents already in memory are kept, and that the query
  // still continues from their timestamp
  expect(delMany).toHaveBeenCalledTimes(1)
  expect(result.map((doc) => doc.id)).toEqual(['entry-1', 'entry-3'])
  expect(state.querySince.map((since) => since?.seconds)).toEqual([10])
  expect(vi.getTimerCount()).toEqual(0)

  // Verify that the later write on the same dead token was ignored too
  expect(await storedIds()).toEqual([])
})

it('ignores a reset while dropping fetched documents', async () => {
  vi.useFakeTimers()
  await seedSyncedDocument()
  state.remote = [{ id: 'entry-2', data: { cancelled: true } }]

  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  const result = await getDocsWithCache({
    ...wipeDuringQueryOptions(),
    shouldRemove: (doc) => Boolean((doc as { cancelled?: boolean }).cancelled),
  })

  expect(delMany).toHaveBeenCalledTimes(1)
  expect(result.map((doc) => doc.id)).toEqual(['entry-1'])
  expect(state.queriedVia).toEqual(['getQuery'])
  expect(vi.getTimerCount()).toEqual(0)
})

it('ignores a reset while caching fetched documents', async () => {
  vi.useFakeTimers()
  state.remote = [{ id: 'entry-1', data: { total: 250 } }]

  const getDocsWithCache = createGetDocsWithCache(createDependencies())

  const result = await getDocsWithCache(wipeDuringQueryOptions())

  expect(result.map((doc) => doc.id)).toEqual(['entry-1'])
  expect(state.queriedVia).toEqual(['getQuery'])
  expect(vi.getTimerCount()).toEqual(0)
  expect(await storedIds()).toEqual([])
})

it.each(['getQuery', 'warmupQuery'] as const)(
  'propagates a reset raised by %s',
  async (builder) => {
    vi.useFakeTimers()

    const resetError = createResetError()
    let runs = 0

    const getDocsWithCache = createGetDocsWithCache(createDependencies())

    const failing = getDocsWithCache({
      ...baseOptions(),
      [builder]: () => {
        runs += 1

        return Promise.reject(resetError)
      },
    })

    // Verify that a reset of some other store the caller uses is the caller's
    // to handle, so it arrives unwrapped after a single run
    await expect(failing).rejects.toBe(resetError)
    expect(runs).toEqual(1)
    expect(vi.getTimerCount()).toEqual(0)
  },
)

it.each(['cached', 'fetched'])(
  'propagates a reset raised by shouldRemove on a %s document',
  async (origin) => {
    vi.useFakeTimers()

    if (origin === 'cached') {
      await seedSyncedDocument()
    } else {
      state.remote = [{ id: 'entry-1', data: { total: 250 } }]
    }

    const resetError = createResetError()
    let runs = 0

    const getDocsWithCache = createGetDocsWithCache(createDependencies())

    const failing = getDocsWithCache({
      ...baseOptions(),
      shouldRemove: () => {
        runs += 1

        throw resetError
      },
    })

    await expect(failing).rejects.toBe(resetError)
    expect(runs).toEqual(1)
    expect(vi.getTimerCount()).toEqual(0)
  },
)

it.each([
  ['createStore', createStore, false, false],
  ['entries', readEntries, false, false],
  ['delMany on cached documents', delMany, true, false],
  ['delMany on fetched documents', delMany, false, true],
  ['setMany', setMany, false, false],
])(
  'propagates an error from %s that is not a reset',
  async (_, operation, cachedCancelled, fetchedCancelled) => {
    await seedStore([
      [
        'entry-1',
        { data: { cancelled: cachedCancelled }, meta: { cachedAt: 1 } },
      ],
    ])
    state.remote = [{ id: 'entry-2', data: { cancelled: fetchedCancelled } }]

    const storeError = new Error('IndexedDB is unavailable')

    vi.mocked<(...args: never[]) => Promise<unknown>>(
      operation,
    ).mockRejectedValueOnce(storeError)

    const getDocsWithCache = createGetDocsWithCache(createDependencies())

    const failing = getDocsWithCache({
      ...baseOptions(),
      shouldRemove: (doc) =>
        Boolean((doc as { cancelled?: boolean }).cancelled),
    })

    // Verify that only resets are absorbed, and any other store failure still
    // reaches the caller as is
    await expect(failing).rejects.toBe(storeError)
  },
)
