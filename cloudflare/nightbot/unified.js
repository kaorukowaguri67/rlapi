import {managedNightbotEnv} from "../runtime-settings.js";
import nightbot from "./standalone.js";

export const isNightbotPath = path => path === "/nightbot" || path.startsWith("/nightbot/") ||
  path === "/internal/adapter-nonce" || path === "/internal/nightbot-credentials";

export function backendOrigin(env) {
  const raw = env.BACKEND_ORIGIN || "https://rocket-league-api.onrender.com";
  const u = new URL(raw);
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash || u.pathname !== "/") throw new Error("Invalid backend origin");
  return u.origin;
}

// Explicit projection: the main bridge key is never passed to Nightbot.
// The database binding is shared, but all Nightbot tables/leases are separate.
export async function unifiedNightbot(request, env, ctx) {
  try { env=await managedNightbotEnv(env); } catch { return new Response("Nightbot configuration unavailable",{status:503,headers:{"Cache-Control":"no-store"}}); }
  if (env.NIGHTBOT_ENABLED !== "true") return new Response("Not found",{status:404});
  const keys = [env.NIGHTBOT_ADMIN_API_KEY,env.NIGHTBOT_CREDENTIAL_STORE_KEY,
    env.NIGHTBOT_IDENTITY_KEY,env.NIGHTBOT_STATS_KEY,env.NIGHTBOT_ADAPTER_NONCE_KEY];
  if (!env.DB || keys.some(k=>!(/^[a-f0-9]{64}$/).test(k||"") || k===env.AUTH_BRIDGE_SECRET || k===env.WEBADMIN_PASSWORD) ||
      new Set(keys).size !== keys.length || !env.BACKEND_ORIGIN) return new Response("Nightbot configuration unavailable",{status:503,headers:{"Cache-Control":"no-store"}});
  let origin;
  try { origin=backendOrigin(env); } catch { return new Response("Nightbot configuration unavailable",{status:503}); }
  return nightbot.fetch(request, {
    NIGHTBOT_DB:env.DB, NIGHTBOT_ENABLED:"true",
    ADMIN_API_KEY:keys[0], NIGHTBOT_CREDENTIAL_STORE_KEY:keys[1],
    IDENTITY_RESOLVER_KEY:keys[2], STATS_SERVICE_KEY:keys[3], AUTH_BRIDGE_SECRET:keys[4],
    IDENTITY_RESOLVER_URL:origin+"/internal/nightbot/identity", STATS_SERVICE_URL:origin+"/internal/nightbot/stats",
    ENABLE_CREATION:env.NIGHTBOT_ENABLE_CREATION, COMMAND_SERVING_ENABLED:env.NIGHTBOT_COMMAND_SERVING_ENABLED,
    NIGHTBOT_SUPPORT_EMAIL:env.NIGHTBOT_SUPPORT_EMAIL, PUBLIC_COMMAND_ORIGIN:env.NIGHTBOT_PUBLIC_COMMAND_ORIGIN,
    NIGHTBOT_DAILY_COMMAND_BUDGET:env.NIGHTBOT_DAILY_COMMAND_BUDGET, NIGHTBOT_DAILY_UPSTREAM_BUDGET:env.NIGHTBOT_DAILY_UPSTREAM_BUDGET,
    STATS_TTL_SECONDS:env.NIGHTBOT_STATS_TTL_SECONDS
  },ctx);
}

