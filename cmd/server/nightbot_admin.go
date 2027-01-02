package main

import (
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
)

// The browser uses the existing site admin session. The Worker key stays server-side.
func registerNightbotAdmin(mux *http.ServeMux) {
	endpoint, err := url.Parse(os.Getenv("NIGHTBOT_ADMIN_ORIGIN"))
	key := os.Getenv("NIGHTBOT_ADMIN_API_KEY")
	if err != nil || endpoint.Scheme != "https" || endpoint.Host == "" || endpoint.User != nil ||
		endpoint.RawQuery != "" || endpoint.Fragment != "" || (endpoint.Path != "" && endpoint.Path != "/") || len(strings.TrimSpace(key)) < 32 {
		return
	}
	origin := strings.TrimRight(endpoint.String(), "/")
	handler := adminOnly(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && r.URL.Query().Get("view") == "1" {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'")
			io.WriteString(w, nightbotAdminPage)
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", 405)
			return
		}
		route, query, ok := nightbotAdminRoute(r.Method, r.URL.Query())
		if !ok {
			http.Error(w, "Invalid admin operation", 400)
			return
		}
		if r.Method == http.MethodPost && r.Header.Get("Content-Type") != "application/json" {
			http.Error(w, "JSON required", 415)
			return
		}
		defer r.Body.Close()
		req, err := http.NewRequestWithContext(r.Context(), r.Method, origin+"/nightbot/api/admin/"+route+query, http.MaxBytesReader(w, r.Body, 4096))
		if err != nil {
			http.Error(w, "Unavailable", 503)
			return
		}
		req.Header.Set("Authorization", "Bearer "+key)
		req.Header.Set("Content-Type", "application/json")
		response, err := bridgeClient.Do(req)
		if err != nil {
			http.Error(w, "Unavailable", 503)
			return
		}
		defer response.Body.Close()
		data, err := io.ReadAll(io.LimitReader(response.Body, 131073))
		if err != nil || len(data) > 131072 {
			http.Error(w, "Unavailable", 503)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(response.StatusCode)
		w.Write(data)
	})
	mux.HandleFunc("GET /auth/nightbot", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("view") == "1" && os.Getenv("RLAPI_STANDALONE") != "true" {
			w.Header().Set("Cache-Control", "no-store")
			http.Redirect(w, r, "/admin#nightbot", http.StatusSeeOther)
			return
		}
		handler(w, r)
	})
	mux.HandleFunc("POST /auth/nightbot", handler)
}

var nightbotAdminHash = regexp.MustCompile(`^[a-f0-9]{64}$`)
var nightbotAdminPageNumber = regexp.MustCompile(`^(0|[1-9][0-9]{0,4})$`)

// Only explicitly authorized operations and validated query values reach the Worker.
func nightbotAdminRoute(method string, params url.Values) (string, string, bool) {
	op := params.Get("op")
	if op == "" {
		if method == http.MethodPost && params.Get("classify") == "1" {
			op = "classify"
		} else {
			op = "controls"
		}
	}
	switch method {
	case http.MethodGet:
		switch op {
		case "controls":
			return op, "", true
		case "commands", "channels":
			page := params.Get("page")
			if page == "" {
				page = "0"
			}
			if nightbotAdminPageNumber.MatchString(page) {
				return op, "?page=" + page, true
			}
		case "commands/channels":
			hash := params.Get("token_hash")
			if nightbotAdminHash.MatchString(hash) {
				return op, "?token_hash=" + hash, true
			}
		}
	case http.MethodPost:
		switch op {
		case "controls", "classify", "commands/state", "account", "alias":
			return op, "", true
		}
	}
	return "", "", false
}

