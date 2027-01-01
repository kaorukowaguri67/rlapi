import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {admitUpstreamBudget} from '../src/stats.ts';

function budgetDB() {
 const windows=new Map<number,number>();
 let broken=false;
 const db = {
  prepare(_sql:string) {
   return {
    bind(start:number) {
     return {
      async first() {
       if(broken) throw new Error('D1 unavailable');
       const hits=(windows.get(start)||0)+1;
       windows.set(start,hits);
       return {hits};
      }
     };
    }
   };
  }
 } as unknown as D1Database;
 return {db,windows,breakDB(){broken=true;}};
}
test('global budget allows 20 attempts and rejects the 21st',async()=>{
 const {db}=budgetDB();
 for(let i=0;i<20;i++)assert.equal(await admitUpstreamBudget(db,120),true);
 assert.equal(await admitUpstreamBudget(db,120),false);
});
test('global budget resets in next fixed window',async()=>{
 const {db}=budgetDB();
 assert.equal(await admitUpstreamBudget(db,179,1),true);
 assert.equal(await admitUpstreamBudget(db,179,1),false);
 assert.equal(await admitUpstreamBudget(db,180,1),true);
});
test('global budget fails closed on database failure',async()=>{
 const {db,breakDB}=budgetDB();breakDB();
 assert.equal(await admitUpstreamBudget(db,120),false);
});
test('global budget rejects invalid capacity',async()=>{
 const {db}=budgetDB();
 assert.equal(await admitUpstreamBudget(db,120,0),false);
 assert.equal(await admitUpstreamBudget(db,120,1001),false);
});

test('simultaneous admissions never exceed shared capacity',async()=>{
 const {db}=budgetDB();
 const results=await Promise.all(Array.from({length:100},()=>admitUpstreamBudget(db,240)));
 assert.equal(results.filter(Boolean).length,20);
 assert.equal(results.filter(x=>!x).length,80);
});
