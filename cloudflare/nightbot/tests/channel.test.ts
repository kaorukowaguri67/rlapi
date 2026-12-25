import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {normalizeReportedChannel} from '../src/channel.ts';
test('channel names are case and whitespace normalized',()=>{
 assert.equal(normalizeReportedChannel('  Streamer_123  '),'streamer_123');
 assert.equal(normalizeReportedChannel('streamer_123'),'streamer_123');
});
test('invalid or unreported channel labels share a safe bucket',()=>{
 for(const value of [null,'','   ','a'.repeat(101),'bad channel','bad\\nchannel','<script>'])
  assert.equal(normalizeReportedChannel(value),'unreported');
});
