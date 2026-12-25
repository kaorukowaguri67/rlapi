# RLAPI integration evidence — 2026-12-25 (Muscat)

This is a **staging candidate**, not a production release. Master auto-deploys and must remain untouched until ownership, backup and upstream gates pass.

- Nightbot draft PR #69 now has green CI (51661379440) and vulnerability scan (51661379417), at 0828529.
- Combined the previously separate ownership/receipt/history/recovery integration and readiness changes (#63–68) with Nightbot, retaining the primary session fence and shutdown drain, isolated standalone startup, and fixed-status Epic device-creation errors (HTTP 200/201 only).
- Owner `/admin` uses the existing password and links to the actual Nightbot controls rather than presenting outdated static status. Standalone mode does not register primary admin routes.
- Storage shadow is offline only: compact and clustered layouts preserve cursor/revision/season and range behavior, and rollback leaves legacy rows authoritative. No schema or compression change in production.
- Local Go vet/build/race and 138 Node tests succeeded for the combined base; admin race tests and 2 storage Worker tests plus 3 storage Python tests succeeded on the follow-up. Two local backup Python tests could not create fixture GPG keys here; CI must verify them. No production credential or key was read.
- Read-only live evidence: main Render 47de0bd returned authenticated health; production D1 532480 bytes, 240 history observations (56/128/56 for playlist 10/11/13), zero duplicate player/playlist/timestamp groups, MMR/ranking collector health OK. Rank distribution had eight consecutive unverified-source attempts per playlist; no verified live population is inferred.
- Nightbot D1 159744 bytes, 11 migrations, encrypted credential configured, no commands, generator/personal/public off, emergency on; session slot unarmed and expired at pre-deploy inspection. Cloudflare staging binding is isolated. Render staging auto-deploy off, free plan. A staging-only deployment of 0828529 was requested; verify it becomes live and run the private connection diagnostic before enabling public switches.

## Release gates still open

1. Reconcile latest staging Worker code with GitHub, verify owner-only live test connection using the dedicated account and check actual token expiry and restart with no overlap or lost rotation.
2. Confirm encrypted backup recipient can decrypt and restore original artifact in isolation, verify a genuine scheduled receipt, and verify GitHub environment/variable settings. Never copy keys into this repository.
3. Follow `ownership-rollout.md` and `production-readiness.md`: stage compatible Worker first, coordinate non-overlapping Render handoff, record rollback versions, and monitor verified data before/after. Do not enable PSYNET_SESSION_LEASE on legacy Worker. Do not enable Nightbot service until authorization and free-tier budget proven.
4. Keep history in existing schema. Rehearse on a restored snapshot and verify every record and cursor before designing dual write/cutover; production has only 240 observations, so immediate compaction is not justified.
5. Resolve rank distribution source identity/season verification before presenting a live estimate. Verify physical iPhone/iPad installed PWA, self-host setup, and owner controls. No fabricated distribution or replay physics.
