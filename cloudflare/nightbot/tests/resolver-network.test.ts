import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {resolvePlayer,ResolverUnavailable} from '../src/resolver.ts';

const input={kind:'epic_id' as const,value:'abcdef0123456789abcdef0123456789'};
const verified=JSON.stringify({verified:true,platform:'epic',id:input.value,name:'Player'});

test('resolver rejects URL query secrets without calling upstream',async()=>{
 const old=globalThis.fetch;let calls=0;
 globalThis.fetch=(async()=>{calls++;throw new Error('unexpected request');}) as typeof fetch;
 try {await assert.rejects(resolvePlayer(input,'https://example.org/resolve?key=secret','key'),ResolverUnavailable);assert.equal(calls,0);}
 finally{globalThis.fetch=old;}
});

test('resolver accepts bounded verified JSON response',async()=>{
 const old=globalThis.fetch;
 globalThis.fetch=(async()=>new Response(verified,{status:200})) as typeof fetch;
 try {const result=await resolvePlayer(input,'https://example.org/resolve','key');assert.equal(result.id,input.value);}
 finally{globalThis.fetch=old;}
});

test('resolver rejects oversized streamed JSON without waiting for completion',async()=>{
 const old=globalThis.fetch;
 let canceled=false;
 globalThis.fetch=(async()=>new Response(new ReadableStream<Uint8Array>({
  start(controller){controller.enqueue(new Uint8Array(5000));},
  cancel(){canceled=true;}
 }),{status:200})) as typeof fetch;
 try {await assert.rejects(resolvePlayer(input,'https://example.org/resolve','key'),ResolverUnavailable);assert.equal(canceled,true);}
 finally{globalThis.fetch=old;}
});
