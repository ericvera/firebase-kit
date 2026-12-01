[bug] treat a getsetdel store reset as a cache miss in firebase-kit-client. Full description in Todoist task 6hQwFw6GrjJHWJ4F, read it first. It was filed 2026-09-04, and commit 07b3725 (2026-09-18) since made readThroughCache open the store once per attempt, so check what of the cause still holds before proposing the fix. The retry loop, the 1s 2s 4s backoff and the bare final Error are still there, in both readThroughCache and getDocsWithCache.

## Todoist task 6hQwFw6GrjJHWJ4F (filed 2026-09-04, quoted)

Live crash on the public menu from WhatsApp's iOS in-app browser. Rollbar item 103: `Error: Failed to read through cache after 3 attempts` on the public menu page (UA WAiOS/2.26.33, iOS 26.5). Reported to Rollbar as an unclassified `unhandled-error` and crashes the page to error.vue.

**Cause.** `readThroughCache` (firebase-kit-client/dist/firestore/internal/readThroughCache.js:25-72) retries the whole read 3x on `GetSetDelResetError` with `2 ** attempt * 1000` backoff, then throws a bare Error. IndexedDB is routinely evicted in that webview, so the store token created by `createStore()` is dead by the time `get`/`set` runs, and all 3 attempts fail. The network was fine throughout.

**Fix.** Treat a store reset as a cache miss immediately rather than retrying: `GetSetDelResetError` out of `readCache` returns "no cache" and proceeds to `fetch`; out of `writeCache`/`dropCache` it is a no-op. The retry loop only pays off if the store returns within seconds, which it does not on an evicting webview.

Do NOT just change the final throw to a cacheless fallback — that keeps a 1s+2s+4s = 7s stall before the first network request on every load, and when it is `writeCache` that throws, each retry re-runs `fetch()` for 3 wasted callable invocations.

Apply the same treatment to `getDocsWithCache` (same file dir), which has the identical `'Failed to get and cache docs after 3 attempts'` throw.

**Secondary.** If any throw survives, attach the underlying `GetSetDelResetError` as `cause`. Without it, hosting's `resolveErrorType` cannot reach the error via `isIndexedDBConnectionError` (which walks the cause chain and already routes this class to a friendly reload prompt instead of a crash).

**Consumers unblocked in okven:** hosting/stores/usePublicOrderLocationStore.ts (readThroughCache) and hosting/stores/usePublicMenuStore.ts (getDocsWithCache). With this fix no app-side workaround is needed in okven.

Found while diagnosing the menu-availability bugs on branch fix/menu-availability (2026-09-04).

## Investigation

