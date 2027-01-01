import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {parseIdentity,IdentityInputError} from '../src/identity.ts';
test('Epic account ID normalizes case',()=>assert.deepEqual(parseIdentity(' ABCDEF0123456789ABCDEF0123456789 '),{kind:'epic_id',value:'abcdef0123456789abcdef0123456789'}));
test('Unicode and spaces preserved',()=>assert.deepEqual(parseIdentity(' كاوروكو 花 '),{kind:'epic_name',value:'كاوروكو 花'}));
test('Steam profile ID',()=>assert.deepEqual(parseIdentity('https://steamcommunity.com/profiles/76561198000000000/'),{kind:'steam_id',value:'76561198000000000'}));
test('Steam vanity',()=>assert.deepEqual(parseIdentity('https://steamcommunity.com/id/Kaoruko_67'),{kind:'steam_vanity',value:'Kaoruko_67'}));
for(const bad of ['https://steamcommunity.com.evil.example/id/abc','http://steamcommunity.com/id/abc','https://steamcommunity.com@evil.example/id/abc','https://steamcommunity.com/id/abc?x=1','https://127.0.0.1/id/abc','Epic|abc|0']) test('reject '+bad,()=>assert.throws(()=>parseIdentity(bad),IdentityInputError));
