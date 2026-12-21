# RLAPI engineering log, 2026-12-21 UTC

The local integration branch combines five independent pull requests based on 47de0bd. No production deployments or account changes were made.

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
- [ ] Confirm Worker source parity, test ownership with isolated staging credentials, coordinate Render cutover and verify renewal and takeover before enabling. Master auto-deploys. Avoid separate production restarts for individual PRs.
- [ ] Verify production backup recovery with recipient access and correlate receipt markers after rollout.
- [ ] Audit long term retention, season transitions, independent build transitions and alert delivery. No historical backfills attempted.
- [ ] Profile installed PWA and physical iPad behavior. Implement separate Nightbot account routing and quota isolation.
- [ ] Audit raw replay telemetry. Collector coordinate and isolated telemetry workflows passed Dec 13. The embedded beta replay page is a scripted demo and cannot validate recorded physics.
