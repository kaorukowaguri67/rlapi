# Unified RLAPI self-hosting

One Cloudflare Worker, one D1 database, one HTTPS Go backend. Nightbot is optional and uses an independent Epic account, encrypted credential row, lease, and signing keys in the same installation. Existing legacy isolated installations remain supported; the installer will not overwrite their setup state.

1. Install Node.js 24, clone the repository, and run `npx wrangler@4 login`.
2. Choose a backend HTTPS origin that you control. Set `PRIMARY_EPIC_ACCOUNT_ID` to the primary Epic account's 32-character ID when enabling Nightbot; this prevents accidental reuse of the same Epic account.
3. Run:

   ```sh
   PRIMARY_EPIC_ACCOUNT_ID=YOUR_PRIMARY_EPIC_ID node tools/selfhost.mjs rlapi-selfhost-example https://api.example.org --nightbot
   # Omit --nightbot to install the primary site only.
   ```

4. The installer creates one Worker and one D1, applies the additive migrations, and writes private `.selfhost/rlapi-selfhost-example/server.env`. Load this into your one Go/Docker host. Configure TLS and open the backend's `/admin`. Authorize the primary account and then the distinct Nightbot account.
5. Nightbot generation and serving remain paused. Verify the primary health, the dedicated Nightbot account, and real lookups before enabling the Worker flags `NIGHTBOT_ENABLE_CREATION` and `NIGHTBOT_COMMAND_SERVING_ENABLED` and the admin switches. The generator is at the same Worker's `/nightbot/` and defaults to Kaoruko Waguri.

The installer configures the Worker’s `BACKEND_ORIGIN` so collectors and Nightbot adapters point at your own server. No second Worker, second database or second Go process is required. Access integration remains optional. Keep setup.json and the encryption key private; never put secrets in Git.

For existing isolated deployments, read [the migration/cutover guide](shared-nightbot-instance.md) before switching. Do not rerun the fresh installer over old setup state, delete credentials or alter primary authentication. The old standalone Worker remains available for backward compatibility until migration is verified.
