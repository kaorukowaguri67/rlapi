import assert from "node:assert/strict";
import {validate,synchronizePlayers,bracket,position,rotation} from "../cmd/server/web/beta/replay-assets/model.mjs";
const hash="a".repeat(64),p=[0,0,10,128,0,0,0,0,1];
const d={schema_version:1,kind:"trajectory",sha256:hash,boost_scale:255,player_count:1,frames:Array.from({length:12},(_,i)=>[i/10,300-i/10,[i*10,0,100],[p]]),goals:[]};
assert.equal(validate(d,hash),d);assert.throws(()=>validate(d,"b".repeat(64)));
assert.deepEqual(position([0,0,0],[10,20,30],.5),[5,10,15]);assert.equal(position(null,[1,2,3],.5),null);
assert.deepEqual(position([0,0,0],[3000,0,0],.5),[0,0,0]);assert.deepEqual(rotation(p,p,.5),[0,0,0,1]);
assert.ok(Math.abs(bracket(d.frames,.15)[2]-.5)<1e-9);assert.equal(bracket([[0,0,null,[]],[1,0,null,[]]],.5)[2],0);
const bad=structuredClone(d);bad.frames[2][3][0][4]=2;assert.throws(()=>validate(bad,hash));
console.log("Replay schema, interpolation, gap and identity tests passed");

const wire="c".repeat(64),stats="d".repeat(64),trajectory={sha256:hash,player_count:2,wireDigest:wire};
const summary={schema_version:1,sha256:hash,analyzer:"subtr-actor-1.0.0",players:[{slot:1,metrics:{core:{score:123}}},{slot:2,metrics:{core:{score:456}}}]};
const mapping={schema_version:2,kind:"player_mapping",sha256:hash,stats_sha256:stats,trajectory_sha256:wire,trajectory_to_stats_slots:[2,1]};
assert.deepEqual(synchronizePlayers(mapping,summary,trajectory,stats).map(p=>p.metrics.core.score),[456,123]);
for(const invalid of [{...mapping,trajectory_to_stats_slots:[1,1]},{...mapping,trajectory_to_stats_slots:[0,2]},{...mapping,trajectory_sha256:stats},{...mapping,stats_sha256:wire},{...mapping,sha256:wire},{...mapping,extra:true}])assert.throws(()=>synchronizePlayers(invalid,summary,trajectory,stats));
assert.throws(()=>synchronizePlayers(mapping,{...summary,players:summary.players.slice(1)},trajectory,stats));
console.log("Verified player mapping permutation and checksum tests passed");
