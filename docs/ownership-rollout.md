# Authentication incident and rollout checklist

- [x] Dec 21 UTC. Render startup at 10:56:29, websocket replacement at 10:56:31, duplicate login, lease and refresh failures, then device authorization. Subsequent public health returned authenticated. Neither the competing client nor token invalidation cause is established.
- [x] Confirm mmr-api-v2 suspended. Keep it suspended.
- [x] Exercise ownership contention, expiry, and delayed writes locally.
- [ ] Verify CI, Worker deployment and Render handoff separately.
- [ ] Verify history retention and freshness, build signals, PWA, monitoring and backup receipts, Nightbot isolation and replay telemetry.

## Release sequence

1. Deploy the Worker first. Confirm the production lock table permits id 2. Row 1 still protects token rotation. With no live owner, legacy calls continue to work.
2. Ship Render with PSYNET_SESSION_LEASE unset. Verify the authenticated health response and a fresh stats sample. Before enabling, arrange a controlled cutover with no legacy processes able to log in. An older binary can ignore the session lock. Keep secondary services suspended.
3. Enable PSYNET_SESSION_LEASE=1 on all participants in the same credential store. Each store represents a single account. Verify one session, successful renewals and unchanged duplicate-login counts. During shutdown, drain requests, flush pending credentials, close the socket and then release. A crash can delay takeover by 120 seconds. An interrupted Epic rotation before durable commit can still require manual recovery.
4. Roll back by draining enabled owners first and allowing leases to expire before restoring one legacy process. Leave the Worker compatible. Never delete a live lock. If manual recovery is necessary, use the protected /auth/manage page with the original account and check /health after completion.

## Other evidence

D1 on Dec 21 confirmed playlists 10, 11 and 13 at 12:04:35 UTC. Stored counts were 35, 88 and 32. Confirmation time differs from the time of the last MMR change. The backup receipt handler rejects bad credentials with 401. Inspect edge events and workflow classification before attributing 403 to credentials.
