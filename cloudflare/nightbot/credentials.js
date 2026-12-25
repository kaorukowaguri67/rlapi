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
            armed, fence, MAX(0,expires-unixepoch()) AS remaining_seconds
            FROM nightbot_credentials WHERE id=1`).first();
          return row ? json(row) : new Response("Unavailable",{status:503});
        }
        if (request.method === "GET" && !owner) return conflict();
        if (!/^[a-f0-9]{64}$/.test(owner)) return conflict();
        if (request.method === "PATCH" && action === "acquire") {
          // An expired timer alone cannot prove a prior socket or login ended.
          const row = await db.prepare(`UPDATE nightbot_credentials
            SET owner=?, fence=fence+1, expires=unixepoch()+60
            WHERE id=1 AND expires<=unixepoch() AND armed=0 RETURNING fence`).bind(owner).first();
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
