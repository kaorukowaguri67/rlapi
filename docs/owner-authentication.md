# Owner authentication and recovery

The unified admin uses one D1 database. Passwords use PBKDF2-HMAC-SHA256 with 600,000 iterations and a unique random 128-bit salt, derived on the Go backend. D1 stores a verifier, one recovery-code hash, session-token hashes, and a credential generation. No password can be read from D1. The existing bridge secret and URL are still required for machine authentication, and encryption keys must remain outside D1.

## Existing deployment migration

1. Back up production D1; apply additive migration `cloudflare/migrations/0003_owner_auth.sql` to the existing DB before deploying both updated services. Do not create a new instance or change Epic credentials.
2. The first login automatically seeds D1 from the existing Go `WEBADMIN_PASSWORD` only if no D1 owner exists. Once initialized, D1 is authoritative. No fallback to the old password on database errors. Existing admin cookies need to sign in again.
3. Sign in, generate and save a recovery code in Settings, and confirm password-change/recovery behavior. Remove legacy `WEBADMIN_PASSWORD` from both services only after checking independently that D1 login and recovery work. Legacy Basic auth on the three Epic endpoints uses the D1 verifier as well.
4. If database access is unavailable, admin login fails closed. Primary game data and authentication are not changed.

## Forgot password

Use the one-time recovery code from installation or Settings. The reset returns a replacement code and invalidates all previous sessions. If no code is available, a trusted Cloudflare administrator can run:

```sh
node tools/owner-recovery.mjs .selfhost/YOUR_INSTALL/wrangler.json
```

The command updates the recovery hash, revokes sessions and prints a fresh one-time code locally. It must target the existing DB. Use the code on the admin login page; do not share it. The command does not reveal or decrypt passwords or Epic credentials.

## Self-host
The guided installer seeds a verifier in D1 automatically and writes the initial password and recovery code to a private local file. It no longer includes the admin password in the generated Worker or server environment. Rerunning the installer does not reset a prior owner. Store the recovery code in a password manager, then remove the private initial login file after changing the password.

Provider login, backend provisioning, Epic device authorization, and a protected bridge/encryption secret still require a trusted bootstrap. This milestone does not eliminate all runtime machine secrets.
