import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {getStats} from '../src/stats.ts';

test('verified upstream response survives a cache write failure',async()=>{
 const oldFetch=globalThis.fetch;
 let upstreamCalls=0;
 globalThis.fetch=(async()=>{upstreamCalls++;return new Response(JSON.stringify({'2v2_rank':'Champion II','2v2_mmr':1234}),{status:200});}) as typeof fetch;
 const db={prepare(sql:string){return {bind(..._args:unknown[]){return {
  async first(){
   if(sql.startsWith('SELECT payload'))return null;
   if(sql.includes('stats_refresh_leases'))return {owner:(_args[2] as string)};
   if(sql.includes('stats_upstream_slots'))return {owner:(_args[1] as string)};
   if(sql.includes('rate_limits'))return {hits:1};
   throw Error('Unexpected query: '+sql);
  },
  async run(){if(sql.startsWith('INSERT INTO stats_cache'))throw Error('D1 write unavailable');return {success:true};}
 };}};}} as unknown as D1Database;
 try {
  const result=await getStats(db,'epic','abcdef0123456789abcdef0123456789',{url:'https://example.org/stats',key:'secret'});
  assert.equal(result.values['2v2_mmr'],'1234');
  assert.equal(result.stale,false);
  assert.equal(upstreamCalls,1);
 }finally{globalThis.fetch=oldFetch;}
});
