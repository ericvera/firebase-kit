import type { DocumentData, DocumentReference } from 'firebase/firestore/lite'
import { createStore, get, GetSetDelResetError, set } from 'getsetdel'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { simulateStoreReset } from '../../__mocks__/getsetdel/index.js'
import { createTestFirestoreDependencies } from '../../__test__/utils/createTestFirestoreDependencies.js'
import { wipeStoreOnEveryOpen } from '../../__test__/utils/wipeStoreOnEveryOpen.js'
import type { CachedDocument, FirestoreUtilsDependencies } from '../types.js'
import { createGetDocWithCache } from './getDocWithCache.js'

const state = vi.hoisted((): StoreState => ({
  remote: undefined,
  storeName: 'spaces',
}))

vi.mock('getsetdel')

vi.mock('firebase/firestore/lite', () => ({
  getDoc: () => Promise.resolve({ data: () => state.remote }),
}))

interface StoreState {
  /** What the SDK read returns next; undefined means the doc is gone. */
  remote: Record<string, unknown> | undefined
  /** Store name for the running case, so cases cannot see each other's data. */
  storeName: string
}

const createDependencies = (): FirestoreUtilsDependencies =>
  createTestFirestoreDependencies({
    cacheVersion: 8,
  })

const getRef = () => Promise.resolve({} as DocumentReference)

const baseOptions = () => ({ id: 'space-1', name: state.storeName, getRef })

/** Opens the same store the subject opens, to seed or read it back. */

const openStore = (version = 0) =>
  createStore({ name: state.storeName, version: version + 8 })

let caseCount = 0

