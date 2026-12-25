// Local-only bridge for the Go ownership test. No Cloudflare or Epic bindings.
import { DatabaseSync } from "node:sqlite";
import { createInterface } from "node:readline";
import worker from "../../../cloudflare/worker.js";

globalThis.fetch = async () => { throw Error("external request forbidden"); };
const db = new DatabaseSync(":memory:");
db.exec(`CREATE TABLE service_auth (id INTEGER PRIMARY KEY, account_id TEXT,
  refresh_token TEXT, eos_refresh_token TEXT, updated_at INTEGER);
  INSERT INTO service_auth VALUES(1,'owner','original','original',0)`);
const DB = {
  prepare(query) {
    const stmt = db.prepare(query);
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      first() { return stmt.get(...args); },
      run() { return {success:true, meta:stmt.run(...args)}; }
    };
  }
};
for await (const line of createInterface({input:process.stdin})) {
  if (line === "expire") {
    db.exec("UPDATE auth_refresh_lock SET locked_until=0 WHERE id=2");
    console.log("{}");
    continue;
  }
  const req = new Request("https://fixture.invalid/internal/auth-lease", {
    method:"POST", headers:{Authorization:"Bearer fixture"}, body:line
  });
  const res = await worker.fetch(req, {DB, AUTH_BRIDGE_SECRET:"fixture"});
  console.log(JSON.stringify({status:res.status, body:await res.json()}));
}
