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
   scheduled handlers, production bindings and public preview URLs. The two
   bearer-protected auth bridge routes use the staging D1 database.
2. Run `wrangler d1 migrations apply NIGHTBOT_DB --local -c wrangler.preview.jsonc`
   and `wrangler dev --local -c wrangler.preview.jsonc`. Open `/nightbot/`.
   Remote staging uses the dedicated D1 ID in the preview config
   and requires a protected route for external testing. Back up any existing staging database first. Before
   upgrading from migration 4, check for duplicate live rows with
   `SELECT player_platform,lower(player_id),count(*) FROM commands WHERE state!='revoked' GROUP BY 1,2 HAVING count(*)>1`.
   Resolve duplicates through owner review before migration 5.
3. Use the owner EGS flow below for the separate Nightbot device.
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
optional `NIGHTBOT_SUPPORT_EMAIL` for disputes and `PUBLIC_COMMAND_ORIGIN` to the HTTPS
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

## Credentialed staging sequence

The existing Free Render service is `rlapi-nightbot` (Singapore). In Settings,
select branch `feature/optional-nightbot-selfhost`, Dockerfile `./Dockerfile`,
and keep auto-deploy off. Use `/health` only if it is verified on the deployed
revision. Confirm Environment has no linked production environment group.
The staging Worker and D1 are both named `rlapi-nightbot-preview`. Publish
through a protected staging hostname or enable its own workers.dev URL with
serving and creation disabled. Use account-scoped Workers Scripts Edit and D1
Edit for infrastructure, plus the zone's Workers Routes Edit permission if
assigning a zone route.

- Set a new random `AUTH_BRIDGE_SECRET` on both staging services and set
  Render `AUTH_BRIDGE_URL` to the staging Worker HTTPS origin for replay checks. Set a new Render `WEBADMIN_PASSWORD`.
- Configure the website account’s public ID as `PRIMARY_EPIC_ACCOUNT_ID`.
  Standalone staging uses no primary credentials, sessions or production stats
  API calls. Test the website side with mocks.
- Provision an authorized Epic device credential for the dedicated Nightbot
  account. Use the owner panel below. Static device variables are ignored.
  The credential must permit EGS device authentication, an EOS exchange and
  Epic account display-name lookup. If PsyNet needs a build override, configure
  `RL_GAME_VERSION`, `RL_FEATURE_SET` and `RL_BUILD_SECRET` together.
- Install fresh bridge and admin keys using the mapping above. Set
  `NIGHTBOT_ENABLED=true` on Render and the Worker, configure the two Render
  endpoint URLs, an optional monitored support email, and the staging Worker HTTPS origin.
  Keep both public switches off while testing via authenticated adapters.
- Resolve a known display name, check the returned stable Epic ID, and get stats
  for that ID. Repeat after Render restart and after actual token expiry. Check
  an unknown name, rejected device, and an unauthorized bridge request. Compare
  primary API success rates, auth state and latency before and throughout the
  small staging run. Only enable staging serving and creation for the final
  end-to-end smoke. Disable them again when finished.

## Free-tier sizing

The mock exercises caps and correctness with in-memory SQLite and batches of 50.
It does not measure Worker CPU, provider latency or production throughput.
Workers Free permits 100,000 requests/day and 10 ms CPU per invocation. D1 Free
permits 5M rows read and 100K rows written per day, shared across the account.
A successful warm command issues five SQL statements (two lookups, a quota
write and two usage writes). Three mutated rows give a ceiling of roughly
33,333 warm commands/day at zero other usage before index overhead. A rate-limited
command still writes one row. Cold traffic adds lease, slot, budget, cache and
cleanup mutations. Up to 28,800 upstream budget units/day can be admitted at
20/minute, or 14,400 Epic-name lookups if every unit is spent on names. These are
ceilings, not operating targets. At 10K warm commands/day reserve at least 30K
D1 writes before cold traffic, index overhead or existing site usage. Check
D1 row metrics and Worker CPU on staging before setting a launch volume.
Render Free provides 750 instance hours/month per workspace and sleeps after
15 idle minutes. One continuously active service consumes 720–744 hours in a
30–31 day month. Use staging intermittently with the existing services.
The 3.5-second stats and 4.5-second resolver deadlines can expire during a
Render wake-up or the initial Epic handshake. Warm staging manually through
a health check and avoid keep-alive traffic. Confirm free-tier egress and
workspace usage in the Render dashboard before any public rollout.

