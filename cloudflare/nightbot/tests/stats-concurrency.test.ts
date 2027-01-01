import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {acquireUpstreamSlot,releaseUpstreamSlot} from '../src/stats.ts';
function slotsDB(){
 const slots=new Map<number,{owner:string;expires_at:number}>();
 const db = {
  prepare(sql:string) {
   return {
    bind(...args:unknown[]) {
     return {
      async first() {
       const [slot,owner,expiry,now]=args as [number,string,number,number];
       const existing=slots.get(slot);
       if(existing&&existing.expires_at>now)return null;
       slots.set(slot,{owner,expires_at:expiry});
       return {owner};
      },
      async run() {
       const [slot,owner]=args as [number,string];
       if(sql.startsWith('DELETE')&&slots.get(slot)?.owner===owner)slots.delete(slot);
       return {success:true};
      }
     };
    }
   };
  }
 } as unknown as D1Database;
 return {db,slots};
}
test('three slots allow three owners and reject a fourth',async()=>{
 const {db}=slotsDB();
 assert.equal(await acquireUpstreamSlot(db,'a',100),0);
 assert.equal(await acquireUpstreamSlot(db,'b',100),1);
 assert.equal(await acquireUpstreamSlot(db,'c',100),2);
 assert.equal(await acquireUpstreamSlot(db,'d',100),null);
});
test('owner-fenced release cannot clear another owners slot',async()=>{
 const {db}=slotsDB();
 assert.equal(await acquireUpstreamSlot(db,'a',100),0);
 await releaseUpstreamSlot(db,0,'wrong');
 assert.equal(await acquireUpstreamSlot(db,'b',100),1);
 await releaseUpstreamSlot(db,0,'a');
 assert.equal(await acquireUpstreamSlot(db,'c',100),0);
});
test('expired slot can be reclaimed after worker crash',async()=>{
 const {db}=slotsDB();
 assert.equal(await acquireUpstreamSlot(db,'a',100),0);
 assert.equal(await acquireUpstreamSlot(db,'b',113),0);
 await releaseUpstreamSlot(db,0,'a');
 assert.equal(await acquireUpstreamSlot(db,'c',113),1);
});

test('100 simultaneous slot contenders admit at most three',async()=>{
 const {db}=slotsDB();
 const slots=await Promise.all(Array.from({length:100},(_,i)=>acquireUpstreamSlot(db,'owner-'+i,100)));
 assert.equal(slots.filter(x=>x!==null).length,3);
 assert.deepEqual(slots.filter(x=>x!==null).sort(),[0,1,2]);
});
