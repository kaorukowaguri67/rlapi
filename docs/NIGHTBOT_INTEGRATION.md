# Optional Nightbot integration

Keep production disabled. This branch integrates the generator and command API under
`/nightbot/` in the existing Worker. The source for the initial adapters, UI,
migrations and tests was `kaorukowaguri67/rl-nightbot@424396c`. The separate
management page is excluded. No user registration, OAuth or ownership check is
required. A verified player ID confirms a profile exists, not who submitted it.

## Isolated staging

1. Use a disposable staging API and a separate D1 database. The checked-in
   primary Worker config binds production resources. Never run remote migrations
   or previews against that config. From `cloudflare/nightbot` use Wrangler 4
   with `-c wrangler.preview.jsonc`. The preview entry point excludes site routes,
   scheduled handlers, production bindings and public preview URLs.
2. Run `wrangler d1 migrations apply NIGHTBOT_DB --local -c wrangler.preview.jsonc`
   and `wrangler dev --local -c wrangler.preview.jsonc`. Open `/nightbot/`.
   Remote staging requires an authorized staging D1 ID in a private config copy
   and a private route. Back up any existing staging database first. Before
   upgrading from migration 4, check for duplicate live rows with
   `SELECT player_platform,lower(player_id),count(*) FROM commands WHERE state!='revoked' GROUP BY 1,2 HAVING count(*)>1`.
   Resolve duplicates through owner review before migration 5.
3. Give the staging Go service a separate, owner-authorized Epic device using
   `NIGHTBOT_EPIC_ACCOUNT_ID`, `NIGHTBOT_EPIC_DEVICE_ID` and
   `NIGHTBOT_EPIC_DEVICE_SECRET`. Store these in the host secret manager.
   The broker obtains fresh EGS and EOS tokens on demand after restart or
   expiry. Access and exchange tokens stay in process memory. A revoked device
   needs owner reauthorization. Static access tokens and shared RPC flags do
   not enable the handlers. The service reads the primary account ID and
   refresh status under short nonblocking locks. No network call holds them.
   An unknown or matching primary identity fails closed. A slow initial login
   can exceed the Worker timeout. Verify a subsequent request before rollout.
4. Set `NIGHTBOT_ENABLED=true` on the staging Go service. Configure independent
   random bearer secrets of at least 32 characters. Use the following mapping.

| Worker secret | Go secret | HTTPS POST endpoint |
| --- | --- | --- |
| IDENTITY_RESOLVER_KEY | NIGHTBOT_IDENTITY_KEY | /internal/nightbot/identity |
| STATS_SERVICE_KEY | NIGHTBOT_STATS_KEY | /internal/nightbot/stats |

Set `IDENTITY_RESOLVER_URL` and `STATS_SERVICE_URL` to those full staging URLs.
Restrict origin ingress to the trusted Worker. Set a separate `ADMIN_API_KEY`,
`NIGHTBOT_SUPPORT_EMAIL` for disputes and `PUBLIC_COMMAND_ORIGIN` to the HTTPS
website origin. Never put secrets in browser assets, terminal history, logs
or committed config. Redact command paths in access logs.

5. Verify device authorization, directory permissions and a known Epic display
   name against the returned account ID and PsyNet profile. Steam requires a
   numeric profile link. Test restart, expiry, unauthorized device, outages,
   primary site latency, command suspension and recovery on staging. Enable
   `COMMAND_SERVING_ENABLED=true` before `ENABLE_CREATION=true` only in staging.

## Owner operations

All routes below are relative to `/nightbot/api/admin/` and require the owner
bearer. Use GET `commands?page=0` for token hashes. Channel labels are untrusted.

| POST route | JSON fields |
| --- | --- |
| account | platform, canonical lowercase id, restricted and vip booleans |
| commands/state | token_hash, state (active, suspended or revoked), optional reason and duration_seconds |
| alias | token_hash and alias (3–32 lowercase letters, digits, underscores or hyphens) |

Restrictions block creation and serving. Revocation is permanent for that token.
Aliases use `/nightbot/c/<alias>` and share token state and counters. VIP changes
the per-command minute allowance from 30 to 90. All cache misses and identity
requests share one D1 budget of 20 units per fixed minute and three
slots. A single Go broker serializes RPC access. Epic name verification reserves two units for directory and profile calls. Other
requests reserve one. Login exchanges are separate. Validate provider
limits and shared website headroom before enabling real traffic. Never distribute
traffic across accounts to circumvent limits. Monitor D1 writes and Worker
requests against free allowances. Local mocks cannot establish free-tier capacity.

## Verification and rollback

Run `go test -race ./...`, `go vet ./...`, `go build ./...` and Node 24
`node --test cloudflare/*.test.mjs cloudflare/nightbot/tests/*.ts`.
The SQLite tests exercise five scenarios at 100, 1,000 and 10,000 operations
each in batches of 50. They measure adapter behavior without provider calls.
Run `wrangler deploy --dry-run -c wrangler.preview.jsonc` from the Nightbot folder.

Disable creation, then command serving, then both Nightbot feature flags.
Restore the previous Worker and Go revisions as needed. Retain the separate
database and owner decisions. Never roll back to code that serves commands
without checking restrictions. Restore backups only to an isolated database
and reconcile revocations before reopening traffic.