All paths are under /Users/eric/Code/firebase-kit/packages/firebase-kit-client/src/ unless absolute; `RTC`, `GDsC`, `GDC` = firestore/internal/{readThroughCache,getDocsWithCache,getDocWithCache}.ts. Tree unchanged.
1. REPRODUCED by a throwaway vitest suite on a scratch copy of HEAD (real getsetdel 3.0.0, idb-keyval mock, `simulateStoreReset`, fake timers). Wiped on every open: both `getDocWithCache` and `getDocsWithCache` reject with the bare Error, no `cause`, after 7000ms and 0 fetches. Wiped on every fetch: same, with 3 fetches. Wiped during the first fetch only: both recover, but after 1000ms and 2 fetches. Not reproduced on a real iOS webview.
2. ROOT CAUSE: one catch covers the whole cache-aside sequence, so any reset becomes a full retry (RTC:87,138-145; GDsC:45,196-203), then the bare throw (RTC:148; GDsC:206). Reset sources: RTC:93 (read), 128 (drop), 135 (write); GDsC:58 (`entries`), 100 and 158 (`delMany`), 178 (`setMany`).
3. STILL HOLDS after 07b3725: `openStore` per attempt (RTC:91; GDsC:50) fixed only the single-stale-token case. The goals' "all 3 attempts fail" now needs a fresh wipe on every attempt. The final 4s backoff still runs with no attempt after it (RTC:144; GDsC:202).
4. FIX A (as in goals): per-op catch on the same token, no loop. 0ms delay, one fetch, but a reset read leaves a dead token, so that call's write also no-ops and the next call refetches. A miss while offline yields `ConnectivityError` in RTC:102-107, but `[]` in GDsC:105-107 (existing empty-cache behavior).
5. FIX B: A plus one immediate re-open (no backoff) after a read or write reset, retrying only that cache op. Still one fetch; caches when the wipe was one-off, no-ops on a second reset. Keeps the "cached afterwards" assertions (line 11). FIX C (cacheless fallback at the final throw, or immediate retry of the whole read) is excluded by goals for C's stall, and whole-read retry re-fetches.
6. OPEN, `openStore` reset: goals do not cover it. getsetdel 3.0.0 `createStore` never throws `GetSetDelResetError` (/Users/eric/Code/firebase-kit/node_modules/getsetdel/dist/createStore.js:18-69; thrown only in dist/internal/checkStoreState.js:14-34), but RTC is public with caller-supplied `openStore` (RTC:31) and has a test for it (readThroughCache.test.ts:273). Treated as a miss, there is no token, so write/drop must be skipped; treated as a throw, the original error propagates (that satisfies "cause" trivially).
7. OPEN, `fetch` raising a reset (caller-supplied, RTC:114; in GDsC `getQuery`/`warmupQuery`/`shouldRemove`, 125-128,145): today retried. After A/B with per-op catches it propagates as the raw `GetSetDelResetError`. No wrapped throw need survive, so the Secondary may become moot.
8. GDsC subtlety: `entries` reset gives empty cache and undefined `latestDocumentTimestamp`, so `warmupQuery`/full `getQuery(undefined)` runs (GDsC:124-128), and `shouldRefresh` is bypassed (GDsC:110). A `delMany` reset at 100 happens after documents are in memory: either keep them and fetch incrementally (no-op semantics, goals' dropCache analogue; `setMany` on that stale token then no-ops too) or discard and full-fetch (miss semantics). With FIX B, re-opening and writing only the incremental docs (GDsC:162-178) into the wiped store would leave a PARTIAL cache whose newest timestamp hides older docs from later `getQuery(since)`. B in GDsC is safe only if it writes the merged set or the query was a full one. The same hazard applies to a `setMany` reset after an incremental query.
9. CONTRADICTION/SCOPE: goals blame "IndexedDB evicted", but only missing inventory or version/creation/tags mismatch yields the reset error (checkStoreState.js:16-34). Raw IndexedDB DOMExceptions from any store op, including open, bypass both catches and still propagate (RTC:139; GDsC:197). Goals address only resets. Goals' `dist/...:25-72` refs are outdated; source is RTC:82-149. `isIndexedDBConnectionError`/`resolveErrorType` are in okven, not here.
10. Offline nuance: a reset read can be a lost `createStore` race (creation mismatch), not data loss; today backoff and reopen recover the winner's data (getDocWithCache.test.ts:355). FIX A offline turns that into an immediate `ConnectivityError`/`[]`; FIX B keeps recovery.
11. EXISTING TESTS AFFECTED: readThroughCache.test.ts:174-ish "hands every closure the token from the attempt" (152), 174/235-271 "retries the whole read", 273, 311; getDocsWithCache.test.ts:335, 363; getDocWithCache.test.ts:281 and 312 (both assert the doc IS cached afterwards; A breaks them) and 355. Line 355 relies on losers re-reading the winner's cache: under A losers fetch at once, and its comment (375-378) says concurrent dynamic imports in one tick hit the real Firestore module.
12. REGRESSION TESTS BELONG in readThroughCache.test.ts (read/write/drop/open resets: fetch count 1, no timer), getDocsWithCache.test.ts (resets from `entries`, both `delMany` sites, `setMany`), getDocWithCache.test.ts (real wipe). `failEntriesWith` faults only `entries`; for write/delete use `simulateStoreReset` inside `getQuery`/`getRef`, pattern at getDocWithCache.test.ts:312-334, and `wipeStoreOnNextOpen` at 59.
13. PATTERNS: `instanceof GetSetDelResetError` per-op handling already exists in subscribeWithCache.ts:310-320 and 336-351 (calls `onReset`, no retry, not affected; no other retry loops). Comments/docs to update: RTC:27-30, 66-70, 72-80 (outcomes list), 85-90; GDsC:44, 201; GDC:44-45; README.md:664-665 (repo path /Users/eric/Code/firebase-kit/packages/firebase-kit-client/README.md, "retry-loop cases").
14. FILES TOUCHED: RTC, GDsC, GDC (comment only under A), their three test files, optionally README.md. Conventions: tests below imports per CLAUDE.md `vi.mock` rule; checklist rules 6-7 (no colons, semicolons or em-dashes in comment prose).
15. HARD TO UNDO: nothing in schema, migrations, money or repo-wide commands; cache writes are client IndexedDB only. Public API: `readThroughCache` is exposed on `FirestoreUtils` (firestore/createFirestoreUtils.ts:29,55); A and B keep the `ReadThroughCacheOptions` signature, so no BREAKING CHANGE footer is needed. If `openStore` is called more or fewer times, only its "once per attempt" doc contract (RTC:28) changes.

## Decisions

The owner expects the library to recover from a store reset on its own, with no reset of its own store reaching the caller. Where this section differs from the quoted Todoist task, this section wins.

- The retry loop, the backoff and the final bare error go away in both `readThroughCache` and `getDocsWithCache`. No reset handling waits on a timer, and no reset makes the fetch run more than once per call.
- A reset while reading the cache reopens the store once, at once, and reads again on the new token, which the rest of the call uses. A second reset counts as a miss and the call goes on to fetch.
- A reset while writing to or dropping from the cache is ignored and the result is returned. There is no reopen and rewrite, so `getDocsWithCache` never leaves a partial cache. A reset at the first `delMany` in `getDocsWithCache` keeps the documents already in memory, and the later `setMany` on the same token is ignored too. The next call refetches and caches.
- A reset thrown by the caller-supplied `openStore` of `readThroughCache` counts as a miss. The call fetches and skips every cache write and drop. That includes the reopen after a read reset.
- A reset raised by the caller's own fetch code (`fetch`, `getQuery`, `warmupQuery`, `shouldRemove`) reaches the caller unwrapped.
- Offline after a miss is unchanged: `ConnectivityError` from `readThroughCache`, an empty list from `getDocsWithCache`.
- Raw IndexedDB errors that are not `GetSetDelResetError` are out of scope and propagate unchanged. `subscribeWithCache` is out of scope.

## Bug record

- Repro: wipe the store on every open with `simulateStoreReset` and call `getDocWithCache` or `getDocsWithCache`. Both wait 7000ms under fake timers, fetch 0 times and reject with the bare error. Wipe it during every fetch and they fetch 3 times before rejecting.
- Expected: each call fetches once, with no timer, and resolves with the fetched data.
- Regression tests: `readThroughCache.test.ts`, `getDocsWithCache.test.ts` and `getDocWithCache.test.ts` in `packages/firebase-kit-client/src/firestore/internal/`.

## Assumptions

- The Todoist task's secondary point (`cause`) is moot, because no wrapped error survives.
- Existing tests that assert whole-read retries, or a cached result after a wipe during the fetch, change to the behavior above. The lost `createStore` race test (`getDocWithCache.test.ts` line 355) keeps its recovery, without the backoff.
- The comments and the client README lines that describe the retry loop are updated. Public signatures stay, so this is a `fix` with no `BREAKING CHANGE` footer.
- Not verified on a real iOS webview.

## Proposal

Issue: a store reset makes `readThroughCache` and `getDocsWithCache` stall up to 7s, refetch, and throw a bare error.
Fix: no retry loop. A read reset reopens once then counts as a miss, and write and drop resets are ignored, so each call fetches at most once.
Skips: spec and critic, since it fits one module with no API change.
