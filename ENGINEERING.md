# Rocket League dashboard engineering register

Baseline `4ae44fa`. This register distinguishes branch changes from production evidence. No player records were used in tests.

## Checklist

- [x] **Collector integrity.** Existing stats single-flight and bounded retries, EOS rotation lock, atomic history insert/confirmation and daily claims were retained. Validate all three competitive modes before replacing cached stats. Record a successful MMR tick only after all three writes are confirmed. A zero-change duplicate is unconfirmed. Reject malformed ranking acknowledgments.
- [x] **Schedule health.** A D1 tick claim prevents duplicate MMR deliveries and reserves 55 seconds for the outbound request. An interrupted process can try on the next eligible tick. Daily ranking and distribution jobs keep the 24-hour gates. Do not fill missed intervals with inferred records. Health preserves 20 recent failures per job and shows five. MMR is stale after 5 minutes and daily jobs after 26 hours. A missing initial observation remains unknown. After failure, the first recent success is marked recovering. A D1 outage can prevent recording the failed attempt itself.
- [x] **Read-only checks.** Owner-initiated history scans perform only SELECTs. Review duplicate timestamps, invalid fields and confirmations, missing seasons, within-season counter decreases and increases exceeding ten plus elapsed minutes. These are investigation flags. No automatic deletion or correction. The scanner requires the normal collector migration to have run.
- [x] **History.** New clients use 1,000-row keyset pages with a fixed upper ID and per-playlist predecessor rows. Polls send the revision to avoid replaying unchanged pages. A full refresh occurs after one hour. Old clients get an explicit conflict above 10,000 rows. Ranking history no longer drops rows after 3,660 observations. Responses over the bridge byte limits fail explicitly. Unknown seasons do not generate inferred outcomes. Existing inferred results, tracked-player distributions and global-list ranking scope remain estimates or limited observations.
- [x] **Access.** Worker schema inspection and player routes require the bridge bearer. Adding a player requires POST. Internal responses use no-store. Removed raw upstream error bodies from EOS logging. Render administration rejects cross-site browser metadata. Debug sessions retain HTTPS origin checks, eight-hour expiry, HttpOnly and SameSite Strict cookies. Dashboard CSP restricts framing, objects and base URLs while preserving inline effects. This is not a comprehensive script policy.
- [x] **PWA.** Standalone pull refresh and settings dismissal, optional vibration, preserved graph interactions, short-lived standalone tab and scroll restoration, reconnect sync, complete offline rank snapshots, asset revision checks, bounded theme-reset fetch, and adaptive ember canvas resolution. Existing service worker excludes private and API responses. Updates still require a user action.
- [x] **Rendering.** Dense default graphs use per-pixel extrema while keeping exact points for inspection and reset boundaries. Dynamic color segments stay exact. Axis label formatting is sampled separately. Background pressure requires sustained slow frames, with 30-second hysteresis before another quality change. Foreground animation artwork is unchanged.
- [x] **Owner diagnostics.** Report observed failures and warnings instead of a weighted score. Include Epic, credential persistence, Worker collector records, local cache revisions, and manual recovery guidance. Remote backup health is unknown in the dashboard.
- [ ] **Production verification.** Validate actual D1 row counts, clocks, season windows and storage, complete a remote backup drill, confirm active Worker traffic, and check the first scheduled writes after rollout.
- [ ] **Remaining validation.** Physical iOS standalone and high refresh rate profiling, long-duration memory and energy tests, real upstream outages and rotation, cross-device revocation, leaderboard platform coverage, all time zones and historical periods, and a full integration permissions review remain open. Large cold loads still retain all exact points in memory. Range analysis and match lists need further profiling and virtualization. A repeated but otherwise valid upstream rating cannot prove a frozen source.
- [ ] **Independent monitoring.** A stopped Worker cannot send its own alarm. Review the owner panel externally until there is an independent observer. No external paging service was provisioned.

## Release and recovery

Render reported KaorukoAPI live on master at `4ae44fa`, auto-deploy enabled. GitHub returned no workflow runs for that SHA. No Cloudflare production version or traffic allocation was available to verify.

1. Verify a D1 recovery point and encrypted export. Confirm the existing D1 binding, cron and secret bindings in Cloudflare. Check any legacy consumers of the three protected Worker routes.
2. Test the Worker with an isolated D1 copy. Release the Worker first. A versions upload only stages code. Confirm production traffic allocation and version in Cloudflare, then confirm the authenticated paged route returns schema 3. Old Render passes the Worker write acknowledgment through. The index on player, observation time and ID is additive. Monitor migration cost before opening traffic.
3. Merge only after Worker verification. Render builds the server from master. Confirm Go 1.26.12 or a newer patched toolchain, Render's live commit, /health, dashboard history, and owner collector reports. Keep the Worker compatible when rolling back Render. Rolling back the Worker first makes the new history UI unavailable. Never roll back the database as part of a code rollback.
4. For repeated 401/403 check matching bridge configuration and permissions. For missing or rejected Epic credentials use the existing owner device authorization flow. If credential storage is pending, restore D1 access before restarting Render. Do not log tokens. For unverified distributions check source playlist and season identity and wait for the existing gate. For missing intervals record the gap. Do not synthesize results.

