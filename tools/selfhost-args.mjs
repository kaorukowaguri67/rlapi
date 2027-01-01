export function parseSelfhostArgs(args, account = "") {
 const flags=args.filter(x=>x.startsWith("--"));
 if(flags.some(x=>x!=="--local" && x!=="--nightbot") || new Set(flags).size!==flags.length)return null;
 const positional=args.filter(x=>!x.startsWith("--"));
 const [name,renderOrigin,support=""]=positional;
 const primaryID=String(account||"").trim(),nightbot=flags.includes("--nightbot")||Boolean(support),local=flags.includes("--local");
 let origin;
 try {const url=new URL(renderOrigin);if(url.protocol!=="https:"||url.username||url.password||url.search||url.hash||url.pathname!=="/"||url.origin!==renderOrigin)return null;origin=url.origin;}catch{return null;}
 if(positional.length<2||positional.length>3||!/^rlapi-selfhost-[a-z0-9][a-z0-9-]{2,24}$/.test(name||"")||(primaryID&&!/^[a-f0-9]{32}$/i.test(primaryID))||(support&&!/^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(support)))return null;
 return {name,renderOrigin:origin,support,nightbot,primaryID,local};
}

