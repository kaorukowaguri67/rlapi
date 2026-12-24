import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
const html=fs.readFileSync("cmd/server/web/index.html","utf8");
const script=html.match(/<script id="rlStatsExplanation">([\s\S]*?)<\/script>/)[1];
function render(stats){let callback,rows=[];const document={addEventListener:(event,fn)=>{assert.equal(event,"rl:ranking-week-updated");callback=fn;},getElementById:()=>({replaceChildren:(...items)=>{rows=items.map(x=>x.textContent);}}),createElement:()=>({})};vm.runInNewContext(script,{document,overviewWeekStats:new Map(stats)});callback();return rows;}
test("uses recorded net changes and excludes uncertainty without inferring results",()=>{const r=render([[10,{matches:3,net:18,resetIntervals:1}],[11,{matches:1,net:-9}],[13,{matches:2,net:0}]]);assert.match(r[0],/gained 18 MMR across 3 observed matches/);assert.match(r[0],/coverage may be partial/);assert.match(r[1],/lost 9 MMR across 1 observed match/);assert.match(r[2],/no net change/);});
test("missing, zero or invalid observations never become a fabricated result",()=>{const r=render([[10,{matches:0,net:100}],[11,{matches:2,net:NaN}]]);assert.ok(r.every(x=>x.includes("No verified match-related MMR changes")));});
