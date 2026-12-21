# Rocket League website delivery backlog
Updated 2026-12-21. Items are **not** complete without linked verification evidence. This file is a planning baseline, not a claim that unchecked features are broken.

## Working agreement
- Work in independent lanes while CI runs; batch related code, tests and docs in each PR.
- Prioritize live API and credential safety over cosmetic improvements.
- Do not merge or deploy solely on passing unit tests. Verify deployed SHA, public behavior and rollback.
- Never log credentials or fabricate unavailable ranks, history, game builds or secrets.
- Track each item with owner, status, dependencies, PR, CI run and production evidence.

## P0: Live API and authentication
- [ ] AUTH-1: Duplicate-login -> reconnect -> authenticated state -> reset stats cooldown -> fresh competitive snapshot. PR #42 tests socket replacement and stale fallback, **not** the complete path.
- [ ] AUTH-2: Verify current Render deployment SHA, authenticated /health and fresh /get-skills for playlists 10/11/13 after recovery.
- [ ] AUTH-3: Test Epic refresh rotation, D1 lease contention, lost acknowledgment and crash boundary; existing fixtures: cmd/server/credential_lease_test.go.
- [ ] API-1: Independent live stats, rank command and leaderboard health monitoring. tools/api_health_monitor.py exists; PR #43 adds MMR validation.
- [ ] API-2: Test bounded retry, alerting and rollback after repeated production failures.

## P1: History, rankings and game compatibility
- [ ] HIST-1: Audit Cloudflare MMR cron for freshness, overlapping ticks, season attribution, counter resets and D1/public consistency for 10/11/13.
- [ ] HIST-2: Verify encrypted D1 backup configuration, checksum and isolated restore. Existing d1-backup.yml is gated by D1_BACKUPS_ENABLED; workflow existence is not proof of backups.
- [ ] RANK-1: Validate leaderboard positions, platforms and season accuracy using controlled accounts and fresh data.
- [ ] DIST-1: Find reproducible rank distribution evidence or show unavailable rather than inventing estimates.
- [ ] BUILD-1: Validate version, feature set and secret together using independent release discovery, candidate gate and authorized compatibility probe workflows.
- [ ] BUILD-2: Retain last-known-good game compatibility configuration when a new artifact or secret cannot be verified.

## P2: PWA and companion replay viewer
- [ ] PWA-1: Run browser smoke on iPhone, iPad and desktop: external browser return, loading, safe areas, themes, navigation and zoom.
- [ ] PWA-2: Verify settings persistence, update checks, clear-cache behavior and theme/icon selection.
- [ ] PWA-3: Measure layout shifts and interaction performance before optimization; preserve the 90-day history graph.
- [ ] REPLAY-1: Test sample replay physics, telemetry and stadium scale in companion collector/viewer repositories.

## P3: Delivery automation
- [ ] OPS-1: Create GitHub Project/issues for this backlog with priority, dependencies and acceptance links.
- [ ] OPS-2: Audit redundant Actions and measure CI minutes before/after consolidation.
- [ ] OPS-3: Add staging and production smoke gates with documented rollback.
- [ ] OPS-4: Keep architecture, README and deployed service ownership documented.

## Parallel execution map
- Lane A: AUTH-1 -> AUTH-2 -> API-2; AUTH-3 independent.
- Lane B: HIST-1 + RANK-1 -> DIST-1; HIST-2 independent.
- Lane C: BUILD-1 -> BUILD-2.
- Lane D: PWA-1 -> PWA-2/PWA-3; REPLAY-1 independent.
- Lane E: OPS-1 immediately; OPS-2 independent; OPS-3 after deployment evidence.

## Acceptance rules
Each completed task must link a code commit, green CI, security/privacy review, rollback/migration notes when applicable, and a fresh production or staging observation where relevant. Mark missing external prerequisites **Blocked**, then continue another lane.

## Evidence at baseline
- PR #42: socket replacement and stale-statistics tests; CI passed on commit 53adb7a. Full end-to-end auth recovery not yet verified.
- PR #43: health monitor MMR validation and tests; check its CI before merge.
- Existing workflow: .github/workflows/d1-backup.yml; enablement and restore are unverified.
- Existing workflows include independent-release-discovery.yml, compatibility-candidate-gate.yml, dashboard-browser-smoke.yml, frontend-regression.yml and public-api-health.yml.
