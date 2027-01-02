import {chromium,webkit} from 'playwright';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../cmd/server/nightbot_admin.go',import.meta.url),'utf8');
const html=source.split('const nightbotAdminPage = `')[1].split('`')[0];
for(const [name,engine,widths] of [['Chromium',chromium,[390,820,1440]],['WebKit',webkit,[390,820]]]){
 const browser=await engine.launch({headless:true});
 try{
 for(const width of widths){
  const page=await browser.newPage({viewport:{width,height:1000}}), errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  let locked=true,deviceStarted=false,deviceConfirmed=false;
  await page.route('https://admin.test/**',route=>{
   const u=new URL(route.request().url());
   if(u.searchParams.has('view'))return route.fulfill({contentType:'text/html',body:html,headers:{'content-security-policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'"}});
   let data={generator:false,personal:false,public:false,emergency:true};
   if(u.pathname.endsWith('/egs'))data=locked?{status:'recovering',nonce:'test',authorization_url:'https://example.com',store:{configured:1,armed:1,fence:54,remaining_seconds:0,retry_after_seconds:120,automatic_recovery:1}}:{status:'linked',nonce:'test',can_use_primary:true,account_id:'b'.repeat(32),authorization_url:'https://example.com'};
   if(u.pathname.endsWith('/egs')&&route.request().method()==='POST'){
    const req=route.request().postDataJSON();
    if(req.action==='device_start'){deviceStarted=true;data={status:'awaiting_authorization',nonce:'flow',user_code:'ABCD-1234',verification_url:'https://www.epicgames.com/activate'};}
    if(req.action==='confirm'){assert.equal(req.nonce,'flow');deviceConfirmed=true;data={status:'linked'};}
   }
   if(u.searchParams.get('device')==='1'&&deviceStarted)data={status:'confirmation_required',nonce:'flow',account_id:'b'.repeat(32)};
   if(u.searchParams.get('op')==='commands')data={page:0,commands:[{token_hash:'a'.repeat(64),player_name:'Example player',player_id:'b'.repeat(32),player_platform:'epic',state:'active',use_count:42,reported_channel_count:2}]};
   if(u.searchParams.get('op')==='channels')data={page:0,channels:[]};
   if(u.searchParams.get('op')==='commands/channels')data={channels:[{reported_channel:'example',count:42}]};
   return route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
  });
  await page.goto('https://admin.test/auth/nightbot?view=1');
  await page.getByText('Recovering automatically').waitFor();
  assert.equal(await page.locator('#egs-test').isDisabled(),true);
  assert.equal(await page.locator('#egs-disconnect').isDisabled(),true);
  await page.getByText('Emergency shutdown active').waitFor();
  await page.getByRole('button',{name:/Example player/}).click();
  await page.getByText('example — 42 uses').waitFor();
  assert.equal(await page.locator('#command-state input[name=token_hash]').inputValue(),'a'.repeat(64));
  locked=false;
  await page.locator('#egs-refresh').click();
  await page.getByText('Account linked',{exact:true}).waitFor();
  assert.equal(await page.locator('#egs-test').isDisabled(),false);
  await page.locator('#egs-link-panel > summary').click();
  assert.equal(await page.locator('#egs-use-primary').isVisible(),true);
  assert.equal(await page.getByText('Alternative authorization method').count(),0);
  await page.locator('#egs-device-start').click();
  await page.getByText('ABCD-1234',{exact:true}).waitFor();
  assert.equal(await page.locator('#egs-device-copy').isVisible(),true);
  assert.equal(await page.locator('#egs-device-open').getAttribute('href'),'https://www.epicgames.com/activate');
  await page.locator('#egs-confirm').waitFor({state:'visible'});
  await page.locator('#egs-confirm').click();
  await page.getByText('Account linked.',{exact:true}).waitFor();
  assert.equal(deviceConfirmed,true);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.deepEqual(errors,[]);
  console.log(name+' '+width+'px: passed');
  await page.close();
 }
 }finally{await browser.close();}
}

