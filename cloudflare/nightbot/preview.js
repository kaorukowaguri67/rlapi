// A local staging entry point with no main API, cron or production D1 binding.
import worker from '../worker.js';
export default {
  fetch(request, env) {
    if (!/^\/nightbot(?:\/|$)/.test(new URL(request.url).pathname)) {
      return new Response('Not found', {status:404});
    }
    return worker.fetch(request, env);
  }
};
