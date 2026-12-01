import type { DocumentData } from 'firebase/firestore/lite'
import {
  createStore,
  getMeta,
  type GetSetDelStoreToken,
  keys,
  setMany,
} from 'getsetdel'
import { beforeEach, expect, it, vi } from 'vitest'
import { clear as idbClear } from 'idb-keyval'
import { simulateStoreReset } from '../../__mocks__/getsetdel/index.js'
import type { CachedDocument } from '../types.js'
import { saveSyncedDocuments } from './saveSyncedDocuments.js'

vi.mock('getsetdel')

const createDocument = (id: string): [string, CachedDocument<DocumentData>] => [
  id,
  { data: { name: id }, meta: { cachedAt: 1 } },
]

let caseCount = 0
let storeToken: GetSetDelStoreToken

const openStore = () =>
  createStore({ name: `save-synced-${String(caseCount)}`, version: 1 })

/** Ids the store holds when opened anew, as the next read would. */
const storedIds = async () => keys(await openStore())

/** Empties the data on the next write, as a wipe in progress in another tab. */
const emptyDataBeforeNextWrite = () => {
  vi.mocked(setMany).mockImplementationOnce(async (token, documents) => {
    await idbClear(token.store)

    return setMany(token, documents)
  })
}

beforeEach(async () => {
  caseCount += 1
  storeToken = await openStore()
})

it('saves the documents and the sync time', async () => {
  await setMany(storeToken, [createDocument('entry-1')])

  await saveSyncedDocuments({
    storeToken,
    documents: [createDocument('entry-2')],
    heldIds: ['entry-1'],
    syncedAt: 5,
  })

  expect(await storedIds()).toEqual(['entry-1', 'entry-2'])
  expect(await getMeta(storeToken)).toEqual({ syncedAt: 5 })
})

it('records the sync time when nothing was fetched', async () => {
  await setMany(storeToken, [createDocument('entry-1')])

  await saveSyncedDocuments({
    storeToken,
    documents: [],
    heldIds: ['entry-1'],
    syncedAt: 5,
  })

  expect(await storedIds()).toEqual(['entry-1'])
  expect(await getMeta(storeToken)).toEqual({ syncedAt: 5 })
})

it('records nothing for an empty collection', async () => {
  await saveSyncedDocuments({
    storeToken,
    documents: [],
    heldIds: [],
    syncedAt: 5,
  })

  expect(await getMeta(storeToken)).toBeUndefined()
})

it('leaves a store that reset before the write alone', async () => {
  await simulateStoreReset(storeToken)

  await saveSyncedDocuments({
    storeToken,
    documents: [createDocument('entry-2')],
    heldIds: ['entry-1'],
    syncedAt: 5,
  })

  expect(await storedIds()).toEqual([])
})

it('clears documents written while the data was being wiped', async () => {
  await setMany(storeToken, [createDocument('entry-1')])
  emptyDataBeforeNextWrite()

  await saveSyncedDocuments({
    storeToken,
    documents: [createDocument('entry-2')],
    heldIds: ['entry-1'],
    syncedAt: 5,
  })

  // Verify that entry-2 is not left to hide the lost entry-1 from later queries
  expect(await storedIds()).toEqual([])
})

it('clears documents written just before the store entry was deleted', async () => {
  await setMany(storeToken, [createDocument('entry-1')])
  vi.mocked(setMany).mockImplementationOnce(async (token, documents) => {
    await simulateStoreReset(token)
    await idbClear(token.store)

    const { setMany: idbSetMany } = await import('idb-keyval')

    await idbSetMany(documents, token.store)
  })

  await saveSyncedDocuments({
    storeToken,
    documents: [createDocument('entry-2')],
    heldIds: ['entry-1'],
    syncedAt: 5,
  })

  expect(await storedIds()).toEqual([])
})

it('keeps a full write made while the data was being wiped', async () => {
  await setMany(storeToken, [createDocument('entry-1')])
  emptyDataBeforeNextWrite()

  await saveSyncedDocuments({
    storeToken,
    documents: [createDocument('entry-1'), createDocument('entry-2')],
    heldIds: ['entry-1'],
    syncedAt: 5,
  })

  // Verify that a write that covers everything held is complete as it is
  expect(await storedIds()).toEqual(['entry-1', 'entry-2'])
})

it('propagates a write error that is not a reset', async () => {
  const storeError = new Error('IndexedDB is unavailable')

  vi.mocked(setMany).mockRejectedValueOnce(storeError)

  await expect(
    saveSyncedDocuments({
      storeToken,
      documents: [createDocument('entry-1')],
      heldIds: [],
      syncedAt: 5,
    }),
  ).rejects.toBe(storeError)
})
