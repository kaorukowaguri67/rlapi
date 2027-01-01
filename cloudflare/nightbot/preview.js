// A local staging entry point with no main API, cron or production D1 binding.
import worker from '../worker.js';
import nightbot from './src/index.ts';
import {handleNightbotCredentials} from './credentials.js';
export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (path === "/internal/nightbot-credentials") {
      return handleNightbotCredentials(request, env);
    }
    if (path === "/internal/auth" || path === "/internal/auth-lease") {
      if (!env.AUTH_BRIDGE_SECRET || !env.NIGHTBOT_DB) return new Response("Unavailable", {status:503});
      return worker.fetch(request, {...env, DB: env.NIGHTBOT_DB});
    }
    if (!/^\/nightbot(?:\/|$)/.test(new URL(request.url).pathname)) {
      return new Response('Not found', {status:404});
    }
    return env.NIGHTBOT_ENABLED === 'true' ? nightbot.fetch(request, env, ctx) : new Response('Not found', {status:404});
  }
};