beforeEach(() => {
  caseCount += 1

  // A distinct store per case, so nothing a case writes can be reached
  // through another case's store token.
  state.storeName = `spaces-${String(caseCount)}`
  state.remote = undefined
  vi.stubGlobal('navigator', { onLine: true })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** Arms the next store open to hand back a store another tab just wiped. */
const wipeStoreOnNextOpen = () => {
  vi.mocked(createStore).mockImplementationOnce(async (storeInfo) => {
    // A once-implementation is dequeued before it runs, so this call reaches
    // the shim's delegate instead of recursing into this wrapper.
    const storeToken = await createStore(storeInfo)

    await simulateStoreReset(storeToken)

    // A frozen clock would give the recreated store the same creation time,
    // which brings the dead token back to life.
    vi.setSystemTime(Date.now() + 1)

    return storeToken
  })
}

/**
 * Arms the next store open to lose a race, handing back a token another tab
 * invalidated by recreating the store and caching the document in it.
 */
const loseRaceOnNextOpen = () => {
  vi.mocked(createStore).mockImplementationOnce(async (storeInfo) => {
    const storeToken = await createStore(storeInfo)

    await simulateStoreReset(storeToken)
    vi.setSystemTime(Date.now() + 1)

    await set(await createStore(storeInfo), 'space-1', {
      data: { name: 'cached space' },
      meta: { cachedAt: 1 },
    })

    return storeToken
  })
}

it('stops serving a cached document once the global version is bumped', async () => {
  state.remote = { name: 'A space' }

  const getDocWithCache = createGetDocWithCache(createDependencies())

  await getDocWithCache({ ...baseOptions(), shouldRefresh: () => false })

  state.remote = { name: 'A newer space' }

  const bumped = createGetDocWithCache(
    createTestFirestoreDependencies({ cacheVersion: 9 }),
  )

  const result = await bumped({ ...baseOptions(), shouldRefresh: () => false })

  // Verify: the global version participates in which store is opened, so
  // bumping it strands every cached document and the read refetches — a cache
  // the caller called fresh would otherwise have been served
  expect(result).toMatchInlineSnapshot(`
    {
      "id": "space-1",
      "name": "A newer space",
    }
  `)
})

it('stops serving a cached document once the caller version is bumped', async () => {
  state.remote = { name: 'A space' }

  const getDocWithCache = createGetDocWithCache(createDependencies())

  await getDocWithCache({
    ...baseOptions(),
    version: 1,
    shouldRefresh: () => false,
  })

  state.remote = { name: 'A newer space' }

  const result = await getDocWithCache({
    ...baseOptions(),
    version: 2,
    shouldRefresh: () => false,
  })

  // Verify: the caller's own version is added to the global one rather than
  // replacing it, so a caller can invalidate just its own documents
  expect(result).toMatchInlineSnapshot(`
    {
      "id": "space-1",
      "name": "A newer space",
    }
  `)
})

it('fetches and caches the document when nothing is cached', async () => {
  state.remote = { name: 'A space' }

  const getDocWithCache = createGetDocWithCache(createDependencies())

  const result = await getDocWithCache(baseOptions())

  // Verify: the fetched document comes back id-folded, and the stored entry
  // holds the data without the id — the id is the cache key
  expect(result).toMatchInlineSnapshot(`
    {
      "id": "space-1",
      "name": "A space",
    }
  `)
  const cached = await get<CachedDocument<DocumentData>>(
    await openStore(),
    'space-1',
  )

  expect(cached?.data).toMatchInlineSnapshot(`
    {
      "name": "A space",
    }
  `)
})

it('serves the cached document without fetching when shouldRefresh says no', async () => {
  await set(await openStore(), 'space-1', {
    data: { name: 'cached space' },
    meta: { cachedAt: 1 },
  })
  state.remote = { name: 'remote space' }

  const getDocWithCache = createGetDocWithCache(createDependencies())

  const result = await getDocWithCache({
    ...baseOptions(),
    shouldRefresh: () => false,
  })

  // Verify: a cache the caller calls fresh is served as-is — the remote value
  // is never consulted
  expect(result).toMatchInlineSnapshot(`
    {
      "id": "space-1",
      "name": "cached space",
    }
  `)
})

it('refreshes the cached document when shouldRefresh says so', async () => {
  await set(await openStore(), 'space-1', {
    data: { name: 'cached space' },
    meta: { cachedAt: 1 },
  })
  state.remote = { name: 'remote space' }

  const getDocWithCache = createGetDocWithCache(createDependencies())

  const result = await getDocWithCache({
    ...baseOptions(),
    shouldRefresh: () => true,
  })

  // Verify: the stale entry is replaced by the fetched one rather than served
  expect(result).toMatchInlineSnapshot(`
    {
      "id": "space-1",
      "name": "remote space",
    }
  `)
})

it('treats a document with no refresh policy as always stale', async () => {
  await set(await openStore(), 'space-1', {
    data: { name: 'cached space' },
    meta: { cachedAt: 1 },
  })
  state.remote = { name: 'remote space' }

  const getDocWithCache = createGetDocWithCache(createDependencies())

  const result = await getDocWithCache(baseOptions())

  // Verify: without shouldRefresh the cache is a fallback, not an answer — it
  // refreshes whenever online
  expect(result).toMatchInlineSnapshot(`
    {
      "id": "space-1",
      "name": "remote space",
    }
  `)
})

it('drops the cached entry when the document is gone from the backend', async () => {
  await set(await openStore(), 'space-1', {
    data: { name: 'cached space' },
    meta: { cachedAt: 1 },
  })
  state.remote = undefined

  const getDocWithCache = createGetDocWithCache(createDependencies())

  const result = await getDocWithCache(baseOptions())

  const cached = await get<CachedDocument<DocumentData>>(
    await openStore(),
    'space-1',
  )

  // Verify: a confirmed deletion purges the saved copy and reports absence, so
  // the next read does not resurrect it
  expect(result).toBeUndefined()
  expect(cached).toBeUndefined()
})

it('serves the cached document while offline', async () => {
  vi.stubGlobal('navigator', { onLine: false })
  await set(await openStore(), 'space-1', {
    data: { name: 'cached space' },
    meta: { cachedAt: 1 },
  })

  const getDocWithCache = createGetDocWithCache(createDependencies())

  const result = await getDocWithCache(baseOptions())

  // Verify: offline reads fall back to the saved copy rather than failing
  expect(result).toMatchInlineSnapshot(`
    {
      "id": "space-1",
      "name": "cached space",
    }
  `)
})

it('treats the emulator as online even when the browser reports offline', async () => {
  vi.stubGlobal('navigator', { onLine: false })
  state.remote = { name: 'A space' }

  const getDocWithCache = createGetDocWithCache(createDependencies())

  const result = await getDocWithCache({ ...baseOptions(), inEmulator: true })

  // Verify: the emulator flag overrides navigator.onLine, so local development
  // against a stopped network still reaches the emulator
  expect(result).toMatchInlineSnapshot(`
    {
      "id": "space-1",
      "name": "A space",
    }
  `)
})

it('recovers when the store is wiped before the first cache read', async () => {
  vi.useFakeTimers()
  state.remote = { name: 'A space' }
  wipeStoreOnNextOpen()

  const getDocWithCache = createGetDocWithCache(createDependencies())

  const result = await getDocWithCache(baseOptions())

  // Verify that a wipe landing before the first cache read is recovered from
  // at once
  expect(result).toEqual({ id: 'space-1', name: 'A space' })
  expect(vi.getTimerCount()).toEqual(0)

  const cached = await get<CachedDocument<DocumentData>>(
    await openStore(),
    'space-1',
  )

  // Verify that the write went through the reopened store, so the document is
  // there for the next read
  expect(cached?.data).toEqual({ name: 'A space' })
})

it('recovers when the store is wiped between the cache read and the write', async () => {
  vi.useFakeTimers()
  state.remote = { name: 'A space' }

  let fetches = 0

  const getDocWithCache = createGetDocWithCache(createDependencies())

  const result = await getDocWithCache({
    ...baseOptions(),
    getRef: async () => {
      fetches += 1

      // getRef runs inside the fetch, after the cache read and before the
      // write, so wiping here lands the reset between the two.
      await simulateStoreReset(await openStore())

      return {} as DocumentReference
    },
  })

  // Verify that the document comes back from the one fetch that was made
  expect(result).toEqual({ id: 'space-1', name: 'A space' })
  expect(fetches).toEqual(1)
  expect(vi.getTimerCount()).toEqual(0)

  const readCached = async () =>
    get<CachedDocument<DocumentData>>(await openStore(), 'space-1')

  // Verify that the write the wipe invalidated was not repeated
  expect(await readCached()).toBeUndefined()

  await getDocWithCache(baseOptions())

  // Verify that the next call fetches and caches as usual
  expect((await readCached())?.data).toEqual({ name: 'A space' })
})

it('fetches once when the store is wiped on every open', async () => {
  vi.useFakeTimers()
  state.remote = { name: 'A space' }
  wipeStoreOnEveryOpen()

  let fetches = 0

  const getDocWithCache = createGetDocWithCache(createDependencies())

  const result = await getDocWithCache({
    ...baseOptions(),
    getRef: () => {
      fetches += 1

      return getRef()
    },
  })

  // Verify that a store that can never be used costs nothing but the cache
  expect(result).toEqual({ id: 'space-1', name: 'A space' })
  expect(fetches).toEqual(1)
  expect(vi.getTimerCount()).toEqual(0)
})

it.each([
  ['online', true],
  ['offline', false],
])(
  'serves the document another tab cached after winning the open while %s',
  async (_, onLine) => {
    vi.useFakeTimers()
    vi.stubGlobal('navigator', { onLine })
    state.remote = { name: 'remote space' }
    loseRaceOnNextOpen()

    let fetches = 0

    const getDocWithCache = createGetDocWithCache(createDependencies())

    const result = await getDocWithCache({
      ...baseOptions(),
      shouldRefresh: () => false,
      getRef: () => {
        fetches += 1

        return getRef()
      },
    })

    // Verify that losing the open race is not mistaken for an empty cache,
    // which offline would fail the read outright
    expect(result).toEqual({ id: 'space-1', name: 'cached space' })
    expect(fetches).toEqual(0)
    expect(vi.getTimerCount()).toEqual(0)
  },
)

it('recovers three concurrent reads issued after a wipe', async () => {
  vi.useFakeTimers()
  state.remote = { name: 'A space' }

  await simulateStoreReset(await openStore())

  // Vitest hands the real module to all but the first of concurrent dynamic
  // imports of one that has not loaded yet, so the mock is loaded up front.
  await import('firebase/firestore/lite')

  // getsetdel samples Date.now() only after awaiting its inventory read, so
  // three concurrent opens sample it in turn. Distinct values make them race
  // for the inventory entry, which leaves two of them holding a token the
  // store no longer matches, the way a real fan-out after a wipe does.
  let creation = Date.now()

  vi.spyOn(Date, 'now').mockImplementation(() => {
    creation += 1

    return creation
  })

  let fetches = 0

  const getDocWithCache = createGetDocWithCache(createDependencies())

  // The losers reopen at once, before the winner has cached anything, so they
  // have nothing to serve and join the request the winner is making.
  const options = {
    ...baseOptions(),
    shouldRefresh: () => false,
    getRef: () => {
      fetches += 1

      return getRef()
    },
  }

  const results = await Promise.all([
    getDocWithCache(options),
    getDocWithCache(options),
    getDocWithCache(options),
  ])

  const expected = { id: 'space-1', name: 'A space' }

  // Verify that a fan-out onto a wiped store converges on the store the
  // winning open created, at one fetch between them
  expect(results).toEqual([expected, expected, expected])
  expect(fetches).toEqual(1)
  expect(vi.getTimerCount()).toEqual(0)
})

it.each([
  ['online', true],
  ['offline', false],
])('propagates a reset raised by shouldRefresh while %s', async (_, onLine) => {
  vi.stubGlobal('navigator', { onLine })
  await set(await openStore(), 'space-1', {
    data: { name: 'cached space' },
    meta: { cachedAt: 1 },
  })

  const resetError = new GetSetDelResetError('other store', 'store reset')
  let runs = 0

  const getDocWithCache = createGetDocWithCache(createDependencies())

  const failing = getDocWithCache({
    ...baseOptions(),
    shouldRefresh: () => {
      runs += 1

      throw resetError
    },
  })

  // Verify that a reset of some other store the caller uses arrives as is,
  // after a single run, and does not discard the saved document
  await expect(failing).rejects.toBe(resetError)
  expect(runs).toEqual(1)
})

it.each([
  ['cached', false],
  ['fetched', true],
])(
  'keeps the Firestore id over an id field of a %s document',
  async (_, refresh) => {
    state.remote = { id: 'x' }
    await set(await openStore(), 'space-1', {
      data: { id: 'x' },
      meta: { cachedAt: 1 },
    })

    const getDocWithCache = createGetDocWithCache(createDependencies())

    const result = await getDocWithCache({
      ...baseOptions(),
      shouldRefresh: () => refresh,
    })

    expect(result).toEqual({ id: 'space-1' })
  },
)

it('makes its own request when the one it joined fails', async () => {
  vi.useFakeTimers()
  state.remote = { name: 'A space' }
  await import('firebase/firestore/lite')

  const getDocWithCache = createGetDocWithCache(createDependencies())
  const refError = new Error('no ref')
  let rejectRef: ((error: Error) => void) | undefined
  let fetches = 0

  const loser = {
    ...baseOptions(),
    getRef: () => {
      fetches += 1

      return getRef()
    },
  }

  wipeStoreOnNextOpen()

  const losing = getDocWithCache(loser)
  const winning = getDocWithCache({
    ...baseOptions(),
    getRef: () =>
      new Promise<DocumentReference>((_, reject) => {
        rejectRef = reject
      }),
  })
  const winningFailure = expect(winning).rejects.toBe(refError)

  await vi.waitFor(() => {
    expect(rejectRef).toBeDefined()
  })
  rejectRef?.(refError)

  // Verify that the failure reaches only the read that made the request
  await winningFailure
  expect(await losing).toEqual({ id: 'space-1', name: 'A space' })
  expect(fetches).toEqual(1)
})

it('does not join a request made before its own call started', async () => {
  vi.useFakeTimers()
  state.remote = { name: 'A space' }
  await import('firebase/firestore/lite')

  const getDocWithCache = createGetDocWithCache(createDependencies())
  let resolveRef: ((ref: DocumentReference) => void) | undefined
  let fetches = 0

  const earlier = getDocWithCache({
    ...baseOptions(),
    getRef: () =>
      new Promise<DocumentReference>((resolve) => {
        resolveRef = resolve
      }),
  })

  await vi.waitFor(() => {
    expect(resolveRef).toBeDefined()
  })

  wipeStoreOnNextOpen()

  const later = await getDocWithCache({
    ...baseOptions(),
    getRef: () => {
      fetches += 1

      return getRef()
    },
  })

  // Verify that a read does not get an answer older than its own call, even
  // after a reset
  expect(later).toEqual({ id: 'space-1', name: 'A space' })
  expect(fetches).toEqual(1)

  resolveRef?.({} as DocumentReference)
  await earlier
})
