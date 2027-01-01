import test from "node:test";
import assert from "node:assert/strict";
import {parseSelfhostArgs} from "./selfhost-args.mjs";
const base=["rlapi-selfhost-example","https://example.onrender.com"],id="a".repeat(32);
test("Nightbot is independently opt-in; support email remains backward compatible",()=>{
 assert.equal(parseSelfhostArgs(base,id).nightbot,false);
 assert.equal(parseSelfhostArgs([...base,"--nightbot"],id).nightbot,true);
 assert.equal(parseSelfhostArgs([...base,"--nightbot"],"").nightbot,true);
 assert.equal(parseSelfhostArgs([...base,"--nightbot"],"invalid"),null);
 assert.equal(parseSelfhostArgs([...base,"--nightbot"],id).support,"");
 assert.equal(parseSelfhostArgs([...base,"help@example.com","--local"],id).nightbot,true);
});
test("reject unknown/duplicate flags, invalid names, identity and optional email",()=>{
 for(const args of [[...base,"--bogus"],[...base,"--local","--local"],[...base,"bad"],[...base,"help@example.com","extra"],["production",base[1],"--nightbot"]])assert.equal(parseSelfhostArgs(args,args.at(-1)==="--nightbot"?"":id),null);
});

test("standalone installer accepts arbitrary HTTPS hosting origins without paths or credentials",()=>{
 for(const origin of ["https://rlapi.example.org","https://api.example.org:8443","https://localhost:8443"]) assert.equal(parseSelfhostArgs([base[0],origin,"--nightbot"],id).renderOrigin,origin);
 for(const origin of ["http://api.example.org","https://u:p@api.example.org","https://api.example.org/other","https://api.example.org?q=x","https://api.example.org/#foo"]) assert.equal(parseSelfhostArgs([base[0],origin,"--nightbot"],id),null);
});

