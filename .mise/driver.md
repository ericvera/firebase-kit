## Hands-off

on

## Minor findings

1. **minor** packages/firebase-kit-client/src/firestore/internal/getDocsWithCache.ts (the `ignoreStoreReset` calls around `delMany` and `setMany`) — after another tab wipes the store mid-call, `cachedDocuments` read before the wipe are still merged into the result. goals.md `## Decisions` deliberately chooses this. The implementer found okven clears stores on logout (/Users/eric/Code/okven/hosting/app.vue:67 and useAttributionDocumentsStore.ts:264 `clearAll`), and that store's getDocsWithCache call (line 160) could return pre-wipe documents if logout lands mid-call. No code change, since the alternative contradicts the fetch-once decision. Needs an owner decision.
2. **minor** (pre-existing, out of scope per goals.md) packages/firebase-kit-client/src/firestore/internal/storeResets.ts:50 (same at 30) — a raw IndexedDB `DOMException` still rejects the call. No change under current scope.
3. **minor** CLAUDE.md:5 — em-dash and semicolon in prose break the rule added in this range. Outside the fix scope, left unfixed.
