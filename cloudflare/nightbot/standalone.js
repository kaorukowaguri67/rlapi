import nightbot from "./src/index.ts";
import {handleNightbotCredentials} from "./credentials.js";
import {admit} from "./signing.js";

const authRoutes = new Map([
  ["/internal/adapter-nonce", ["POST"]],
  ["/internal/nightbot-credentials", ["GET", "POST", "PATCH", "DELETE"]],
  ["/nightbot/api/admin/controls", ["GET", "POST"]],
  ["/nightbot/api/admin/classify", ["POST"]],
  ["/nightbot/api/admin/commands", ["GET"]],
  ["/nightbot/api/admin/commands/channels", ["GET"]],
  ["/nightbot/api/admin/channels", ["GET"]],
  ["/nightbot/api/admin/commands/state", ["POST"]],
  ["/nightbot/api/admin/alias", ["POST"]],
  ["/nightbot/api/admin/account", ["POST"]]
]);
const publicRoutes = new Map([
  ["/nightbot", ["GET"]], ["/nightbot/", ["GET"]],
  ["/nightbot/health", ["GET"]], ["/nightbot/api/capabilities", ["GET"]],
  ["/nightbot/api/identity/parse", ["POST"]], ["/nightbot/api/identity/verify", ["POST"]], ["/nightbot/api/commands", ["POST"]]
]);

async function claimAdapterNonce(request, db) {
  try {
    const {nonce, time} = await request.json();
    if (typeof nonce !== "string" || !/^[a-f0-9]{32}$/.test(nonce) || !Number.isSafeInteger(time)) {
      return new Response("Invalid nonce", {status: 400});
    }
    const row = await db.prepare(`INSERT OR IGNORE INTO nightbot_request_nonces
      SELECT ?,? WHERE abs(unixepoch()-?)<=30 RETURNING nonce`)
      .bind("adapter:"+nonce,time+30,time).first();
    return new Response(null,{status:row?204:429});
  } catch {
    return new Response("Unavailable",{status:503});
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const methods = authRoutes.get(path) || publicRoutes.get(path) ||
      (/^\/nightbot\/c\/[A-Za-z0-9_-]{1,128}$/.test(path) ? ["GET"] : []);
    let response;
    if (url.protocol !== "https:" || !methods.includes(request.method) ||
        env.NIGHTBOT_ENABLED !== "true") {
      response = new Response("Not found", {status: 404});
    } else if (authRoutes.has(path)) {
      const secret = path.startsWith("/nightbot/") ? env.ADMIN_API_KEY :
        path.endsWith("nightbot-credentials") ? env.NIGHTBOT_CREDENTIAL_STORE_KEY : env.AUTH_BRIDGE_SECRET;
      const admitted = await admit(request, env.NIGHTBOT_DB, secret);
      if (admitted instanceof Response) response = admitted;
      else if (path === "/internal/adapter-nonce") response = await claimAdapterNonce(admitted, env.NIGHTBOT_DB);
      else if (path === "/internal/nightbot-credentials") response = await handleNightbotCredentials(admitted, {...env, NIGHTBOT_BOUNDED_RECOVERY:true});
      else response = await nightbot.fetch(admitted, env, ctx);
    } else {
      response = await nightbot.fetch(request, {...env, SIGNED_ADAPTERS: "true"}, ctx);
    }
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");
    headers.set("Referrer-Policy", "no-referrer");
    return new Response(response.body, {status: response.status, headers});
  }
};
