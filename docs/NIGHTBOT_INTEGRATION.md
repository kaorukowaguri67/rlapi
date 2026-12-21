# Nightbot integration (development only)

This document describes the optional Nightbot bridge on `feature/optional-nightbot-selfhost`. It is **not** an instruction to enable production traffic.

## Current boundaries

- The main Go API registers `POST /internal/nightbot/identity` and `POST /internal/nightbot/stats` only when `NIGHTBOT_ENABLED=true`. The two independent bearer keys (`NIGHTBOT_IDENTITY_KEY` and `NIGHTBOT_STATS_KEY`) must each contain at least 32 characters. Keep both server-side and do not embed them in browser code.
- Identity lookup accepts 32-hex Epic Account IDs or Steam64 IDs, and checks the returned profile. Epic display names and Steam vanity URLs currently return HTTP 503 rather than inventing an identity. Do not enable a public generator that promises those forms until verified resolution exists.
- Stats responses contain only verified current playlist MMR/rank values. Historical peaks must not be synthesized.
- The Go bridge has a per-process 3-request concurrency limit and 20-request/minute limit. A busy main application mutex causes immediate HTTP 429 with `Retry-After: 2`, instead of waiting in a queue.
- **Important:** an admitted Nightbot request still holds the application's main mutex while calling the authenticated PsyNet RPC. `TryLock` prevents queueing but does **not** guarantee main-site priority or separate accounts. A production-ready design requires isolation or an independently safe shared cache/connection model.
- The separate `rl-nightbot` Cloudflare Worker is a temporary source repository. Its generator, D1 tokens, reported-channel counters, and admin APIs must ultimately be integrated into the existing `rlapi` website. Do not deploy a separate public Nightbot website as the final product.
- The Worker must apply distributed quotas, cache verified stats, and use an independently configured service credential. No assumption that multiple Epic accounts bypass upstream rate limits is valid.
- Only the website owner can suspend, reactivate, or revoke tokens. Streamers need no signup, OAuth, or private token-control URL. The temporary Worker's `/manage` route must be redesigned before launch to remove streamer-side management powers.
- `Nightbot-Channel` is unverified request metadata. It may be recorded for diagnostics, but it cannot establish ownership or authorize administrative operations.

## Safe integration sequence

1. Keep `NIGHTBOT_ENABLED` unset on production until security review and load tests pass.
2. Resolve the temporary Worker's CI runner problem and run its TypeScript, unit, and dry-run build checks; an Actions failure with no runner and no steps is **not** evidence of a test assertion failure.
3. Implement and test a verified display-name/Steam vanity resolver, or clearly restrict the UI to stable IDs until those flows exist.
4. Move the Worker command generator, D1 schema, command endpoint, and owner-only admin API into the main website deployment while preserving the same origin and existing website routes.
5. Remove streamer-side command management secrets and UI. Keep customization at command creation; subsequent state changes belong to owner administration only.
6. Isolate Nightbot traffic from primary live API latency and recovery; validate overload, outages, token revocation, and automatic suspension expiry.
7. Verify D1 migrations, production secrets, real authenticated adapter behavior, and rollback on a staging environment before enabling creation.

## Required pre-release tests

- Main-site rank/history and authentication remain healthy during Nightbot traffic and when upstream is down.
- Nightbot requests never block the primary API mutex waiting for a slot; admitted RPC contention must also be eliminated or bounded with demonstrated latency tests.
- Invalid or unverifiable identities cannot issue command tokens.
- A suspended token resumes after its configured expiry; a revoked token never resumes.
- Owner actions require owner authentication. Client-reported channel headers cannot grant privileges.
- All token secrets remain out of logs, public APIs, and browser bundles.

## Shared PsyNet connection safety gate

Both `/internal/nightbot/identity` and `/internal/nightbot/stats` return HTTP 503 by default even if `NIGHTBOT_ENABLED=true`, because their current implementation uses the main website's authenticated `App.rpc` and mutex. This protects live traffic from optional Nightbot RPC calls. `NIGHTBOT_ALLOW_SHARED_RPC=true` is an explicit **development-only** escape hatch for isolated test environments; do not set it in production. A separately authenticated Nightbot RPC client/account or a verified cache-only adapter must replace the shared implementation before enabling the feature in production. This gate is not a completed isolation implementation.
