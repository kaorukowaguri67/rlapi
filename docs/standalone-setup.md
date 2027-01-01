# Standalone setup without Cloudflare Access

Use Node.js 24, a Cloudflare account and any HTTPS host capable of running the Go binary or Docker container. The setup
creates a dedicated Worker and D1 database with a name starting
`rlapi-selfhost-`. It generates independent secrets, applies migrations,
deploys the signed Worker and checks the public HTTPS endpoint. Commands
and creation start disabled.

1. Choose your HTTPS server origin (for example `https://rlapi.example.org`). For Docker, build the included Dockerfile. Keep this standalone deployment separate from primary website credentials.
2. In the checkout, run `npx wrangler@4 login` once and approve Cloudflare
   access in your browser. Enable the account's workers.dev subdomain if prompted.
3. Run the setup. Set `PRIMARY_EPIC_ACCOUNT_ID` to the website account’s
   32-character public identifier. This blocks the website account from Nightbot
   device provisioning and login. Pass `--nightbot` to enable Nightbot without a support email. Providing an email remains supported. With neither, Nightbot stays off.

   ```sh
   PRIMARY_EPIC_ACCOUNT_ID=YOUR_WEBSITE_ACCOUNT_ID \
     node tools/selfhost.mjs rlapi-selfhost-example https://YOUR-SERVER.example --nightbot
   # Optional: append a support email
   ```

4. Load the generated `.selfhost/rlapi-selfhost-example/server.env` into your host's environment (the legacy `render.env` filename is also generated). Deploy the container or binary. Terminate TLS at your HTTPS reverse proxy. Open `/health`, then `/auth/nightbot?view=1` if Nightbot is enabled.
   Use any username and the generated `WEBADMIN_PASSWORD`. Authorize only the
   dedicated Nightbot Epic account.

Standalone mode has no primary Epic session or primary authentication UI.
It cannot read or write website credentials through the standalone Worker.
`AUTH_BRIDGE_URL` and `AUTH_BRIDGE_SECRET` authenticate staging replay checks.
Use mock providers to test website stats. Standalone makes no requests to the
production stats API. Keep all instances using the same dedicated Nightbot
account on one shared credential and lease store.

Access remains optional. To add it later, protect the Worker hostname and set
both `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` on the host. The installer
checks direct HTTPS by default. Set up the Access policy after setup succeeds.

## Exposed routes

| Surface | Access and limits |
| --- | --- |
| Worker `/internal/nightbot-credentials`, `/internal/adapter-nonce` | Nightbot only. Signed requests, D1 replay protection and fenced device storage. |
| Worker `/nightbot/api/admin/controls`, `/nightbot/api/admin/classify` | Separate signed admin key with atomic replay and quota checks. Other admin routes are excluded. |
| Worker `/nightbot`, `/health` under `/nightbot`, capabilities, parsing and creation | Explicit methods and existing generator gates. Creation applies per-client limits and requires verified adapters. |
| Worker `/nightbot/c/…` | Existing command token, serving switches and D1 command and upstream budgets. |
| Server `/health` | Public lightweight status. |
| Render `/auth/nightbot`, `/auth/nightbot/egs` | Owner password, process-wide request cap, same-origin HTTPS writes and one-time Nightbot nonce. |
| Server identity and stats adapters under `/internal/nightbot/` | Separate signed keys, single-use D1 nonce across instances and existing concurrency and request budgets. |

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


If the website account was accidentally authorized by an older standalone
build, stop all affected staging instances. Verify the D1 binding is staging,
disable its primary auth routes, and remove the staged copy of the primary
credentials. Leave production tokens and devices intact. Check that the
production health endpoint reports an authenticated connection before resuming
staging on the revised build.
