import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {parseIdentity} from '../src/identity.ts';
import {validateResolved,ResolverRejected} from '../src/resolver.ts';
test('verified Epic ID accepted',()=>assert.deepEqual(validateResolved(parseIdentity('ABCDEF0123456789ABCDEF0123456789'),{verified:true,platform:'epic',id:'abcdef0123456789abcdef0123456789',name:'Kaoruko'}),{platform:'epic',id:'abcdef0123456789abcdef0123456789',name:'Kaoruko'}));
test('unverified identity rejected',()=>assert.throws(()=>validateResolved(parseIdentity('Player'),{verified:false,platform:'epic',id:'abcdef0123456789abcdef0123456789',name:'Player'}),ResolverRejected));
test('mismatched ID rejected',()=>assert.throws(()=>validateResolved(parseIdentity('abcdef0123456789abcdef0123456789'),{verified:true,platform:'epic',id:'ffffffffffffffffffffffffffffffff',name:'Player'}),ResolverRejected));
test('wrong platform rejected',()=>assert.throws(()=>validateResolved(parseIdentity('Player'),{verified:true,platform:'steam',id:'76561198000000000',name:'Player'}),ResolverRejected));
test('Steam ID accepted',()=>assert.equal(validateResolved(parseIdentity('https://steamcommunity.com/profiles/76561198000000000'),{verified:true,platform:'steam',id:'76561198000000000',name:'SteamPlayer'}).id,'76561198000000000'));
