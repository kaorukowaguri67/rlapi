package main

import (
	"io"
	"net/http"
	"net/url"
	"os"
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
		route := "controls"
		if r.Method == http.MethodPost {
			if r.Header.Get("Content-Type") != "application/json" {
				http.Error(w, "JSON required", 415)
				return
			}
			if r.URL.Query().Get("classify") == "1" {
				route = "classify"
			}
		}
		defer r.Body.Close()
		req, err := http.NewRequestWithContext(r.Context(), r.Method, origin+"/nightbot/api/admin/"+route, http.MaxBytesReader(w, r.Body, 4096))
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
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(response.StatusCode)
		io.Copy(w, io.LimitReader(response.Body, 8192))
	})
	mux.HandleFunc("GET /auth/nightbot", handler)
	mux.HandleFunc("POST /auth/nightbot", handler)
}

const nightbotAdminPage = `<!doctype html><html lang="en"><meta charset="utf-8">
<title>Nightbot controls</title><h1>Nightbot controls</h1><a href="/auth/manage">Authentication settings</a>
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
</script></html>`
