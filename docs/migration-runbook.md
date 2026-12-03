# Operations runbook

## Canary and rollback

1. Confirm the auction's locked position covers the route, the old route is configured as fallback and both routes have sufficient liquidity.
2. Start with a cumulative canary input cap and short-lived permits. Track quotes, settled outputs, route health and fallback events. Before raising the cap, inspect asset direction and policy version and issue updated permits.
3. On an unsafe route, call `setActive(route, false)` with the treasury account. That increments the version and denies pending primary swaps. Calls that explicitly include the configured fallback can still route under its own permit and policy. Pause the fallback too if the incident affects both.
4. Restore the primary only after checking the new commitment and pool measurements. Resume with a new permit for the current version.

## Indexing and notification recovery

Restart the worker with the same `STATE_PATH` and deployment settings. The saved finalized block cursor resumes indexing, and outstanding notification jobs retry with exponential backoff. Use one process per checkpoint. Keep a copy of the checkpoint when investigating missed notifications, and inspect `pendingNotifications` and worker errors.

For a generic webhook, compute hex HMAC-SHA256 over the exact bytes of `timestamp + "." + rawBody`. Compare to the `sha256=` digest in `x-depthcommit-signature` using a timing-safe comparison, check timestamp freshness, and persist the `idempotency-key` before accepting side effects. Each retry is signed again and carries the same event ID.


## Reorg recovery

The indexer checks block hashes before it advances the finalized cursor. If a stored hash changes, it rewinds to the last matching checkpoint and drops orphaned events and pending alerts before replaying. When none of the retained checkpoints match, it starts again at `START_BLOCK`. The worker waits until the replay reaches the finalized head before sending queued alerts. Recent deliveries that may have been affected are marked in the dashboard. Alerts that already reached an external channel cannot be recalled.
