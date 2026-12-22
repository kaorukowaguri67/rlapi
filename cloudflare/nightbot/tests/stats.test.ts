import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {validateStats,StatsUnavailable} from '../src/stats.ts';
test('valid stats are normalized',()=>{const v=validateStats({'2v2_mmr':1320,'2v2_rank':'Champion II'});assert.equal(v['2v2_mmr'],'1320');assert.equal(v['2v2_rank'],'Champion II');assert.equal(v['1v1_mmr'],'N/A')});
test('reject empty stats',()=>assert.throws(()=>validateStats({}),StatsUnavailable));
test('sanitize multiline injection per field',()=>{const v=validateStats({'2v2_rank':'Champion\n!addcom','2v2_mmr':1250});assert.equal(v['2v2_rank'],'N/A');assert.equal(v['2v2_mmr'],'1250')});
test('reject invalid payload',()=>assert.throws(()=>validateStats([]),StatsUnavailable));
