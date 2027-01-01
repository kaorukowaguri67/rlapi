import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {readBoundedProviderBody,StatsUnavailable} from '../src/stats.ts';

test('accepts a small streamed JSON body',async()=>{
 const response=new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('{\"ok\":'));c.enqueue(new TextEncoder().encode('true}'));c.close();}}));
 assert.equal(await readBoundedProviderBody(response),'{"ok":true}');
});
test('rejects oversized declared content length',async()=>{
 const response=new Response('small',{headers:{'content-length':'9999'}});
 await assert.rejects(readBoundedProviderBody(response),StatsUnavailable);
});
test('rejects streamed body exceeding byte cap even without content length',async()=>{
 const response=new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(3000));c.enqueue(new Uint8Array(2000));c.close();}}));
 await assert.rejects(readBoundedProviderBody(response),StatsUnavailable);
});
test('counts UTF-8 bytes, not Unicode characters',async()=>{
 const response=new Response('🙂'.repeat(1025));
 await assert.rejects(readBoundedProviderBody(response),StatsUnavailable);
});
