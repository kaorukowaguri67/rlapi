import {randomBytes} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {signedHeaders} from '../cloudflare/nightbot/signing.js';
import {spawnSync} from 'node:child_process';

const args = process.argv.slice(2);
const [name, renderOrigin, support] = args.filter(arg => arg !== "--local");
const nightbot = Boolean(support);
const primaryID = (process.env.PRIMARY_EPIC_ACCOUNT_ID || "").trim();
const local = args.includes('--local');
if (!/^rlapi-selfhost-[a-z0-9][a-z0-9-]{2,24}$/.test(name || '') ||
    !/^https:\/\/[a-z0-9-]+\.onrender\.com$/.test(renderOrigin || '') ||
    (nightbot && !/^[a-f0-9]{32}$/i.test(primaryID)) ||
    (nightbot && !/^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(support)) || args.length > 4 ||
    (args.length === 4 && !local)) {
  console.error('For Nightbot, set PRIMARY_EPIC_ACCOUNT_ID to the website account ID.');
  console.error('Usage: node tools/selfhost.mjs rlapi-selfhost-NAME https://NAME.onrender.com [support-email] [--local]');
  process.exit(1);
}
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
    local, renderOrigin, support: support || '',
    AUTH_BRIDGE_SECRET: makeKey(),
    WEBADMIN_PASSWORD: makeKey(),
    ...(nightbot ? {
      ADMIN_API_KEY: makeKey(), NIGHTBOT_CREDENTIAL_STORE_KEY: makeKey(),
      NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      IDENTITY_RESOLVER_KEY: makeKey(), STATS_SERVICE_KEY: makeKey()
    } : {})
  };
  save('setup.json', JSON.stringify(state));
}
if (state.local !== local || state.renderOrigin !== renderOrigin || state.support !== (support || '')) {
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
const vars = {
  NIGHTBOT_ENABLED: String(nightbot), ENABLE_CREATION: 'false', COMMAND_SERVING_ENABLED: 'false',
  ...(nightbot ? {NIGHTBOT_SUPPORT_EMAIL: support,
    IDENTITY_RESOLVER_URL: renderOrigin+'/internal/nightbot/identity',
    STATS_SERVICE_URL: renderOrigin+'/internal/nightbot/stats'} : {})
};
const secrets = {AUTH_BRIDGE_SECRET: state.AUTH_BRIDGE_SECRET};
for (const key of ['ADMIN_API_KEY','NIGHTBOT_CREDENTIAL_STORE_KEY','IDENTITY_RESOLVER_KEY','STATS_SERVICE_KEY']) {
  if (nightbot) secrets[key] = state[key];
}
save('wrangler.json', JSON.stringify({
  name, main: '../../cloudflare/nightbot/standalone.js', compatibility_date: '2026-01-01',
  workers_dev: !local, preview_urls: false, observability: {enabled:false}, vars,
  d1_databases: [{binding:'NIGHTBOT_DB',database_name:name,database_id:state.database,migrations_dir:'../../cloudflare/nightbot/migrations'}]
},null,2));
save('worker-secrets.json', JSON.stringify(secrets));
if (local) save('.dev.vars', Object.entries(secrets).map(pair=>pair.join('=')).join('\n')+'\n');
wrangler('d1','migrations','apply','NIGHTBOT_DB',local?'--local':'--remote');
const deployed = local ? '' : wrangler('deploy','--secrets-file','worker-secrets.json');
const origin = local ? 'https://localhost:8787' : deployed.match(/https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev/i)?.[0];
if (!origin || (!local && !origin.startsWith('https://'+name+'.'))) throw new Error('Could not confirm the deployed Worker URL.');
if (!local) {
  const get = (url, options = {}) => fetch(url, {...options, redirect:'manual', signal:AbortSignal.timeout(10000)});
  for (const path of ['/internal/auth','/internal/auth-lease','/internal/refresh']) {
    if ((await get(new URL(path,origin))).status !== 404) throw new Error('A primary auth route is exposed.');
  }
  if (nightbot) {
    const url = new URL('/internal/adapter-nonce', origin);
    const body = JSON.stringify({nonce:randomBytes(16).toString('hex'),time:Math.floor(Date.now()/1000)});
    const headers = await signedHeaders('POST', url, state.AUTH_BRIDGE_SECRET, body);
    const unsigned = await get(url,{method:'POST',body});
    const authorized = await get(url,{method:'POST',headers,body});
    const replay = await get(url,{method:'POST',headers,body});
    if (unsigned.status !== 401 || authorized.status !== 204 || replay.status !== 429) {
      throw new Error('The deployed Worker failed the security check. Check the Worker URL, secrets and migrations.');
    }
    const health = await get(new URL('/nightbot/health',origin));
    const report = await health.json();
    if (!health.ok || report.status !== 'configured' || report.serving !== 'disabled' || report.creation !== 'disabled') {
      throw new Error('Nightbot configuration check failed.');
    }
  }
}
const render = {
  RLAPI_STANDALONE:'true', WEBADMIN_PASSWORD:state.WEBADMIN_PASSWORD,
  AUTH_BRIDGE_URL:origin, AUTH_BRIDGE_SECRET:state.AUTH_BRIDGE_SECRET,
  NIGHTBOT_ENABLED:String(nightbot),
  ...(nightbot ? {PRIMARY_EPIC_ACCOUNT_ID:primaryID, NIGHTBOT_ADMIN_ORIGIN:origin, NIGHTBOT_ADMIN_API_KEY:state.ADMIN_API_KEY,
    NIGHTBOT_CREDENTIAL_STORE_KEY:state.NIGHTBOT_CREDENTIAL_STORE_KEY,
    NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY:state.NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY,
    NIGHTBOT_IDENTITY_KEY:state.IDENTITY_RESOLVER_KEY, NIGHTBOT_STATS_KEY:state.STATS_SERVICE_KEY} : {})
};
save('render.env', Object.entries(render).map(pair=>pair.join('=')).join('\n')+'\n');
console.log(`Setup files ready in .selfhost/${name}. Import render.env into the isolated Free Render service. Back up setup.json privately.`);
