# RLAPI engineering log, 2026-12-21 UTC

The integration branch combines five independent pull requests based on 47de0bd. No production deployments or account changes were made.

| Pull request | Evidence | Activation |
| --- | --- | --- |
| #63 | D1 contention, expiry, stale writes, manual guards, renewal failure | Worker first, then controlled Render handoff per ownership-rollout.md |
| #64 | Reproduced and fixed revision leakage and unsafe cursors | Worker |
| #65 | Synthetic Epic errors, destinations, polling and response bounds | Render |
| #66 | Seven malformed command samples rejected, live command accepted | GitHub Actions |
| #67 | Marker and permission tests, backup-receipts.md | Worker and Actions |

- [x] All five PRs passed GitHub CI and Go vulnerability scans. Combined Go race tests, vet, build, 30 Worker tests, 55 frontend/PWA/distribution tests and 96 Python tests passed locally.
- [x] Render confirmed the secondary service suspended. Keep it suspended. Health workflow 50794281221 failed at 11:50 UTC. Later public monitor checks verified authentication, fresh skills, rank command and boards 10, 11 and 13. A passing sample does not establish continuous availability.
- [x] D1 contained 155 observations with no duplicate player/playlist/timestamp groups or checked range violations. No rows changed. Existing 10,005-row pagination regression passed.
- [x] Backup 50789674697 uploaded an artifact. Receipt 403 remains unresolved. Repository variable read returned 403. Local restore used a fixture.
- [x] Confirm Worker source parity and test the Go and Worker ownership protocol in isolation. See the follow-up below.
- [x] Verify uploaded backup bytes. Recipient restore and authenticated receipt confirmation remain open below.
- [ ] Audit long term retention, season transitions, independent build transitions and alert delivery. No historical backfills attempted.
- [ ] Profile installed PWA and physical iPad behavior. Implement separate Nightbot account routing and quota isolation.
- [ ] Audit raw replay telemetry. Collector coordinate and isolated telemetry workflows passed Dec 13. The embedded beta replay page is a scripted demo and cannot validate recorded physics.

## Production follow-up, Dec 21, 12:48 UTC

**Hold production changes.** No deployment, credential changes, production login, lock edits or Nightbot changes. The three follow-up commits passed local tests. The earlier PR CI results only cover their original commits.

### Session evidence

- [x] Render reports one configured primary instance. At 10:54:53, 10:56:29, 10:59:15, 11:04:26 and 11:56:02 a new primary process started. In every case its predecessor logged websocket replacement 1–3 seconds later. The paired instance suffixes in old-to-new order were fqhjw/mbhgl, mbhgl/pp9jz, pp9jz/wt6mz, wt6mz/6q9pc and tbfv7/44pcw. Rolling overlap is a demonstrated risk. No matching replacement or refresh logs appeared on the other three Render services. This cannot exclude external clients. Keep mmr-api-v2 suspended.
- [x] At 11:12:15 the Worker logged a lease POST 200 after xvpkh started. No intervening lease POST was observed before fnwk9 encountered 409 at 11:13:16, :25 and :45. The next 200 at 11:14:20 fits expiry of a 120-second lock. Epic refresh failed at 11:14:21. Device authorization later completed at 11:52:22. Logs do not establish which request consumed the token or prove a lost commit.
- [x] 554ba91 invalidates outstanding device grants on ownership loss and ignores delayed callbacks. All three active device states failed regression tests before the fix. 755239b waits within the drain deadline for an in-flight rotation and retries pending persistence before socket close and release.
- [x] Two Go App instances exercised the actual Worker over a loopback test bridge with private SQLite, synthetic credentials and external fetch disabled. Three race-enabled runs passed exclusion, renewal, committed rotation, graceful handoff, simulated crash expiry, stale writer rejection and callback isolation. Full Go race, vet and build passed. Worker tests passed 30/30 and Python tests passed 97/97.
- [ ] Live isolation remains unproven. GitHub denied reads of ENABLE_ISOLATED_PSYNET_PROBE and WORKER_ORIGIN with HTTP 403 requiring actions_variables=read. The psynet-probe environment secrets metadata endpoint returned 404 with environments=read listed. No verified dedicated probe identity or isolated staging credential store was available. Never substitute the main account. Verify distinct account IDs through the authorized environment before testing actual socket transfer.

### Backup and receipt

- [x] GitHub artifact 17431973270 from run 50789674697 matched the GitHub SHA-256 digest, ZIP integrity and the packaged ciphertext checksum. Workflow logs confirm the isolated pre-encryption restore counted 155 history rows, 12 ranking snapshots, 3 peaks and 5 health rows. Only encrypted bytes were downloaded. The CLI emitted a short-lived signed redirect during a failed download. Use the connector and suppress redirect errors. Never record download links.
- [ ] GPG reported NO_SECKEY. The authorized recipient must decrypt in an isolated environment, run tools/d1_backup.py --verify on the recovered SQL and reconcile counts. The local fixture restore passed. Do not import production private keys into this workspace.
- [x] No receipt invocation appeared around the failed Actions step. The separate 11:23:00 HTTP 500 was a GET to /internal/auth. With the default urllib identity the published receipt endpoint returned Cloudflare 1010 (HTTP 403). With the explicit RLAPI-Observer identity it returned the expected 401 without credentials twice, confirmed by Worker telemetry. 4312080 sets that identity and retains the no-redirect policy. No security rules changed.
- [ ] Confirm the configured origin when variable access is restored. Verify an actual successful scheduled upload and receipt with the updated client. No backup health row was present. Do not synthesize a success.

### Handoff gate

- [x] Worker version a41f0d4e-ff78-4f06-9f57-05212267103e had embedded source identical to 47de0bd:cloudflare/worker.js by SHA-256. Render deployment dep-dckh7fgn74is73a50030 ran 47de0bd. Public checks passed authenticated fresh skills and boards 10, 11 and 13. D1 recorded fresh confirmations for all three playlists, healthy MMR and ranking jobs, and no active ownership row.
- [ ] Recheck versions immediately before release. Follow ownership-rollout.md. No production rollout until the dedicated account rehearsal and recovery gates pass. Master auto-deploys.
