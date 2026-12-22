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
        if (request.method === "GET") {
          const row = await env.NIGHTBOT_DB.prepare("SELECT ciphertext FROM nightbot_credentials WHERE id=1").first();
          return Response.json(row || {}, {headers:{"Cache-Control":"no-store"}});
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
          await env.NIGHTBOT_DB.prepare("INSERT INTO nightbot_credentials VALUES(1,?,unixepoch()) ON CONFLICT(id) DO UPDATE SET ciphertext=excluded.ciphertext,updated_at=excluded.updated_at").bind(data).run();
          return new Response(null, {status:204});
        }
        if (request.method === "DELETE") {
          await env.NIGHTBOT_DB.prepare("DELETE FROM nightbot_credentials WHERE id=1").run();
          return new Response(null, {status:204});
        }
        return new Response("Method not allowed", {status:405});
      } catch { return new Response("Unavailable", {status:503}); }
}
