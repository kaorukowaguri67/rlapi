// Compare the current API's derived events against the offline shadow view.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {test} from "node:test";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const worker = read("./worker.js");
const historyFns = new Function(
  worker.slice(0,worker.indexOf("// One lease table"))+
  "return {historyPage,historyRange,ensureHistorySchema};"
);

for (const layout of ["compact", "clustered"]) test(`${layout} shadow preserves pages, range, seasons and revisions`, async () => {
  const {historyPage, historyRange, ensureHistorySchema} = historyFns();
  const sql = new DatabaseSync(":memory:");
  try {
    const db = table => ({prepare(query) {
      const stmt = sql.prepare(query.replaceAll("mmr_history ",table+" ").replace(/mmr_history$/g,table));
      let values = [];
      return {bind(...args){values=args;return this;},run:()=>stmt.run(...values),
        first:()=>stmt.get(...values),all:()=>({results:stmt.all(...values)})};
    }});
    const legacy = db("mmr_history");
    await ensureHistorySchema(legacy);
    const from = Date.parse("2026-12-14T15:58:00Z")/1000;
    sql.exec(`WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<1300)
      INSERT INTO mmr_history(id,player_id,playlist_id,mmr,observed_at,raw_mmr,matches_played,season,last_confirmed_at)
      SELECT i,'fixture-player',CASE i%3 WHEN 0 THEN 10 WHEN 1 THEN 11 ELSE 13 END,
        1200+i%200,${from}+i*60,1200.25+i%200,
        CASE WHEN i%91<>0 THEN (i/3)%330 END,
        CASE WHEN i<2 THEN 'Season 24' WHEN i>62 THEN 'Season 25' END,
        CASE WHEN i%7=0 THEN ${from}+i*60+30 END FROM seq;`);
    sql.exec(read("../tools/storage-audit/"+layout+".sql")+read("../tools/storage-audit/backfill.sql"));
    const shadow=db("audit_history_legacy");
    const first=await historyPage(legacy,"fixture-player","");
    assert.deepEqual(await historyPage(shadow,"fixture-player",""),first);
    for(const cursor of [first.next,"1300",`1297.${first.calendar_revision}`]){
      assert.deepEqual(await historyPage(shadow,"fixture-player",cursor),await historyPage(legacy,"fixture-player",cursor));
    }
    assert.deepEqual(await historyRange(shadow,"fixture-player",from+3600,from+4000,""),
      await historyRange(legacy,"fixture-player",from+3600,from+4000,""));
  } finally {
    sql.close();
  }
});
