# Optional Nightbot self-hosting — implementation contract

Status: design specification; not yet implemented. This branch must not be deployed as a working Nightbot integration until endpoints, tests, and auth isolation are complete.

## Installation modes

- `disabled` (default): no Nightbot routes, jobs, or provider requests.
- `integrated`: one RLAPI server runs core API and optional Nightbot HTTP routes. It may use the existing authenticated session with strict low-priority budgets; a second Epic account is **not** mandatory.
- `isolated`: Nightbot runs on a separate RLAPI instance with its own Epic account, token store, request limits and cache; primary API is unaffected by secondary process failures.

A separate Epic account does not require a separate server. Two authenticated sessions in one process require independent state and must not overwrite one another's refresh tokens. Do not assume multiple accounts bypass upstream rate limits.

## Proposed configuration (not yet supported)

```env
NIGHTBOT_ENABLED=false
NIGHTBOT_MODE=integrated
NIGHTBOT_PUBLIC_BASE_URL=
NIGHTBOT_ADMIN_SECRET=
NIGHTBOT_STATS_CACHE_TTL_SECONDS=60
NIGHTBOT_MAX_UPSTREAM_REQUESTS_PER_MINUTE=20
NIGHTBOT_MAX_CONCURRENT_UPSTREAM_REQUESTS=3
```

Keep credentials in environment variables or a secret manager, never in checked-in examples. For isolated mode, use a different auth store and second account. Never reuse the primary auth bridge or saved refresh token.

## Public UX

1. Enter Rocket League username/platform.
2. Resolve to a **verified stable player ID**; do not infer IDs from unverified names.
3. Select playlist and customizable output.
4. Generate a Nightbot `!addcom` command and a private template-edit URL.
5. Nightbot requests a public read-only command endpoint. Cached verified stats are served when possible; stale data must be labeled or safely omitted.

No streamer account, Epic OAuth, or Nightbot OAuth is required for the generator. Users must still have permission to add commands to their own Nightbot channel.

## Security and operations

- Only the deployment administrator may suspend, reactivate, or revoke tokens. A private template-edit link does **not** confer moderation privileges.
- Treat channel metadata as reported identity, not verified ownership; track per-channel usage and last-seen timestamps accordingly.
- Hash issued command tokens at rest, rate-limit all public endpoints, avoid logging credentials, and validate template placeholders.
- Keep main-site traffic higher priority than Nightbot in integrated mode.
- Provide health/readiness checks for auth, verified player resolution, and stats. Disable command creation when required providers are unavailable.
- Require persistent storage for command configuration and token state; avoid relying on process memory for durable data.
- No production deploy until independent-account auth, player lookup, command generation, cache, quotas, and admin controls pass integration tests.

## Compatibility goal

The existing Cloudflare Nightbot Worker may be hosted separately or served behind the same domain. Self-hosting must not require Cloudflare specifically: support a built-in HTTP adapter and a configurable external Worker endpoint, with equivalent security checks.