## Encrypted backup and restoration

The optional weekly GitHub workflow is disabled by default. It exports the entire database including credential tables. Limit the export token to the required D1 account and permissions. Use a dedicated encryption key and keep the private key offline. Configure repository secrets `CLOUDFLARE_ACCOUNT_ID`, `D1_DATABASE_ID`, `D1_EXPORT_TOKEN`, and `D1_BACKUP_PUBLIC_KEY` (armored GPG public key). Set repository variable `D1_BACKUPS_ENABLED` to true only when ready. Run manually on master and verify success. Scheduled runs retain encrypted artifacts for 28 days subject to repository limits. Enable workflow failure notifications. Check that schedules remain enabled during repository inactivity.

The job checks a disposable SQLite restore, integrity, foreign keys and required tables before encryption. A structurally valid export could still omit records. Compare logged counts with D1. Check artifact age weekly and perform a decryption drill quarterly. Verify the provider's actual Time Travel window separately.

1. Use an isolated trusted machine and a restricted temporary directory. Verify the artifact came from the expected run. Run `sha256sum -c history.sha256`, then `gpg --output history.sql --decrypt history.sql.gpg` and `python3 tools/d1_backup.py --verify history.sql`. Keep plaintext off shared storage and logs.
2. Import the SQL into a **new** isolated D1 database with scheduling and upstream access disabled. Compare table counts, earliest/latest observations per playlist, peak values, missing intervals, duplicate timestamps, and a sample of ranking baselines. Run the read-only owner checks against the copy.
3. Preserve the current database and reconcile post-backup records before any approved switch. Old refresh tokens and theme grants must not replace newer values. Reauthorize and reconcile reset epochs as needed. Change the binding only after owner review. Keep the old binding available for rollback. Dispose of plaintext securely.

## Capacity planning

A local SQLite fixture of 100,000 synthetic rows including both history indexes used 301.63 bytes per row. The following scenarios are projections using 302 bytes and 365 days per year, excluding other tables, backups and platform overhead.

| Changed rows per day | 1 year | 5 years | 10 years |
| --- | ---: | ---: | ---: |
| 30 | 3.3 MB | 16.5 MB | 33.1 MB |
| 300 | 33.1 MB | 165 MB | 331 MB |
| 2,880 (all modes changed on every tick) | 317 MB | 1.59 GB | 3.17 GB |

The current cron runs 960 times daily. Unchanged confirmations still incur writes. Three daily ranking snapshots at 8 KiB each add about 9 MB per year. Distribution payload sizes and retention must be measured separately. Four weekly artifacts consume roughly four compressed full exports. Check actual D1 quotas, indexed read/write counts, Render free hours, Actions storage, and browser cold-load memory each quarter. No ten-year free-tier guarantee is implied.

## Local validation

Run Go build, vet and race tests, then the badge benchmark in CI. Use Node 24 for the SQLite adapter. Install Playwright as in the browser workflow, then run `node --test cloudflare/*.mjs tools/*.test.mjs` and `node tools/dashboard-browser-smoke.mjs`, followed by `node tools/service-worker-smoke.mjs`. Browser tests use local route fixtures and block external traffic. Worker tests use SQLite, not the production D1 service.

### Results for this branch

- Go 1.26.12 passed build, Render's netgo release build, vet and an uncached race suite. Govulncheck 1.11.0 reported no reachable vulnerabilities. The initial scan on Go 1.24.13 with scanner 1.1.4 had reported 37 reachable standard library advisories.
- Node 24 passed 58 tests, including a 10,005-row paginated scan with ties and concurrent insertion, read-only SQLite integrity checks, outage and recovery simulation, exact extrema for 100,000 graph points, and the four previously failing dashboard checks.
- Playwright 1.66.0 passed desktop Chromium and iPhone 13 emulation in WebKit. Tests exercised settings layout, all four dashboard themes with fixture grants, revocation, history failure retention, offline and online transitions, and repeated navigation. WebKit used locally extracted system libraries. This is browser emulation with mocked services. Native gestures and installed iPhone behavior remain device checks.
- The existing compact badge test reproduced 7,501,206 to 236,680 bytes across 23 files, saving 96.8%. This verifies an existing optimization.
- A disposable SQL fixture passed restore validation, GPG encryption with a temporary recipient, checksum and byte-for-byte decryption. No live Cloudflare data was read or modified.
- Chromium installed the actual service worker from a local HTTP origin, left private responses out of cache, activated a new revision on request, showed saved ranks offline, and reconnected after a simulated 503. An earlier one-shot reconnect intermittently reopened the fallback. The offline page now checks origin availability with up to five delayed HEAD requests and guards against reload loops.
