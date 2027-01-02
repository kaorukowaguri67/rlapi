export default `<!doctype html>
<html lang="en" data-theme="kaoruko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#24151e"><title>RL Nightbot — Command Generator</title><script>
(()=>{const themes={kaoruko:"#24151e",bw:"#050505",naruto:"#030303",purple:"#0d0913"};let theme="kaoruko";try{const saved=localStorage.getItem("rlNightbotTheme");if(Object.hasOwn(themes,saved))theme=saved}catch{}document.documentElement.dataset.theme=theme;document.querySelector('meta[name="theme-color"]').content=themes[theme]})();
</script><style>
/* RLAPI site theme tokens — kept in sync by the browser regression test. */
:root {
  color-scheme:dark;
  --bg:#050505; --panel:rgba(14,14,14,.55); --panel2:rgba(26,26,26,.60);
  --border:#2c2c2c; --border-hover:#6e6e6e; --feature-border:#555555;
  --text:#f4f4f4; --muted:#9b9b9b; --accent:#ffffff; --accent-dark:#0a0a0a;
  --glow:#1c1c1c; --feature-glow:rgba(255,255,255,.10); --avatar-start:#2b2b2b;
  --shadow:rgba(0,0,0,.45); --shadow-strong:rgba(0,0,0,.75);
  --error-bg:#2b1416; --error-border:#7a3a40; --error-text:#ffd9dc;
  --ok-bg:#1d1d1d; --ok-border:#6e6e6e; --ok-text:#f4f4f4;}
:root[data-theme="kaoruko"] {
  color-scheme:dark;
  --bg:#24151e; --panel:rgba(43,25,35,.92); --panel2:rgba(59,34,47,.94);
  --border:#765063; --border-hover:#c18ca3; --feature-border:#b47b95;
  --text:#fff0f5; --muted:#e0bdcc; --accent:#f2adc7; --accent-dark:#341622;
  --glow:#4d293d; --feature-glow:rgba(215,121,164,.16); --avatar-start:#653d52;
  --shadow:rgba(18,7,13,.38); --shadow-strong:rgba(18,7,13,.58);
  --error-bg:#49232e; --error-border:#b96982; --error-text:#ffdee8;
  --ok-bg:#392b39; --ok-border:#b47b95; --ok-text:#fff0f5;
}
:root[data-theme="naruto"] {
  color-scheme:dark;
  --bg:#030303; --panel:rgba(10,10,10,.58); --panel2:rgba(22,22,22,.62);
  --border:#2a2a2a; --border-hover:#8a8a8a; --feature-border:#6a2228;
  --text:#f6f6f6; --muted:#a3a3a3; --accent:#ffffff; --accent-dark:#080808;
  --glow:#2a0508; --feature-glow:rgba(190,25,35,.14); --avatar-start:#2b2b2b;
  --shadow:rgba(0,0,0,.5); --shadow-strong:rgba(0,0,0,.82);
  --error-bg:#2b1416; --error-border:#7a3a40; --error-text:#ffd9dc;
  --ok-bg:#1d1d1d; --ok-border:#6e6e6e; --ok-text:#f4f4f4;
}
:root{--control-accent:var(--accent);--control-ink:var(--accent-dark)}
:root[data-theme="naruto"]{--control-accent:#f04b57;--control-ink:#18070b}
:root[data-theme="purple"]{color-scheme:dark;--bg:#0d0913;--panel:rgba(17,12,25,.93);--panel2:rgba(29,19,41,.94);--border:#4d345f;--border-hover:#c180e1;--feature-border:#9557b0;--text:#fcf6ff;--muted:#c6b7d2;--accent:#dca4f8;--accent-dark:#21102c;--control-accent:#d18cf2;--feature-glow:rgba(175,87,220,.2);--shadow:#06030b99;--shadow-strong:#06030bcc;--glow:#3a214e}
:root{font:16px system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:var(--bg);color:var(--text);accent-color:var(--control-accent)}
*{box-sizing:border-box}body{margin:0;min-height:100vh;min-height:100dvh;background:radial-gradient(ellipse at 85% 0,var(--glow),transparent 65%),var(--bg)}
.wrap{max-width:800px;margin:auto;padding:32px max(18px,env(safe-area-inset-right)) max(64px,env(safe-area-inset-bottom)) max(18px,env(safe-area-inset-left))}
header{margin-bottom:24px}.header-row{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
h1{font-size:clamp(28px,6vw,44px);margin:0;letter-spacing:-.045em;line-height:1.12}h2{margin-top:0}
p{color:var(--muted);line-height:1.5}.panel{border:1px solid var(--border);border-radius:20px;padding:22px;background:var(--panel);box-shadow:0 14px 36px var(--shadow);margin:16px 0;min-width:0}
.panel:focus-within{border-color:var(--border-hover)}label{display:block;font-weight:650;margin:0 0 9px}
input,textarea,select{width:100%;min-width:0;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:11px;padding:13px;font:inherit}
input::placeholder{color:var(--muted)}input:focus-visible,textarea:focus-visible,select:focus-visible,button:focus-visible{outline:2px solid var(--control-accent);outline-offset:2px}
textarea{min-height:145px;resize:vertical;line-height:1.5}.hint,.small{font-size:13px;color:var(--muted);margin:8px 0 0}
.row{display:flex;flex-wrap:wrap;gap:9px;align-items:center}.row>*{flex:1;min-width:0}.chips{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0}.chips button{flex:none}
button{border:1px solid var(--border);background:var(--panel2);color:var(--text);border-radius:10px;min-height:44px;padding:10px 13px;font:inherit;cursor:pointer}
button:hover:not(:disabled){border-color:var(--border-hover);box-shadow:0 0 16px var(--feature-glow)}button.primary{background:var(--control-accent);color:var(--control-ink);border-color:var(--control-accent);font-weight:700;padding:14px 22px}
button:disabled{opacity:.55;cursor:not-allowed}#preview{padding:17px;background:var(--bg);border:1px solid var(--border);border-radius:11px;white-space:pre-wrap;overflow-wrap:anywhere;min-height:64px}
#status{min-height:24px;color:var(--accent);overflow-wrap:anywhere}.count{float:right;color:var(--muted);font-weight:400;font-size:13px}
.theme-picker{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.theme-picker label{font-size:13px;color:var(--muted);margin:0}.theme-picker select{width:auto;min-height:44px;padding:8px 10px}
#support:empty{display:none}#support{max-width:800px;margin:16px auto 0;padding:0 18px;font-size:13px}
@media(max-width:500px){.wrap{padding-top:22px}.panel{padding:17px}.row>*{flex-basis:100%}.primary{width:100%}.theme-picker{width:100%;justify-content:space-between}.theme-picker select{flex:1;max-width:230px}.header-row{gap:12px}}
@media(prefers-reduced-motion:no-preference){button,input,textarea,select,.panel,body{transition:background-color .2s,color .2s,border-color .2s,box-shadow .2s}}
</style></head><body><p id="support"></p><main class="wrap"><header><div class="header-row"><h1>RL Nightbot</h1><div class="theme-picker"><label for="theme">Theme</label><select id="theme"><option value="kaoruko">Kaoruko Waguri</option><option value="bw">Black &amp; White</option><option value="naruto">Naruto</option><option value="purple">Nebula</option></select></div></div><p>Build a custom Rocket League stats command for your stream. No Twitch or YouTube account linking.</p></header>
<section class="panel"><label for="player">Rocket League player</label><input id="player" autocomplete="off" placeholder="Epic username, Epic Account ID, or Steam profile URL" maxlength="160"><p class="hint">Supports Unicode Epic names, 32-character Epic IDs, and steamcommunity.com/profiles/SteamID64 links.</p><button id="verify" type="button" style="margin-top:13px">Verify player</button><p id="identity" class="small" aria-live="polite"></p></section>
<section class="panel"><div class="row"><div><label for="playlist">Playlist for inserted variables</label><select id="playlist"><option value="1v1">1v1 — Duel</option><option value="2v2" selected>2v2 — Doubles</option><option value="3v3">3v3 — Standard</option></select></div></div><p class="hint">Change the playlist before inserting a variable. Existing variables stay unchanged.</p><div class="chips"><button type="button" data-var="player">+ Player</button><button type="button" data-var="rank">+ Rank</button><button type="button" data-var="mmr">+ MMR</button></div><label for="message">Custom command response <span id="count" class="count"></span></label><textarea id="message" dir="auto" spellcheck="false"> {player} | 2v2: {2v2_rank} ({2v2_mmr} MMR)</textarea><p class="hint">Type anything, including Arabic, Japanese, emoji and Twitch emote codes. Variables are inserted at the cursor.</p></section>
<section class="panel"><label>Preview</label><div id="preview" dir="auto" aria-live="polite"></div><p class="hint">Preview values are examples, not live player statistics.</p><p id="status" role="status"></p><button class="primary" id="generate" type="button" disabled>Generate Nightbot command</button><p class="small">Generation requires verified player lookup and a live stats service. The button enables when those services are ready.</p></section></main>
<script>
const $=id=>document.getElementById(id),player=$('player'),message=$('message'),playlist=$('playlist'),preview=$('preview'),status=$('status');
const themeSelect=$('theme'),themeColors={kaoruko:'#24151e',bw:'#050505',naruto:'#030303',purple:'#0d0913'};
function applyTheme(theme){if(!Object.hasOwn(themeColors,theme))theme='kaoruko';document.documentElement.dataset.theme=theme;themeSelect.value=theme;document.querySelector('meta[name="theme-color"]').content=themeColors[theme];}
applyTheme(document.documentElement.dataset.theme);
themeSelect.addEventListener('change',()=>{applyTheme(themeSelect.value);try{localStorage.setItem('rlNightbotTheme',themeSelect.value)}catch{}});
window.addEventListener('storage',event=>{if(event.key==='rlNightbotTheme')applyTheme(event.newValue)});
let creationEnabled=false,generating=false,verifying=false,verifiedName="",verificationVersion=0;
const names=new Set(['player',...['1v1','2v2','3v3'].flatMap(p=>[p+'_rank',p+'_mmr'])]);
function validate(s){if(/[\\r\\n\\u0000-\\u001f\\u007f]/.test(s))return false;const tokens=[...s.matchAll(/\\{([^{}]+)\\}/g)];return tokens.every(t=>names.has(t[1]))&&!/[{}]/.test(s.replace(/\\{[^{}]+\\}/g,''));}
function update(){const s=message.value,bytes=new TextEncoder().encode(s).length; $('verify').disabled=verifying||generating||!player.value.trim(); $('generate').disabled=!creationEnabled||generating||verifying||!player.value.trim()||!s.trim()||bytes>400||!validate(s); $('count').textContent=bytes+' / 400 bytes'; const values={player:verifiedName||player.value.trim()||'YourPlayer'};for(const p of ['1v1','2v2','3v3'])Object.assign(values,{[p+'_rank']:'Champion II',[p+'_mmr']:'1250',[p+'_peak_mmr']:'1320'});preview.textContent=s.replace(/\\{([^{}]+)\\}/g,(_,k)=>values[k]??'{'+k+'}');if(bytes>400)status.textContent='Message exceeds the 400-byte template limit.';else if(!validate(s))status.textContent='Unsupported or malformed variable.';}
document.querySelectorAll('[data-var]').forEach(b=>b.addEventListener('click',()=>{const k=b.dataset.var,v='{'+(k==='player'?'player':playlist.value+'_'+k)+'}',a=message.selectionStart,z=message.selectionEnd;message.setRangeText(v,a,z,'end');message.focus();status.textContent='';const old=document.getElementById('generated-result');if(old)old.remove();update()}));
player.addEventListener('input',()=>{verificationVersion++;verifiedName='';$('identity').textContent='';status.textContent='';const old=document.getElementById('generated-result');if(old)old.remove();update()});message.addEventListener('input',()=>{status.textContent='';const old=document.getElementById('generated-result');if(old)old.remove();update()});
$('verify').addEventListener('click',async()=>{
 if(verifying||generating||!player.value.trim())return;
 const el=$('identity'),submitted=player.value,version=++verificationVersion;
 verifying=true;verifiedName='';el.textContent='Verifying Rocket League player…';update();
 try{
  const r=await fetch('/nightbot/api/identity/verify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({player:submitted})});
  const d=await r.json();
  if(version!==verificationVersion||submitted!==player.value)return;
  if(r.ok&&d.verified===true&&d.player&&typeof d.player.name==='string'){
   verifiedName=d.player.name;el.textContent='Verified player: '+d.player.name+' ('+d.player.platform+')';
  }else el.textContent=d.error||'Unable to verify player.';
 }catch{if(version===verificationVersion)el.textContent='Validation service unavailable. Try again shortly.';}
 finally{verifying=false;update();}
});
async function capabilities(){try{const r=await fetch('/nightbot/api/capabilities',{cache:'no-store'});if(!r.ok)throw Error('Unavailable');const d=await r.json();if(d.support)document.getElementById('support').textContent='Disputes and support — '+d.support;creationEnabled=d.creation_enabled===true;update();if(!creationEnabled)status.textContent='Command generation is not enabled on this server.';}catch{creationEnabled=false;update();status.textContent='Unable to check command generation availability.';}}
$('generate').addEventListener('click',async()=>{
 if(!creationEnabled||generating||verifying)return;
 generating=true;const b=$('generate');b.disabled=true;$('verify').disabled=true;player.disabled=true;message.disabled=true;playlist.disabled=true;document.querySelectorAll('[data-var]').forEach(el=>el.disabled=true);const submittedPlayer=player.value,submittedTemplate=message.value;status.textContent='Verifying player and generating command…';
 try{
  const r=await fetch('/nightbot/api/commands',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({player:submittedPlayer,template:submittedTemplate})});
  const d=await r.json();
  if(!r.ok){status.textContent=d.error||'Command generation failed.';return;}
  if(player.value!==submittedPlayer||message.value!==submittedTemplate){status.textContent='Command created for your previous inputs. Copy it only if those settings are correct.';return;}
  const panel=document.createElement('div');panel.className='panel';
  const heading=document.createElement('h2');heading.textContent='Your Nightbot command';
  const code=document.createElement('textarea');code.readOnly=true;code.value=d.command;code.setAttribute('aria-label','Generated Nightbot command');
  const copy=document.createElement('button');copy.type='button';copy.textContent='Copy command';copy.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(code.value);copy.textContent='Copied';}catch{code.focus();code.select();copy.textContent='Select and copy the command';}});
  const note=document.createElement('p');note.className='small';note.textContent='Add this command in Nightbot. Only the website owner can suspend or revoke generated commands.';
  panel.append(heading,code,copy,note);
  const old=document.getElementById('generated-result');if(old)old.remove();
  panel.id='generated-result';b.after(panel);status.textContent='Command generated.';
 }catch{status.textContent='Command service unavailable. Try again later.';}finally{generating=false;player.disabled=false;message.disabled=false;playlist.disabled=false;document.querySelectorAll('[data-var]').forEach(el=>el.disabled=false);update();}
});
update();capabilities();
</script></body></html>`;
