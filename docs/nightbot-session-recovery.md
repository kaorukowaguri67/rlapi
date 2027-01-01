# Standalone Nightbot session recovery
The owner-only adapter remains isolated from primary auth. It uses the existing
encrypted D1 credential record, no new database or paid resource. On startup
one bounded diagnostic attempts saved credentials (after any outstanding
quarantine); subsequent legitimate requests reconnect on demand. Free hosting
can sleep: it is not a promise of permanent socket connectivity.

One local broker serializes credential exchange and RPC use. D1 grants a
60-second lease; the owner uses a conservative 45-second local deadline and
15-second heartbeat, rejecting all access after loss. A generation increments
only on acquisition. Owner status on standalone is read-only. Normal peer-close
can release immediately; an unconfirmed close retains the armed safety window
for 120 seconds. A crash recovers after lease expiry plus this window. The
provider may still reject a connection, so the window is not proof of logout.

Shared cooldowns are recorded by a fenced, authenticated action on the existing
row without replacing credential ciphertext (no schema migration). Network:
15s, storage: 30s, rate limitation: 120s, duplicate login: 180s, rejected
credential: 300s, configuration: 600s. An armed connection adds 120s.
A lost bridge request fails closed rather than allowing stale ownership.
The strict non-standalone Worker does not enable automatic reclaim or defer.

Refresh tokens are rotated and encrypted in D1 with readback before use, with
three bounded reconciliation attempts. Persistent device creation is attempted
at most once per linked refresh credential, and accepted only after matching
account validation, device login and EOS exchange; refresh credentials are
retained if creation/verification fails. Provider support and durability must
be established by live evidence, not by mocked contract tests. An abrupt crash
between provider rotation and durable write can still lose a single-use refresh
token; no database transaction can include the third-party provider. Revocation
or expiry may require owner relink.

Verified stats are cached by player identity, served with a cached label only
within their bounded stale window, and never substitute for missing/invalid
data. Public pause and emergency controls precede cache and upstream work.
