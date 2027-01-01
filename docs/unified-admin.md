# Unified administration

`/admin` uses the existing owner password and an eight-hour, host-only secure cookie. Restarting or signing out invalidates this browser session, not Epic credentials. The dashboard uses the public theme palette and the local `rlTheme` preference, with Nebula as the default. It does not load public dashboard scripts, poll continuously or display host billing. Its memory metric is the Go runtime's reserved memory, not process RSS or host RAM.

Main authorization uses existing endpoints. The old `/auth/manage` bookmark redirects into the authentication tab. Nightbot availability reflects the configured, validated shared-instance mode; loading the Nightbot controls is an explicit action, not an authentication attempt. The separate diagnostic lab remains protected by its existing debug login.

See [shared-instance deployment](shared-nightbot-instance.md) for credential separation and verification. Enable Nightbot serving only after a live dedicated-session test. The main website Worker and its D1 bindings are unchanged in this release. No automatic database migrations or paid resources are introduced.

## Route audit

Retain `/stats` (PWA and browser tests), `/debug` and `/debug/test` (diagnostics and regression tests), `/beta` and its nested routes (replay tooling), `/debug/performance`, `/debug/collector-health`, `/debug/history-integrity`, `/debug/theme-resets`, `/debug/twitch-preview`, and existing Worker/internal endpoints. Unknown homepage paths return 404. Legacy JSON endpoints remain for compatibility. A missing in-repository caller is not sufficient evidence that an externally used diagnostic endpoint can be deleted. Do not remove these routes until their consumer and usage evidence has been reviewed.

## Testing

Run Go vet, build and race tests, Worker SQLite regression tests, self-host argument tests and browser smoke checks at desktop, tablet and mobile widths. All test accounts, credential stores and providers are synthetic.
