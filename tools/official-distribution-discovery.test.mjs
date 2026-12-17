import assert from "node:assert/strict";
import test from "node:test";
import {parseRundown} from "./official-distribution-discovery.mjs";
const heading="Here's the global tier breakdown for S24 by playlist RANK BREAKDOWN - Doubles Playlist Doubles ";
const rows="Bronze 7%6.96% Silver 18%17.71% Gold 28%27.86% Platinum 22%22.42% Diamond 16%16.18% Champion 8%7.67% Grand Champion 1%1.16% Supersonic Legend &lt; 1%0.04% Rank Distribution";
test("known grouped source remains quarantined even if relabeled",()=>{
 for(const season of [24,25,26]){
  const d=parseRundown(heading.replace("S24","S"+season)+rows);
  assert.equal(d.season_label,season);assert.equal(d.playlist_id,11);
  assert.equal(d.rows.length,8);assert.equal(d.repeats_previous,true);
  assert.equal(d.auto_promote,false);
 }
});
test("different figures are review candidates, never automatically official",()=>{
 const d=parseRundown(heading.replace("S24","S25")+rows.replace("6.96%","7.06%").replace("17.71%","17.61%"));
 assert.equal(d.status,"candidate-review-required");assert.equal(d.auto_promote,false);
});
test("reject missing season, incomplete groups, invalid totals, mixed seasons and hidden scripts",()=>{
 for(const input of [
  heading.replace("S24","")+rows,
  heading+rows.replace("Gold 28%27.86%",""),
  heading+rows.replace("6.96%","66.96%"),
  heading+"global tier breakdown for S23 by playlist "+rows,
  "<script>"+heading+rows+"</script>"
 ])assert.throws(()=>parseRundown(input));
});
test("preserve a censored SSL upper bound rather than fabricate an exact rate",()=>{
 const d=parseRundown(heading.replace("Doubles Playlist Doubles","Solo Duel Playlist Solo Duel")+
 "Bronze 6%5.87% Silver 21%20.56% Gold 44%43.52% Platinum 26%25.78% Diamond 4%3.82% Champion 0%0.41% Grand Champion 0%0.04% Supersonic Legend &lt;0.01% Rank Distribution");
 assert.deepEqual(d.rows[7],{rank:"Supersonic Legend",value:.01,upper_bound:true});
 assert.equal(d.repeats_previous,true);
});

test("rank badge alt labels support the official image-led display",()=>{
 const imageRows=rows.replace(/Grand Champion|Supersonic Legend|Bronze|Silver|Gold|Platinum|Diamond|Champion/g,rank=>'<img src="/badge.png" alt="'+rank+'">');
 const d=parseRundown(heading+imageRows);
 assert.equal(d.rows.length,8);assert.equal(d.rows[7].value,.04);assert.equal(d.repeats_previous,true);assert.equal(d.auto_promote,false);
 assert.throws(()=>parseRundown(heading+imageRows.replace('alt="Gold"','data-alt="Gold"')));
 assert.throws(()=>parseRundown(heading+imageRows.replace('alt="Gold"','alt="Unidentified"')));
});
