const bytes = new TextEncoder();
const hex = value => Array.from(new Uint8Array(value), b => b.toString(16).padStart(2, "0")).join("");
const digest = async body => hex(await crypto.subtle.digest("SHA-256", body));
const message = async (method, url, time, nonce, headers, body) => bytes.encode(JSON.stringify([
  method, url.pathname + url.search, time, nonce,
  ...["Nightbot-Owner", "Nightbot-Fence", "Nightbot-Action"].map(name => headers.get(name) || ""),
  await digest(body)
]));
const keyFor = secret => crypto.subtle.importKey("raw", bytes.encode(secret), {name: "HMAC", hash: "SHA-256"}, false, ["sign", "verify"]);
export async function signedHeaders(method, url, secret, body) {
  const headers = new Headers({"content-type": "application/json"});
  const time = String(Math.floor(Date.now() / 1000));
  const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
  const mac = await crypto.subtle.sign("HMAC", await keyFor(secret), await message(method, url, time, nonce, headers, bytes.encode(body)));
  headers.set("X-RL-Time", time);
  headers.set("X-RL-Nonce", nonce);
  headers.set("X-RL-Signature", hex(mac));
  return headers;
}
export async function admit(request, db, secret) {
  if (!/^[a-f0-9]{64}$/.test(secret || "") || !db) return new Response("Unavailable", {status: 503});
  const url = new URL(request.url);
  const time = request.headers.get("X-RL-Time") || "";
  const nonce = request.headers.get("X-RL-Nonce") || "";
  const mac = request.headers.get("X-RL-Signature") || "";
  const now = Math.floor(Date.now() / 1000);
  const denied = () => new Response("Unauthorized", {status: 401});
  if (url.protocol !== "https:" || !/^\d{10}$/.test(time) || Math.abs(now - Number(time)) > 30 ||
      !/^[a-f0-9]{32}$/.test(nonce) || !/^[a-f0-9]{64}$/.test(mac)) return denied();
  const max = 65536;
  if (Number(request.headers.get("content-length")) > max) return new Response("Too large", {status: 413});
  let body = new Uint8Array();
  try {
    if (request.body) {
      // Bound the stream before hashing it.
      const reader = request.body.getReader();
      const buffer = new Uint8Array(max);
      let size = 0;
      while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        if (size + value.length > max) {
          await reader.cancel();
          return new Response("Too large", {status: 413});
        }
        buffer.set(value, size);
        size += value.length;
      }
      body = buffer.subarray(0, size);
    }
    const signature = Uint8Array.from(mac.match(/../g), pair => parseInt(pair, 16));
    if (!await crypto.subtle.verify("HMAC", await keyFor(secret), signature,
        await message(request.method, url, time, nonce, request.headers, body))) return denied();
    const [, admitted] = await db.batch([
      db.prepare("DELETE FROM nightbot_request_nonces WHERE expires < unixepoch()"),
      db.prepare(`INSERT OR IGNORE INTO nightbot_request_nonces
        SELECT ?,? WHERE abs(unixepoch()-?)<=30 AND (SELECT count(*) FROM nightbot_request_nonces)<600`)
        .bind(nonce, Number(time)+30, Number(time))
    ]);
    if (!admitted.success) return new Response("Unavailable", {status: 503});
    if (admitted.meta.changes !== 1) return new Response("Replay or quota exceeded", {status: 429});
    const headers = new Headers(request.headers);
    headers.set("Authorization", "Bearer " + secret);
    headers.delete("Content-Length");
    return new Request(url, {method: request.method, headers, body: body.length ? body : undefined});
  } catch {
    return new Response("Unavailable", {status: 503});
  }
}
