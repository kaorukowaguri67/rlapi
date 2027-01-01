import {randomBytes, pbkdf2Sync, createHash, createHmac} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {signedHeaders} from '../cloudflare/nightbot/signing.js';
import {spawnSync} from 'node:child_process';
import {parseSelfhostArgs} from './selfhost-args.mjs';

const parsed = parseSelfhostArgs(process.argv.slice(2), process.env.PRIMARY_EPIC_ACCOUNT_ID);
if (!parsed) {
  console.error('Nightbot automatically pins the primary Epic account once linked.');
  console.error('Usage: node tools/selfhost.mjs rlapi-selfhost-NAME https://YOUR-SERVER.example [support-email] [--nightbot] [--local]');
  process.exit(1);
}
const {name, renderOrigin, support, nightbot, primaryID, local} = parsed;
const root = fileURLToPath(new URL('..', import.meta.url));
const dir = resolve(root, '.selfhost', name);
mkdirSync(dir, {recursive: true, mode: 0o700});
const save = (file, data) => writeFileSync(resolve(dir, file), data, {mode: 0o600});
function wrangler(...params) {
  const result = spawnSync('npx', ['--yes','wrangler@4',...params], {cwd: dir, encoding:'utf8'});
  if (result.status !== 0) {
    throw new Error(`Wrangler ${params.slice(0,2).join(' ')} failed. Check Cloudflare login, Free account limits and permissions. Your local setup files are kept for retry.`);
  }
  return result.stdout;
}
const stateFile = resolve(dir, 'setup.json');
const makeKey = () => randomBytes(32).toString('hex');
let state;
try {
  state = JSON.parse(readFileSync(stateFile, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  state = {
    architecture:'unified-v1', local, renderOrigin, support: support || '', nightbot, managedNightbot:true,
    AUTH_BRIDGE_SECRET: makeKey(),
    OWNER_INITIAL_PASSWORD: makeKey(), OWNER_RECOVERY_CODE: randomBytes(32).toString("base64url")
  };
  save('setup.json', JSON.stringify(state));
}
if (state.architecture !== 'unified-v1') throw new Error('Legacy isolated installation: preserve its database and credentials; follow docs/shared-nightbot-instance.md for migration. Do not overwrite setup.json.');
if (state.local !== local || state.renderOrigin !== renderOrigin || state.support !== (support || '') || (state.nightbot ?? Boolean(state.ADMIN_API_KEY)) !== nightbot) {
  throw new Error('Use the original setup arguments for this name. Choose a new name for a separate install.');
}
if (!state.database) {
  if (local) state.database = '00000000-0000-4000-8000-000000000001';
  else {
    const result = wrangler('d1','create',name);
    const id = result.match(/database_id"?\s*[:=]\s*"([a-f0-9-]{36})"/)?.[1];
    if (!id) throw new Error('Database creation returned no ID. Recover the new database ID into setup.json before retrying.');
    state.database = id;
  }
  save('setup.json', JSON.stringify(state));
}
const managed=state.managedNightbot===true;
if(nightbot&&!managed&&!primaryID)throw new Error("Legacy Nightbot installations require their original primary account ID.");
const vars = {
  BACKEND_ORIGIN: renderOrigin, TRACKER_DISTRIBUTION_ENABLED:'0', NIGHTBOT_ENABLED:String(nightbot&&!managed),
  NIGHTBOT_ENABLE_CREATION:'false', NIGHTBOT_COMMAND_SERVING_ENABLED:'false',
  ...(nightbot && support ? {NIGHTBOT_SUPPORT_EMAIL:support} : {})
};
const secrets = {AUTH_BRIDGE_SECRET:state.AUTH_BRIDGE_SECRET};
if (nightbot&&!managed) Object.assign(secrets,{
  NIGHTBOT_ADMIN_API_KEY:state.ADMIN_API_KEY, NIGHTBOT_CREDENTIAL_STORE_KEY:state.NIGHTBOT_CREDENTIAL_STORE_KEY,
  NIGHTBOT_ADAPTER_NONCE_KEY:state.NIGHTBOT_ADAPTER_NONCE_KEY,
  NIGHTBOT_IDENTITY_KEY:state.IDENTITY_RESOLVER_KEY, NIGHTBOT_STATS_KEY:state.STATS_SERVICE_KEY
});
save('wrangler.json', JSON.stringify({
  name, main:'../../cloudflare/worker.js', compatibility_date:'2026-12-08',
  workers_dev:!local, preview_urls:false, observability:{enabled:false}, vars,
  d1_databases:[{binding:'DB',database_name:name,database_id:state.database,migrations_dir:'../../cloudflare/migrations'}],
  ...(!local?{triggers:{crons:['*/2 * * * *']}}:{})
},null,2));
save('worker-secrets.json', JSON.stringify(secrets));
if (local) save('.dev.vars', Object.entries(secrets).map(pair=>pair.join('=')).join('\n')+'\n');
wrangler('d1','migrations','apply','DB',local?'--local':'--remote');
if(managed){
 const quote=s=>"'"+s.replaceAll("'","''")+"'";
 // All public serving switches remain off in nightbot_controls until the owner
 // verifies their dedicated account. Reruns never change existing settings.
 save('runtime-bootstrap.sql', `INSERT OR IGNORE INTO runtime_settings(id,nightbot_enabled,backend_origin,nightbot_creation,nightbot_serving,primary_account_id,support_email) VALUES(1,${+nightbot},${quote(renderOrigin)},1,1,${quote(primaryID)},${quote(support||"")});\n`);
 wrangler('d1','execute','DB',local?'--local':'--remote','--file','runtime-bootstrap.sql');
}
// Seed only an uninitialized database. Reruns never overwrite an existing owner.
const initialPassword=state.OWNER_INITIAL_PASSWORD || state.WEBADMIN_PASSWORD;
if(initialPassword){
  const salt=randomBytes(16), hash=pbkdf2Sync(initialPassword,salt,600000,32,'sha256').toString('hex');
  const recovery=state.OWNER_RECOVERY_CODE?createHash('sha256').update(state.OWNER_RECOVERY_CODE).digest('hex'):null;
  save('owner-bootstrap.sql', `INSERT OR IGNORE INTO owner_auth(id,password_salt,password_hash,recovery_hash) VALUES(1,'${salt.toString('hex')}','${hash}',${recovery?"'"+recovery+"'":"NULL"});\n`);
  wrangler('d1','execute','DB',local?'--local':'--remote','--file','owner-bootstrap.sql');
  if(state.OWNER_RECOVERY_CODE) save('owner-login.txt', `Initial password: ${initialPassword}\nInitial recovery code: ${state.OWNER_RECOVERY_CODE}\nKeep private. Change the password in the admin panel and remove this file. Rerunning setup does not reset credentials.\n`);
}
const deployed = local ? '' : wrangler('deploy','--secrets-file','worker-secrets.json');
const origin = local ? 'https://localhost:8787' : deployed.match(/https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev/i)?.[0];
if (!origin || (!local && !origin.startsWith('https://'+name+'.'))) throw new Error('Could not confirm the deployed Worker URL.');
if (!local) {
  const get = (url, options = {}) => fetch(url, {...options, redirect:'manual', signal:AbortSignal.timeout(10000)});
  if (!(await get(new URL('/',origin))).ok) throw new Error('Primary Worker health check failed.');
  if ((await get(new URL('/internal/auth',origin))).status !== 401) throw new Error('Primary auth route is not protected.');
  if (nightbot&&(!managed||primaryID)) {
    const url = new URL('/internal/adapter-nonce', origin);
    const body = JSON.stringify({nonce:randomBytes(16).toString('hex'),time:Math.floor(Date.now()/1000)});
    const nonceKey=managed?createHmac('sha256',state.AUTH_BRIDGE_SECRET).update('rlapi/managed-nightbot/v1/NIGHTBOT_ADAPTER_NONCE_KEY').digest('hex'):state.NIGHTBOT_ADAPTER_NONCE_KEY;
    const headers = await signedHeaders('POST', url, nonceKey, body);
    const unsigned = await get(url,{method:'POST',body});
    const authorized = await get(url,{method:'POST',headers,body});
    const replay = await get(url,{method:'POST',headers,body});
    if (unsigned.status !== 401 || authorized.status !== 204 || replay.status !== 429) {
      throw new Error('The deployed Worker failed the security check. Check the Worker URL, secrets and migrations.');
    }
    const health = await get(new URL('/nightbot/health',origin));
    const report = await health.json();
    if (!health.ok || report.status !== 'configured' || (!managed&&(report.serving !== 'disabled' || report.creation !== 'disabled'))) {
      throw new Error('Nightbot configuration check failed.');
    }
  }
}
const render = {
  RLAPI_STANDALONE:'false',
  AUTH_BRIDGE_URL:origin+'/internal/auth', AUTH_BRIDGE_SECRET:state.AUTH_BRIDGE_SECRET,
  ...(primaryID?{RL_PLAYER_ID:primaryID}:{}),
  ...(!managed?{NIGHTBOT_ENABLED:String(nightbot), NIGHTBOT_SHARED_INSTANCE:String(nightbot)}:{}),
  ...(nightbot&&!managed ? {PRIMARY_EPIC_ACCOUNT_ID:primaryID, NIGHTBOT_ADAPTER_NONCE_KEY:state.NIGHTBOT_ADAPTER_NONCE_KEY, NIGHTBOT_ADMIN_ORIGIN:origin, NIGHTBOT_ADMIN_API_KEY:state.ADMIN_API_KEY,
    NIGHTBOT_CREDENTIAL_STORE_KEY:state.NIGHTBOT_CREDENTIAL_STORE_KEY,
    NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY:state.NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY,
    NIGHTBOT_IDENTITY_KEY:state.IDENTITY_RESOLVER_KEY, NIGHTBOT_STATS_KEY:state.STATS_SERVICE_KEY} : {})
};
const serverEnv = Object.entries(render).map(pair=>pair.join('=')).join('\n')+'\n';
save('server.env',serverEnv);
save('render.env',serverEnv); // Backward-compatible name for existing installations.
console.log(`Setup files ready in .selfhost/${name}. Load server.env into your HTTPS backend host. Back up setup.json privately. New installations receive an owner-login.txt file; passwords are stored as D1 hashes, not environment variables.`);


