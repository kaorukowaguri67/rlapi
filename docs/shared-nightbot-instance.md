# One Render instance: shared Nightbot backend (opt-in)

This mode keeps the main API and Nightbot in one Go process, but retains the existing standalone Nightbot Worker, its existing D1 database, encrypted credential row and signed adapter protocol. Do not deploy a second Render service or migrate/copy ciphertext.

## Owner-controlled cutover (not executed)
1. Keep the old Nightbot Render service suspended. Verify its existing Worker uses the standalone signed adapter and the credential row has no active owner. The main service and the main auth bridge stay unchanged until the planned release.
2. On the existing main Render service, configure `NIGHTBOT_ENABLED=true`, `NIGHTBOT_SHARED_INSTANCE=true`, `PRIMARY_EPIC_ACCOUNT_ID` (the actual existing primary Epic account ID). Do **not** enable `RLAPI_STANDALONE`. Retain the primary `AUTH_BRIDGE_URL`, `AUTH_BRIDGE_SECRET` and web admin password.
3. Reuse the old Nightbot service's `NIGHTBOT_ADMIN_ORIGIN`, `NIGHTBOT_ADMIN_API_KEY`, `NIGHTBOT_CREDENTIAL_STORE_KEY`, `NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY`, `NIGHTBOT_IDENTITY_KEY`, and `NIGHTBOT_STATS_KEY`. Set `NIGHTBOT_ADAPTER_NONCE_KEY` to the old **Nightbot Worker**'s `AUTH_BRIDGE_SECRET` (not the main site's bridge secret). The Worker URL must differ from the main bridge host. All HMAC keys must be distinct; no credentials in Git.
4. Before enabling public commands, point the existing Nightbot Worker's identity and stats adapter URLs to the main Render host's original `/internal/nightbot/identity` and `/internal/nightbot/stats`. Preserve the existing signing keys and pause state. Confirm both accounts are different and verify the main stats, Nightbot owner status, and a verified live Nightbot test. Restart validation must occur only during an approved maintenance window. Re-enable serving only after success.
5. Roll back by pausing Nightbot, restoring the previous Worker adapter URLs if necessary, and disabling the shared opt-in on the main instance. Do not resume another Render instance automatically.

The primary identity is pinned before accepting saved or newly issued primary credentials, even on a cold start. Nightbot cannot use the pinned primary account. Only Nightbot paths use Nightbot HMAC signing and its durable nonce store; primary requests retain their existing authentication. Nightbot session recovery reuses existing fenced credentials and bounded recovery. Status checks are read-only. Startup verification is best-effort; on-demand commands reconnect after idle drain or process restart. No new periodic wake-ups.

A crash during refresh rotation can still lose a single-use provider credential before persistence; provider revocation and very long inactivity may require manual relinking. No live Epic/provider validation or deployment is implied by unit tests. Invalid shared configuration prevents the opted-in process starting; verify the configuration before cutover.

Legacy `/auth/manage` and the integrated `/auth/nightbot?view=1` now redirect to the relevant tab of `/admin`. Old JSON APIs remain compatible. The standalone Nightbot view remains available for existing isolated installations.