const nightbotAdminPage = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="theme-color" content="#0c101b"><title>Nightbot • Admin</title>
<style>
:root{color-scheme:dark;--bg:#0d0913;--panel:rgba(17,12,25,.93);--line:#4d345f;--text:#fcf6ff;--muted:#c6b7d2;--accent:#dca4f8;--green:#6ee7b7;--amber:#ffcc80;--red:#ff9caa}
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 Inter,"Plus Jakarta Sans",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;overflow-wrap:break-word}a{color:var(--accent);text-underline-offset:3px}button,input,select{font:inherit}button,input,select{border:1px solid var(--line);border-radius:10px}button{min-height:44px;padding:9px 15px;background:#251632;color:var(--text);font-weight:650;cursor:pointer}button:hover{background:#3a214e}button:disabled{opacity:.45;cursor:not-allowed}button:focus-visible,input:focus-visible,select:focus-visible,a:focus-visible{outline:2px solid var(--accent);outline-offset:3px}input:not([type=checkbox]),select{display:block;width:100%;min-height:44px;margin:5px 0 0;background:#120c1b;color:var(--text);padding:9px 12px}input[type=checkbox]{accent-color:#a78bfa;width:19px;height:19px;vertical-align:middle;margin-right:9px}label{display:block;color:var(--muted);font-weight:500}h1,h2,h3,p{margin:0}h1{font-size:clamp(26px,4vw,36px);letter-spacing:-.045em;line-height:1.1}h2{font-size:19px;letter-spacing:-.025em}h3{font-size:15px;margin-top:16px}p{color:var(--muted);margin-top:8px}header{max-width:1120px;margin:auto;padding:30px max(18px,env(safe-area-inset-left)) 20px}header .eyebrow{color:var(--accent);font-size:12px;font-weight:750;letter-spacing:.1em;text-transform:uppercase;margin-bottom:9px}nav{display:flex;flex-wrap:wrap;gap:9px;margin-top:20px}nav a{border:1px solid var(--line);border-radius:9px;padding:9px 13px;text-decoration:none;color:var(--text)}main{max-width:1120px;margin:auto;padding:0 max(18px,env(safe-area-inset-left)) calc(28px + env(safe-area-inset-bottom))}section,.panel{background:var(--panel);border:1px solid var(--line);border-radius:18px;padding:20px;margin:0 0 16px;scroll-margin-top:16px}.layout{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:16px}.layout>section{margin-bottom:0}.layout{margin-bottom:16px}form{display:grid;gap:13px;margin-top:15px}fieldset{padding:0;border:0;min-width:0;display:grid;gap:8px}legend{font-size:19px;font-weight:720;margin-bottom:12px}fieldset br{display:none}fieldset label{padding:9px 0;border-bottom:1px solid var(--line);color:var(--text)}.actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}.primary,#egs-test,#egs-review,#egs-confirm{background:#dca4f8;color:#161125;border-color:transparent}.primary:hover,#egs-test:hover,#egs-review:hover{background:#edc5ff}#egs-disconnect{color:var(--red)}.state{padding:13px 15px;border:1px solid var(--line);border-radius:12px;background:#120c1b;color:var(--muted);font-weight:650}.state[data-tone=good]{color:var(--green);border-color:#245b4b}.state[data-tone=warn]{color:var(--amber);border-color:#805a2d}.state[data-tone=bad]{color:var(--red);border-color:#713948}.state-note{font-size:13px;margin-bottom:12px}.status-banner{position:sticky;bottom:0;z-index:2;background:#291a38;border:1px solid var(--line);padding:12px 14px;border-radius:12px;color:var(--text);box-shadow:0 5px 25px #0005}.status-banner:empty{display:none}details{border:1px solid var(--line);border-radius:12px;padding:13px;margin-top:14px}summary{cursor:pointer;font-weight:650}details[open] summary{margin-bottom:12px}ul{margin:10px 0;padding-left:20px;color:var(--muted)}#commands-list,#channels-list,#command-channels{list-style:none;padding:0;display:grid;gap:7px}#commands-list li,#channels-list li,#command-channels li{background:#120c1b;border:1px solid var(--line);border-radius:10px;padding:10px}#commands-list li:has(button){padding:0}#commands-list button{width:100%;text-align:left;background:#120c1b;border:0;font-weight:500}#commands-list button[aria-pressed=true]{outline:2px solid var(--accent);color:var(--accent)}.inventory{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:18px}.notice{font-size:13px;color:var(--muted)}[hidden]{display:none!important}button{touch-action:manipulation}
@media(max-width:720px){.layout,.inventory{grid-template-columns:1fr}section,.panel{padding:16px;border-radius:14px}header{padding-top:24px}nav{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}nav a{text-align:center;white-space:nowrap}.actions button{flex:1 1 125px;white-space:normal;overflow-wrap:normal}.actions:has(#commands-refresh) button,.actions:has(#channels-refresh) button{flex:1 1 88px;padding-inline:7px}input:not([type=checkbox]),select{font-size:16px}}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
</style><body><header><div class="eyebrow">RLAPI / Owner access</div><h1>Nightbot administration</h1><nav aria-label="Administration"><a href="#account">Account</a><a href="#service">Service</a><a href="#inventory">Commands</a><a href="#channel-panel">Channels</a></nav></header><main><div class="layout">
<section id="account"><h2>Dedicated Epic account</h2><p id="egs-status" class="state" role="status">Checking authorization…</p><p id="egs-note" class="state-note"></p><div class="actions"><button id="egs-test" type="button">Test connection</button><button id="egs-refresh" type="button">Refresh status</button><button id="egs-disconnect" type="button">Disconnect</button></div><details id="egs-link-panel"><summary>Link or change Epic account</summary>
<p>Use the same Epic device-code login as the main API. Sign in with the dedicated account, not your main account.</p>
<div class="actions"><button id="egs-device-start" class="primary" type="button">Generate Epic code</button><button id="egs-device-cancel" type="button" hidden>Cancel login</button></div>
<div id="egs-device-panel" hidden><p class="state" id="egs-device-code" aria-live="polite"></p><div class="actions"><button id="egs-device-copy" type="button">Copy code</button><a id="egs-device-open" target="_blank" rel="noopener noreferrer">Open Epic Games Connect</a></div><p id="egs-device-note" class="state-note">Waiting for Epic authorization…</p></div>
<details id="egs-legacy"><summary>Alternative authorization method</summary>
<p>Epic may automatically select the account already signed in to your browser.</p>
<p><a href="https://www.epicgames.com/id/logout" target="_blank" rel="noopener noreferrer">1. Sign out of Epic to switch accounts</a><br>
<a href="https://www.epicgames.com/id/login" target="_blank" rel="noopener noreferrer">2. Sign in with your dedicated Nightbot account</a><br>
<a id="egs-link" target="_blank" rel="noopener noreferrer">3. Open Epic authorization</a></p>
<p>If you are already signed in to the correct account, skip steps 1 and 2. Verify your Epic account before copying the one-time code. Do not use your primary website account. You can also use a private browser session.</p>
<form id="egs"><label>One-time authorization code <input id="egs-code" autocomplete="off" required></label>
<button id="egs-review">Review account</button></form></details>
<div id="egs-confirmation" hidden><p id="egs-preview"></p>
<p>Confirm only if this is your dedicated Nightbot account. This replaces the currently linked Nightbot account.</p>
<button id="egs-confirm" type="button">Confirm and link</button> <button id="egs-cancel" type="button">Cancel</button></div>
</details></section>
<section id="service"><h2>Service availability</h2><p id="service-state" class="state" role="status">Loading switches…</p><form id="controls"><fieldset disabled><legend>Switches</legend>
<label><input type="checkbox" name="generator"> Public command generator</label><br>
<label><input type="checkbox" name="personal"> Personal Nightbot service</label><br>
<label><input type="checkbox" name="public"> Public Nightbot service</label><br>
<label><input type="checkbox" name="emergency"> Emergency shutdown</label><br>
<button class="primary">Save switches</button></fieldset></form></section></div>
<section id="inventory"><h2>Command inventory</h2><p class="notice">Channel identities are reported by Nightbot, not verified ownership. Raw tokens are never displayed.</p><div class="inventory"><div><div class="actions"><button id="commands-refresh">Refresh</button> <button id="commands-prev">Previous</button> <button id="commands-next">Next</button></div><p id="commands-page"></p><ul id="commands-list"></ul><h3>Selected command channels</h3><ul id="command-channels"></ul></div><div><h3>Manage selected command</h3><p id="selection-note">Select a command to populate its policy forms.</p><details><summary>Personal classification</summary><form id="classification"><label>Command token hash <input name="token_hash" required pattern="[a-f0-9]{64}"></label>
<label><input type="checkbox" name="owner"> Personal command</label><button>Save classification</button></form></details><details open><summary>Command state</summary>
<form id="command-state"><label>Token hash <input name="token_hash" required pattern="[a-f0-9]{64}"></label>
<label>State <select name="state"><option value="active">Reactivate</option><option value="suspended">Suspend</option><option value="revoked">Permanently revoke</option></select></label>
<label>Suspension minutes (blank = indefinite) <input name="minutes" type="number" min="1" max="43200"></label>
<label>Reason <input name="reason" maxlength="180"></label><button>Save state</button></form></details><details><summary>Custom alias</summary>
<form id="command-alias"><label>Token hash <input name="token_hash" required pattern="[a-f0-9]{64}"></label>
<label>Alias <input name="alias" required pattern="[a-z0-9_-]{3,32}"></label><button>Save alias</button></form></details><details><summary>Player restrictions and VIP policy</summary>
<form id="account-policy">
<label>Platform <select name="platform"><option value="epic">Epic</option><option value="steam">Steam</option></select></label>
<label>Account ID <input name="id" required></label>
<label><input name="restricted" type="checkbox"> Restricted</label><label><input name="vip" type="checkbox"> VIP</label><button>Save policy</button></form></details></div></div></section>
<section id="channel-panel"><h2>Reported channels</h2><div class="actions"><button id="channels-refresh">Refresh</button> <button id="channels-prev">Previous</button> <button id="channels-next">Next</button></div><p id="channels-page"></p><ul id="channels-list"></ul></section><p id="status" class="status-banner" role="status"></p></main>
<script>
const form=document.querySelector('#controls'), status=document.querySelector('#status');
const fields=[...form.querySelectorAll('input')], fieldset=form.querySelector('fieldset');
async function request(path, payload) {
 const response=await fetch(path,payload?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}:{});
 if(!response.ok){
  const detail=(await response.text()).trim();
  const allowed=['Credential store unavailable','Epic credential expired or revoked; relink required','Nightbot lease unavailable','Primary identity unavailable','Authorization failed','Account verification failed','Account conflict','Authorization expired','Credential verification failed','Authorization or device verification failed','Live stats unavailable','Nightbot unavailable','Nightbot busy','Invalid request','Forbidden','Unavailable'];
  throw Error((allowed.includes(detail)?detail:'Nightbot controls unavailable')+' ('+response.status+')');
 }
 return response.json();
}
let egsNonce='', egsBusy=false, egsPending=false, egsLocked=true, egsLinked=false, egsRefreshTimer;
let egsDeviceActive=false,egsDeviceTimer,egsDeviceNonce='';
const deviceStart=document.querySelector('#egs-device-start'),deviceCancel=document.querySelector('#egs-device-cancel'),devicePanel=document.querySelector('#egs-device-panel'),deviceCode=document.querySelector('#egs-device-code'),deviceOpen=document.querySelector('#egs-device-open'),deviceNote=document.querySelector('#egs-device-note');
const egsForm=document.querySelector('#egs'), egsCode=document.querySelector('#egs-code');
const egsReview=document.querySelector('#egs-review'), egsConfirm=document.querySelector('#egs-confirm');
const egsCancel=document.querySelector('#egs-cancel'), egsDisconnect=document.querySelector('#egs-disconnect');
const egsConfirmation=document.querySelector('#egs-confirmation'), egsPreview=document.querySelector('#egs-preview');
function updateEgsControls(){
 egsForm.hidden=egsPending||egsDeviceActive;
 deviceStart.disabled=egsBusy||egsLocked||egsPending||egsDeviceActive;
 deviceCancel.hidden=!egsDeviceActive;
 deviceCancel.disabled=egsBusy;
 document.querySelector('#egs-legacy').hidden=egsDeviceActive||egsPending;
 egsConfirmation.hidden=!egsPending;
 egsReview.disabled=egsBusy||egsLocked;
 egsCode.disabled=egsBusy||egsLocked;
 egsConfirm.disabled=egsBusy;
 egsCancel.disabled=egsBusy;
 egsDisconnect.disabled=egsBusy||egsPending||egsDeviceActive||egsLocked||!egsLinked;
 document.querySelector("#egs-test").disabled=egsBusy||egsPending||egsDeviceActive||egsLocked||!egsLinked;
 document.querySelector("#egs-refresh").disabled=egsBusy||egsPending||egsDeviceActive;
}
async function loadEgs(){
 const data=await request('/auth/nightbot/egs');
 egsNonce=data.nonce;
 const state=document.querySelector('#egs-status'),note=document.querySelector('#egs-note');
 egsLocked=!['linked','connected','unlinked','reauthorization_required'].includes(data.status);
 egsLinked=['linked','connected'].includes(data.status);
 const labels={linked:'Account linked',connected:'Session connected',unlinked:'No account linked',reauthorization_required:'Epic authorization expired — link again',lease_busy:'Session busy — retry shortly',recovering:'Recovering automatically',recovery_required:'Recovery required — session lock retained'};
 state.textContent=labels[data.status]||'Unknown state';
 state.dataset.tone=egsLocked||data.status==='reauthorization_required'?'warn':egsLinked?'good':'';
 note.textContent=data.status==='reauthorization_required'?'Epic rejected the saved credential. A new authorization is required.':data.status==='recovering'?'Saved credentials are retained. Nightbot can retry after '+(data.store?.retry_after_seconds||0)+' seconds; no account relink needed unless Epic rejects the credential.':data.status==='recovery_required'?'The previous PsyNet session ended without confirmed logout. Saved credentials are retained. Keep public service disabled; an operator must verify the old session ended before clearing the lock (generation '+data.store.fence+').':data.status==='lease_busy'?'The session is reconnecting or in use. Retry in '+data.store.retry_after_seconds+' seconds.':data.account_id?'Account ID: '+data.account_id+' · '+(data.credential_type==='device'?'Persistent device auth':data.credential_type==='eos_refresh'?'Epic Connect refresh':'Refresh token'):(egsLinked?'Saved credentials ready. The session opens on demand.':'Link a separate Epic account to start.');
 document.querySelector('#egs-link').href=data.authorization_url;
 clearTimeout(egsRefreshTimer);
 if(data.status==='recovering'||data.status==='lease_busy'){
  const seconds=data.store?.retry_after_seconds||data.store?.remaining_seconds||1;
  egsRefreshTimer=setTimeout(()=>{if(!egsBusy&&!egsPending&&!egsDeviceActive)refreshEgs();},Math.max(3000,Math.min(15000,seconds*1000)));
 }
 updateEgsControls();
}
egsBusy=true;updateEgsControls();
function refreshEgs(){egsBusy=true;egsLocked=true;updateEgsControls();return loadEgs().catch(error=>{document.querySelector('#egs-status').textContent=error.message;document.querySelector('#egs-status').dataset.tone='bad';document.querySelector('#egs-note').textContent='Could not verify credential store status. No changes made.';}).finally(()=>{egsBusy=false;updateEgsControls();});}
refreshEgs();
document.querySelector('#egs-refresh').onclick=refreshEgs;
function closeDeviceUI(){
 clearTimeout(egsDeviceTimer);egsDeviceActive=false;egsDeviceNonce='';devicePanel.hidden=true;deviceCode.textContent='';deviceOpen.removeAttribute('href');updateEgsControls();
}
function deviceState(data){
 if(data.status==='awaiting_authorization'){
  egsDeviceActive=true;egsDeviceNonce=data.nonce;devicePanel.hidden=false;
  deviceCode.textContent=data.user_code;deviceOpen.href=data.verification_url;
  deviceNote.textContent='Enter this code on Epic Games. Waiting for authorization…';
  clearTimeout(egsDeviceTimer);egsDeviceTimer=setTimeout(pollDevice,3000);updateEgsControls();return;
 }
 closeDeviceUI();
 if(data.status==='confirmation_required'){
  egsNonce=data.nonce;egsPending=true;egsPreview.textContent='Epic Account ID: '+data.account_id;
  status.textContent='Epic authorized. Confirm this is your dedicated account.';updateEgsControls();return;
 }
 status.textContent=data.error==='account_mismatch'?'Wrong Epic account. Use your dedicated Nightbot account.':'Device login ended. Generate a fresh code and try again.';
 refreshEgs();
}
async function pollDevice(){
 if(!egsDeviceActive)return;
 try{const data=await request('/auth/nightbot/egs?device=1');if(egsDeviceActive)deviceState(data);}
 catch{if(egsDeviceActive){deviceNote.textContent='Connection interrupted. Retrying…';egsDeviceTimer=setTimeout(pollDevice,5000);}}
}
deviceStart.onclick=async()=>{
 if(egsBusy||egsDeviceActive)return;
 egsBusy=true;updateEgsControls();
 try{
  await loadEgs();if(egsLocked)throw Error('Session unavailable. See account status.');
  deviceState(await request('/auth/nightbot/egs',{nonce:egsNonce,action:'device_start',code:''}));
 }catch(error){status.textContent=error.message;closeDeviceUI();}
 finally{egsBusy=false;updateEgsControls();}
};
deviceCancel.onclick=async()=>{
 if(egsBusy)return;
 egsBusy=true;clearTimeout(egsDeviceTimer);updateEgsControls();
 try{await request('/auth/nightbot/egs',{nonce:egsDeviceNonce,action:'device_cancel',code:''});closeDeviceUI();status.textContent='Cancelled. Existing account unchanged.';await loadEgs();}
 catch(error){status.textContent=error.message;egsDeviceTimer=setTimeout(pollDevice,1000);}
 finally{egsBusy=false;updateEgsControls();}
};
document.querySelector('#egs-device-copy').onclick=async()=>{
 try{await navigator.clipboard.writeText(deviceCode.textContent);deviceNote.textContent='Code copied. Open Epic Games and enter it.';}
 catch{deviceNote.textContent='Copy the displayed code manually.';}
};
async function submitEgs(action,code=''){
 if(egsBusy)return;
 egsBusy=true;updateEgsControls();
 try{
  if(action==='preview'||action==='disconnect'||action==='test'){await loadEgs();if(egsLocked)throw Error('Session unavailable. See account status.');}
  const data=await request('/auth/nightbot/egs',{nonce:egsNonce,action,code});
  if(action==='preview'){
   egsNonce=data.nonce;
   egsPending=true;
   egsPreview.textContent='Epic account: '+(data.display_name||'Display name unavailable')+' — Account ID: '+data.account_id;
   status.textContent='Account verified. Confirm within two minutes or cancel.';
   return;
  }
  if(action==='test'){
   status.textContent='Verified competitive playlists: '+data.verified_playlists+'/3'+(data.verified_playlists<3?' (partial evidence)':'')+' · Session ready; reused until idle.';
   await loadEgs();
   return;
  }
  egsPending=false;
  egsPreview.textContent='';
  status.textContent=action==='cancel'?'Cancelled. Existing account unchanged.':action==='confirm'?'Account linked.':'Account disconnected.';
  await loadEgs();
 }catch(error){
  egsPending=false;
  egsPreview.textContent='';
  status.textContent=error.message.startsWith('Account conflict')?'Account conflict: choose an Epic account distinct from the primary website account.':error.message;
  await loadEgs().catch(()=>{});
 }finally{
  egsCode.value='';egsBusy=false;updateEgsControls();
 }
}
egsForm.onsubmit=event=>{event.preventDefault();submitEgs('preview',egsCode.value.trim());};
document.querySelector('#egs-test').onclick=()=>submitEgs('test');
egsConfirm.onclick=()=>submitEgs('confirm');
egsCancel.onclick=()=>submitEgs('cancel');
egsDisconnect.onclick=()=>{if(window.confirm('Disconnect the dedicated Nightbot Epic account?'))submitEgs('disconnect');};
function renderService(data){const node=document.querySelector('#service-state');node.textContent=data.emergency?'Emergency shutdown active':data.public||data.personal||data.generator?'Service features enabled':'Service paused';node.dataset.tone=data.emergency?'warn':data.public||data.personal?'good':'';}
request('/auth/nightbot').then(data=>{
 renderService(data);
 for(const field of fields)field.checked=!!data[field.name];
 fieldset.disabled=false;
}).catch(error=>status.textContent=error.message);
form.onsubmit=async event=>{
 event.preventDefault();
 fieldset.disabled=true;
 try{const data=Object.fromEntries(fields.map(field=>[field.name,field.checked]));await request('/auth/nightbot',data);renderService(await request('/auth/nightbot'));status.textContent='Switches saved.';}
 catch(error){status.textContent=error.message;}
 finally{fieldset.disabled=false;}
};
document.querySelector('#classification').onsubmit=async event=>{
 event.preventDefault();
 const form=event.currentTarget;
 try{await request('/auth/nightbot?classify=1',{token_hash:form.elements.token_hash.value,owner:form.elements.owner.checked});status.textContent='Classification saved.';}
 catch(error){status.textContent=error.message;}
};

const adminPath='/auth/nightbot?op=';
const byId=id=>document.getElementById(id);
const formatTime=value=>value?new Date(Number(value)*1000).toLocaleString():'never';
const rows=(id,items,render)=>{
 const list=byId(id);list.replaceChildren();
 if(!items.length){const li=document.createElement('li');li.textContent='No records';list.append(li);}
 for(const item of items){const li=document.createElement('li');render(li,item);list.append(li);}
};
let commandPage=0,channelPage=0,selectedHash='';
async function selectCommand(item){
 selectedHash=item.token_hash;
 byId('selection-note').textContent='Selected: '+(item.alias||item.player_name||item.player_id);
 for(const button of byId('commands-list').querySelectorAll('button'))button.setAttribute('aria-pressed',String(button.dataset.hash===selectedHash));
 for(const id of ['classification','command-state','command-alias'])byId(id).elements.token_hash.value=selectedHash;
 byId('classification').elements.owner.checked=!!item.owner_token;
 byId('account-policy').elements.platform.value=item.player_platform;
 byId('account-policy').elements.id.value=item.player_id;
 byId('account-policy').elements.restricted.checked=!!item.restricted;
 byId('account-policy').elements.vip.checked=!!item.vip;
 const result=await request(adminPath+'commands/channels&token_hash='+encodeURIComponent(selectedHash));
 if(selectedHash!==item.token_hash)return;
 rows('command-channels',result.channels,(li,c)=>li.textContent=c.reported_channel+' — '+c.count+' uses · '+formatTime(c.last_used_at));
}
async function loadCommands(page=commandPage){
 const data=await request(adminPath+'commands&page='+page);commandPage=data.page;
 byId('commands-page').textContent='Page '+(commandPage+1);
 byId('commands-prev').disabled=commandPage===0;byId('commands-next').disabled=data.commands.length<50;
 rows('commands-list',data.commands,(li,c)=>{
  const button=document.createElement('button');button.type='button';
  button.textContent=(c.alias?c.alias+' — ':'')+(c.player_name||c.player_id)+' · '+c.state+' · '+c.use_count+' uses · '+c.reported_channel_count+' channels · last '+formatTime(c.last_used_at);
  if(c.suspended_until)button.textContent+=' · until '+formatTime(c.suspended_until);
  button.dataset.hash=c.token_hash;button.setAttribute('aria-pressed',String(c.token_hash===selectedHash));button.onclick=()=>selectCommand(c).catch(reportError);li.append(button);
 });
}
async function loadChannels(page=channelPage){
 const data=await request(adminPath+'channels&page='+page);channelPage=data.page;
 byId('channels-page').textContent='Page '+(channelPage+1);
 byId('channels-prev').disabled=channelPage===0;byId('channels-next').disabled=data.channels.length<50;
 rows('channels-list',data.channels,(li,c)=>li.textContent=c.reported_channel+' — '+c.total_uses+' uses · '+c.command_count+' commands · '+formatTime(c.last_used_at));
}
const reportError=e=>status.textContent=e.message;
for(const [id,fn] of [['commands-refresh',()=>loadCommands()],['commands-prev',()=>loadCommands(Math.max(0,commandPage-1))],['commands-next',()=>loadCommands(commandPage+1)],['channels-refresh',()=>loadChannels()],['channels-prev',()=>loadChannels(Math.max(0,channelPage-1))],['channels-next',()=>loadChannels(channelPage+1)]])byId(id).onclick=()=>fn().catch(reportError);
byId('command-state').onsubmit=async e=>{
 e.preventDefault();const f=e.currentTarget.elements;
 if(f.state.value==='revoked'&&!window.confirm('Permanently revoke this command? This cannot be undone.'))return;
 try{await request(adminPath+'commands/state',{token_hash:f.token_hash.value,state:f.state.value,reason:f.reason.value,duration_seconds:f.minutes.value?Number(f.minutes.value)*60:null});status.textContent='Command state saved.';await loadCommands();}catch(e){reportError(e);}
};
byId('command-alias').onsubmit=async e=>{
 e.preventDefault();const f=e.currentTarget.elements;
 try{await request(adminPath+'alias',{token_hash:f.token_hash.value,alias:f.alias.value});status.textContent='Alias saved.';await loadCommands();}catch(e){reportError(e);}
};
byId('account-policy').onsubmit=async e=>{
 e.preventDefault();const f=e.currentTarget.elements;
 if(!window.confirm('Apply the restriction and VIP settings to this player account?'))return;
 try{await request(adminPath+'account',{platform:f.platform.value,id:f.id.value.trim(),restricted:f.restricted.checked,vip:f.vip.checked});status.textContent='Account policy saved.';await loadCommands();}catch(e){reportError(e);}
};
loadCommands().catch(reportError);loadChannels().catch(reportError);
</script></body></html>`
