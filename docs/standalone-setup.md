# Standalone setup without Cloudflare Access

Use Node.js 24, a Cloudflare Free account and a Free Render service. The setup
creates a dedicated Worker and D1 database with a name starting
`rlapi-selfhost-`. It generates independent secrets, applies migrations,
deploys the signed Worker and checks the public HTTPS endpoint. Commands
and creation start disabled.

1. Connect your fork to a new **Free** Render Docker web service. Select the
   branch with these changes and leave auto-deploy off. Use no existing
   environment groups. Copy the service's `https://….onrender.com` URL.
2. In the checkout, run `npx wrangler@4 login` once and approve Cloudflare
   access in your browser. Enable the account's workers.dev subdomain if prompted.
3. Run the setup. Omit the final email to leave Nightbot off.

   ```sh
   node tools/selfhost.mjs rlapi-selfhost-example https://YOUR-SERVICE.onrender.com help@example.com
   ```

4. In Render's Environment page, import the generated
   `.selfhost/rlapi-selfhost-example/render.env` with **Add from .env** and
   deploy. Open `/health`, then open `/auth/manage`. Use any username and the
   generated `WEBADMIN_PASSWORD`. Follow Epic's device authorization prompts.
   For Nightbot, open `/auth/nightbot?view=1` and use a separate Epic account.

Access remains optional. To add it later, protect the Worker hostname and set
both `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` in Render. The installer
checks direct HTTPS by default. Set up the Access policy after setup succeeds.

## Exposed routes

| Surface | Access and limits |
| --- | --- |
| Worker `/internal/auth`, `/internal/auth-lease` | Signed requests and D1 nonce admission. Existing credential fencing still applies. |
| Worker `/internal/nightbot-credentials`, `/internal/adapter-nonce` | Nightbot only. Signed requests, D1 replay protection and fenced device storage. |
| Worker `/nightbot/api/admin/controls`, `/nightbot/api/admin/classify` | Separate signed admin key with atomic replay and quota checks. Other admin routes are excluded. |
| Worker `/nightbot`, `/health` under `/nightbot`, capabilities, parsing and creation | Explicit methods and existing generator gates. Creation applies per-client limits and requires verified adapters. |
| Worker `/nightbot/c/…` | Existing command token, serving switches and D1 command and upstream budgets. |
| Render `/health` | Public lightweight status. |
| Render `/auth/manage`, `/auth/start`, `/auth/status`, `/auth/complete`, `/auth/nightbot`, `/auth/nightbot/egs` | Owner password, process-wide request cap, same-origin HTTPS writes and existing device flow or one-time Nightbot nonce. |
| Render identity and stats adapters under `/internal/nightbot/` | Separate signed keys, single-use D1 nonce across instances and existing concurrency and request budgets. |

All other routes return 404 in standalone mode. Internal signatures bind the
method, target, body, timestamp, nonce and Nightbot lease headers. Invalid or
expired requests stop before application logic. Database failures block
authenticated operations. The Worker does not publish preview URLs or run cron.

## Recovery

Rerun setup with the same arguments after a failed step. Keep the private
`setup.json` for retries and back up the Nightbot encryption key separately
from D1. If database creation succeeded before the installer saved the ID,
copy the new, empty database's ID into the `database` field in that setup file.
Never supply a production database. Restore the existing key or revoke the
old Epic device and relink if the encryption key is lost. For interrupted
upstream handoffs, follow the [session recovery instructions](./NIGHTBOT_INTEGRATION.md#session-exclusion-and-recovery).
Keep serving disabled until live upstream handoff has been verified.
