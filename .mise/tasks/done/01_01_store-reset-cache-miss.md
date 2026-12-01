# 01_01 Treat a getsetdel store reset as a cache miss

## Goal

In `firebase-kit-client`, `readThroughCache` (and `getDocWithCache`, which is built on it) and `getDocsWithCache` must recover from a getsetdel store reset on their own. Today any `GetSetDelResetError` re-runs the whole read up to 3 times with a 1s, 2s, 4s backoff and then throws a bare `Error`. On webviews that evict IndexedDB that is a 7s stall and a crashed page.

After this task:

- There is no retry loop, backoff timer or final bare error in either function. No reset handling waits on a timer, and no reset makes the fetch run more than once per call.
- A reset while **reading** the cache reopens the store once, immediately, and reads again on the new token, which the rest of the call uses. A second read reset counts as a miss, and the call goes on to fetch.
- A reset while **writing to or dropping from** the cache is ignored and the result is returned. There is no reopen and no rewrite.
- A reset thrown by `openStore` (first open, or the reopen after a read reset) counts as a miss with no token. The call fetches and skips every cache write and drop. A failed open is not itself reopened.
- A reset raised by the caller's own fetch code (`fetch`, `getQuery`, `warmupQuery`, `shouldRemove`) reaches the caller unwrapped.
- Offline after a miss is unchanged: `ConnectivityError` from `readThroughCache`, `[]` from `getDocsWithCache`.
- Errors that are not `GetSetDelResetError` propagate unchanged.

## Files to modify/create

All under `packages/firebase-kit-client/`:

1. `src/firestore/internal/storeResets.ts` (new, internal, not exported from the package)
2. `src/firestore/internal/readThroughCache.ts`
3. `src/firestore/internal/getDocsWithCache.ts`
4. `src/firestore/internal/getDocWithCache.ts` (comment only)
5. `README.md` (one clause)

Tests: `readThroughCache.test.ts`, `getDocsWithCache.test.ts` and `getDocWithCache.test.ts`, in `src/firestore/internal/`.

## Background

No prior tasks. Facts about the code and library:

- getsetdel's `createStore` returns a token. `get`, `set`, `del`, `entries`, `setMany` and `delMany` check the token against an inventory first and throw `GetSetDelResetError` on a missing entry or a version, creation or tags mismatch. A dead token stays dead. Only a new `createStore` yields a usable one. Real `createStore` never throws this error, but `readThroughCache` is public and takes a caller-supplied `openStore`.
- `readThroughCache.ts:82-149` has one `try` around the whole sequence inside the retry loop. Store operations are `openStore` (line 91), `readCache` (93), `dropCache` (128) and `writeCache` (135).
- `getDocsWithCache.ts:44-206` is the same shape. Store operations are `createStore` (50), `entries` (58), `delMany` (100 and 158) and `setMany` (178).
- Per-operation `instanceof GetSetDelResetError` handling already exists in `subscribeWithCache.ts:310-320` and `336-351`. That file is out of scope. Do not change it.
- Public signatures stay. `ReadThroughCacheOptions` keeps its shape and only its doc comments change. This is a `fix` with no `BREAKING CHANGE` footer.
- Why write resets are not rewritten on a fresh store: after an incremental query `getDocsWithCache` holds only the new documents to write. Writing them to a wiped store would leave a partial cache whose newest timestamp hides the older documents from later incremental queries. Leaving the store empty makes the next call do a full fetch.

## Guides

None (the mise config has no Skills & guides).

## Implementation details

### `storeResets.ts`

Two exported helpers:

```ts
readStore<T>(
  openStore: () => Promise<GetSetDelStoreToken>,
  read: (storeToken: GetSetDelStoreToken) => Promise<T>,
): Promise<{ storeToken: GetSetDelStoreToken | undefined; cached: T | undefined }>

ignoreStoreReset(operation: () => Promise<void>): Promise<void>
```

`readStore` does this, at most twice:

1. Call `openStore`. On a reset, return `{ storeToken: undefined, cached: undefined }` at once. This must not return the first, dead token when it is the reopen that failed.
2. Call `read(storeToken)`. On success return both. On a first reset, go again. On a second, return `{ storeToken: <second token>, cached: undefined }`.

Any other error propagates. `ignoreStoreReset` swallows only `GetSetDelResetError`. Do not export either from any barrel.

### `readThroughCache.ts`

Get `{ storeToken, cached }` from `readStore(options.openStore, options.readCache)`, then keep the existing sequence, flattened out of the loop. Call `dropCache` only with `cached` and a `storeToken`, and `writeCache` only with a `storeToken`, each through `ignoreStoreReset`. `options.fetch()` keeps its existing inner catch and must not sit inside any reset handling. Delete the final throw.

Comments: the `openStore` doc (27-30) now says it is called once, and once more when reading the cache hits a store reset, and that a reset it throws counts as a miss with no cache write. Rewrite the paragraph at 66-70 and the comments at 85-90. Add to the outcomes list (72-80): store reset on read, reopen once then treat as a miss; store reset on write or drop, ignored.

### `getDocsWithCache.ts`

Remove the loop, the outer catch and the final throw, and dedent.

- `readStore(() => createStore({...}), (storeToken) => entries<CachedDocument<DBT>>(storeToken))`. A miss gives no entries (`cached ?? []`). Wrap only the `entries` call. The loop over the entries calls the caller's `shouldRemove`, whose reset must propagate.
- Both `delMany` calls and the `setMany` call run through `ignoreStoreReset`, and are skipped when there is no token.
- A reset at the first `delMany` keeps the documents already in memory, and the call carries on. `latestDocumentTimestamp` stays, so the fetch is still incremental, and the later writes on the same dead token are ignored too.
- The fetch `try`/`catch` for `ConnectivityError` stays as it is.

