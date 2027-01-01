// Internal-only D1 operations. Password derivation runs on the Go backend;
// D1 holds only salted verifiers and hashes of high-entropy random tokens.
const hex=(v,n)=>typeof v==="string"&&v.length===n&&/^[a-f0-9]+$/.test(v);
const gen=v=>Number.isSafeInteger(v)&&v>0;
const json=(data,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
const changed=r=>r.meta?.changes===1;
export async function ownerAuth(request,env){
 if(!env.AUTH_BRIDGE_SECRET||request.headers.get("Authorization")!=="Bearer "+env.AUTH_BRIDGE_SECRET)return json({error:"Unauthorized"},401);
 if(request.method!=="POST")return json({error:"Method not allowed"},405);
 try{
  const raw=await request.text();if(raw.length>4096)return json({error:"Invalid request"},400);
  let b;try{b=JSON.parse(raw)}catch{return json({error:"Invalid request"},400)}
  if(!b||typeof b!=="object")return json({error:"Invalid request"},400);
  const db=env.DB,now=Math.floor(Date.now()/1000);
  const read=()=>db.prepare("SELECT password_salt,password_hash,recovery_hash,generation FROM owner_auth WHERE id=1").first();
  if(b.op==="init"){
   if(!hex(b.salt,32)||!hex(b.hash,64)||!(b.recovery==null||hex(b.recovery,64)))return json({error:"Invalid verifier"},400);
   await db.prepare("INSERT OR IGNORE INTO owner_auth(id,password_salt,password_hash,recovery_hash) VALUES(1,?,?,?)").bind(b.salt,b.hash,b.recovery??null).run();
   return json({ok:true});
  }
  if(b.op==="attempt"){
   // Reserve an attempt atomically BEFORE doing expensive password verification.
   const r=await db.prepare("UPDATE owner_auth SET attempts=CASE WHEN retry_at<=? THEN 1 ELSE attempts+1 END,retry_at=CASE WHEN retry_at<=? THEN ? ELSE retry_at END WHERE id=1 AND (retry_at<=? OR attempts<12)").bind(now,now,now+300,now).run();
   if(!changed(r)){const a=await read();return json({error:a?"Too many attempts":"Owner not initialized"},a?429:404)}
   return json(await read());
  }
  if(b.op==="verified"){
   if(!gen(b.generation))return json({error:"Invalid generation"},400);
   const r=await db.prepare("UPDATE owner_auth SET attempts=0,retry_at=0 WHERE id=1 AND generation=?").bind(b.generation).run();
   return changed(r)?json({ok:true}):json({error:"Authentication changed"},409);
  }
  if(b.op==="session"){
   if(!hex(b.token,64))return json({error:"Invalid token"},400);
   const row=await db.prepare("SELECT s.generation FROM owner_sessions s JOIN owner_auth a ON a.id=1 AND a.generation=s.generation WHERE s.token_hash=? AND s.expires_at>?").bind(b.token,now).first();
   return row?json(row):json({error:"Unauthorized"},401);
  }
  if(b.op==="grant"){
   if(!hex(b.token,64)||!gen(b.generation))return json({error:"Invalid grant"},400);
   const r=await db.batch([
    db.prepare("DELETE FROM owner_sessions WHERE expires_at<=? OR generation<>(SELECT generation FROM owner_auth WHERE id=1)").bind(now),
    db.prepare("INSERT INTO owner_sessions(token_hash,generation,expires_at) SELECT ?,generation,? FROM owner_auth WHERE id=1 AND generation=?").bind(b.token,now+28800,b.generation),
    db.prepare("UPDATE owner_auth SET attempts=0,retry_at=0 WHERE id=1 AND generation=?").bind(b.generation),
    db.prepare("DELETE FROM owner_sessions WHERE token_hash IN (SELECT token_hash FROM owner_sessions ORDER BY expires_at DESC,token_hash DESC LIMIT -1 OFFSET 32)")
   ]);
   return changed(r[1])?json({ok:true}):json({error:"Authentication changed"},409);
  }
  if(b.op==="logout"){
   if(!hex(b.token,64))return json({error:"Invalid token"},400);
   await db.prepare("DELETE FROM owner_sessions WHERE token_hash=?").bind(b.token).run();return json({ok:true});
  }
  if(b.op==="rotate"){
   if(!gen(b.generation)||!hex(b.salt,32)||!hex(b.hash,64)||!hex(b.recovery,64)||!hex(b.proof,64)||typeof b.recovering!=="boolean")return json({error:"Invalid verifier"},400);
   // The Go server verifies the current password or recovery code before issuing this
   // authenticated request. CAS makes recovery codes single-use and revokes all sessions.
   const r=await db.prepare("UPDATE owner_auth SET password_salt=?,password_hash=?,recovery_hash=?,generation=generation+1,attempts=0,retry_at=0 WHERE id=1 AND generation=? AND "+(b.recovering?"recovery_hash":"password_hash")+"=?").bind(b.salt,b.hash,b.recovery,b.generation,b.proof).run();
   return changed(r)?json({ok:true}):json({error:"Authentication changed"},409);
  }
  if(b.op==="recovery"){
   if(!gen(b.generation)||!hex(b.recovery,64)||!hex(b.token,64))return json({error:"Invalid recovery"},400);
   const r=await db.prepare("UPDATE owner_auth SET recovery_hash=? WHERE id=1 AND generation=? AND EXISTS(SELECT 1 FROM owner_sessions WHERE token_hash=? AND generation=? AND expires_at>?)").bind(b.recovery,b.generation,b.token,b.generation,now).run();
   return changed(r)?json({ok:true}):json({error:"Unauthorized"},401);
  }
  return json({error:"Invalid operation"},400);
 }catch{return json({error:"Owner credential storage unavailable"},503)}
}
