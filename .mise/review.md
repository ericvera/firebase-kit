# Review

- 01_01 store reset as a cache miss (7164393): `readThroughCache`, `getDocWithCache` and `getDocsWithCache` no longer retry, back off or throw the bare error. A read reset reopens the store once then counts as a miss, write and drop resets are ignored, and a reset from `openStore` fetches with no caching. Shared helpers are in `packages/firebase-kit-client/src/firestore/internal/storeResets.ts`. Verify with `yarn test:unit`, in the three `*WithCache`/`readThroughCache` test files, whose reset cases assert one fetch and no timer.
- Fix loop (773bbcc): `getDocsWithCache` no longer returns the stale cached copy of a document it has just removed. An older bug outside the original goals, found in review and fixed with a test that failed first. More store reset cases covered. Verify with `getDocsWithCache.test.ts`.
- Setup (55aa9f0), same branch: mise config moved to the 3.3.0 shape, conventions moved to `CLAUDE.md`, and `.claude/mise-checklist.md` deleted.

## Verification so far

After the fix loop, the checks and the client unit tests (284) pass. The emulator suite has not been re-run since then. The gate covers it.

## Open assumptions

- The Todoist task's secondary point (`cause`) is moot, because no wrapped error survives.
- Tests that asserted whole-read retries, or a cached result after a wipe during the fetch, changed to the new behavior. A lost `createStore` race still recovers, without the backoff.
- Public signatures stay, so this is a `fix` with no `BREAKING CHANGE` footer.
- Not verified on a real iOS webview.

## Minor findings

- NEEDS AN OWNER DECISION. When another tab wipes the store mid-call, `getDocsWithCache` still merges documents it read before the wipe into its result. okven clears stores on logout (`hosting/app.vue:67`, `useAttributionDocumentsStore.ts:264`), and that store's call (line 160) could return pre-wipe documents if logout lands mid-call. No code change, because the alternative contradicts the fetch-once decision.
- Pre-existing and out of scope: a raw IndexedDB `DOMException` still rejects the call (`storeResets.ts:30`, `:50`).
- `CLAUDE.md:5`, the mise guard line, has an em-dash and a semicolon, which break the prose rule this branch adds. Its wording is fixed by mise.
