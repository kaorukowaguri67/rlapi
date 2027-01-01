import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {validateStats,StatsUnavailable} from '../src/stats.ts';

test('accepts exact integer MMR and observed peaks',()=>{
 const v=validateStats({'2v2_rank':'Champion II','2v2_mmr':1245,'2v2_peak_mmr':'1300'});
 assert.equal(v['2v2_mmr'],'1245');
 assert.equal(v['2v2_peak_mmr'],'1300');
 assert.equal(v['2v2_rank'],'Champion II');
});
test('does not round fractional or accept arbitrary MMR text',()=>{
 const v=validateStats({'2v2_rank':'Champion II','2v2_mmr':1234.5,'2v2_peak_mmr':'unknown'});
 assert.equal(v['2v2_mmr'],'N/A');
 assert.equal(v['2v2_peak_mmr'],'N/A');
});
test('rejects payload with no valid stats',()=>{
 assert.throws(()=>validateStats({'1v1_mmr':'bad','2v2_mmr':-4,'3v3_rank':'<script>'}),StatsUnavailable);
});
test('zero MMR remains a valid numeric observation',()=>{
 assert.equal(validateStats({'1v1_mmr':0})['1v1_mmr'],'0');
});
