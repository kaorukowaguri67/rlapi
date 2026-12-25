# Authentication incident and rollout checklist

- [x] Dec 21 UTC. Render startup at 10:56:29, websocket replacement at 10:56:31, duplicate login, lease and refresh failures, then device authorization. Subsequent public health returned authenticated. Neither the competing client nor token invalidation cause is established.
- [x] Confirm mmr-api-v2 suspended. Keep it suspended.
- [x] Exercise ownership contention, expiry, and delayed writes locally.
- [ ] Verify CI, Worker deployment and Render handoff separately.
- [ ] Verify history retention and freshness, build signals, PWA, monitoring and backup receipts, Nightbot isolation and replay telemetry.

## Release sequence

Use docs/mission-progress.md for current blockers and known-good versions. Never trigger an unfenced rolling deployment as a rehearsal.

1. Verify isolated account separation, actual socket transfer, backup recovery and rollback access. Record the current Worker version, bindings, cron triggers, D1 identity and Render deployment. Stop on drift or if a secondary service could use the account.
2. Release the compatible Worker first. Keep existing secrets and bindings. Verify legacy health, fresh data and scheduled collection before advancing. If these regress, revert to the recorded Worker version while all clients are still legacy.
3. Before switching Render, prove a drain path that prevents legacy login overlap and keeps live traffic served. If unavailable, hold. Only after rehearsal, use PSYNET_SESSION_LEASE=1 on participating new processes. Verify a single owner through multiple renewals, no replacements, authenticated health, fresh skills, all three leaderboards and advancing D1 confirmations. Use the public monitor and read-only collector checks. A crash may delay takeover by 120 seconds. A crash between Epic rotation and durable commit may still require manual recovery.
4. If a fenced client has started, keep the compatible Worker while draining enabled processes. Confirm sockets closed and both lease rows released or expired before restoring one known-good legacy process. Never delete locks. Revert the Worker only after all fenced clients are gone. Verify the same health checks. Never restore old credentials from a historical backup as a handoff mechanism.

## Other evidence

D1 on Dec 21 confirmed playlists 10, 11 and 13 at 12:04:35 UTC. Stored counts were 35, 88 and 32. Confirmation time differs from the time of the last MMR change. The backup receipt handler rejects bad credentials with 401. Inspect edge events and workflow classification before attributing 403 to credentials.