## Persistent controls and budget

Migration 7 defaults to emergency shutdown with all three service switches off.
Configure Render `NIGHTBOT_ADMIN_ORIGIN` with the staging Worker HTTPS origin and
`NIGHTBOT_ADMIN_API_KEY` with the staging Worker's `ADMIN_API_KEY`. Open
`/auth/nightbot?view=1` using the existing website admin credentials. The
generator, personal serving and public serving switches apply independently
under the environment ceilings. Emergency mode overrides all three. Switch
revisions and owner classifications are audited in D1. Use the admin command
inventory to find a token hash and classify an existing command as personal.
Public issuance and reported channel headers confer no owner privileges.

Command admissions update the existing command row and record the channel in
the same SQL statement. Exhausted token quotas perform zero row mutations.
Warm requests mutate two rows before D1 index accounting. At 10,000 admitted
warm commands/day budget at least 20,000 writes plus index overhead,
traffic outside Nightbot and refresh writes. The first two lookups are command
and cache lookups, with additional indexed reads inside atomic admission.
`NIGHTBOT_DAILY_UPSTREAM_BUDGET` defaults to 600 units per UTC day and accepts
0–600. Exhaustion stops provider traffic while eligible cached commands remain
available. The shared per-minute and concurrent admission limits also apply.
A stale snapshot is eligible for up to 15 minutes by default and refreshes in
the background under the existing leases, slots and timeouts.

Before rolling back to a Worker that predates migration 7, set the persistent
emergency switch and both environment serving/creation ceilings off. An older
Worker cannot interpret the persistent switches or the newer minute counters.
Keep migration 7 and its policy history in D1.

The distributed command admission cap defaults to 10,000 attempts per UTC day
and can be lowered using `NIGHTBOT_DAILY_COMMAND_BUDGET` (0–10,000). The reservation is recorded atomically with an admitted command. A switch or
per-token rejection does not change the daily counter. Each admitted command
still writes a separate daily counter row. The cap bounds admitted command mutations but does
not measure account-wide D1 reads, other applications, or incoming Worker
requests. Cloudflare request limits apply before the Worker can run. Configure
account-level monitoring and an edge rate-limiting rule for the staging or
production hostname before enabling public traffic. Monitor indexed D1 writes
and lower the cap to reserve headroom for other workloads.


## workers.dev access

For a public staging hostname without Access, use the signed standalone
entry point and setup guide. The older preview entry point uses bearer
authentication and should remain private. Optional Cloudflare Access service
tokens work with both configurations.


D1 Metrics → Row Metrics and Workers Metrics show usage. The GraphQL Analytics
API exposes D1 analytics, but the available data is not an atomic account-wide
admission counter. Free D1 limits stop queries at the daily limit, potentially
affecting every database in the account. Configure alerts and leave substantial
headroom for the primary application. The Nightbot daily cap is a conservative
local budget, not an account-wide guarantee.

The existing browser device flow produces EOS credentials. The persistent
Nightbot broker uses an EGS device credential and an EGS token for display-name
lookup. `CreateDeviceAuth` requires an EGS account access token. No supported
conversion from the existing EOS browser token to that EGS credential has been
verified. Do not send EOS credentials to the EGS endpoint without verifying
Epic support and the account boundary.


The existing EGS flow supports a browser authorization code through
`GetAuthURL` and `AuthenticateWithCode`, followed by `CreateDeviceAuth`.
This is distinct from the EOS device-code flow in `/auth/manage`. Confirm Epic permits the
authorization-code client and device-auth creation for the dedicated account
before relying on that workflow.


## Owner EGS authorization

Apply migrations 9 and 10 only to the isolated Nightbot database. Set a new random
`NIGHTBOT_CREDENTIAL_STORE_KEY` on both the Nightbot Worker and Render service.
Use a different value from `AUTH_BRIDGE_SECRET` and `ADMIN_API_KEY`. Set
`NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY` only on Render to a securely generated
base64 encoding of 32 random bytes. Back up that key separately from D1.
D1 stores only authenticated encrypted device credentials. Losing the key
requires relinking. Do not log or expose either secret.

