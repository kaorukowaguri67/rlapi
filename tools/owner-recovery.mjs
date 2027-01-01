// Run only as a Cloudflare/D1 administrator. No password or signing key is read.
import {randomBytes,createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
const [config,...args]=process.argv.slice(2);
if(!config||args.some(a=>a!=='--local')||args.length>1){
 console.error('Usage: node tools/owner-recovery.mjs PATH_TO_WRANGLER_CONFIG [--local]');process.exit(1);
}
const code=randomBytes(32).toString('base64url');
const hash=createHash('sha256').update(code).digest('hex');
const command=`UPDATE owner_auth SET recovery_hash='${hash}',generation=generation+1,attempts=0,retry_at=0 WHERE id=1;`;
const r=spawnSync('npx',['--yes','wrangler@4','d1','execute','DB','--config',resolve(config),args.includes('--local')?'--local':'--remote','--command',command,'--json'],{encoding:'utf8'});
if(r.status!==0){console.error('Recovery update failed. Verify your Wrangler login, target database and migration.');process.exit(1);}
try{const output=JSON.parse(r.stdout);if(!Array.isArray(output)||!output.some(x=>x.success&&x.meta?.changes===1))throw Error('No owner');}catch{console.error('No confirmed owner row updated. Check the targeted database.');process.exit(1);}
console.log('New one-time owner recovery code (keep private): '+code);
console.log('Use Forgot password on the admin sign-in page. All previous admin sessions and recovery codes are invalid.');
