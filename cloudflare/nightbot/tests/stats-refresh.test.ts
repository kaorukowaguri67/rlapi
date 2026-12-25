import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {getStats,StatsUnavailable} from '../src/stats.ts';

const cached={payload:JSON.stringify({'2v2_mmr':'1250','2v2_rank':'Champion II'}),expires_at:0,stale_until:Math.floor(Date.now()/1000)+600};
function fakeDB(mode:'busy'|'broken'|'owner') {
 const calls:string[]=[];
 const db={
  prepare(sql:string){
   calls.push(sql);
   return {bind(..._args:unknown[]){
    return {
     async first(){
      if(sql.startsWith('SELECT payload'))return cached;
      if(mode==='broken')throw new Error('D1 unavailable');
      return mode==='busy'?null:{owner:'not-the-current-owner'};
     },
     async run(){return {success:true};}
    };
   }};
  }
 };
 return {db:db as unknown as D1Database,calls};
}
test('a contending worker serves stale cache without fetching upstream',async()=>{
 const {db,calls}=fakeDB('busy');
 const result=await getStats(db,'epic','player',{url:'https://example.org/stats',key:'test'});
 assert.equal(result.stale,true);
 assert.equal(result.values['2v2_mmr'],'1250');
 assert.equal(calls.filter(s=>s.includes('stats_refresh_leases')).length,1);
});
test('lease storage failure falls back to bounded stale cache',async()=>{
 const {db}=fakeDB('broken');
 const result=await getStats(db,'epic','player',{url:'https://example.org/stats',key:'test'});
 assert.equal(result.stale,true);
});
test('reject provider URLs containing query parameters before requesting a lease',async()=>{
 const {db,calls}=fakeDB('busy');
 await assert.rejects(getStats(db,'epic','player',{url:'https://example.org/stats?token=secret',key:'test'}),StatsUnavailable);
 assert.equal(calls.some(s=>s.includes('stats_refresh_leases')),false);
});

test('expired or invalid cached stats are not served during recovery',async()=>{
 for(const row of [{...cached,stale_until:Math.floor(Date.now()/1000)-1},{...cached,payload:'{"2v2_mmr":"forged"}'}]){
  const db={prepare(){return {bind(){return {async first(){return row}}}}}} as unknown as D1Database;
  await assert.rejects(getStats(db,'epic','player',{}),StatsUnavailable);
 }
});
