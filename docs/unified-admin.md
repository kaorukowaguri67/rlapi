# Unified owner administration

Development branch only. No Render deploy is required to review this change.

- `/admin` uses the existing `WEBADMIN_PASSWORD`, not the lower-privilege debug password. Its short-lived, host-only cookie is process-local and is invalidated by logout/restart. This does **not** change Epic token persistence.
- Main device authorization and Nightbot controls are routed to existing handlers. The legacy Basic-auth emergency pages remain available. Nightbot UI is loaded on demand and reuses the existing tested interface; the separate diagnostic lab retains its original debug login.
- The public page does not load admin HTML/CSS/JS. Only exact homepage and existing public endpoints are routed; unknown paths now return 404.
- The page displays Go process telemetry, not Render billing metrics. Render billing is linked, not estimated or impersonated.
- No periodic admin polling, no credential-store changes, no new Render service.
- Integrated Nightbot recovery, hard removal of legacy routes and admin code extraction from the old performance lab are separate future changes; do not enable integrated Nightbot or merge this branch without recovery and migration validation.

## Checks

Run `go test -race ./cmd/server -run TestUnifiedAdmin` and existing CI. Test main authorization against mocks before any real account changes. Test on mobile and desktop using a local server; never use production credentials or call the live Epic/Worker endpoints during tests.