### `getDocWithCache.ts`

Update the comment at 44-45 ("so each attempt hands...") to say the store is reopened on each call, so a reopen after a reset yields a token the current store matches.

### `README.md`

Line 664-665 describes `stubStore` as taking "the store out of play for the retry-loop cases that need fake timers". This package has no such loop now. Reword to say it is for cases on fake timers that must not wait on a real store.

## Gotchas

- TypeScript narrowing: copy `data` to a `const` if a closure passed to `ignoreStoreReset` needs the non-undefined type.
- Under `vi.useFakeTimers()` `Date.now()` is frozen, so a store wiped and recreated gets the same `creation` and the dead token becomes valid again. Where a case wipes AND recreates, advance the time with `vi.setSystemTime` or stub `Date.now` between the two.
- Assert "no timer" by using fake timers, never advancing them, and checking `vi.getTimerCount()` is 0. A surviving backoff then hangs the case.
- `wipeStoreOnNextOpen` in `getDocWithCache.test.ts:59` cannot be called twice to wipe two opens. Its inner `createStore` call dequeues the second once-implementation. For "wiped on every open", capture `vi.mocked(createStore).getMockImplementation()` first and install a `mockImplementation` that calls the captured one and then `simulateStoreReset(token)`. Restore the captured implementation before reading the store back. `mockReset` restores it after each case.
- `failEntriesWith` faults only `entries`, on every call until `clearEntriesFault`. With it armed the rest of the call still works, so a miss followed by `setMany` on the live second token does write.
- For a reset between the read and the write or drop, call `simulateStoreReset(await openStore())` inside `getQuery` or `getRef` (pattern at `getDocWithCache.test.ts:320-334`). For the first `delMany`, wipe inside `shouldRemove` is impossible because it is synchronous. Wrap the shared mock's `delMany`, or wipe through a spied `entries`, after it has resolved its value.
- The shim at `src/__mocks__/getsetdel/index.ts` exports only `createStore` as a spy. If `delMany` or `entries` must be spied, make it a `vi.fn(mock.x)` the same way there (it is a test fixture, not a source file).
- Comment prose must not contain colons, semicolons or em-dashes. In tests, `vi.mock` sits directly below the imports, with `vi.hoisted` state above and every other declaration below (project CLAUDE.md).
- Do not edit `dist/` by hand.

## Verification

Write the regression tests first and see them fail on the unfixed code.

`readThroughCache.test.ts`, fake timers with none advanced and `vi.getTimerCount()` 0 in each reset case:

- Replace "retries the whole read after a store reset" (233). A read reset reopens once and reads on the second token. Fresh cache is served with 0 fetches. When the second read is stale or absent, the write goes through the second token.
- Replace "gives up after three store resets" (311). Every read resets, giving 2 opens, 2 reads, 1 fetch, and the fetched value.
- Replace "retries when opening the store is what raises the reset" (273). An open reset gives 1 fetch, no read, write or drop. The same holds when it is the reopen after a read reset that throws.
- A write reset returns the fetched value, 1 fetch, 1 open. A drop reset returns `undefined`, 1 fetch, 1 open.
- A `GetSetDelResetError` from `fetch` rejects with that same instance, after 1 fetch, with and without a cache.
- Offline with every read resetting rejects with `ConnectivityError`.
- A non-reset error from `openStore`, `readCache`, `writeCache` and `dropCache` each propagates.
- Rename "hands every cache closure the token from the attempt that called it" (211) to drop the word attempt, keeping its assertions.

`getDocsWithCache.test.ts`:

- Replace the cases at 335 and 363. One `entries` reset reopens and reads the cache. Every `entries` reset gives one full query (`getQuery(undefined)`, or `warmupQuery` when given) and the fetched documents.
- Wiped on every open gives 1 query, no timer, and resolves with the documents.
- Wiped during the fetch after an incremental query returns the merged documents with 1 query and leaves the store empty (no partial cache). The next call runs a full query and caches.
- Resets at the first `delMany`, the second `delMany` and `setMany` are each ignored with the documents returned and 1 query. The first `delMany` case still queries incrementally from the cached timestamp.
- A reset raised by each of `getQuery`, `warmupQuery` and `shouldRemove` (on a cached document and on a fetched one) rejects with that same instance after one run.
- Offline with every `entries` reset resolves to `[]`.

`getDocWithCache.test.ts`:

- "wiped before the first cache read" (281) keeps its cached-afterwards assertion and drops the timer advance.
- "wiped between the cache read and the write" (312) returns the document with 1 `getRef` call, and nothing is cached afterwards. A following call fetches and caches.
- Wiped on every open gives 1 fetch, no timer, resolves with the document.
- New: an open hands back a token another tab invalidated, with the document already stored in the recreated store. With `shouldRefresh: () => false` it is served with 0 fetches, and also when offline. This pins the recovery of a lost `createStore` race.
- "recovers three concurrent reads issued after a wipe" (355) still resolves all three with the document, with no timer advance. Losers now find nothing cached yet and fetch (a prototype saw 3 fetches, one each). Replace the comment at 375-378, which says the losers stay off the network, and add `await import('firebase/firestore/lite')` ahead of the reads so concurrent dynamic imports all get the mock.

Run, in order, all green: `yarn prettier --check .`, `yarn build`, `yarn lint`, then `yarn test` (from `/Users/eric/Code/firebase-kit`). Then check that `grep -nE "setTimeout|3 attempts|backoff" packages/firebase-kit-client/src/firestore/internal/{readThroughCache,getDocsWithCache}.ts` prints nothing.
