export async function handleNightbotCredentials(request, env) {
      const expected = env.NIGHTBOT_CREDENTIAL_STORE_KEY;
      const supplied = request.headers.get("Authorization") || "";
      const encoder = new TextEncoder();
      const left = encoder.encode(supplied);
      const right = encoder.encode("Bearer " + (expected || ""));
      let difference = left.length ^ right.length;
      for (let i = 0; i < right.length; i++) difference |= (left[i] || 0) ^ right[i];
      if (!expected || expected.length < 32 || expected === env.AUTH_BRIDGE_SECRET ||
          expected === env.ADMIN_API_KEY || difference !== 0) {
        return new Response("Unauthorized", {status:401});
      }
      if (!env.NIGHTBOT_DB) return new Response("Unavailable", {status:503});
      try {
        // Only the isolated standalone adapter opts into bounded recovery.
        // A cooldown is a retry policy, not a claim of provider logout.
        const automatic = env.NIGHTBOT_BOUNDED_RECOVERY === true;
        const cooldown = automatic ? 120 : 0;
        const db = env.NIGHTBOT_DB;
        const owner = request.headers.get("Nightbot-Owner") || "";
        const fence = request.headers.get("Nightbot-Fence") || "";
        const action = request.headers.get("Nightbot-Action");
        const conflict = () => new Response("Lease unavailable", {status:409});
        const ok = () => new Response(null, {status:204});
        const json = row => Response.json(row, {headers:{"Cache-Control":"no-store"}});
        // Signed read-only diagnostic: never returns ciphertext, owner or account ID.
        if (request.method === "GET" && action === "status") {
          const row = await db.prepare(`SELECT CASE WHEN length(ciphertext)>0 THEN 1 ELSE 0 END AS configured,
            armed, fence, MAX(0,expires-unixepoch()) AS remaining_seconds,
            CASE WHEN armed=1 AND ?=1 THEN MAX(0,expires+?-unixepoch()) ELSE MAX(0,expires-unixepoch()) END AS retry_after_seconds,
            ? AS automatic_recovery
            FROM nightbot_credentials WHERE id=1`).bind(+automatic,cooldown,+automatic).first();
          return row ? json(row) : new Response("Unavailable",{status:503});
        }
        if (request.method === "GET" && !owner) return conflict();
        if (!/^[a-f0-9]{64}$/.test(owner)) return conflict();
        if (request.method === "PATCH" && action === "acquire") {
          // Atomically fence every stale owner. Armed crashes get an additional
          // cooldown, but only in the isolated dedicated-account deployment.
          const row = await db.prepare(`UPDATE nightbot_credentials
            SET owner=?, fence=fence+1, expires=unixepoch()+60, armed=0
            WHERE id=1 AND expires<=unixepoch()
              AND (armed=0 OR (?=1 AND expires+?<=unixepoch()))
            RETURNING fence`).bind(owner,+automatic,cooldown).first();
          return row ? json(row) : conflict();
        }
        if (!/^[1-9][0-9]*$/.test(fence)) return conflict();
        const live = "id=1 AND owner=? AND fence=? AND expires>unixepoch()";
        const change = async (set, extra="", ...values) => {
          const row = await db.prepare(`UPDATE nightbot_credentials SET ${set}
            WHERE ${live} ${extra} RETURNING fence`).bind(...values,owner,Number(fence)).first();
          return row ? ok() : conflict();
        };
        if (request.method === "PATCH") {
          switch(action) {
            case "renew": return await change("expires=unixepoch()+60");
            case "arm": return await change("armed=1","AND armed=0");
            case "release": return await change("armed=0,owner='',expires=0");
            // Persist only bounded, allowlisted delays, never arbitrary caller input.
            // Preserve an armed socket's additional 120s safety window.
            case "defer_network":
            case "defer_duplicate":
            case "defer_rate":
            case "defer_auth":
            case "defer_store":
            case "defer_config": {
              if (!automatic) return conflict();
              const delay = {defer_network:15,defer_duplicate:180,defer_rate:120,defer_auth:300,defer_store:30,defer_config:600}[action];
              return await change("owner='',expires=unixepoch()+?", "", delay);
            }
            default: return conflict();
          }
        }
        if (request.method === "GET") {
          const row = await db.prepare("SELECT ciphertext FROM nightbot_credentials WHERE "+live).bind(owner,Number(fence)).first();
          return row ? json(row) : conflict();
        }
        if (request.method === "POST") {
          if (Number(request.headers.get("Content-Length")) > 4096) return new Response("Too large", {status:413});
          if (!request.body) return new Response("Invalid", {status:400});
          const reader=request.body.getReader();
          const chunks=[];
          let size=0;
          try {
            while (true) {
              const {done,value}=await reader.read();
              if(done) break;
              size+=value.length;
              if(size>4096) {await reader.cancel();return new Response("Too large", {status:413});}
              chunks.push(value);
            }
          } finally {reader.releaseLock();}
          const data=new TextDecoder().decode(Uint8Array.from(chunks.flatMap(chunk=>Array.from(chunk))));
          if (!/^[A-Za-z0-9+/=]+$/.test(data)) return new Response("Invalid", {status:400});
          return await change("ciphertext=?,updated_at=unixepoch()","AND armed=0",data);
        }
        if (request.method === "DELETE") {
          return await change("ciphertext='',updated_at=unixepoch()","AND armed=0");
        }
        return new Response("Method not allowed", {status:405});
      } catch { return new Response("Unavailable", {status:503}); }
}
