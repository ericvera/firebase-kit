## Stopped

Waits for: answer

We reproduced the bug on current main. Commit 07b3725 fixed only the case of one stale token, so a store wiped on every attempt still fails with the bare error. Wiped on every open, both functions wait 7s, never fetch, then throw the bare error with no `cause`. Wiped during every fetch, they fetch 3 times and still throw. Even a single wipe during the fetch costs 1s and a second fetch. This is reproduced with fake timers and simulated resets, not on a real iOS webview.

We will drop the retry loop, the backoff and the final bare error. Any document fetch runs once per call, and a reset while writing to or dropping from the cache is ignored. A reset raised by the caller's own fetch code would reach the caller unwrapped. We need your call on three points:

1. What should a store reset while reading the cache do?
   - a. Reopen the store once, with no delay, and read again. A second reset counts as a miss
   - b. Go straight to the fetch, as the task says. The call's result is then not cached
2. What should a reset thrown by the caller's own `openStore` in `readThroughCache` do? Our own `createStore` never throws one
   - a. Count as a miss, so fetch and skip caching
   - b. Reach the caller as the original error
3. Should raw IndexedDB errors, such as a lost database connection, also count as a miss? They skip the retry loop today and reach the caller unchanged
   - a. No, leave them as they are
   - b. Yes, treat them like a reset

Recommend: 1a,2a,3a (reply `rec` to take all). 1a because some resets are two page loads racing to create the store, and reopening finds the winner's data. Under 1b such a call made offline gets a connectivity error or an empty list even though the data is cached.

Once you answer, we write the final proposal for your approval and then build it.
