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
			w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'")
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
	mux.HandleFunc("GET /auth/nightbot", handler)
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
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Nightbot controls</title><h1>Nightbot controls</h1><a href="/auth/manage">Authentication settings</a>
<section><h2>Dedicated Epic account</h2><p id="egs-status">Checking authorization…</p>
<p>Epic may automatically select the account already signed in to your browser.</p>
<p><a href="https://www.epicgames.com/id/logout" target="_blank" rel="noopener noreferrer">1. Sign out of Epic to switch accounts</a><br>
<a href="https://www.epicgames.com/id/login" target="_blank" rel="noopener noreferrer">2. Sign in with your dedicated Nightbot account</a><br>
<a id="egs-link" target="_blank" rel="noopener noreferrer">3. Open Epic authorization</a></p>
<p>If you are already signed in to the correct account, skip steps 1 and 2. Verify your Epic account before copying the one-time code. Do not use your primary website account. You can also use a private browser session.</p>
<form id="egs"><label>One-time authorization code <input id="egs-code" autocomplete="off" required></label>
<button id="egs-review">Review account</button></form>
<div id="egs-confirmation" hidden><p id="egs-preview"></p>
<p>Confirm only if this is your dedicated Nightbot account. This replaces the currently linked Nightbot account.</p>
<button id="egs-confirm" type="button">Confirm and link</button> <button id="egs-cancel" type="button">Cancel</button></div>
<button id="egs-test" type="button">Test Connection</button> <button id="egs-disconnect" type="button">Disconnect</button></section>
<form id="controls"><fieldset disabled><legend>Service switches</legend>
<label><input type="checkbox" name="generator"> Public command generator</label><br>
<label><input type="checkbox" name="personal"> Personal Nightbot service</label><br>
<label><input type="checkbox" name="public"> Public Nightbot service</label><br>
<label><input type="checkbox" name="emergency"> Emergency shutdown</label><br>
<button>Save switches</button></fieldset></form>
<form id="classification"><label>Command token hash <input name="token_hash" required pattern="[a-f0-9]{64}"></label>
<label><input type="checkbox" name="owner"> Personal command</label><button>Save classification</button></form>
<section><h2>Command inventory</h2>
<p>Channel identities are reported by Nightbot and are not independent proof of ownership. Raw command tokens are never displayed.</p>
<button id="commands-refresh">Refresh</button> <button id="commands-prev">Previous</button> <button id="commands-next">Next</button>
<p id="commands-page"></p><ul id="commands-list"></ul>
<form id="command-state"><label>Token hash <input name="token_hash" required pattern="[a-f0-9]{64}"></label>
<label>State <select name="state"><option value="active">Reactivate</option><option value="suspended">Suspend</option><option value="revoked">Permanently revoke</option></select></label>
<label>Suspension minutes (blank = indefinite) <input name="minutes" type="number" min="1" max="43200"></label>
<label>Reason <input name="reason" maxlength="180"></label><button>Save state</button></form>
<form id="command-alias"><label>Token hash <input name="token_hash" required pattern="[a-f0-9]{64}"></label>
<label>Alias <input name="alias" required pattern="[a-z0-9_-]{3,32}"></label><button>Save alias</button></form>
<h3>Selected command channels</h3><ul id="command-channels"></ul>
<h3>All reported channels</h3><button id="channels-refresh">Refresh</button> <button id="channels-prev">Previous</button> <button id="channels-next">Next</button><p id="channels-page"></p><ul id="channels-list"></ul>
<form id="account-policy"><h3>Player restrictions and VIP policy</h3>
<label>Platform <select name="platform"><option value="epic">Epic</option><option value="steam">Steam</option></select></label>
<label>Account ID <input name="id" required></label>
<label><input name="restricted" type="checkbox"> Restricted</label><label><input name="vip" type="checkbox"> VIP</label><button>Save policy</button></form></section>
<p id="status" role="status"></p>
<script>
const form=document.querySelector('#controls'), status=document.querySelector('#status');
const fields=[...form.querySelectorAll('input')], fieldset=form.querySelector('fieldset');
async function request(path, payload) {
 const response=await fetch(path,payload?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}:{});
 if(!response.ok){
  const detail=(await response.text()).trim();
  const allowed=['Credential store unavailable','Nightbot lease unavailable','Primary identity unavailable','Authorization failed','Account verification failed','Account conflict','Authorization expired','Credential verification failed','Authorization or device verification failed','Live stats unavailable','Nightbot unavailable','Nightbot busy','Invalid request','Forbidden','Unavailable'];
  throw Error((allowed.includes(detail)?detail:'Nightbot controls unavailable')+' ('+response.status+')');
 }
 return response.json();
}
let egsNonce='', egsBusy=false, egsPending=false;
const egsForm=document.querySelector('#egs'), egsCode=document.querySelector('#egs-code');
const egsReview=document.querySelector('#egs-review'), egsConfirm=document.querySelector('#egs-confirm');
const egsCancel=document.querySelector('#egs-cancel'), egsDisconnect=document.querySelector('#egs-disconnect');
const egsConfirmation=document.querySelector('#egs-confirmation'), egsPreview=document.querySelector('#egs-preview');
function updateEgsControls(){
 egsForm.hidden=egsPending;
 egsConfirmation.hidden=!egsPending;
 egsReview.disabled=egsBusy;
 egsCode.disabled=egsBusy;
 egsConfirm.disabled=egsBusy;
 egsCancel.disabled=egsBusy;
 egsDisconnect.disabled=egsBusy||egsPending;
 document.querySelector("#egs-test").disabled=egsBusy||egsPending;
}
async function loadEgs(){
 const data=await request('/auth/nightbot/egs');
 egsNonce=data.nonce;
 document.querySelector('#egs-status').textContent='Status: '+data.status+(data.account_id?' — Account ID: '+data.account_id:'');
 document.querySelector('#egs-link').href=data.authorization_url;
}
egsBusy=true;updateEgsControls();
loadEgs().catch(error=>document.querySelector('#egs-status').textContent=error.message).finally(()=>{egsBusy=false;updateEgsControls();});
async function submitEgs(action,code=''){
 if(egsBusy)return;
 egsBusy=true;updateEgsControls();
 try{
  if(action==='preview'||action==='disconnect'||action==='test')await loadEgs();
  const data=await request('/auth/nightbot/egs',{nonce:egsNonce,action,code});
  if(action==='preview'){
   egsNonce=data.nonce;
   egsPending=true;
   egsPreview.textContent='Epic account: '+(data.display_name||'Display name unavailable')+' — Account ID: '+data.account_id;
   status.textContent='Account verified. Confirm within two minutes or cancel.';
   return;
  }
  if(action==='test'){
   status.textContent='Connection successful. Verified competitive playlists: '+data.verified_playlists+'/3'+(data.verified_playlists<3?' (partial evidence)':'');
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
  status.textContent=error.message.includes('(409)')?'Account conflict: choose an Epic account distinct from the primary website account.':error.message;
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
request('/auth/nightbot').then(data=>{
 for(const field of fields)field.checked=!!data[field.name];
 fieldset.disabled=false;
}).catch(error=>status.textContent=error.message);
form.onsubmit=async event=>{
 event.preventDefault();
 fieldset.disabled=true;
 try{await request('/auth/nightbot',Object.fromEntries(fields.map(field=>[field.name,field.checked])));status.textContent='Switches saved.';}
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
  button.onclick=()=>selectCommand(c).catch(reportError);li.append(button);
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
</script></html>`