From the owner-only `/auth/nightbot?view=1` panel, open the official Epic
authorization page, sign in as the dedicated account, and paste its short-lived
code. The server exchanges it with the EGS authorization-code endpoint, creates
a device credential, verifies a device login and EOS exchange, then encrypts
and persists the device credential. It rejects the primary account. The panel clears the code input after submission. The server does not persist
the code, and permanent credentials are never returned to the browser or logged.
Relink writes a new AES-256-GCM record with a random nonce and the existing
v1 associated data after device verification. Render reads it back and checks
the decrypted fields. Disconnect empties the encrypted slot while preserving
the fence. Neither action revokes devices at Epic. Revoke superseded or orphaned
devices there. A timeout during commit can mean the write succeeded. Inspect
status before retrying. Never fall back to cached credentials or restore a
database snapshot over a running owner. Preserve the encryption key separately
and verify recovery with a restart. If the key is lost, stop all instances,
revoke the device, clear the unrecoverable ciphertext under owner supervision
and authorize again with a new key.

## Session exclusion and recovery

Stop all pre-migration instances first. All replicas must share the same
isolated Worker and D1. One slot covers the dedicated account even before a
relink identifies its replacement. The primary bridge lease is independent.
The dedicated account must never be used by the primary API or another client.

A conditional D1 update grants 60 seconds and advances the fence. Renewals
run every 15 seconds with a conservative local cutoff of 45 seconds. Owner,
fence and database time guard renewal, release, reads and credential changes.
Before upstream authentication Render sets a persistent armed flag. Requests
stop on bridge loss. A quiet socket drains after 45 seconds or during shutdown.
Only a normal peer Close reply permits clean socket handoff. A local close,
duplicate login, timeout or expired lease cannot establish upstream logout.

An unarmed crash recovers after expiry. The signed standalone dedicated
Worker permits a single atomic takeover after the 60-second lease expires
plus a 120-second safety cooldown. It advances the fence and clears the armed
flag without changing ciphertext. Old owners cannot renew, use or overwrite
the store. This does not prove upstream logout: a stale provider session may
still cause a rejected login; the broker backs off and never uses the primary
account as fallback. A new request (or owner diagnostic) connects on demand,
including after a free-tier sleep. The non-standalone Worker retains the strict
manual interlock. Public serving remains disabled until live staging evidence
is accepted. For manual recovery of a strict lock, stop **all** old processes,
prevent restarts, verify the provider has terminated the old session and any
pending login, and revoke credentials if needed. If uncertain leave it blocked.
In the isolated database inspect only `fence,armed,expires,unixepoch()` from
`nightbot_credentials WHERE id=1`. After confirmation bind the observed
generation to the following statement and require exactly one returned row.

```sql
UPDATE nightbot_credentials SET armed=0,owner='',expires=0,fence=fence+1
WHERE id=1 AND armed=1 AND expires<=unixepoch() AND fence=?
RETURNING fence;
```

Keep creation and serving off. On authorized staging verify a second instance
cannot reach Epic during a delayed Close, then check provider session evidence
before and after a normal drain and replacement login. Test forced termination,
a bridge outage, restart, relink and disconnect. Confirm no overlapping
upstream sessions or duplicate-login events. A WebSocket acknowledgement
alone does not prove PsyNet invalidated the server-side session. Keep public
traffic disabled until the provider behavior has been verified.

The Render connector cannot change the existing service branch or inspect
linked environment groups. In Render select rlapi-nightbot → Environment and
remove any production environment group. Under Settings → Build & Deploy,
select feature/optional-nightbot-selfhost and leave auto-deploy off. For standalone staging, use the
[setup guide](./standalone-setup.md). Access is optional.

A successful refresh is encrypted and read back before use. The broker attempts
a persistent device credential upgrade once per linked refresh credential when
Epic permits creation and verified device login; otherwise the rotated refresh
credential remains authoritative. Neither mechanism is guaranteed perpetual:
Epic may expire or revoke credentials, and a provider-side rotation lost before
any durable write may require owner reauthorization. No passwords or tokens are
logged.
