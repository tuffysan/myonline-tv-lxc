const $=s=>document.querySelector(s), content=$('#content'), title=$('#title');
function posterPlaceholder(){return '<div class="posterPlaceholder" aria-hidden="true">▶</div>';}
let providers=[], currentProvider=null, channels=[], epg=[], fav=new Set(), hls=null, currentView='home', profiles=[], currentProfile='default', channelPrefs={hiddenGroups:[],hiddenChannels:[],aliases:{}}, authState={user:'',role:''}, accessState={allowedProfileIds:[],defaultProfileId:'default',policies:{}}, mediaLibraries=[];

window.addEventListener('storage',e=>{if(e.key==='myonline-auth-account')location.reload()});
function userScope(){return encodeURIComponent(authState.userId||authState.user||'anonymous')}
function privateScope(){return `${userScope()}:${currentProfile||'default'}`}
async function api(url,opt={}){
  const requestScope=userScope();
  const method=(opt.method||'GET').toUpperCase();
  const attempts=Number(opt.attempts||((method==='GET')?3:1));
  let lastError=null;
  for(let attempt=1;attempt<=attempts;attempt++){
    try{
      const controller=new AbortController();
      const timeoutMs=Number(opt.timeoutMs||30000);
      const timer=setTimeout(()=>controller.abort(),timeoutMs);
      const {timeoutMs:_,attempts:__,...fetchOpt}=opt;
      const headers={...(fetchOpt.headers||{})};if(currentProfile)headers['X-MyOnline-Profile']=currentProfile;const r=await fetch(url,{credentials:'same-origin',...fetchOpt,headers,signal:opt.signal||controller.signal}).finally(()=>clearTimeout(timer));
      if(authState.userId&&r.headers.get('X-MyOnline-User')&&r.headers.get('X-MyOnline-User')!==authState.userId){location.reload();throw new Error('Account changed')}
      if(requestScope!==userScope())throw new Error('Account changed; response discarded');
      if(r.status===401){await authGate();throw new Error('Authentication required');}
      if(!r.ok){
        const body=await r.text();
        const err=new Error(body||`HTTP ${r.status}`);
        err.status=r.status;err.url=url;
        if(attempt<attempts&&[429,502,503,504].includes(r.status)){
          await new Promise(x=>setTimeout(x,attempt*750));
          continue;
        }
        throw err;
      }
      if(r.status===204)return null;
      const t=r.headers.get('content-type')||'';
      const value=await (t.includes('json')?r.json():r.text());
      if(requestScope!==userScope())throw new Error('Account changed; response discarded');
      return value;
    }catch(e){
      lastError=e;
      if(e?.name==='AbortError'){
        const err=new Error(`Timeout after ${Number(opt.timeoutMs||30000)/1000}s: ${url}`);
        err.url=url;err.timeout=true;lastError=err;
      }
      if(attempt<attempts&&(e?.name==='AbortError'||e instanceof TypeError)){
        await new Promise(x=>setTimeout(x,attempt*750));
        continue;
      }
      throw lastError;
    }
  }
  throw lastError||new Error(`Request failed: ${url}`);
}
const jpost=(url,obj)=>api(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(obj)});

// Use device signals, not a wide touchscreen alone, to select the TV layout.
const DISPLAY_MODE_KEY='myonline-display-mode';
function displayModePreference(){
  try{return localStorage.getItem(DISPLAY_MODE_KEY)==='tv'?'tv':'auto'}catch{return 'auto'}
}
function updateResponsiveMode(){
  const w=window.innerWidth,h=window.innerHeight;
  const coarse=window.matchMedia?.('(pointer:coarse)')?.matches===true;
  const standalone=window.matchMedia?.('(display-mode:standalone)')?.matches===true;
  const ua=navigator.userAgent||'';
  const tvAgent=/SmartTV|Smart-TV|HbbTV|Tizen|Web0S|webOS|NetCast|Android TV|Google TV|AFT[A-Z0-9]+|BRAVIA|CrKey|PlayStation|Xbox/i.test(ua);
  const isTouch=coarse||(/Android|iPad/i.test(ua)&&navigator.maxTouchPoints>0)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  const shortScreen=Math.min(screen.width||w,screen.height||h);
  const tv=displayModePreference()==='tv'||tvAgent;
  const phone=!tv&&(w<720||(isTouch&&shortScreen<720));
  const tablet=!tv&&!phone&&(w<1180||isTouch);
  const mode=tv?'tv':phone?'mobile':tablet?'tablet':'desktop';
  const root=document.documentElement;
  for(const name of ['Mobile','Tablet','TV','Desktop'])root.classList.toggle('is'+name,name.toLowerCase()===mode);
  root.classList.toggle('isLandscape',w>h);
  root.classList.toggle('isStandalone',standalone);
  document.body.dataset.clientMode=mode;
}
function openDisplayMode(){
  if(document.querySelector('#displayModeDialog'))return;
  const trigger=document.activeElement,dialog=document.createElement('dialog');
  dialog.id='displayModeDialog';dialog.className='deviceLayoutDialog';
  dialog.setAttribute('aria-labelledby','displayModeHeading');
  dialog.innerHTML='<h2 id="displayModeHeading">Display layout</h2><p>Automatic adapts to your device. Choose TV if your television is not detected.</p><label for="displayModeSelect">Layout</label><select id="displayModeSelect"><option value="auto">Automatic</option><option value="tv">TV / remote control</option></select><div class="row"><button class="btn primaryBtn" data-layout-apply>Apply</button><button class="btn" data-layout-close>Cancel</button></div><p role="status" data-layout-status></p>';
  const select=dialog.querySelector('select');select.value=displayModePreference();
  dialog.querySelector('[data-layout-close]').onclick=()=>dialog.close();
  dialog.querySelector('[data-layout-apply]').onclick=()=>{
    if(select.value===displayModePreference()){dialog.close();return}
    if(document.querySelector('video')&&!confirm('Changing layout reloads MyOnline TV and stops the current player. Continue?'))return;
    try{localStorage.setItem(DISPLAY_MODE_KEY,select.value);location.reload()}
    catch{dialog.querySelector('[data-layout-status]').textContent='This browser cannot save the layout preference.'}
  };
  dialog.addEventListener('close',()=>{dialog.remove();if(trigger?.isConnected)trigger.focus()});
  document.body.append(dialog);dialog.showModal();
}

function renderMobileNavigation(){
  const host=$('#mobileBottomNav');
  if(!host)return;
  const primary=[
    ['home','⌂','Home'],
    ['live','▣','Live'],
    ['movies','▶','Movies'],
    ['series','▦','Series']
  ];
  host.innerHTML=primary.map(([view,icon,label])=>`<button data-mobile-view="${view}" class="${currentView===view?'active':''}"><span>${icon}</span><small>${label}</small></button>`).join('')+
    `<button id=mobileMoreButton class="${['series','plex','jellyfin','downloads','recordings','sources','system','admin'].includes(currentView)?'active':''}"><span>•••</span><small>More</small></button>`;
  host.querySelectorAll('[data-mobile-view]').forEach(b=>b.onclick=()=>show(b.dataset.mobileView));
  $('#mobileMoreButton').onclick=toggleMobileMore;
}

function toggleMobileMore(){
  const sheet=$('#mobileMoreSheet');
  if(!sheet)return;
  const open=sheet.classList.contains('hidden');
  if(!open){sheet.classList.add('hidden');sheet.setAttribute('aria-hidden','true');document.body.classList.remove('mobileSheetOpen');return}
  const items=[
    ['guide','▤','Guide'],
    ['search','⌕','Search'],
    ['plex','◆','Plex'],
    ['jellyfin','◇','Jellyfin'],
    ['downloads','↓','Downloads'],
    ['recordings','●','DVR'],
    ['sources','⚙','My Sources'],
    ['system','◉','System'],
    ['completion','✓','Completion'],
    ['admin','🛡','Admin']
  ];
  sheet.innerHTML=`<div class=mobileMoreHandle></div><div class=mobileMoreGrid>${
    items.map(([view,icon,label])=>{
      const desktop=document.querySelector(`nav button[data-view="${view}"]`);
      if(desktop?.classList.contains('hidden'))return '';
      if((view==='system'||view==='completion'||view==='admin')&&authState.role!=='Admin')return '';
      return `<button data-more-view="${view}"><span>${icon}</span><b>${label}</b></button>`;
    }).join('')
  }</div>`;
  sheet.classList.remove('hidden');
  sheet.setAttribute('aria-hidden','false');
  document.body.classList.add('mobileSheetOpen');
  sheet.querySelectorAll('[data-more-view]').forEach(b=>b.onclick=()=>{sheet.classList.add('hidden');show(b.dataset.moreView)});
}

window.addEventListener('keydown',e=>{
  if(e.key!=='Escape')return;
  const sheet=$('#mobileMoreSheet');
  if(sheet&&!sheet.classList.contains('hidden')){
    sheet.classList.add('hidden');
    sheet.setAttribute('aria-hidden','true');
    document.body.classList.remove('mobileSheetOpen');
  }
});
window.addEventListener('resize',debounce(()=>{updateResponsiveMode();renderMobileNavigation()},120));
document.addEventListener('click',e=>{
  const sheet=$('#mobileMoreSheet');
  if(!sheet||sheet.classList.contains('hidden'))return;
  if(e.target.closest('#mobileMoreSheet')||e.target.closest('#mobileMoreButton'))return;
  sheet.classList.add('hidden');
  sheet.setAttribute('aria-hidden','true');
});
updateResponsiveMode();
const desktop363GlobalSearch=$('#desktop363GlobalSearch');
if(desktop363GlobalSearch)desktop363GlobalSearch.onkeydown=e=>{if(e.key==='Enter'){const v=desktop363GlobalSearch.value.trim();if(v){sessionStorage.setItem('myonline-search-query',v);show('search')}}};
try{
  window.matchMedia('(pointer:coarse)').addEventListener('change',updateResponsiveMode);
  window.matchMedia('(hover:none)').addEventListener('change',updateResponsiveMode);
  window.matchMedia('(display-mode:standalone)').addEventListener('change',updateResponsiveMode);
}catch{}

async function boot(){
  const st=await fetch('/api/auth/status',{credentials:'same-origin'}).then(r=>r.json());
  if(!st.configured||!st.authenticated){await authGate(st);return}
  await enterApp(st);
}

let sourceAccess={adminIptv:true,adminPlex:true,adminJellyfin:true};
let navigationConfig={items:[]};
const navigationLabels={home:'Home',live:'Live TV',guide:'Guide',movies:'Movies',series:'Series',plex:'Plex',jellyfin:'Jellyfin',downloads:'Downloads',recordings:'DVR',notifications:'Alerts',rooms:'Rooms',library:'Library',search:'Search',sources:'My Sources',system:'System',platform:'System overview',diagnostics:'Diagnostics',appliance:'Appliance',completion:'Feature Completion',admin:'Admin'};
async function loadNavigationConfig(){try{navigationConfig=await api('/api/navigation')}catch{navigationConfig={items:[]}}applyNavigationConfig()}
function applyNavigationConfig(){
 const items=navigationConfig?.items||[],map=new Map(items.map(x=>[x.id,x]));
 document.querySelectorAll('nav button[data-view]').forEach(b=>{const x=map.get(b.dataset.view);if(x)b.classList.toggle('navConfigHidden',x.enabled===false)});
 const n=document.querySelector('aside nav')||document.querySelector('nav');
 if(n&&items.length){const o=new Map(items.map((x,i)=>[x.id,Number.isFinite(x.order)?x.order:i]));[...n.querySelectorAll('button[data-view]')].sort((a,b)=>(o.get(a.dataset.view)??999)-(o.get(b.dataset.view)??999)).forEach(b=>n.appendChild(b))}
 renderMobileNavigation();
}
async function saveNavigationManager(){
 const rows=[...document.querySelectorAll('#navigationManager [data-nav-id]')].map((r,i)=>({id:r.dataset.navId,enabled:r.querySelector('input[type=checkbox]').checked,order:i}));
 navigationConfig=await api('/api/admin/navigation',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({items:rows})});
 applyNavigationConfig();await adminView();
}
function moveNavigationItem(id,d){const box=$('#navigationManager'),r=box?.querySelector(`[data-nav-id="${CSS.escape(id)}"]`);if(!r)return;const n=d<0?r.previousElementSibling:r.nextElementSibling;if(!n)return;if(d<0)box.insertBefore(r,n);else box.insertBefore(n,r)}
function browserSecurePassword(length=18){
  const upper='ABCDEFGHJKLMNPQRSTUVWXYZ',lower='abcdefghijkmnopqrstuvwxyz',digits='23456789',symbols='!@#$%&*?',all=upper+lower+digits+symbols;
  const pick=set=>{const a=new Uint32Array(1);crypto.getRandomValues(a);return set[a[0]%set.length]};
  const out=[pick(upper),pick(lower),pick(digits),pick(symbols)];while(out.length<length)out.push(pick(all));
  for(let i=out.length-1;i>0;i--){const a=new Uint32Array(1);crypto.getRandomValues(a);const j=a[0]%(i+1);[out[i],out[j]]=[out[j],out[i]]}
  return out.join('');
}
async function copyText(text,message='Copied to clipboard.') {
  if(!text)return;
  try{await navigator.clipboard.writeText(text);alert(message)}catch{prompt('Copy this value:',text)}
}

async function authGate(state){
  // A document reload discards in-flight rendering, media timers and history snapshots.
  if(authState.user){localStorage.setItem('myonline-auth-account','');location.reload();return}
  content.innerHTML='';
  const st=state||await fetch('/api/auth/status',{credentials:'same-origin'}).then(r=>r.json());
  $('#app').classList.add('hidden');$('#auth').classList.remove('hidden');
  if(!st.configured){
    $('#auth').innerHTML=`<div class="authCard"><h1>Set up MyOnline TV</h1><p>Create the administrator account for this server.</p>
      <label>Username</label><input id=su value=admin autocomplete=username>
      <label>Password</label><input id=sp type=password autocomplete=new-password>
      <div class=row><button type=button id=setupGenerate class=btn>Generate password</button><button type=button id=setupCopy class=btn>Copy</button><button type=button id=setupShow class=btn>Show</button></div>
      <label>Confirm password</label><input id=sp2 type=password autocomplete=new-password>
      <button id=setup class=btn>Create administrator</button><div id=authmsg></div></div>`;
    $('#setupGenerate').onclick=()=>{const pw=browserSecurePassword(18);$('#sp').value=pw;$('#sp2').value=pw;$('#sp').type='text';$('#sp2').type='text';$('#authmsg').textContent='Generated 18-character password. Copy it before continuing.'};
    $('#setupCopy').onclick=()=>copyText($('#sp').value,'Administrator password copied.');
    $('#setupShow').onclick=()=>{const show=$('#sp').type==='password';$('#sp').type=show?'text':'password';$('#sp2').type=show?'text':'password';$('#setupShow').textContent=show?'Hide':'Show'};
    $('#setup').onclick=async()=>{
      const p=$('#sp').value;if(p!==$('#sp2').value){$('#authmsg').textContent='Passwords do not match.';return}
      try{const r=await jpost('/api/auth/setup',{username:$('#su').value,password:p});await enterApp({authenticated:true,user:r.user,role:r.role})}
      catch(e){$('#authmsg').textContent=e.message}
    }
  }else{
    $('#auth').innerHTML=`<div class="authCard"><h1>MyOnline TV</h1><p>Sign in to your private entertainment server.</p>
      <label>Username</label><input id=lu value=admin autocomplete=username>
      <label>Password</label><input id=lp type=password autocomplete=current-password>
      <button id=login class=btn>Sign in</button><div id=authmsg></div></div>`;
    const go=async()=>{try{const r=await jpost('/api/auth/login',{username:$('#lu').value,password:$('#lp').value});await enterApp({authenticated:true,user:r.user,role:r.role})}catch(e){$('#authmsg').textContent='Sign-in failed.'}};
    $('#login').onclick=go;$('#lp').onkeydown=e=>{if(e.key==='Enter')go()}
  }
}

async function firstLoginGuide(state,manual=false){
  currentView='onboarding';title.textContent='Personal Media Setup';
  const counts=state?.sources||{};
  window._ob={manual,selected:[],counts:{iptv:counts.iptv||0,plex:counts.plex||0,jellyfin:counts.jellyfin||0},queue:[],index:0,lastSaved:null};
  content.innerHTML=`<div class="onboardingShell"><div class="onboardingHero"><span class=eyebrow>PERSONAL MEDIA SETUP 2.0</span><h1>Connect your own media</h1><p>Your IPTV, Plex and Jellyfin connections belong only to <b>${esc(authState.user)}</b>. Other users cannot see, use or discover them.</p></div><div id=obProgress class=onboardingProgress></div><div id=onboardingBody class=onboardingCard></div></div>`;
  obChooseServices();
}
function obProgress(labels,current){const p=$('#obProgress');if(!p)return;p.innerHTML=labels.map((x,i)=>`<span class="${i<=current?'active':''}">${esc(x)}</span>`).join('')}
function obChooseServices(){
  obProgress(['Choose','Connect','Review'],0);const h=$('#onboardingBody');
  const dismissButtons=window._ob.manual
    ? `<button class="btn btnSecondary" onclick="show('sources')">Cancel</button>`
    : `<button class="btn btnSecondary" onclick="skipOnboarding()">Skip for now</button>
       <button class="btn btnGhost" onclick="neverShowOnboarding()">Never show this guide again</button>`;
  h.innerHTML=`<h2>What do you want to use?</h2>
    <p>Select only the services you want to configure now. You can run this guide again later from <b>My Sources</b>.</p>
    <div class=onboardingChoiceGrid>
      <label class=onboardingChoice>
        <input type=checkbox id=obWantIptv>
        <span class=onboardingChoiceText><b>Live TV / IPTV</b><span>M3U or Xtream Codes</span></span>
      </label>
      <label class=onboardingChoice>
        <input type=checkbox id=obWantPlex>
        <span class=onboardingChoiceText><b>Plex</b><span>Your Plex server and token</span></span>
      </label>
      <label class=onboardingChoice>
        <input type=checkbox id=obWantJelly>
        <span class=onboardingChoiceText><b>Jellyfin</b><span>Your Jellyfin server and API key</span></span>
      </label>
    </div>
    <div id=obMsg class=muted></div>
    <div class="row onboardingActions">
      <button class=btn onclick=obStartSelected()>Continue</button>
      ${dismissButtons}
    </div>`;
}
function obStartSelected(){
 const q=[];if($('#obWantIptv')?.checked)q.push('iptv');if($('#obWantPlex')?.checked)q.push('plex');if($('#obWantJelly')?.checked)q.push('jellyfin');
 if(!q.length){$('#obMsg').textContent='Select at least one service.';return}
 window._ob.queue=q;window._ob.index=0;obRenderCurrent();
}
function obRenderCurrent(){
 const o=window._ob;if(o.index>=o.queue.length){obReview();return}const t=o.queue[o.index];
 obProgress(['Choose',...o.queue.map(x=>x==='iptv'?'IPTV':x==='plex'?'Plex':'Jellyfin'),'Review'],o.index+1);
 if(t==='iptv')obIptv();else obMedia(t);
}
function obIptv(){const h=$('#onboardingBody');h.innerHTML=`<h2>Connect your IPTV</h2><p>The connection is tested before it is saved.</p><label>Name</label><input id=obName value="My IPTV"><label>Type</label><select id=obType onchange=obIptvFields()><option value=xtream>Xtream Codes</option><option value=m3u>M3U playlist</option></select><div id=obFields></div><div id=obMsg class=muted></div><div class=row><button id=obTestSave class=btn onclick=obTestSaveIptv()>Test & save</button><button class=btn onclick=obSkipCurrent()>Skip</button></div>`;obIptvFields()}
function obIptvFields(){const t=$('#obType')?.value,h=$('#obFields');if(!h)return;h.innerHTML=t==='m3u'?`<label>M3U URL</label><input id=obPlaylist placeholder="https://provider/list.m3u"><label>EPG URL (optional)</label><input id=obEpg placeholder="https://provider/epg.xml">`:`<label>Server URL</label><input id=obBase placeholder="http://provider:8080"><label>Username</label><input id=obUser autocomplete=off><label>Password</label><input id=obPass type=password autocomplete=off>`}
function obIptvPayload(){const t=$('#obType').value;return{name:$('#obName').value,type:t,playlistUrl:t==='m3u'?$('#obPlaylist').value:'',epgUrl:t==='m3u'?$('#obEpg').value:'',baseUrl:t==='xtream'?$('#obBase').value:'',username:t==='xtream'?$('#obUser').value:'',password:t==='xtream'?$('#obPass').value:'',keepExistingConnection:false,keepExistingPassword:false}}
async function obTestSaveIptv(){const btn=$('#obTestSave'),msg=$('#obMsg');btn.disabled=true;msg.textContent='Testing connection…';try{const payload=obIptvPayload();const test=await jpost('/api/onboarding/test/iptv',payload);if(!test.ok){msg.className='danger';msg.textContent='Connection failed · '+(test.error||test.message||test.auth?.message||test.status||'Check the details.');return}msg.className='muted';msg.textContent=`Connection OK · ${test.latencyMs||0} ms. Saving…`;const saved=await jpost('/api/providers',payload);providers=await api('/api/providers');window._ob.counts.iptv++;window._ob.lastSaved=saved;await obDiscoverIptv(saved.id||saved.Id)}catch(e){msg.className='danger';msg.textContent=friendlyError(e)}finally{btn.disabled=false}}
let obIptvRows=[];
async function obDiscoverIptv(id){
  const h=$('#onboardingBody');h.innerHTML='<h2>IPTV connected</h2><p class=muted>Loading channels and groups…</p>';
  try{
    const rows=await api('/api/channels/'+encodeURIComponent(id),{timeoutMs:20000,attempts:1});obIptvRows=rows;
    const groups=[...new Set(rows.map(x=>x.group).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
    h.innerHTML=`<h2>IPTV connected ✓</h2><p><b>${rows.length}</b> channels found in <b>${groups.length}</b> groups.</p>
      <div class=obSelectionMode role=group aria-label="Quick selection"><button class="btn active" data-ob-mode=all onclick="obQuickSelect('all',this)">All</button><button class=btn data-ob-mode=none onclick="obQuickSelect('none',this)">None</button><button class=btn data-ob-mode=custom onclick="obQuickSelect('custom',this)">Custom</button></div>
      <div class=obSelectionSummary id=obSelectionSummary></div>
      ${groups.length?`<div class=obPickerSection><div class=obPickerHead><div><h3>Groups</h3><span class=muted>Choose which groups are visible.</span></div><div class=obBulkActions><button class=btn onclick="obSetChecked('group',true)">Select all</button><button class=btn onclick="obSetChecked('group',false)">Uncheck all</button></div></div><input class=obSearch id=obGroupSearch placeholder="Search groups…" oninput="obFilter('group',this.value)"><div class=obGroupList id=obGroupList>${groups.map(g=>`<label data-ob-filter="${escAttr(g.toLowerCase())}"><input type=checkbox data-ob-group value="${escAttr(g)}" checked onchange=obSelectionChanged()> <span>${esc(g)}</span></label>`).join('')}</div></div>`:'<p class=muted>No named channel groups were returned.</p>'}
      <div class=obPickerSection><div class=obPickerHead><div><h3>Channels</h3><span class=muted>Fine-tune individual channels if needed.</span></div><div class=obBulkActions><button class=btn onclick="obSetChecked('channel',true)">Select all</button><button class=btn onclick="obSetChecked('channel',false)">Uncheck all</button></div></div><input class=obSearch id=obChannelSearch placeholder="Search channels or groups…" oninput="obFilter('channel',this.value)"><div class="obGroupList obChannelPicker" id=obChannelList>${rows.map(c=>`<label data-ob-filter="${escAttr(((c.name||'')+' '+(c.group||'')).toLowerCase())}"><input type=checkbox data-ob-channel value="${escAttr(c.key)}" checked onchange=obSelectionChanged()> <span><b>${esc(c.name)}</b><small>${esc(c.group||'')}</small></span></label>`).join('')}</div></div>
      <div id=obMsg class=muted></div><div class=obStickyContinue><div id=obStickySummary></div><button class=btn onclick="obSaveGroups('${escAttr(id)}')">Continue</button></div>`;
    obSelectionChanged();
  }catch(e){h.innerHTML=`<h2>IPTV saved ✓</h2><p>The connection worked, but channel discovery is still loading or unavailable.</p><p class=muted>${esc(friendlyError(e))}</p><button class=btn onclick=obNext()>Continue</button>`}
}
function obSetChecked(kind,checked){document.querySelectorAll(kind==='group'?'[data-ob-group]':'[data-ob-channel]').forEach(x=>x.checked=checked);obSelectionChanged();}
function obQuickSelect(mode,button){document.querySelectorAll('[data-ob-mode]').forEach(x=>x.classList.toggle('active',x===button));if(mode==='all'){obSetChecked('group',true);obSetChecked('channel',true)}else if(mode==='none'){obSetChecked('group',false);obSetChecked('channel',false)}}
function obFilter(kind,q){q=(q||'').trim().toLowerCase();const root=$(kind==='group'?'#obGroupList':'#obChannelList');root?.querySelectorAll('[data-ob-filter]').forEach(x=>x.hidden=!!q&&!x.dataset.obFilter.includes(q));}
function obSelectionChanged(){
  const gs=[...document.querySelectorAll('[data-ob-group]')],cs=[...document.querySelectorAll('[data-ob-channel]')],g=gs.filter(x=>x.checked).length,c=cs.filter(x=>x.checked).length;
  const text=`${g} of ${gs.length} groups · ${c} of ${cs.length} channels selected`;if($('#obSelectionSummary'))$('#obSelectionSummary').textContent=text;if($('#obStickySummary'))$('#obStickySummary').textContent=text;
  const mode=(g===gs.length&&c===cs.length)?'all':(g===0&&c===0)?'none':'custom';document.querySelectorAll('[data-ob-mode]').forEach(x=>x.classList.toggle('active',x.dataset.obMode===mode));
}
async function obSaveGroups(id){
  const groups=[...document.querySelectorAll('[data-ob-group]')],channels=[...document.querySelectorAll('[data-ob-channel]')];const msg=$('#obMsg');
  const hiddenGroups=groups.filter(x=>!x.checked).map(x=>x.value),hiddenChannels=channels.filter(x=>!x.checked).map(x=>x.value);
  try{msg.textContent='Saving your selection…';await jpost('/api/channel-preferences/'+encodeURIComponent(id)+'/bulk',{hiddenGroups,hiddenChannels});obNext()}catch(e){msg.textContent=friendlyError(e)}
}
function obMedia(type){const name=type==='plex'?'Plex':'Jellyfin',h=$('#onboardingBody');h.innerHTML=`<h2>Connect ${name}</h2><p>The server and token are tested before anything is saved.</p><label>Name</label><input id=obMediaName value="My ${name}"><label>Server URL</label><input id=obMediaUrl placeholder="${type==='plex'?'http://server:32400':'http://server:8096'}"><label>${name} token / API key</label><input id=obMediaToken type=password autocomplete=off><div id=obMsg class=muted></div><div class=row><button id=obTestSave class=btn onclick="obTestSaveMedia('${type}')">Test & save</button><button class=btn onclick=obSkipCurrent()>Skip</button></div>`}
async function obTestSaveMedia(type){const btn=$('#obTestSave'),msg=$('#obMsg');btn.disabled=true;msg.textContent='Testing connection…';try{const payload={name:$('#obMediaName').value,type,enabled:true,baseUrl:$('#obMediaUrl').value,token:$('#obMediaToken').value,keepExistingToken:false,libraryIds:[]};const test=await jpost('/api/onboarding/test/media',payload);if(!test.ok){msg.className='danger';msg.textContent='Connection failed · '+(test.error||('HTTP '+test.status));return}msg.className='muted';msg.textContent=`Connection OK · ${test.latencyMs||0} ms. Saving…`;const saved=await jpost('/api/media-libraries',payload);mediaLibraries=await api('/api/media-libraries');window._ob.counts[type]++;await obChooseLibraries(type,saved.id||saved.Id)}catch(e){msg.className='danger';msg.textContent=friendlyError(e)}finally{btn.disabled=false}}
async function obChooseLibraries(type,id){const name=type==='plex'?'Plex':'Jellyfin',h=$('#onboardingBody');h.innerHTML=`<h2>${name} connected ✓</h2><p class=muted>Loading libraries…</p>`;try{const rows=await api('/api/media-libraries/'+encodeURIComponent(id)+'/libraries',{timeoutMs:20000,attempts:1});h.innerHTML=`<h2>${name} connected ✓</h2><p>${rows.length?`Choose which libraries MyOnline TV should display.`:'No libraries were returned. You can change this later from My Sources.'}</p>${rows.length?`<div class=obGroupList>${rows.map(x=>`<label><input type=checkbox data-ob-lib value="${escAttr(x.id)}" checked> <b>${esc(x.name)}</b> <span>${esc(x.type||'')}</span></label>`).join('')}</div>`:''}<div id=obMsg class=muted></div><button class=btn onclick="obSaveLibraries('${escAttr(id)}')">Continue</button>`}catch(e){h.innerHTML=`<h2>${name} saved ✓</h2><p class=muted>${esc(friendlyError(e))}</p><button class=btn onclick=obNext()>Continue</button>`}}
async function obSaveLibraries(id){const ids=[...document.querySelectorAll('[data-ob-lib]:checked')].map(x=>x.value);try{await jpost('/api/media-libraries/'+encodeURIComponent(id)+'/libraries/selection',{libraryIds:ids});obNext()}catch(e){$('#obMsg').textContent=friendlyError(e)}}
function obSkipCurrent(){obNext()}
function obNext(){window._ob.index++;obRenderCurrent()}
async function obReview(){obProgress(['Choose','Connect','Review'],2);const h=$('#onboardingBody');let summary=null;try{summary=await api('/api/onboarding/summary')}catch{}const i=summary?.iptv?.length??window._ob.counts.iptv,p=summary?.plex?.length??window._ob.counts.plex,j=summary?.jellyfin?.length??window._ob.counts.jellyfin;h.innerHTML=`<h2>Setup summary</h2><p>These are your private sources. No other MyOnline TV user can use them.</p><div class=onboardingFacts><div><b>IPTV</b><span>${i} connected</span></div><div><b>Plex</b><span>${p} connected</span></div><div><b>Jellyfin</b><span>${j} connected</span></div></div><div id=obMsg class=muted></div><div class=row><button class=btn onclick=finishOnboarding()>${window._ob.manual?'Done':'Finish setup'}</button><button class=btn onclick=obChooseServices()>Add another</button></div>`}
async function finishOnboarding(){try{const st=await api('/api/onboarding/status');if(!st.completed)await api('/api/onboarding/complete',{method:'POST'});providers=await api('/api/providers');mediaLibraries=await api('/api/media-libraries');renderMediaLibraryNav();if(!currentProvider&&providers.length)currentProvider=providers[0].id;show(window._ob?.manual?'sources':'home')}catch(e){$('#obMsg').textContent=friendlyError(e)}}

async function forcePasswordChangeGate(st){
  $('#app').classList.add('hidden');$('#auth').classList.remove('hidden');
  $('#auth').innerHTML=`<div class="authCard"><h1>Change temporary password</h1><p>Your administrator requires you to choose a new password before using MyOnline TV.</p>
    <label>Current / temporary password</label><input id=fpcCurrent type=password autocomplete=current-password>
    <label>New password</label><input id=fpcNew type=password autocomplete=new-password>
    <label>Confirm new password</label><input id=fpcNew2 type=password autocomplete=new-password>
    <button id=fpcSave class=btn>Change password</button><button id=fpcLogout class=btn>Sign out</button><div id=authmsg></div></div>`;
  const save=async()=>{
    const n=$('#fpcNew').value;if(n!==$('#fpcNew2').value){$('#authmsg').textContent='New passwords do not match.';return}
    try{await jpost('/api/auth/change-password',{currentPassword:$('#fpcCurrent').value,newPassword:n});const a=await fetch('/api/auth/status',{credentials:'same-origin'}).then(r=>r.json());await enterApp({...st,...a,requirePasswordChange:false})}
    catch(e){$('#authmsg').textContent=friendlyError(e)}
  };
  $('#fpcSave').onclick=save;$('#fpcNew2').onkeydown=e=>{if(e.key==='Enter')save()};
  $('#fpcLogout').onclick=async()=>{await api('/api/auth/logout',{method:'POST'});await authGate()};
  setTimeout(()=>$('#fpcCurrent')?.focus(),30);
}

async function enterApp(st){
  $('#auth').classList.add('hidden');$('#app').classList.remove('hidden');
  authState={user:st.user||'',userId:st.userId||'',role:st.role||''};
  currentProfile=localStorage.getItem('myonline-profile:'+userScope())||'default';
  localStorage.setItem('myonline-auth-account',st.userId||st.user||'');
  if(!authState.role||st.requirePasswordChange===undefined){const a=await fetch('/api/auth/status',{credentials:'same-origin'}).then(r=>r.json());authState={user:a.user||authState.user,userId:a.userId||authState.userId,role:a.role||''};st={...st,requirePasswordChange:a.requirePasswordChange===true,onboardingRequired:a.onboardingRequired===true}}
  if(st.requirePasswordChange===true){await forcePasswordChangeGate(st);return}
  // New users go straight into setup before Home/providers/navigation are loaded.
  // If a temporary password is required, setup starts immediately after that mandatory change.
  if(st.onboardingRequired===true){
    document.querySelectorAll('[data-admin-only]').forEach(x=>x.classList.toggle('hidden',authState.role!=='Admin'));
    $('#userBadge').textContent=authState.user||'user';
    const onboarding=await api('/api/onboarding/status').catch(()=>({required:true,sources:{iptv:0,plex:0,jellyfin:0}}));
    if(onboarding.required){await firstLoginGuide(onboarding);return}
  }
  document.querySelectorAll('[data-admin-only]').forEach(x=>x.classList.toggle('hidden',authState.role!=='Admin'));
  $('#userBadge').textContent=authState.user||'user';
  const s=await api('/api/status');$('#status').textContent=`${s.version} · ${s.platform}`;
  const brandVersion=$('#brandVersion');if(brandVersion)brandVersion.textContent=`Web v${s.version} · Unified Media Center`;
  if(authState.role==='Admin')checkUiUpdate(false).catch(()=>{});
  providers=await api('/api/providers');profiles=await api('/api/profiles');try{sourceAccess=await api('/api/source-access/me')}catch{sourceAccess={adminIptv:true,adminPlex:true,adminJellyfin:true}};try{mediaLibraries=await api('/api/media-libraries')}catch{mediaLibraries=[]}try{accessState=await api('/api/access/me')}catch{accessState={allowedProfileIds:profiles.map(p=>p.id),defaultProfileId:profiles[0]?.id||'default',policies:{}}}profiles=profiles.filter(p=>(accessState.allowedProfileIds||[]).includes(p.id));if(!profiles.some(p=>p.id===currentProfile))currentProfile=accessState.defaultProfileId||profiles[0]?.id||'default';fav=new Set(await api('/api/favourites'));await hydrateProfileMediaState();applyPermissions();renderMediaLibraryNav();renderProfileBadge();
  if(!currentProvider&&providers.length)currentProvider=providers[0].id;
  updateResponsiveMode();
  renderMobileNavigation();
  await loadNavigationConfig();
  const onboarding=await api('/api/onboarding/status').catch(()=>({required:false}));
  if(onboarding.required){await firstLoginGuide(onboarding);return}
  // PWA shortcuts may open only configured destinations available to this profile.
  const requested=new URLSearchParams(location.search).get('view');
  const shortcut=['live','guide','recordings'].includes(requested)&&mobileNavigationItems().some(b=>b.dataset.view===requested)?requested:'home';
  if(requested){const url=new URL(location.href);url.searchParams.delete('view');history.replaceState(history.state,'',url);}
  show(shortcut);
}
$('#logout').onclick=async()=>{await api('/api/auth/logout',{method:'POST'});await authGate()};
document.querySelectorAll('nav button[data-view]').forEach(b=>b.onclick=()=>show(b.dataset.view));

function renderMediaLibraryNav(){
  const enabled=(mediaLibraries||[]).filter(x=>x.enabled!==false);
  const hasPlex=enabled.some(x=>String(x.type||'').toLowerCase()==='plex');
  const hasJellyfin=enabled.some(x=>String(x.type||'').toLowerCase()==='jellyfin');
  const plex=document.querySelector('nav button[data-view="plex"]');
  const jelly=document.querySelector('nav button[data-view="jellyfin"]');
  if(plex)plex.classList.toggle('hidden',!hasPlex);
  if(jelly)jelly.classList.toggle('hidden',!hasJellyfin);
}

async function refreshMediaLibraryNav(){
  try{mediaLibraries=await api('/api/media-libraries')}catch{mediaLibraries=[]}
  renderMediaLibraryNav();
}

async function show(v){
  if(!viewAllowed(v)){v='home'}
  currentView=v;destroyPlayer();
  document.documentElement.classList.remove('mediaPlaybackActive');
  document.querySelector('main > #mediaPlayer.mediaPlaybackSurface')?.remove();
  renderMobileNavigation();
  const moreSheet=$('#mobileMoreSheet');if(moreSheet){moreSheet.classList.add('hidden');moreSheet.setAttribute('aria-hidden','true');document.body.classList.remove('mobileSheetOpen')}
  title.textContent=({home:'Home',live:'Live TV',guide:'Guide',movies:'Movies',series:'Series',plex:'Plex',jellyfin:'Jellyfin',downloads:'Downloads',recordings:'Recordings',youtube:'YouTube',platform:'Platform','profile-sync':'Profile Sync',diagnostics:'Diagnostics',appliance:'Appliance',notifications:'Notifications',rooms:'Rooms',library:'Library',search:'Search',sources:'My Sources',system:'System',completion:'Feature Completion',update:'System Update',admin:'Admin'})[v]||v;
  if(v==='youtube'){
    content.innerHTML='<iframe title="YouTube" src="/youtube.html" loading="eager" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" style="display:block;width:100%;height:calc(100dvh - 130px);min-height:450px;border:0;background:#0b1622" allowfullscreen></iframe>';
    return;
  }
  if(v==='home')await home();
  if(v==='live')await live();
  if(v==='guide')await guide();
  if(v==='movies')await movies();
  if(v==='series')await series();
  if(v==='plex')await mediaLibraryView('plex');
  if(v==='jellyfin')await mediaLibraryView('jellyfin');
  if(v==='downloads')await downloadView();
  if(v==='recordings'){await recordingsView();await showDvrOperations();}
  if(v==='platform')await platformView();
  if(v==='profile-sync')await profileSyncView();
  if(v==='diagnostics')await diagnosticsView();
  if(v==='appliance')await applianceView();
  if(v==='notifications')await notificationsView();
  if(v==='rooms')await roomsView();
  if(v==='library')await unifiedLibraryView();
  if(v==='search')await searchView();
  if(v==='sources')await sourcesView();
  if(v==='system')await systemView();
  if(v==='completion')await featureCompletionView();
  if(v==='update')await updateView();
  if(v==='admin')await adminView();
}

function currentPolicy(){return (accessState.policies||{})[currentProfile]||{live:true,movies:true,series:true,downloads:true,allowedProviderIds:[]}}
function applyPermissions(){
  const p=currentPolicy(),map={live:p.live,guide:p.live,movies:p.movies,series:p.series,downloads:p.downloads,recordings:p.live};
  document.querySelectorAll('nav button[data-view]').forEach(b=>{
    if(Object.prototype.hasOwnProperty.call(map,b.dataset.view))b.classList.toggle('hidden',!map[b.dataset.view]);
  });
  if(Array.isArray(p.allowedProviderIds)&&p.allowedProviderIds.length){
    providers=providers.filter(x=>p.allowedProviderIds.includes(x.id));
    if(!providers.some(x=>x.id===currentProvider))currentProvider=providers[0]?.id||null;
  }
}
function featureForView(v){return ({live:'live',guide:'live',movies:'movies',series:'series',downloads:'downloads',recordings:'live'})[v]||''}
function viewAllowed(v){const f=featureForView(v);return !f||currentPolicy()[f]!==false}

function renderProfileBadge(){const p=profiles.find(x=>x.id===currentProfile);const b=$('#userBadge');if(b&&p){const icon=(p.icon||'👤').trim();b.innerHTML=`<button class="profileBadge desktop363ProfileBadge" onclick="profilePicker()"><span class="desktop363Avatar">${esc(icon)}</span><span class="desktop363ProfileName">${esc(p.name)}</span><span class="desktop363Chevron">⌄</span></button>`}}
function updateDesktop363Clock(){
  const dateEl=$('#desktop363Date'), timeEl=$('#desktop363Time');
  if(!dateEl||!timeEl)return;
  const now=new Date();
  dateEl.textContent=new Intl.DateTimeFormat(undefined,{weekday:'short',day:'numeric',month:'short',year:'numeric'}).format(now);
  timeEl.textContent=new Intl.DateTimeFormat(undefined,{hour:'2-digit',minute:'2-digit',hour12:false}).format(now);
}
setInterval(updateDesktop363Clock,15000);
document.addEventListener('DOMContentLoaded',updateDesktop363Clock);
setTimeout(updateDesktop363Clock,0);

function profilePicker(){let box=$('#profilePicker');if(box){box.remove();return}box=document.createElement('div');box.id='profilePicker';box.className='profilePicker';box.innerHTML=profiles.map(p=>`<button onclick="selectProfile('${escAttr(p.id)}')">${esc(p.icon)} ${esc(p.name)}${p.isKids?' · Kids':''}</button>`).join('')+(authState.role==='Admin'?`<button onclick="show('admin')">⚙ Admin</button>`:'');document.body.appendChild(box)}
async function selectProfile(id){
  const p=profiles.find(x=>x.id===id);if(!p)return;
  const policy=(accessState.policies||{})[id];
  if(p.isKids&&policy?.hasPin!==false){
    // PIN is only requested when a PIN has actually been configured; server returns valid for profiles without one.
    const pin=prompt('Enter profile PIN (leave blank if no PIN is configured):');
    if(pin===null)return;
    try{const r=await jpost('/api/profile/'+encodeURIComponent(id)+'/verify-pin',{pin});if(!r.valid){alert('Incorrect PIN.');return}}catch(e){alert(friendlyError(e));return}
  }
  currentProfile=id;localStorage.setItem('myonline-profile:'+userScope(),id);$('#profilePicker')?.remove();fav=new Set(await api('/api/favourites'));await hydrateProfileMediaState();applyPermissions();renderProfileBadge();show('home')
}


function homePrefsKey(){return `myonline-home-prefs-v1:${privateScope()}`}
function getHomePrefs(){try{return JSON.parse(localStorage.getItem(homePrefsKey())||'{}')}catch{return {}}}
function saveHomePrefs(p){localStorage.setItem(homePrefsKey(),JSON.stringify(p||{}))}
function smartHomeGreeting(){
  const h=new Date().getHours();
  return h<11?'Good morning':h<17?'Good afternoon':'Good evening';
}
function smartHomeStatus(){
  const watched=getWatchedSet().size,hist=getMediaHistory().length;
  return `<div class=smartHomeStrip><span>${smartHomeGreeting()}</span><small>${watched} watched · ${hist} recent</small><button class=linkButton onclick="show('library')">Open Library</button></div>`;
}

function unifiedMediaKey(item){const title=String(item?.title||item?.name||'').toLowerCase().replace(/[^a-z0-9åäö]+/g,' ').trim();return `${String(item?.mediaType||item?.type||'').toLowerCase()}|${title}|${String(item?.year||item?.releaseYear||'')}`;}
function dedupeUnifiedMedia(items){const m=new Map();for(const x of(items||[])){const k=unifiedMediaKey(x);if(!m.has(k))m.set(k,{...x,alternateSources:[]});else m.get(k).alternateSources.push({providerId:x.providerId,providerType:x.providerType,id:x.id});}return [...m.values()];}
function localGlobalSearch(query){
  const q=String(query||'').trim().toLowerCase();
  if(!q)return [];
  const out=[];
  for(const c of (typeof channels!=='undefined'?channels:[])){
    if(channelName(c).toLowerCase().includes(q))out.push({kind:'Channel',title:channelName(c),subtitle:c.group||'',action:()=>show('live')});
  }
  try{
    for(const x of getContinueWatching()){
      const title=String(x.title||x.name||'');
      if(title.toLowerCase().includes(q))out.push({kind:'Continue watching',title,subtitle:x.type||'',item:x});
    }
  }catch{}
  try{
    for(const x of getMediaFavs()){
      const title=String(x.title||x.name||'');
      if(title.toLowerCase().includes(q))out.push({kind:'Favourite',title,subtitle:x.type||'',item:x});
    }
  }catch{}
  return out.slice(0,50);
}
const HOME_CACHE_TTL_MS=5*60*1000;
let homeRefreshGeneration=0;

function homeCacheKey(name){
  return `myonline-home-cache-v2:${privateScope()}:${name}`;
}
function getHomeCache(name,fallback=[]){
  try{
    const x=JSON.parse(sessionStorage.getItem(homeCacheKey(name))||'null');
    if(!x||!Array.isArray(x.items))return fallback;
    return x.items;
  }catch{return fallback}
}
function setHomeCache(name,items){
  try{sessionStorage.setItem(homeCacheKey(name),JSON.stringify({saved:Date.now(),items:Array.isArray(items)?items:[]}))}catch{}
}
function homeCacheFresh(name){
  try{
    const x=JSON.parse(sessionStorage.getItem(homeCacheKey(name))||'null');
    return !!x&&Number(x.saved)>0&&(Date.now()-Number(x.saved))<HOME_CACHE_TTL_MS;
  }catch{return false}
}

async function loadHomeUnified(){
  const [movies,series]=await Promise.all([
    api('/api/unified/movies',{timeoutMs:20000,attempts:1}).catch(()=>null),
    api('/api/unified/series',{timeoutMs:20000,attempts:1}).catch(()=>null)
  ]);
  if(Array.isArray(movies))setHomeCache('unifiedMovies',movies);
  if(Array.isArray(series))setHomeCache('unifiedSeries',series);
  return {
    moviesState:Array.isArray(movies)?'ready':'error',
    seriesState:Array.isArray(series)?'ready':'error',
    movies:Array.isArray(movies)?movies:getHomeCache('unifiedMovies',[]),
    series:Array.isArray(series)?series:getHomeCache('unifiedSeries',[])
  };
}

async function loadHomeLiveNow(){
  if(!currentProvider&&providers?.length)currentProvider=providers[0].id;
  if(!currentProvider)return [];
  const [liveChannels,liveEpg]=await Promise.all([
    api('/api/channels/'+currentProvider,{timeoutMs:12000,attempts:1}).catch(()=>null),
    api('/api/epg/'+currentProvider+'?hours=3',{timeoutMs:12000,attempts:1}).catch(()=>null)
  ]);
  if(!Array.isArray(liveChannels)||!Array.isArray(liveEpg)){
    const cached=getHomeCache('liveNow',[]);cached.loadFailed=true;return cached;
  }
  const now=Date.now();
  const epgByChannel=new Map();
  for(const p of liveEpg){
    const k=String(p.channel||'');
    if(!epgByChannel.has(k))epgByChannel.set(k,[]);
    epgByChannel.get(k).push(p);
  }
  const rows=liveChannels.filter(c=>!isChannelHidden(c)).map(c=>{
    const candidates=[
      ...(epgByChannel.get(String(c.id||''))||[]),
      ...(epgByChannel.get(String(c.epgId||''))||[])
    ];
    const current=candidates.find(p=>new Date(p.start).getTime()<=now&&new Date(p.stop).getTime()>now);
    return current?{channel:c,program:current}:null;
  }).filter(Boolean).slice(0,12);
  setHomeCache('liveNow',rows);
  return rows;
}

function renderHomeContent({unifiedMovies=[],unifiedSeries=[],continueItems=[],homeHistory=[],homeLiveNow=[]}){
  if(renderHomeExperience3({unifiedMovies,unifiedSeries,continueItems,homeHistory,homeLiveNow}))return;
  const recentlyAdded=[...unifiedMovies,...unifiedSeries]
    .filter(x=>x.addedAt)
    .sort((a,b)=>new Date(b.addedAt)-new Date(a.addedAt))
    .slice(0,16);
  const hasPlex=(mediaLibraries||[]).some(x=>x.enabled!==false&&String(x.type).toLowerCase()==='plex');
  const hasJellyfin=(mediaLibraries||[]).some(x=>x.enabled!==false&&String(x.type).toLowerCase()==='jellyfin');
  const mediaFavs=getMediaFavs().slice(0,12);

  if(tvHome361IsActive()){renderTvHome361({unifiedMovies,unifiedSeries,continueItems,homeHistory,homeLiveNow});return;}
  if(mobileHome364IsActive()){renderMobileHome364({unifiedMovies,unifiedSeries,continueItems,homeHistory,homeLiveNow});return;}
  if(tabletHome365IsActive()){renderTabletHome365({unifiedMovies,unifiedSeries,continueItems,homeHistory,homeLiveNow});return;}
  if(desktopHome362IsActive()){renderDesktopHome362({unifiedMovies,unifiedSeries,continueItems,homeHistory,homeLiveNow});return;}

  content.innerHTML=`${smartHomeStatus()}<div class="hero homeHero v35Hero"><div class=v35HeroContent><span class=kicker>MYONLINE TV</span><h2>Everything you watch.<br><span>One place.</span></h2>
  <p class=muted>Live television, movies, series and your personal media libraries — designed for every screen.</p>
  <div class="row v35HeroActions"><button class="btn primaryBtn" onclick="show('live')">▶ Watch Live</button><button class=btn onclick="show('guide')">▤ Open Guide</button></div>
  <div class=v35HeroSearch><input id=homeSearch placeholder="Search channels, movies, series and programmes"><button class=btn id=homeSearchButton>Search</button></div></div></div>

  <div class=homeSourceGrid>
    <button class=homeSourceCard onclick="show('live')"><span>▣</span><b>Live TV</b><small>Channels</small></button>
    <button class=homeSourceCard onclick="show('guide')"><span>▤</span><b>Guide</b><small>What's on</small></button>
    <button class=homeSourceCard onclick="show('movies')"><span>▶</span><b>IPTV Movies</b><small>On demand</small></button>
    <button class=homeSourceCard onclick="show('series')"><span>▦</span><b>IPTV Series</b><small>Episodes</small></button>
    ${hasPlex?`<button class=homeSourceCard onclick="show('plex')"><span>◆</span><b>Plex</b><small>Media library</small></button>`:''}
    ${hasJellyfin?`<button class=homeSourceCard onclick="show('jellyfin')"><span>◇</span><b>Jellyfin</b><small>Media library</small></button>`:''}
  </div>

  ${homeLiveNow.length?`<div class=sectionHead><h2>Live now</h2><button class=linkButton onclick="show('guide')">Open Guide</button></div><div class=liveNowRail>${homeLiveNow.map(x=>`<button class=liveNowCard onclick='show("live").then(()=>playLive(${JSON.stringify(x.channel.key)},${JSON.stringify(x.channel.name)}))'>${x.channel.logo?`<img src="${escAttr(x.channel.logo)}">`:''}<div><b>${esc(channelName(x.channel))}</b><span>${esc(x.program.title)}</span><small>${esc(liveProgramTimes(x.program))}</small></div></button>`).join('')}</div>`:`<div id=homeLivePlaceholder class=homeDeferredPlaceholder><span>Loading what's on TV…</span></div>`}

  ${continueItems.length?`<div class=sectionHead><h2>Continue watching</h2><button class=linkButton onclick="clearContinueWatching()">Clear all</button></div><div class="continueRow mediaHistoryRail">${continueItems.slice(0,16).map(x=>`<div class="continueCard historyCard"><button class=historyMain onclick='resumeContinueItem(${JSON.stringify(x)})'>${mediaPosterMarkup(x.poster,x.title)}<div class=historyCardBody><b>${esc(x.title)}</b><small>${formatMediaTime(x.positionSeconds||0)}${x.durationSeconds?' / '+formatMediaTime(x.durationSeconds):''}</small>${x.durationSeconds?`<div class=continueProgress><span style="width:${continueProgress(x)}%"></span></div>`:''}</div></button><div class=historyActions><button class=historyWatched title="Mark as watched" onclick='markContinueWatched(${JSON.stringify(x.id)})'>✓</button><button class=historyRemove title="Remove" onclick='removeContinueWatching(${JSON.stringify(x.id)})'>×</button></div></div>`).join('')}</div><div id=mediaPlayer></div>`:''}

  ${recentlyAdded.length?`<div class=sectionHead><h2>Recently added</h2><button class=linkButton onclick="show('search')">Browse all</button></div><div class=posterRail>${recentlyAdded.map(x=>`<button class=posterCard onclick='playUnifiedItem(${JSON.stringify(x.kind==='series'?{...x,kind:"series"}:x)})'>${x.poster?`<img loading=lazy decoding=async src="${escAttr(x.poster)}">`:posterPlaceholder()}<div class=posterBody><b>${esc(x.name)}</b><small><span class=sourceBadge>${esc(x.source||'media')}</span> ${esc(x.year||'')}</small></div></button>`).join('')}</div>`:`<div id=homeMediaPlaceholder class=homeDeferredPlaceholder><span>Loading media libraries…</span></div>`}

  ${homeMediaRails(homeHistory)}

  ${mediaFavs.length?`<div class=sectionHead><h2>Your favourites</h2></div><div class=posterRail>${mediaFavs.map(x=>`<button class=posterCard onclick='openHomeFavourite(${JSON.stringify(x)})'>${x.poster?`<img loading=lazy decoding=async src="${escAttr(x.poster)}">`:posterPlaceholder()}<div class=posterBody><b>${esc(x.name)}</b><small>${esc(x.type||'')}</small></div></button>`).join('')}</div>`:''}

  ${unifiedMovies.length?`<div class=sectionHead><h2>Movies from media libraries</h2></div><div class=posterRail>${unifiedMovies.slice(0,14).map(m=>`<button class=posterCard onclick='playUnifiedItem(${JSON.stringify(m)})'>${m.poster?`<img loading=lazy decoding=async src="${escAttr(m.poster)}">`:posterPlaceholder()}<div class=posterBody><b>${esc(m.name)}</b><small><span class=sourceBadge>${esc(m.source)}</span> ${esc(m.year||'')}</small></div></button>`).join('')}</div>`:''}

  ${unifiedSeries.length?`<div class=sectionHead><h2>Series from media libraries</h2></div><div class=posterRail>${unifiedSeries.slice(0,14).map(s=>`<button class=posterCard onclick='playUnifiedItem(${JSON.stringify({...s,kind:"series"})})'>${s.poster?`<img loading=lazy decoding=async src="${escAttr(s.poster)}">`:posterPlaceholder()}<div class=posterBody><b>${esc(s.name)}</b><small><span class=sourceBadge>${esc(s.source)}</span> ${esc(s.year||'')}</small></div></button>`).join('')}</div>`:''}

  <details class=streamingServices><summary>Official streaming services</summary><div class=serviceRow>
    <a class=service href="https://www.netflix.com" target=_blank rel=noopener>Netflix</a>
    <a class=service href="https://www.disneyplus.com" target=_blank rel=noopener>Disney+</a>
    <a class=service href="https://www.max.com" target=_blank rel=noopener>Max</a>
    <a class=service href="https://www.primevideo.com" target=_blank rel=noopener>Prime Video</a>
    <a class=service href="https://www.svtplay.se" target=_blank rel=noopener>SVT Play</a>
  </div></details>`;

  $('#homeSearchButton').onclick=homeQuickSearch;
  $('#homeSearch').onkeydown=e=>{if(e.key==='Enter')homeQuickSearch()};
}

let homeSectionState={};
async function home(){
  if((providers||[]).length===0 && (mediaLibraries||[]).filter(x=>x.enabled!==false).length===0){
    content.innerHTML=`<div class="hero emptyHomeHero"><span class=kicker>WELCOME</span><h2>Your media starts here</h2><p class=muted>Connect your personal IPTV, Plex or Jellyfin. Sources are private to ${esc(authState.user)}.</p><div class=row><button class=btn onclick="firstLoginGuide({sources:{iptv:0,plex:0,jellyfin:0}},true)">Run setup guide</button><button class=btn onclick="show('sources')">My Sources</button></div></div>`;
    return;
  }
  const generation=++homeRefreshGeneration;
  homeSectionState={continue:'loading',movies:'loading',series:'loading',live:'loading'};
  if(mobileHome364IsActive())content.innerHTML='<div role="status" class="mobileHomeState"><h2>Home</h2><div class="mobileSkeleton" aria-hidden="true"></div><p>Loading your media…</p></div>';
  const homeHistory=getMediaHistory();

  // Fast first paint: only use local/session data and a short Continue Watching request.
  const cachedMovies=getHomeCache('unifiedMovies',[]);
  const cachedSeries=getHomeCache('unifiedSeries',[]);
  const cachedLive=getHomeCache('liveNow',[]);

  let cont=[];
  let continueState='ready';
  try{cont=await api('/api/continue',{timeoutMs:5000,attempts:1})}catch{continueState='error'}
  if(currentView!=='home'||generation!==homeRefreshGeneration)return;
  homeSectionState.continue=continueState;
  const continueItems=cont.map(x=>({...x,poster:findLegacyPoster(x,homeHistory,cachedMovies,cachedSeries)}));

  renderHomeContent({
    unifiedMovies:cachedMovies,
    unifiedSeries:cachedSeries,
    continueItems,
    homeHistory,
    homeLiveNow:cachedLive
  });

  // Do not block Home on catalogue, EPG or poster-repair calls.
  if(typeof mobileHistoryRestoring==='undefined'||!mobileHistoryRestoring)requestAnimationFrame(()=>window.scrollTo({top:0,behavior:'auto'}));

  const unifiedPromise=homeCacheFresh('unifiedMovies')&&homeCacheFresh('unifiedSeries')
    ? Promise.resolve({movies:cachedMovies,series:cachedSeries})
    : loadHomeUnified();

  const livePromise=homeCacheFresh('liveNow')
    ? Promise.resolve(cachedLive)
    : loadHomeLiveNow();

  Promise.allSettled([unifiedPromise,livePromise]).then(results=>{
    if(currentView!=='home'||generation!==homeRefreshGeneration)return;
    const unified=results[0].status==='fulfilled'?results[0].value:{movies:getHomeCache('unifiedMovies',[]),series:getHomeCache('unifiedSeries',[])};
    const live=results[1].status==='fulfilled'?results[1].value:getHomeCache('liveNow',[]);
    homeSectionState.movies=unified.moviesState|| (results[0].status==='fulfilled'?'ready':'error');
    homeSectionState.series=unified.seriesState|| (results[0].status==='fulfilled'?'ready':'error');
    homeSectionState.live=live.loadFailed||results[1].status==='rejected'?'error':'ready';
    if(content.querySelector('video'))return;
    const homeScroll=window.scrollY;
    const refreshedContinue=cont.map(x=>({...x,poster:findLegacyPoster(x,homeHistory,unified.movies,unified.series)}));
    renderHomeContent({
      unifiedMovies:unified.movies,
      unifiedSeries:unified.series,
      continueItems:refreshedContinue,
      homeHistory,
      homeLiveNow:live
    });
    window.scrollTo(0,homeScroll);
  });

  // Poster recovery used to block Home for up to several minutes on large IPTV catalogues.
  // Run it only in the background after the visible Home screen is usable.
  if(continueItems.some(x=>!x.poster)||homeHistory.some(x=>!x.poster)){
    setTimeout(async()=>{
      if(currentView!=='home'||generation!==homeRefreshGeneration)return;
      try{
        const repaired=await repairMissingHomePosters(continueItems,homeHistory);
        if(currentView!=='home'||generation!==homeRefreshGeneration||content.querySelector('video'))return;
        const movies=getHomeCache('unifiedMovies',[]);
        const series=getHomeCache('unifiedSeries',[]);
        const live=getHomeCache('liveNow',[]);
        renderHomeContent({
          unifiedMovies:movies,
          unifiedSeries:series,
          continueItems:repaired.continueItems,
          homeHistory:repaired.history,
          homeLiveNow:live
        });
      }catch{}
    },2500);
  }
}

async function ensureProvider(type){
  providers=await api('/api/providers');
  if(currentProvider && !providers.some(p=>p.id===currentProvider))currentProvider=null;
  if(type==='xtream'){
    const xp=providers.filter(p=>p.type==='xtream');
    if(!xp.length)return false;
    if(!xp.some(p=>p.id===currentProvider))currentProvider=xp[0].id;
  }else if(!currentProvider&&providers.length)currentProvider=providers[0].id;
  return !!currentProvider;
}

function providerSelect(type){
  const rows=type?providers.filter(p=>p.type===type):providers;
  return `<select id=provider aria-label="Media source">${rows.map(p=>`<option value="${escAttr(p.id)}" ${p.id===currentProvider?'selected':''}>${esc(p.name)}</option>`).join('')}</select>`;
}


async function loadChannelPrefs(){
  if(!currentProvider){channelPrefs={hiddenGroups:[],hiddenChannels:[],aliases:{}};return}
  try{channelPrefs=await api('/api/channel-preferences/'+encodeURIComponent(currentProvider))}catch{channelPrefs={hiddenGroups:[],hiddenChannels:[],aliases:{}}}
  channelPrefs.hiddenGroups=channelPrefs.hiddenGroups||[];channelPrefs.hiddenChannels=channelPrefs.hiddenChannels||[];channelPrefs.aliases=channelPrefs.aliases||{};
}
function isChannelHidden(c){return channelPrefs.hiddenGroups.includes(c.group)||channelPrefs.hiddenChannels.includes(c.key)}
function channelName(c){return channelPrefs.aliases?.[c.key]||c.name}
async function hideGroup(group){if(!group||group.startsWith('__'))return;if(!confirm('Hide group '+group+'?'))return;await jpost('/api/channel-preferences/'+encodeURIComponent(currentProvider)+'/group',{group,hidden:true});await loadChannelPrefs();renderChannels()}
async function hideChannel(key){if(!confirm('Hide this channel?'))return;await jpost('/api/channel-preferences/'+encodeURIComponent(currentProvider)+'/channel',{channelKey:key,hidden:true,alias:null});await loadChannelPrefs();renderChannels()}

// v39.12.0 — Live TV 2.0
const LIVE_RECENTS_KEY='myonline-live-recents-v1';
let liveSelectedIndex=0;
let liveVisibleRows=[];
let liveChannelsProvider=null,liveChannelsScope=null;
let liveCurrentChannel=null;

function getLiveRecents(){
  try{return JSON.parse(localStorage.getItem(LIVE_RECENTS_KEY+':'+privateScope())||'[]')}catch{return []}
}
function clearLiveRecents(){
  localStorage.removeItem(LIVE_RECENTS_KEY+':'+privateScope());
  if($('#group')?.value==='__recent')renderFilter();
}
function refreshLiveEpg(){
  const btn=$('#liveEpgRefresh'); if(btn)btn.disabled=true;
  return loadLiveEpgQuiet().then(()=>{renderFilter();liveStatus('Guide refreshed.','ready')}).finally(()=>{if(btn)btn.disabled=false});
}
function rememberLiveChannel(c){
  const rows=getLiveRecents().filter(x=>x.providerId!==currentProvider||x.key!==c.key);
  rows.unshift({providerId:currentProvider,key:c.key,name:c.name,group:c.group||'',logo:c.logo||'',id:c.id||'',number:c.number||''});
  localStorage.setItem(LIVE_RECENTS_KEY+':'+privateScope(),JSON.stringify(rows.slice(0,20)));
}
function liveProgramFor(c){
  if(!Array.isArray(epg)||!epg.length)return {now:null,next:null};
  const now=Date.now();
  const rows=programmesForChannel(c);
  const current=rows.find(p=>new Date(p.start).getTime()<=now&&new Date(p.stop).getTime()>now)||null;
  const next=rows.find(p=>new Date(p.start).getTime()>now)||null;
  return {now:current,next};
}
function liveStatus(text,kind=''){
  const el=document.querySelector('#livePlaybackStatus');
  if(el){el.textContent=text;el.className='livePlaybackStatus '+kind}
}
function channelByKey(key){return channels.find(c=>String(c.key)===String(key))}
function livePlayerChannelRows(){
  if(liveChannelsProvider!==currentProvider||liveChannelsScope!==privateScope())return [];
  return channels.filter(c=>!isChannelHidden(c));
}
function stepLiveChannel(delta){
  const all=livePlayerChannelRows();const eligible=new Set(all.map(c=>c.key));
  let rows=currentView==='live'?liveVisibleRows.filter(c=>eligible.has(c.key)):all;
  if(!rows.length||liveCurrentChannel&&!rows.some(c=>c.key===liveCurrentChannel.key))rows=all;
  if(!rows.length)return;
  let i=liveCurrentChannel?rows.findIndex(c=>c.key===liveCurrentChannel.key):liveSelectedIndex;
  if(i<0)i=delta>0?-1:0;
  i=(i+delta+rows.length)%rows.length;
  const c=rows[i];liveSelectedIndex=Math.max(0,liveVisibleRows.findIndex(x=>x.key===c.key));
  playLive(c.key,channelName(c));
}
function toggleLiveFullscreen(){
  const liveCard=document.querySelector('.livePlayer');
  const el=liveCard?.parentElement||document.querySelector('.playerCard');
  if(!el)return;
  if(document.fullscreenElement)document.exitFullscreen?.();
  else el.requestFullscreen?.().catch(()=>{});
}
function openLiveChannelPicker(){
  const card=$('.livePlayer');if(!card)return;
  const old=card.querySelector('#liveChannelPicker');if(old){old.remove();return}
  const rows=livePlayerChannelRows(),button=card.querySelector('#liveChannelPickerButton');
  const dialog=document.createElement('dialog');dialog.id='liveChannelPicker';dialog.className='liveChannelPicker';dialog.setAttribute('aria-labelledby','liveChannelPickerTitle');
  dialog.innerHTML=`<div class=livePickerHeader><h3 id=liveChannelPickerTitle>Switch channel</h3><button class=btn type=button data-close-picker>Close</button></div><div class=livePickerFilters><input id=livePickerSearch type=search aria-label="Search channels" placeholder="Search channels"><select id=livePickerGroup aria-label="Choose channel group"><option value="">All groups</option>${[...new Set(rows.map(c=>c.group).filter(Boolean))].sort().map(g=>`<option value="${escAttr(g)}">${esc(g)}</option>`).join('')}</select></div><div id=livePickerCount aria-live=polite class=muted></div><div id=livePickerRows class=livePickerRows></div><button class=btn id=livePickerMore hidden>Show more channels</button>`;
  card.append(dialog);let limit=100;
  const search=dialog.querySelector('#livePickerSearch'),group=dialog.querySelector('#livePickerGroup'),host=dialog.querySelector('#livePickerRows'),more=dialog.querySelector('#livePickerMore');
  const close=()=>{if(dialog.open&&dialog.close)dialog.close();dialog.remove();if(button?.isConnected){button.setAttribute('aria-expanded','false');button.focus({preventScroll:true})}};
  const render=()=>{
    const q=search.value.trim().toLowerCase(),matched=rows.filter(c=>(!group.value||c.group===group.value)&&(!q||(channelName(c)+' '+(c.group||'')).toLowerCase().includes(q)));
    dialog.querySelector('#livePickerCount').textContent=`${matched.length} channels · ${Math.min(limit,matched.length)} shown`;
    host.replaceChildren();
    for(const c of matched.slice(0,limit)){
      const item=document.createElement('button');item.type='button';item.className='livePickerChannel';const current=c.key===liveCurrentChannel?.key;
      item.innerHTML=`<span><b>${esc(channelName(c))}</b><small>${esc(c.group||'Live TV')}</small></span>${current?'<span class=livePickerNow>Playing</span>':''}`;
      if(current)item.setAttribute('aria-current','true');
      item.onclick=()=>{close();if(!current)playLive(c.key,channelName(c))};host.append(item)
    }
    if(!matched.length)host.textContent='No matching channels.';
    more.hidden=matched.length<=limit
  };
  search.oninput=group.onchange=()=>{limit=100;render()};more.onclick=()=>{limit+=100;render();host.children[Math.max(0,limit-100)]?.focus()};
  dialog.querySelector('[data-close-picker]').onclick=close;dialog.addEventListener('cancel',e=>{e.preventDefault();close()});
  dialog.addEventListener('keydown',e=>{
    if(['Escape','BrowserBack','GoBack'].includes(e.key)||[461,10009].includes(e.keyCode)){e.preventDefault();e.stopPropagation();close();return}
    if(!document.documentElement.classList.contains('isTV')||!e.target.matches('button'))return;
    if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key))return;
    e.preventDefault();e.stopPropagation();
    const items=[...host.querySelectorAll('button')],i=items.indexOf(e.target),closeBtn=dialog.querySelector('[data-close-picker]');
    if(e.key==='ArrowLeft'){(i>=0?closeBtn:search).focus();return}
    if(e.key==='ArrowRight'){(i>=0?group:items.find(x=>x.getAttribute('aria-current')==='true')||items[0]||group).focus();return}
    if(e.key==='ArrowUp'){(i>0?items[i-1]:e.target===more?items[items.length-1]||closeBtn:closeBtn).focus();return}
    (i<0?items[0]||search:items[i+1]||(!more.hidden?more:items[i])).focus();
  });
  render();button?.setAttribute('aria-expanded','true');if(dialog.showModal)dialog.showModal();else dialog.setAttribute('open','');if(document.documentElement.classList.contains('isTV'))(host.querySelector('[aria-current=true]')||host.querySelector('button')||search).focus();else search.focus()
}
function liveOverlay(c){
  const pg=liveProgramFor(c);
  const now=pg.now?esc(pg.now.title):'Live TV';
  const next=pg.next?`Next: ${esc(pg.next.title)}`:'';
  return `<div class="liveOverlay">
    <div class="liveOverlayLogo">${c.logo?`<img src="${escAttr(c.logo)}">`:''}</div>
    <div><div class="liveOverlayTop"><span class="liveBadge">LIVE</span><b>${esc(channelName(c))}</b></div>
    <div class="liveNow">${now}</div><div class="liveNext">${next}</div></div>
    <div class="liveClock">${new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</div>
  </div>`;
}
async function loadLiveEpgQuiet(){
  try{epg=await api('/api/epg/'+currentProvider+'?hours=6')}catch(_){}
}

async function live(){
  if(!await ensureProvider()){content.innerHTML=noProvider();return}
  content.innerHTML='<div class=card>Loading channels…</div>';
  try{const id=currentProvider,scope=privateScope(),rows=await perfCachedApi('channels:'+id,'/api/channels/'+id,30000,{timeoutMs:12000,attempts:1});
    const prefs=await api('/api/channel-preferences/'+encodeURIComponent(id));
    if(id!==currentProvider||scope!==privateScope()||currentView!=='live')return;
    channelPrefs={hiddenGroups:prefs.hiddenGroups||[],hiddenChannels:prefs.hiddenChannels||[],aliases:prefs.aliases||{}};
    channels=rows;liveChannelsProvider=id;liveChannelsScope=scope;await loadLiveEpgQuiet();if(id===currentProvider&&scope===privateScope()&&currentView==='live')renderChannels()}
  catch(e){content.innerHTML=errorCard(e)}
}
function mobile371Quality(c){
  const t=`${c?.quality||''} ${c?.name||''}`.toUpperCase();
  if(/\bRAW\b/.test(t))return 'RAW';
  if(/\b(4K|UHD|2160P?)\b/.test(t))return '4K';
  if(/\b(FHD|1080P?)\b/.test(t))return 'FHD';
  if(/\b(HD|720P?)\b/.test(t))return 'HD';
  if(/\b(SD|576P?|480P?)\b/.test(t))return 'SD';
  return '';
}
function mobile371OpenGroups(){
  let sheet=$('#mobileLiveGroupSheet');
  if(sheet){sheet.querySelector('header button')?.click();return;}
  const groups=[...new Set(channels.map(x=>x.group).filter(Boolean).filter(g=>!channelPrefs.hiddenGroups.includes(g)))].sort();
  sheet=document.createElement('div');sheet.id='mobileLiveGroupSheet';sheet.className='mobile371Sheet';
  const selected=$('#group')?.value||'';
  const choices=[['','All channels'],['__favorites','★ Favourites'],['__recent','↻ Recently watched'],['__now','● On now'],...groups.map(g=>[g,g])];
  const trigger=document.activeElement;
  sheet.setAttribute('role','dialog');sheet.setAttribute('aria-modal','true');sheet.setAttribute('aria-labelledby','channelGroupsTitle');
  sheet.innerHTML=`<button class=mobile371SheetBackdrop tabindex="-1" aria-label="Close"></button><section><div class=mobile371SheetHandle></div><header><h2 id=channelGroupsTitle>Channel groups</h2><button class=round aria-label="Close groups">×</button></header><label class=channelGroupSearch>Search groups<input type=search id=channelGroupSearch placeholder="Find a channel group"></label><div class=mobile371GroupList>${choices.map(([v,n])=>`<button data-group="${escAttr(v)}" class="${v===selected?'active':''}" aria-pressed="${v===selected}"><span>${esc(n)}</span><small>${v&&!v.startsWith('__')?channels.filter(c=>c.group===v&&!isChannelHidden(c)).length:''}</small></button>`).join('')}</div></section>`;
  document.body.appendChild(sheet);document.body.classList.add('mobileSheetOpen');
  const close=()=>{sheet.remove();document.body.classList.remove('mobileSheetOpen');if(trigger?.isConnected)trigger.focus({preventScroll:true})};
  sheet.querySelector('.mobile371SheetBackdrop').onclick=close;sheet.querySelector('header button').onclick=close;
  const search=sheet.querySelector('#channelGroupSearch');
  search.oninput=()=>{const q=search.value.trim().toLowerCase();sheet.querySelectorAll('[data-group]').forEach(b=>b.hidden=!b.textContent.toLowerCase().includes(q))};
  sheet.addEventListener('keydown',e=>{
    if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close();return}
    if(e.key==='Tab'){const choices=[...sheet.querySelectorAll('section button:not([hidden]),section input')];if(e.shiftKey&&document.activeElement===choices[0]){e.preventDefault();choices.at(-1)?.focus()}else if(!e.shiftKey&&document.activeElement===choices.at(-1)){e.preventDefault();choices[0]?.focus()}}
  });
  sheet.querySelectorAll('[data-group]').forEach(b=>b.onclick=()=>{mobileLiveQuickFilter(b.dataset.group);close()});
  (sheet.querySelector('button.active')||sheet.querySelector('header button'))?.focus();
}
function renderMobile371Channels(){
  const groups=[...new Set(channels.map(x=>x.group).filter(Boolean).filter(g=>!channelPrefs.hiddenGroups.includes(g)))].sort();
  content.innerHTML=`<div class=mobile371Live>
    <section class=mobile371PlayerStage><div id=playerWrap class=livePlayerWrap><div class=liveEmptyState><div class=liveEmptyIcon>▶</div><h2>Live TV</h2><p>Choose a channel below to start watching.</p></div></div><div id=liveDetails class=liveDetailsPanel></div></section>
    <div class=mobile371LiveTools><label class=mobileLiveProvider>Source ${providerSelect()}</label><button class=mobile371GroupButton aria-haspopup=dialog onclick="mobile371OpenGroups()"><span>Groups</span><b id=mobile371GroupLabel>All channels</b><i>⌄</i></button><label class=mobile371LiveSearch><span>⌕</span><input id=q type=search aria-label="Search channels" placeholder="Search channels"></label><button class=mobile371Fullscreen id=liveFullscreenQuick title="Fullscreen">⛶</button></div>
    <select id=group class=mobile371HiddenSelect><option value="">All channels</option><option value="__favorites">Favourites</option><option value="__recent">Recent</option><option value="__now">On now</option>${groups.map(g=>`<option>${esc(g)}</option>`).join('')}</select>
    <div class=mobile371ChannelHeading><h2>Channels</h2><span id=liveChannelCount></span></div><div id=chan class=mobile371ChannelList></div>
  </div>`;
  $('#provider').onchange=async e=>{destroyPlayer();liveCurrentChannel=null;liveSelectedIndex=0;currentProvider=e.target.value;await live()};
  $('#q').oninput=renderFilter;$('#group').onchange=()=>mobileLiveQuickFilter($('#group').value);$('#liveFullscreenQuick').onclick=toggleLiveFullscreen;renderFilter();
}
function renderChannels(){
  if(document.body?.dataset?.clientMode==='mobile'){renderMobile371Channels();return}
  content.innerHTML=`<div class="toolbar liveToolbar">
    ${providerSelect()}
    <input id=q type=search aria-label="Search channels" placeholder="Search channels">
    <select id=group>
      <option value="">All channels</option>
      <option value="__favorites">★ Favourites</option>
      <option value="__recent">↻ Recently watched</option>
      <option value="__now">● On now</option>
      ${[...new Set(channels.map(x=>x.group).filter(Boolean).filter(g=>!channelPrefs.hiddenGroups.includes(g)))].sort().map(g=>`<option>${esc(g)}</option>`).join('')}
    </select>
    <button class=btn id=liveFavQuick>★ Favourites</button>
    <button class=btn id=liveRecentQuick>↻ Recent</button>
    <button class=btn id=liveNowQuick>● On now</button>
    <button class=btn id=liveEpgRefresh>↻ Guide</button>
    <button class=btn id=liveClearRecent title="Clear recently watched channels">Clear recent</button>
    <button class=btn id=liveFullscreenQuick>⛶ Fullscreen</button>
    <button class=btn id=hideGroupBtn>Hide group</button>
  </div>
  <div class="tvLiveShell">
    <aside class="liveChannelPane">
      <div class="livePaneTitle"><div><span class=kicker>LIVE TV</span><h2>Channels</h2></div><span id=liveChannelCount class=countPill></span></div>
      <div id=chan class="channelGrid compactChannelGrid" tabindex="0"></div>
    </aside>
    <section class="liveStage">
      <div id=playerWrap class=livePlayerWrap>
        <div class="liveEmptyState">
          <div class=liveEmptyIcon>▶</div>
          <h2>Select a channel</h2>
          <p>Choose a channel to start live playback.</p>
        </div>
      </div>
      <div id=liveDetails class=liveDetailsPanel></div>
      <div class="liveHelp"><b>Live TV 2.0</b> · Remote/keyboard: ↑ ↓ select · Enter play · ← → previous/next · G mini guide · F fullscreen · Esc exit</div>
    </section>
  </div>`;
  $('#provider').onchange=async e=>{currentProvider=e.target.value;await live()};
  $('#q').oninput=renderFilter;
  $('#group').onchange=renderFilter;
  $('#liveFavQuick').onclick=()=>{$('#group').value='__favorites';renderFilter()};
  $('#liveRecentQuick').onclick=()=>{$('#group').value='__recent';renderFilter()};
  $('#liveNowQuick').onclick=()=>{$('#group').value='__now';renderFilter()};
  $('#liveEpgRefresh').onclick=()=>refreshLiveEpg();
  $('#liveClearRecent').onclick=()=>{if(confirm('Clear recently watched Live TV channels?'))clearLiveRecents()};
  $('#liveFullscreenQuick').onclick=()=>toggleLiveFullscreen();
  $('#hideGroupBtn').onclick=()=>hideGroup($('#group').value);
  $('#chan').addEventListener('keydown',liveKeyHandler);
  renderFilter();
}

function liveProgramTimes(pr){
  if(!pr)return '';
  const a=new Date(pr.start),b=new Date(pr.stop);
  return `${a.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}–${b.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}`;
}
function liveProgress(pr){
  if(!pr)return 0;
  const a=new Date(pr.start).getTime(),b=new Date(pr.stop).getTime(),n=Date.now();
  if(!Number.isFinite(a)||!Number.isFinite(b)||b<=a)return 0;
  return Math.max(0,Math.min(100,(n-a)/(b-a)*100));
}
function selectLiveChannelByOffset(delta){
  if(!liveVisibleRows.length)return;
  liveSelectedIndex=(liveSelectedIndex+delta+liveVisibleRows.length)%liveVisibleRows.length;
  const c=liveVisibleRows[liveSelectedIndex];
  document.querySelectorAll('[data-live-index]').forEach((x,i)=>x.classList.toggle('selectedChannel',i===liveSelectedIndex));
  const el=document.querySelector(`[data-live-index="${liveSelectedIndex}"]`);
  if(el)el.scrollIntoView({block:'nearest',behavior:'smooth'});
  if(c){updateLiveDetails(c);showLiveZapOverlay(c);}
}
function openMiniGuide(){
  const panel=document.querySelector('.liveChannelPane');
  if(panel){panel.classList.toggle('miniGuideOpen');panel.scrollIntoView({block:'nearest'});}
}
function updateLiveDetails(c){
  const host=$('#liveDetails');
  if(!host||!c)return;
  const pg=liveProgramFor(c);
  const current=pg.now;
  const next=pg.next;
  host.innerHTML=`<div class=liveDetailsHeader>
      <div class=liveDetailsIdentity>
        <div class=liveDetailsLogo>${c.logo?`<img src="${escAttr(c.logo)}" onerror="this.style.display='none'">`:''}</div>
        <div><span class=kicker>NOW PLAYING</span><h2>${esc(channelName(c))}</h2><small>${esc(c.group||'Live TV')}</small></div>
      </div>
      <button class="round favouriteRound" title="Favourite" onclick="toggleFav('${escAttr(c.id)}')">${fav.has(c.id)?'★':'☆'}</button>
    </div>
    <div class=liveProgrammeCard>
      <div class=liveProgrammeTop><div><h3>${esc(current?.title||'Live TV')}</h3><span>${esc(liveProgramTimes(current))}</span></div>${current?`<strong>${Math.max(0,Math.round((new Date(current.stop)-Date.now())/60000))} min left</strong>`:''}</div>
      ${current?`<div class=liveProgrammeProgress><span style="width:${liveProgress(current)}%"></span></div>`:''}
      ${current?.description?`<p>${esc(current.description)}</p>`:''}
      <div class=livePrimaryActions>
        <button class="btn primaryLiveBtn" onclick='playLive(${JSON.stringify(c.key)},${JSON.stringify(c.name)})'>▶ Play</button>
        <button class=btn onclick="openMiniGuide()">☰ Mini guide</button>
        <button class="btn recordBtn" onclick='recordLiveNow(${JSON.stringify(c.key)},${JSON.stringify(channelName(c))})'>● Record</button>
        ${current?`<button class=btn onclick='createSeriesDvrRule(${JSON.stringify(c.key)},${JSON.stringify(channelName(c))},${JSON.stringify(JSON.stringify(current))})'>● Record series</button>`:''}
      </div>
    </div>
    ${next?`<div class=nextProgramme><span class=kicker>NEXT</span><b>${esc(next.title)}</b><small>${esc(liveProgramTimes(next))}</small></div>`:''}`;
}

function renderFilter(){
  const q=($('#q')?.value||'').toLowerCase(),g=$('#group')?.value||'';
  let rows=channels.filter(c=>!isChannelHidden(c)).filter(c=>(!q||channelName(c).toLowerCase().includes(q)));
  if(g==='__favorites')rows=rows.filter(c=>fav.has(c.id));
  else if(g==='__now')rows=rows.filter(c=>!!liveProgramFor(c).now);
  else if(g==='__recent'){
    const order=getLiveRecents().filter(x=>x.providerId===currentProvider).map(x=>x.key);
    rows=order.map(k=>channelByKey(k)).filter(c=>c&&!isChannelHidden(c)).filter(c=>!q||channelName(c).toLowerCase().includes(q));
  } else if(g) rows=rows.filter(c=>c.group===g);

  liveVisibleRows=rows.slice(0,800);
  liveSelectedIndex=Math.min(liveSelectedIndex,Math.max(0,liveVisibleRows.length-1));
  const count=$('#liveChannelCount');if(count)count.textContent=`${liveVisibleRows.length} channels`;

  $('#chan').innerHTML=liveVisibleRows.map((c,i)=>{
    const pg=liveProgramFor(c);
    if(document.body?.dataset?.clientMode==='mobile'){
      const quality=mobile371Quality(c), now=pg.now, next=pg.next;
      return `<button class="mobile371Channel ${i===liveSelectedIndex?'selectedChannel':''}" data-live-index="${i}" onclick='playLive(${JSON.stringify(c.key)},${JSON.stringify(c.name)})'>
        <span class=mobile371ChannelLogo>${c.logo?`<img loading=lazy src="${escAttr(c.logo)}" onerror="this.style.display='none'">`:'TV'}</span>
        <span class=mobile371ChannelText><b>${esc(channelName(c))}</b><em>${esc(now?.title||c.group||'Live TV')}</em><small>${now?esc(liveProgramTimes(now)):(next?'Next · '+esc(next.title):esc(c.group||''))}</small>${now?`<u><u style="width:${liveProgress(now)}%"></u></u>`:''}</span>
        <span class=mobile371ChannelMeta>${quality?`<i>${quality}</i>`:''}<strong>▶</strong></span></button>`;
    }
    return `<article class="channelCard tvChannelRow ${i===liveSelectedIndex?'selectedChannel':''}" data-live-index="${i}">
      <div class=logoBox>${c.logo?`<img loading=lazy decoding=async src="${escAttr(c.logo)}" onerror="this.style.display='none'">`:''}</div>
      <div class=channelInfo>
        <b>${esc(c.number?c.number+' · ':'')}${esc(channelName(c))}</b>
        <small>${esc(c.group||'')}</small>
        ${pg.now?`<small class=channelNow>${esc(pg.now.title)}</small>`:''}
      </div>
      <div class=channelActions>
        <button class=round title="Play" onclick='playLive(${JSON.stringify(c.key)},${JSON.stringify(c.name)})'>▶</button>
        <button class="round recordRound" title="Record Live TV" onclick='recordLiveNow(${JSON.stringify(c.key)},${JSON.stringify(channelName(c))})'>●</button>
        <button class=round title="Favourite" onclick="toggleFav('${escAttr(c.id)}')">${fav.has(c.id)?'★':'☆'}</button>
        <button class="round hideChannelRound" title="Hide channel" aria-label="Hide channel" onclick='hideChannel(${JSON.stringify(c.key)})'>◉̸</button>
      </div>
    </article>`}).join('');

  if(!liveVisibleRows.length){$('#chan').innerHTML='<div class="channelEmptyState" role="status"><h3>No matching channels</h3><p>Try a different search, source or group.</p><button class="btn" type="button" id="resetChannelFilters">Show all channels</button></div>';$('#resetChannelFilters').onclick=()=>{$('#q').value='';if(document.body.dataset.clientMode==='mobile')mobileLiveQuickFilter('');else{$('#group').value='';renderFilter()}}}
  const selected=liveVisibleRows[liveSelectedIndex];
  if(selected)updateLiveDetails(selected);

  document.querySelectorAll('[data-live-index]').forEach(el=>el.onclick=e=>{
    if(e.target.closest('button'))return;
    liveSelectedIndex=Number(el.dataset.liveIndex)||0;
    const c=liveVisibleRows[liveSelectedIndex];
    document.querySelectorAll('[data-live-index]').forEach(x=>x.classList.toggle('selectedChannel',x===el));
    if(c)updateLiveDetails(c);
  });
}
function liveKeyHandler(e){
  if(e.defaultPrevented||!liveVisibleRows.length||e.target!==$('#chan'))return;
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){
    e.preventDefault();liveSelectedIndex=(liveSelectedIndex+(e.key==='ArrowDown'?1:-1)+liveVisibleRows.length)%liveVisibleRows.length;renderFilter();
    document.querySelector(`[data-live-index="${liveSelectedIndex}"]`)?.scrollIntoView({block:'nearest'});
  }else if(e.key==='Enter'){
    e.preventDefault();const c=liveVisibleRows[liveSelectedIndex];if(c)playLive(c.key,c.name);
  }else if(e.key==='ArrowLeft'){e.preventDefault();stepLiveChannel(-1)}
  else if(e.key==='ArrowRight'){e.preventDefault();stepLiveChannel(1)}
  else if(e.key.toLowerCase()==='g'){e.preventDefault();openMiniGuide()}
  else if(e.key.toLowerCase()==='f'){e.preventDefault();toggleLiveFullscreen()}
}
document.addEventListener('keydown',e=>{
  if(e.defaultPrevented||currentView!=='live'||['INPUT','SELECT','TEXTAREA'].includes(document.activeElement?.tagName))return;
  const focused=document.activeElement;
  if(focused!==document.body&&!focused?.matches('video,#playerWrap'))return;
  if(document.documentElement.classList.contains('isTV')&&focused!==document.querySelector('video'))return;
  if(e.key==='ArrowLeft'){e.preventDefault();stepLiveChannel(-1)}
  else if(e.key==='ArrowRight'){e.preventDefault();stepLiveChannel(1)}
  else if(e.key.toLowerCase()==='f'){e.preventDefault();toggleLiveFullscreen()}
});
async function toggleFav(id){fav=new Set(await api('/api/favourites/'+encodeURIComponent(id),{method:'POST'}));if(currentView==='live')renderFilter()}

let activeLiveSession=null;
let liveFallbackTried=false;
const LIVE_TV_RELIABILITY_VERSION='40.12.0';
const PLAYBACK_UX_QUALITY_VERSION='41.0.1';
const PLAYBACK_UX_QUALITY_TARGETS=Object.freeze({vodReliability:true,instantSeek:true,adaptiveBuffer:true,playerExperience:true,moviesSeriesUx:true,liveTvReliability:true});
let livePlaybackGeneration=0;
let liveRecoveryTimer=null;
let liveUserPaused=false;
let liveRecoveryAttempts=0;
const LIVE_MAX_RECOVERY_ATTEMPTS=5;
function liveBufferAhead(video){
  try{const t=video.currentTime||0;for(let i=0;i<video.buffered.length;i++)if(video.buffered.start(i)<=t+.25&&video.buffered.end(i)>=t)return Math.max(0,video.buffered.end(i)-t)}catch{}return 0;
}
function stopLiveReliability(){if(liveRecoveryTimer){clearInterval(liveRecoveryTimer);liveRecoveryTimer=null}}
function installLiveReliability(video,hlsRef,restart){
  stopLiveReliability();liveRecoveryAttempts=0;liveUserPaused=false;
  let lastTime=video.currentTime||0,lastProgress=Date.now(),lastRecovery=0,waitingSince=0,stallCount=0,started=false;
  const current=()=>isCurrentPlaybackVideo(video);
  const bufferStatus=()=>{
    if(!current())return;const el=$('#liveBufferStatus');
    if(el)el.textContent=video.readyState>=1?`${liveBufferAhead(video).toFixed(1)} s buffered${stallCount>=2&&hlsRef?.()?' · Stability mode':''}`:'';
  };
  const recover=async(reason)=>{
    const now=Date.now();
    if(!current()||liveUserPaused||document.hidden||video.ended||liveRecoveryAttempts>=LIVE_MAX_RECOVERY_ATTEMPTS||now-lastRecovery<4000)return;
    lastRecovery=now;liveRecoveryAttempts++;liveStatus('Reconnecting live TV…','loading');
    try{const hh=hlsRef?.();if(hh){if(reason==='media')hh.recoverMediaError();else hh.startLoad(-1)}else if(reason==='media'){liveStatus('Playback error — stop and retry or choose another channel','error');return}
      if(current()&&!liveUserPaused)await video.play().catch(()=>{})
    }catch{}
  };
  video.addEventListener('pause',()=>{if(current()&&!video.ended&&video.dataset.internalPause!=='1'){liveUserPaused=true;waitingSince=0;liveStatus('Paused')}});
  video.addEventListener('play',()=>{if(current()){liveUserPaused=false;lastProgress=Date.now();liveStatus('Starting playback…','loading')}});
  video.addEventListener('playing',()=>{if(current()){started=true;waitingSince=0;lastProgress=Date.now();liveStatus('Playing','ready');bufferStatus()}});
  video.addEventListener('timeupdate',()=>{if(!current())return;if(Math.abs((video.currentTime||0)-lastTime)>.15){lastTime=video.currentTime||0;lastProgress=Date.now();waitingSince=0;liveRecoveryAttempts=0}bufferStatus()});
  const wait=()=>{
    if(!current()||liveUserPaused||video.ended)return;
    if(!waitingSince){waitingSince=Date.now();if(started)stallCount++}
    liveStatus(started?'Buffering…':'Starting playback…','loading');bufferStatus();
    const hh=hlsRef?.();
    // Fast initial tune; if a connection repeatedly stalls, keep a larger
    // bounded live window. No pre-tuning other channels or caching media to disk.
    if(stallCount>=2&&hh){hh.config.maxBufferLength=24;hh.config.maxMaxBufferLength=36;hh.config.liveSyncDurationCount=3;hh.config.liveMaxLatencyDurationCount=7;hh.config.maxLiveSyncPlaybackRate=1.1}
  };
  video.addEventListener('waiting',wait);video.addEventListener('stalled',wait);video.addEventListener('progress',bufferStatus);
  video.addEventListener('error',()=>recover('media'));
  liveRecoveryTimer=setInterval(()=>{
    if(!current()||liveUserPaused||video.ended||document.hidden)return;
    bufferStatus();
    if((waitingSince&&Date.now()-waitingSince>4500||started&&Date.now()-lastProgress>6500)&&liveBufferAhead(video)<2.5&&video.readyState<3){
      if(liveRecoveryAttempts>=LIVE_MAX_RECOVERY_ATTEMPTS){liveStatus('Stream unavailable — choose another channel or stop and retry','error');return}
      recover('watchdog')
    }
  },1500);
}

async function playLive(channelKey,name,forceTranscode=false){
  // Tear down the previous player/session first. destroyPlayer() advances the
  // generation to invalidate older async starts; capture our generation only
  // after that teardown so this start is not invalidated by itself.
  stopLiveReliability();
  if(!forceTranscode)liveFallbackTried=false;
  destroyPlayer();
  const generation=++livePlaybackGeneration;
  const wrap=$('#playerWrap')||$('#mediaPlayer');
  if(!wrap)return;
  const selected=channelByKey(channelKey)||{key:channelKey,name};liveCurrentChannel=selected;rememberLiveChannel(selected);
  wrap.innerHTML=`<div class="playerCard livePlayer premiumLivePlayer"><video id=video controls autoplay playsinline></video>${liveOverlay(selected)}
    <div class="liveControls premiumLiveControls"><button id="liveStop" class="btn playbackStopButton" type="button" aria-label="Stop playback" title="Stop playback">■ Stop</button><button class=btn onclick="stepLiveChannel(-1)">← Previous</button><button class=btn onclick="stepLiveChannel(1)">Next →</button><button id=liveChannelPickerButton class=btn type=button aria-haspopup=dialog aria-expanded=false onclick=openLiveChannelPicker()>Channels</button><button class="btn recordBtn" onclick='recordLiveNow(${JSON.stringify(channelKey)},${JSON.stringify(name)})'>● Record</button><button class=btn onclick="togglePlayerFit()">▣ Fit</button><button class=btn onclick="toggleLiveFullscreen()">⛶ Fullscreen</button></div>
    <div class=liveStatusRow><div id=livePlaybackStatus class=livePlaybackStatus role=status>Connecting to channel…</div><small id=liveBufferStatus class=muted></small><div class=nowPlaying>${esc(name)}</div></div></div>`;
  const video=wrap.querySelector('#video');
  wrap.querySelector('#liveStop').onclick=stopCurrentPlayback;
  installStopMediaSession();
  if(!document.fullscreenElement)wrap.scrollIntoView({behavior:'smooth',block:'start'});
  try{
    const info=await api('/api/live/start/'+encodeURIComponent(currentProvider)+'/'+encodeURIComponent(channelKey)+(forceTranscode?'?transcode=true':''),{method:'POST'});
    if(generation!==livePlaybackGeneration){releasePlaybackSession(info.sessionId);return}
    activeLiveSession=info.sessionId;

    let state=null;
    const deadline=Date.now()+22000;
    while(Date.now()<deadline&&generation===livePlaybackGeneration){
      state=await api(vodStatusUrl(info.statusUrl||('/api/live/status/'+encodeURIComponent(info.sessionId)),LIVE_STARTUP_SEGMENTS));
      if(generation!==livePlaybackGeneration)return;
      if(state.status==='ready')break;
      if(state.status==='failed')throw new Error(state.error||'FFmpeg could not prepare this channel.');
      liveStatus('Preparing browser stream…','loading');
      await new Promise(r=>setTimeout(r,500));
    }
    if(generation!==livePlaybackGeneration)return;
    if(!state||state.status!=='ready')throw new Error('Live TV startup timed out.');
    if(!isCurrentPlaybackVideo(video))return;
    const playbackUrl=state.playbackUrl||info.playbackUrl;
    if(window.Hls&&Hls.isSupported()){
      hls=new Hls({enableWorker:true,lowLatencyMode:true,liveSyncDurationCount:1,liveMaxLatencyDurationCount:3,maxLiveSyncPlaybackRate:1.25,backBufferLength:15,maxBufferLength:8,maxMaxBufferLength:16,startFragPrefetch:true});
      hls.loadSource(playbackUrl);hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED,()=>{if(isCurrentPlaybackVideo(video)&&!liveUserPaused)video.play().catch(()=>{})});
      installLiveReliability(video,()=>hls,()=>playLive(channelKey,name,forceTranscode));
      hls.on(Hls.Events.ERROR,async(_,d)=>{
        if(d.fatal&&isCurrentPlaybackVideo(video)){
          console.warn('HLS fatal',d);
          if(!forceTranscode&&!liveFallbackTried){
            liveFallbackTried=true;
            const np=wrap.querySelector('.nowPlaying');if(np)np.textContent=name+' · Retrying with compatibility transcoding…';
            await playLive(channelKey,name,true);
            return;
          }
          liveStatus('Playback error — stop and retry or choose another channel','error');
          const np=wrap.querySelector('.nowPlaying');
          if(np)np.textContent=name+' · Playback error: '+(d.details||d.type||'HLS error');
        }
      });
    }else if(video.canPlayType('application/vnd.apple.mpegurl')){
      video.src=playbackUrl;installLiveReliability(video,()=>null,()=>playLive(channelKey,name,forceTranscode));await video.play().catch(()=>{});
    }else throw new Error('This browser does not support HLS playback.');
    if(generation===livePlaybackGeneration&&video.paused)liveStatus('Starting playback…','loading');
  }catch(e){
    if(generation!==livePlaybackGeneration)return;
    liveStatus(friendlyError(e),'error');const np=wrap.querySelector('.nowPlaying');if(np)np.textContent=name;
  }
}

function friendlyError(e){
  const raw=(e&&e.message)||String(e||'Unknown error');
  if(raw.includes('504 Gateway Time-out'))return 'Server timeout while contacting IPTV provider.';
  try{
    const j=JSON.parse(raw);
    return j.detail||j.title||raw;
  }catch(_){return raw.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();}
}

let activeMediaSession=null;
let mediaFallbackTried=false;
let pendingResumeSeconds=0;
let nextUnifiedEpisode=null;
let unifiedEpisodeContext=[];
let nextIptvEpisode=null;
let iptvEpisodeContext=[];

function mediaPosterMarkup(poster,alt=''){
  if(poster){
    return `<div class=historyPoster><img loading=lazy decoding=async src="${escAttr(poster)}" alt="${escAttr(alt)}" onerror="this.closest('.historyPoster').classList.add('posterFailed');this.remove()"><span class=historyPosterFallback>▶</span></div>`;
  }
  return `<div class="historyPoster posterFailed"><span class=historyPosterFallback>▶</span></div>`;
}

function normalizeHistoryTitle(value){
  return String(value||'').toLowerCase().replace(/\s+/g,' ').trim();
}

function posterMatchTitle(value){
  return normalizeHistoryTitle(value)
    .replace(/^sc\s*[-–—:]\s*/i,'')
    .replace(/^episode\s*[-–—:]\s*/i,'')
    .replace(/\s*\((?:19|20)\d{2}[^)]*\).*$/,'')
    .replace(/\s+s\d{1,2}\s*e\d{1,3}.*$/i,'')
    .replace(/\s*[-–—:]\s*(?:s\d{1,2}\s*)?e\d{1,3}.*$/i,'')
    .replace(/\s+/g,' ')
    .trim();
}

function bestPosterMatch(title,rows){
  const q=posterMatchTitle(title);
  if(!q)return null;
  let best=null,bestScore=0;
  for(const x of rows||[]){
    if(!x?.poster)continue;
    const n=posterMatchTitle(x.name||x.title);
    if(!n)continue;
    let score=0;
    if(n===q)score=100;
    else if(q.startsWith(n)||n.startsWith(q))score=85-Math.min(20,Math.abs(q.length-n.length));
    else if(q.includes(n)||n.includes(q))score=70-Math.min(20,Math.abs(q.length-n.length));
    if(score>bestScore){bestScore=score;best=x}
  }
  return bestScore>=50?best:null;
}

function findLegacyPoster(item,history,unifiedMovies,unifiedSeries){
  if(item?.poster)return item.poster;
  const title=item?.title||item?.name||'';
  const exact=normalizeHistoryTitle(title);
  if(!exact)return '';
  const h=(history||[]).find(x=>normalizeHistoryTitle(x.name)===exact&&x.poster);
  if(h?.poster)return h.poster;
  const u=bestPosterMatch(title,[...(unifiedMovies||[]),...(unifiedSeries||[])]);
  return u?.poster||'';
}

async function repairMissingHomePosters(continueItems,history){
  const missingContinue=(continueItems||[]).filter(x=>!x.poster);
  const missingHistory=(history||[]).filter(x=>!x.poster);
  if(!missingContinue.length&&!missingHistory.length)return {continueItems,history};

  const providerIds=new Set();
  const addProviderFromId=id=>{
    const s=String(id||'');
    if(s.startsWith('iptv-movie:')||s.startsWith('iptv-episode:')){
      const parts=s.split(':');
      if(parts.length>=3&&parts[1])providerIds.add(parts[1]);
    }
  };
  missingContinue.forEach(x=>addProviderFromId(x.id));
  missingHistory.forEach(x=>{if(x.providerId)providerIds.add(x.providerId)});

  // Legacy rows can predate provider-aware history. In that case use the current provider.
  if(!providerIds.size&&currentProvider)providerIds.add(currentProvider);

  const catalogByProvider=new Map();
  await Promise.all([...providerIds].map(async providerId=>{
    const bucket={movies:[],series:[]};
    try{bucket.movies=await api(`/api/vod/${encodeURIComponent(providerId)}/items?categoryId=`,{timeoutMs:125000})}catch{}
    try{bucket.series=await api(`/api/series/${encodeURIComponent(providerId)}/items?categoryId=`,{timeoutMs:65000})}catch{}
    catalogByProvider.set(providerId,bucket);
  }));

  let historyChanged=false;
  const repairedHistory=(history||[]).map(x=>{
    if(x.poster)return x;
    const providerId=x.providerId||currentProvider;
    const bucket=catalogByProvider.get(providerId)||{movies:[],series:[]};
    const candidates=x.type==='movie'?bucket.movies:bucket.series;
    const title=x.seriesName||x.name;
    const match=bestPosterMatch(title,candidates);
    if(!match?.poster)return x;
    historyChanged=true;
    return {...x,poster:match.poster};
  });
  if(historyChanged)saveMediaHistory(repairedHistory);

  const repairedContinue=(continueItems||[]).map(x=>{
    if(x.poster)return x;
    const title=x.title||'';
    const hist=repairedHistory.find(h=>h.poster&&(
      normalizeHistoryTitle(h.name)===normalizeHistoryTitle(title) ||
      posterMatchTitle(h.seriesName||h.name)===posterMatchTitle(title)
    ));
    if(hist?.poster)return {...x,poster:hist.poster};

    const id=String(x.id||'');
    let providerId=currentProvider,type='series';
    if(id.startsWith('iptv-movie:')){const p=id.split(':');providerId=p[1]||providerId;type='movie'}
    else if(id.startsWith('iptv-episode:')){const p=id.split(':');providerId=p[1]||providerId;type='series'}
    const bucket=catalogByProvider.get(providerId)||{movies:[],series:[]};
    const match=bestPosterMatch(title,type==='movie'?bucket.movies:bucket.series);
    return match?.poster?{...x,poster:match.poster}:x;
  });

  // Persist recovered artwork without touching watch position or Updated timestamp.
  await Promise.all(repairedContinue.map(async x=>{
    const before=(continueItems||[]).find(y=>String(y.id)===String(x.id));
    if(!before?.poster&&x.poster){
      try{
        await api('/api/continue/'+encodeURIComponent(x.id)+'/poster',{
          method:'PUT',
          headers:{'content-type':'application/json'},
          body:JSON.stringify({poster:x.poster})
        });
      }catch{}
    }
  }));

  return {continueItems:repairedContinue,history:repairedHistory};
}

function continueProgress(item){
  const pos=Math.max(0,Number(item?.positionSeconds)||0);
  const dur=Math.max(0,Number(item?.durationSeconds)||0);
  return dur>0?Math.max(0,Math.min(100,pos/dur*100)):0;
}

function formatMediaTime(seconds){
  const s=Math.max(0,Math.floor(Number(seconds)||0));
  const h=Math.floor(s/3600),m=Math.floor((s%3600)/60),sec=s%60;
  if(h>0)return `${h}:${String(m).padStart(2,'0')}:${String(sec).padStart(2,'0')}`;
  return `${m}:${String(sec).padStart(2,'0')}`;
}

function installMediaDurationDisplay(video,totalSeconds){
  const totalEl=$('#mediaTotalTime'),currentEl=$('#mediaCurrentTime');
  let total=Number(totalSeconds)||0;

  const refresh=()=>{
    const absoluteTime=safeMediaPosition(video);
    if(currentEl)currentEl.textContent=formatMediaTime(absoluteTime);
    // Prefer ffprobe duration. Fall back to browser duration when it becomes finite.
    if(!(total>0) && Number.isFinite(video.duration) && video.duration>0) total=video.duration;
    if(totalEl) totalEl.textContent=total>0?formatMediaTime(total):'--:--';
    const seek=$('#mediaSeekBar');
    if(seek&&total>0){seek.max=String(Math.floor(total));if(document.activeElement!==seek)seek.value=String(Math.min(Math.floor(absoluteTime),Math.floor(total)));}
  };

  video.addEventListener('timeupdate',refresh);
  video.addEventListener('loadedmetadata',refresh);
  video.addEventListener('durationchange',refresh);
  refresh();
}

let playbackReturnFocus=null;
function ensureMediaPlayerHost(){
  // v41.0.8: media playback is a first-class main surface, not another item in
  // whatever Home/collection grid happened to launch it.  Older builds reused
  // #playerWrap/#mediaPlayer inside those layouts, which allowed parent grid
  // columns to push VOD to the far right of the viewport.
  let wrap=$('#mediaPlayer');
  if(!wrap){
    wrap=document.createElement('div');
    wrap.id='mediaPlayer';
  }
  if(!wrap.contains(document.activeElement)&&document.activeElement!==document.body)playbackReturnFocus=document.activeElement;
  wrap.classList.add('dynamicMediaPlayer','mediaPlaybackSurface');
  const main=document.querySelector('#app > main')||document.querySelector('main');
  if(main && wrap.parentElement!==main) main.insertBefore(wrap,content);
  document.documentElement.classList.add('mediaPlaybackActive');
  return wrap;
}

// v40.2.1 — Playback Resilience & Resume Fix
const PLAYBACK_RESILIENCE_VERSION='40.7.0';
const STREAMING_ENGINE_VERSION='40.7.0';
const VOD_SEEK_ENGINE_VERSION='40.8.0';
const UNIFIED_VIDEO_PLAYER_VERSION='40.7.0';
const CONTINUOUS_VOD_ENGINE_VERSION='40.8.0';
const SMART_VOD_BUFFER_VERSION='40.9.0';
// v41.0.13 — VOD Streaming Pipeline Fix. Start with a real cushion; the HLS manifest is
// served no-cache by the backend so hls.js always sees newly produced segments.
const VOD_STREAMING_PIPELINE_VERSION='41.0.13';
const PLAYBACK_CORE_VERSION='41.1.1';
const PLAYBACK_STARTUP_FIX_VERSION='41.1.1';
const INSTANT_VOD_SEEK_VERSION='41.1.2';
const NATIVE_SMART_SEEK_VERSION='41.2.0';
const SUBTITLE_SELECTION_VERSION='41.3.0';
const SUBTITLE_SYNC_PRESENTATION_VERSION='41.2.7';
const AUDIO_TRACK_SELECTION_VERSION='41.2.5';
const LIVE_STARTUP_SEGMENTS=1;
const VOD_STARTUP_SEGMENTS=2;
const VOD_BUFFER_FLOOR_SECONDS=15;
const VOD_BUFFER_TARGET_SECONDS=60;
const VOD_SEEK_SEGMENTS=1;

// v40.9.0 — Adaptive Buffer Engine
const ADAPTIVE_BUFFER_VERSION='40.9.0';
const PLAYER_EXPERIENCE_VERSION='40.10.0';
// v40.11.0 — Movies & Series UX
const MOVIES_SERIES_UX_VERSION='40.11.0';
const NEXT_EPISODE_COUNTDOWN_SECONDS=10;
const ADAPTIVE_BUFFER_MIN_SECONDS=30;
const ADAPTIVE_BUFFER_DEFAULT_SECONDS=60;
const ADAPTIVE_BUFFER_MAX_SECONDS=180;
const adaptiveBufferSessions=new WeakMap();
window.myOnlineTvAdaptiveBufferDiagnostics=()=>{
  const video=$('#video'),a=video&&adaptiveBufferSessions.get(video);
  return a?a.snapshot():{version:ADAPTIVE_BUFFER_VERSION,state:'inactive'};
};
function installAdaptiveVodBuffer(video,hls){
  if(!video||!hls)return null;
  const existing=adaptiveBufferSessions.get(video);if(existing)return existing;
  const limit=document.documentElement.classList.contains('isTV')||document.body.dataset.clientMode==='mobile'?120:ADAPTIVE_BUFFER_MAX_SECONDS;
  const d={targetSeconds:ADAPTIVE_BUFFER_DEFAULT_SECONDS,maxSeconds:120,throughputMbps:0,segmentMbps:0,samples:0,stalls:0,lastReason:'startup',lastChangedAt:Date.now()};
  let started=false,waiting=false,disposed=false,healthySince=0;
  const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
  const apply=(target,reason)=>{
    const bounded=Math.round(clamp(target,ADAPTIVE_BUFFER_MIN_SECONDS,limit-30)),max=Math.min(limit,Math.max(120,bounded+60));
    if(bounded===d.targetSeconds&&max===d.maxSeconds)return;
    d.targetSeconds=bounded;d.maxSeconds=max;d.lastReason=reason;d.lastChangedAt=Date.now();
    hls.config.maxBufferLength=bounded;hls.config.maxMaxBufferLength=max;
  };
  const adapt=(reason='sample')=>{
    if(disposed||!started||!isCurrentPlaybackVideo(video)||video.seeking||video.dataset.userPaused==='1')return;
    const ahead=bufferedAheadSeconds(video),headroom=d.segmentMbps>0?d.throughputMbps/d.segmentMbps:0;
    if(d.stalls>=2&&ahead<15){apply(120,'confirmed-stalls');return}
    if(d.samples>=3&&headroom>0&&headroom<2.5&&ahead<15){apply(90,'limited-headroom');return}
    if(Date.now()-healthySince>45000&&healthySince&&ahead>=30&&d.stalls===0)apply(60,'stable');
  };
  const onFragment=(_,data)=>{
    try{
      const st=data?.stats||{},bytes=Number(st.loaded||st.total)||0;
      const start=Number(st.loading?.start||st.trequest||0),end=Number(st.loading?.end||st.tload||0),ms=end-start;
      if(bytes>0&&ms>0){const mbps=(bytes*8/ms)/1000;d.throughputMbps=d.samples?d.throughputMbps*.75+mbps*.25:mbps;d.samples++;}
      const duration=Number(data?.frag?.duration)||0;if(bytes>0&&duration>0)d.segmentMbps=(bytes*8/duration)/1000000;
      adapt('segment-sample');
    }catch{}
  };
  const onPlaying=()=>{started=true;waiting=false;if(!healthySince)healthySince=Date.now()};
  const onStall=()=>{if(!started||waiting||disposed||video.seeking||video.dataset.userPaused==='1')return;waiting=true;healthySince=0;d.stalls=Math.min(10,d.stalls+1);adapt('stall')};
  const onSeek=()=>{waiting=false;healthySince=0;d.stalls=0};
  hls.on(Hls.Events.FRAG_LOADED,onFragment);
  video.addEventListener('playing',onPlaying);video.addEventListener('waiting',onStall);video.addEventListener('stalled',onStall);video.addEventListener('seeking',onSeek);
  const timer=setInterval(()=>{
    if(!isCurrentPlaybackVideo(video)){dispose();return}
    if(started&&!waiting&&bufferedAheadSeconds(video)>20&&healthySince&&Date.now()-healthySince>15000&&d.stalls>0)d.stalls--;
    adapt('health-check');
  },5000);
  const dispose=()=>{if(disposed)return;disposed=true;clearInterval(timer);video.removeEventListener('playing',onPlaying);video.removeEventListener('waiting',onStall);video.removeEventListener('stalled',onStall);video.removeEventListener('seeking',onSeek);try{hls.off?.(Hls.Events.FRAG_LOADED,onFragment)}catch{}adaptiveBufferSessions.delete(video)};
  const snapshot=()=>({version:ADAPTIVE_BUFFER_VERSION,targetSeconds:d.targetSeconds,maxSeconds:d.maxSeconds,bufferedAheadSeconds:Number(bufferedAheadSeconds(video).toFixed(2)),throughputMbps:Number(d.throughputMbps.toFixed(2)),segmentMbps:Number(d.segmentMbps.toFixed(2)),samples:d.samples,stalls:d.stalls,lastReason:d.lastReason,lastChangedAt:d.lastChangedAt});
  const api={snapshot,adapt,dispose};adaptiveBufferSessions.set(video,api);return api;
}

// v40.8.0 — Instant Seek
const INSTANT_SEEK_VERSION='41.0.10';
const SEEK_DEBOUNCE_MS=80;
const SEEK_READY_TIMEOUT_MS=7000;
let vodSeekGeneration=0;

// v40.7.0 — Playback Reliability
const PLAYBACK_RELIABILITY_VERSION='41.0.11';
const PLAYBACK_STABILIZATION_VERSION='41.0.11';
const VOD_RECOVERY_BUFFER_SECONDS=3;
const VOD_STALL_CONFIRM_MS=1800;
const VOD_RECOVERY_COOLDOWN_MS=2500;
const PLAYBACK_STATES=Object.freeze({IDLE:'Idle',PREPARING:'Preparing',BUFFERING:'Buffering',PLAYING:'Playing',SEEKING:'Seeking',RECOVERING:'Recovering',PAUSED:'Paused',ENDED:'Ended',ERROR:'Error'});
const playbackReliabilitySessions=new WeakMap();
window.myOnlineTvPlaybackDiagnostics=()=>{
  const video=$('#video'),r=video&&playbackReliabilitySessions.get(video);
  return r?r.snapshot():{state:PLAYBACK_STATES.IDLE};
};
function installPlaybackReliability(video,getHls,savePosition){
  if(!video)return null;
  const existing=playbackReliabilitySessions.get(video);if(existing)return existing;
  const d={state:PLAYBACK_STATES.PREPARING,stalls:0,recoveries:0,bufferUnderruns:0,seeks:0,startedAt:Date.now(),firstFrameAt:0,lastProgressAt:Date.now(),lastPosition:0,lastRecoveryReason:'',lastError:'',watchdogTicks:0};
  let recoveryBusy=false,disposed=false;
  const setState=(state,reason='')=>{d.state=state;if(reason&&state===PLAYBACK_STATES.RECOVERING)d.lastRecoveryReason=reason;video.dataset.playbackState=state};
  const snapshot=()=>({version:PLAYBACK_RELIABILITY_VERSION,state:d.state,positionSeconds:Number(safeMediaPosition(video).toFixed(2)),bufferedAheadSeconds:Number(bufferedAheadSeconds(video).toFixed(2)),stalls:d.stalls,recoveries:d.recoveries,bufferUnderruns:d.bufferUnderruns,seeks:d.seeks,timeToFirstFrameMs:d.firstFrameAt?d.firstFrameAt-d.startedAt:null,lastProgressAgeMs:Date.now()-d.lastProgressAt,lastRecoveryReason:d.lastRecoveryReason,lastError:d.lastError,userPaused:video.dataset.userPaused==='1'});
  const recover=async(reason)=>{
    if(disposed||recoveryBusy||video.ended||video.dataset.userPaused==='1')return;
    recoveryBusy=true;d.recoveries++;d.lastRecoveryReason=reason;setState(PLAYBACK_STATES.RECOVERING,reason);savePosition?.(true);
    const status=$('#mediaPlaybackStatus');if(status)status.textContent='Recovering playback…';
    try{
      const h=getHls?.();
      if(h){try{h.startLoad(-1)}catch{};if(video.readyState<2){try{h.recoverMediaError()}catch{}}}
      await video.play().catch(()=>{});
    }finally{recoveryBusy=false}
  };
  const onProgress=()=>{const pos=safeMediaPosition(video);if(pos>d.lastPosition+.15){d.lastPosition=pos;d.lastProgressAt=Date.now()}if(!d.firstFrameAt&&pos>.05)d.firstFrameAt=Date.now()};
  video.addEventListener('loadstart',()=>setState(PLAYBACK_STATES.PREPARING));
  video.addEventListener('playing',()=>{onProgress();setState(PLAYBACK_STATES.PLAYING)});
  video.addEventListener('timeupdate',onProgress);
  video.addEventListener('waiting',()=>{if(video.dataset.userPaused!=='1'){d.stalls++;if(bufferedAheadSeconds(video)<1)d.bufferUnderruns++;setState(PLAYBACK_STATES.BUFFERING)}});
  video.addEventListener('stalled',()=>{if(video.dataset.userPaused!=='1'){d.stalls++;setState(PLAYBACK_STATES.BUFFERING)}});
  video.addEventListener('seeking',()=>{d.seeks++;setState(PLAYBACK_STATES.SEEKING)});
  video.addEventListener('seeked',()=>{d.lastProgressAt=Date.now();if(video.dataset.userPaused!=='1')setState(PLAYBACK_STATES.BUFFERING)});
  video.addEventListener('pause',()=>{if(video.dataset.userPaused==='1')setState(PLAYBACK_STATES.PAUSED)});
  video.addEventListener('ended',()=>setState(PLAYBACK_STATES.ENDED));
  video.addEventListener('error',()=>{d.lastError=video.error?.message||('MediaError '+(video.error?.code||''));setState(PLAYBACK_STATES.ERROR)});
  const watchdog=setInterval(()=>{
    if(disposed||!video.isConnected){clearInterval(watchdog);disposed=true;return}
    d.watchdogTicks++;onProgress();
    if(video.ended||video.dataset.userPaused==='1'||video.seeking)return;
    const noProgress=Date.now()-d.lastProgressAt;
    if(!video.paused&&noProgress>7000){recover('progress-watchdog').catch(()=>{})}
    else if(video.paused&&d.state!==PLAYBACK_STATES.PAUSED&&video.readyState>=2){recover('unexpected-pause').catch(()=>{})}
  },1000);
  const api={snapshot,recover,setState,dispose:()=>{disposed=true;clearInterval(watchdog)}};
  playbackReliabilitySessions.set(video,api);return api;
}
function vodStatusUrl(url,minSegments){
  const sep=String(url).includes('?')?'&':'?';
  return String(url)+sep+'minSegments='+encodeURIComponent(String(minSegments));
}
function bufferedAheadSeconds(video){
  try{const t=Number(video.currentTime)||0,b=video.buffered;for(let i=0;i<b.length;i++)if(t>=b.start(i)-.1&&t<=b.end(i)+.1)return Math.max(0,b.end(i)-t)}catch{}return 0;
}
function safeMediaPosition(video){
  const n=Number(video?.currentTime);const offset=Number(video?.dataset?.timelineOffset)||0;return Number.isFinite(n)&&n>=0?n+offset:offset;
}
function applyPendingResume(video,seconds){
  const target=Math.max(0,Number(seconds)||0);if(target<=2)return;
  let applied=false;
  const seek=()=>{
    if(applied||video.readyState<1)return;
    try{
      const duration=Number.isFinite(video.duration)&&video.duration>0?video.duration:0;
      video.currentTime=duration?Math.min(target,Math.max(0,duration-2)):target;
      applied=true;
    }catch{}
  };
  video.addEventListener('loadedmetadata',seek,{once:true});
  video.addEventListener('durationchange',seek,{once:true});
  if(video.readyState>=1)seek();
}
function installResilientContinueTracking(video,{mediaId,name,url='',poster='',durationSeconds=0}){
  if(!mediaId)return ()=>{};
  video.dataset.continueId=String(mediaId);
  let lastSavedSecond=-1,lastSaveAt=0;
  const save=(force=false)=>{
    if(video.dataset.playbackStopped==='1'||video.dataset.continueRemoved==='true')return;
    const sec=Math.floor(safeMediaPosition(video));
    const dur=Number(durationSeconds)>0?Number(durationSeconds):(Number.isFinite(video.duration)?video.duration:0);
    if(sec<3)return;
    if(dur>0&&sec/dur>=.95){
      video.dataset.continueRemoved='true';
      api('/api/continue/'+encodeURIComponent(String(mediaId)),{method:'DELETE'}).catch(()=>{});return;
    }
    const now=Date.now();
    if(!force&&(sec===lastSavedSecond||now-lastSaveAt<5000))return;
    lastSavedSecond=sec;lastSaveAt=now;
    jpost('/api/continue',{id:String(mediaId),title:name,url,positionSeconds:sec,updated:new Date().toISOString(),poster:poster||'',durationSeconds:dur>0?dur:null}).catch(()=>{});
  };
  video._myOnlineTvSavePosition=save;
  video.addEventListener('timeupdate',()=>save(false));
  for(const event of ['pause','waiting','stalled','seeking','seeked','error'])video.addEventListener(event,()=>save(true));
  video.addEventListener('ended',()=>{if(video.dataset.playbackStopped==='1')return;video.dataset.continueRemoved='true';api('/api/continue/'+encodeURIComponent(String(mediaId)),{method:'DELETE'}).catch(()=>{})});
  const pageSave=()=>save(true);
  window.addEventListener('pagehide',pageSave,{once:true});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)save(true)});
  return save;
}
function installVodBufferMonitor(video){
  if(!video||video.dataset.bufferMonitorInstalled)return;video.dataset.bufferMonitorInstalled='1';
  const seek=$('#mediaSeekBar'),status=$('#mediaPlaybackStatus');
  const update=()=>{
    const duration=Number(video.dataset.mediaDuration)||Number(video.duration)||0;
    let end=0;try{const b=video.buffered;if(b.length)end=b.end(b.length-1)+(Number(video.dataset.timelineOffset)||0)}catch{}
    if(seek&&duration>0){seek.style.setProperty('--buffered-percent',Math.max(0,Math.min(100,end/duration*100)).toFixed(2)+'%')}
    const ahead=bufferedAheadSeconds(video);
    // v41.0.4: buffer monitoring is telemetry only. A healthy, advancing stream can
    // legitimately have less than the target buffered while HLS is filling it. Do not
    // overwrite the playback state on every timeupdate; waiting/stalled/recovery events
    // own the user-visible buffering state.
    video.dataset.bufferAheadSeconds=String(Math.max(0,ahead).toFixed(2));
  };
  for(const e of ['progress','timeupdate','loadedmetadata','durationchange'])video.addEventListener(e,update);
  update();
}
function installVodRecovery(video,getHls,savePosition){
  if(!video||video.dataset.vodRecoveryInstalled)return;
  video.dataset.vodRecoveryInstalled='1';
  let stallTimer=null,recoveryStage=0,lastRecoveryAt=0,lastObservedPosition=safeMediaPosition(video);
  const status=text=>{if(!isCurrentPlaybackVideo(video))return;const el=$('#mediaPlaybackStatus');if(el&&!el.classList.contains('error'))el.textContent=text};
  const clearTimer=()=>{if(stallTimer){clearTimeout(stallTimer);stallTimer=null}};
  const healthy=()=>bufferedAheadSeconds(video)>=VOD_RECOVERY_BUFFER_SECONDS;
  const resumeWhenReady=async()=>{
    if(!isCurrentPlaybackVideo(video)||video.ended||video.dataset.userPaused==='1')return false;
    if(!healthy())return false;
    await video.play().catch(()=>{});
    return !video.paused;
  };
  const recovered=()=>{clearTimer();recoveryStage=0;lastObservedPosition=safeMediaPosition(video);status('Playing')};
  const arm=(allowPaused=false)=>{
    if(video.ended||video.dataset.userPaused==='1'||stallTimer)return;
    if(video.paused&&!allowPaused)return;
    savePosition?.(true);status('Buffering…');
    stallTimer=setTimeout(async()=>{
      stallTimer=null;
      if(video.ended||video.dataset.userPaused==='1')return;
      const pos=safeMediaPosition(video);
      if(pos>lastObservedPosition+.25){lastObservedPosition=pos;recoveryStage=0;status('Playing');return}
      if(await resumeWhenReady()){recovered();return}
      if(!isCurrentPlaybackVideo(video))return;
      const instance=getHls?.();
      const now=Date.now();
      if(now-lastRecoveryAt<VOD_RECOVERY_COOLDOWN_MS){arm(true);return}
      lastRecoveryAt=now;recoveryStage=Math.min(3,recoveryStage+1);
      try{
        if(instance&&recoveryStage===1){status('Buffering · replenishing…');instance.startLoad(-1)}
        else if(instance&&recoveryStage===2){status('Buffering · reconnecting…');instance.stopLoad();instance.startLoad(-1)}
        else if(instance){status('Buffering · recovering media…');instance.recoverMediaError();instance.startLoad(-1)}
        if(await resumeWhenReady()){recovered();return}
      }catch{}
      arm(true);
    },VOD_STALL_CONFIRM_MS);
  };
  video.addEventListener('waiting',()=>arm(true));
  video.addEventListener('stalled',()=>arm(true));
  video.addEventListener('playing',recovered);
  video.addEventListener('progress',async()=>{if(stallTimer&&await resumeWhenReady())recovered()});
  video.addEventListener('canplay',async()=>{if(video.dataset.userPaused!=='1'&&await resumeWhenReady())recovered()});
  // Browser pauses caused by an underrun are recoverable. Intentional player pauses set userPaused=1.
  video.addEventListener('pause',()=>{
    if(video.dataset.userPaused!=='1'&&!video.ended){status('Buffering…');getHls?.()?.startLoad(-1);arm(true)}
  });
  video.addEventListener('play',()=>{if(video.dataset.userPaused!=='1')video.dataset.userPaused='0'});
}

function unifiedPlayerMarkup(name,withStatus=true){
  return `<div class="playerCard mediaPlayerCard unifiedVideoPlayer" tabindex="0">
    <div class="mediaPlayerStage">
      <div id="mediaResumeChoice" class="mediaResumeChoice" hidden></div>
      <video id="video" class="mediaPlayerVideo" autoplay playsinline></video>
      <div class="mediaPlayerGradient" aria-hidden="true"></div>
      <div id="mediaSubtitleOverlay" class="mediaSubtitleOverlay" aria-live="off" hidden></div>
      <button class="mediaCenterPlay" id="mediaCenterPlay" type="button" aria-label="Play or pause">▶</button>
      <div class="mediaPlayerChrome">
        <div class="mediaSeekRow"><input id="mediaSeekBar" class="mediaSeekBar" type="range" min="0" max="100" value="0" step="1" aria-label="Seek"></div>
        <div class="mediaControlRow">
          <button id="mediaPlayPause" class="mediaControlButton" type="button" aria-label="Play or pause">▶</button>
          <button id="mediaStop" class="mediaControlButton playbackStopButton" type="button" aria-label="Stop playback" title="Stop playback">■</button>
          <button id="mediaBack10" class="mediaControlButton mediaSkipButton" type="button" aria-label="Back 10 seconds">↶<small>10</small></button>
          <button id="mediaForward10" class="mediaControlButton mediaSkipButton" type="button" aria-label="Forward 10 seconds">↷<small>10</small></button>
          <span class="mediaTimeReadout"><span id="mediaCurrentTime">00:00</span><span class="mediaTimeSeparator"> / </span><span id="mediaTotalTime">--:--</span></span>
          <div class="mediaControlSpacer"></div>
          <span class="mediaNowPlaying">${esc(name)}</span>
          <button id="mediaMute" class="mediaControlButton" type="button" aria-label="Mute or unmute">🔊</button>
          <input id="mediaVolume" class="mediaVolume" type="range" min="0" max="1" step="0.05" value="1" aria-label="Volume">
          <select id="mediaAudioTracks" class="mediaPlaybackRate mediaAudioTrackSelect" aria-label="Audio language" hidden></select>
          <select id="mediaSubtitles" class="mediaPlaybackRate mediaSubtitleSelect" aria-label="Subtitles" hidden><option value="off">CC Off</option></select><select id="mediaSubtitleDelay" class="mediaPlaybackRate mediaSubtitleDelay" aria-label="Subtitle sync" hidden><option value="-10">CC -10.0s</option><option value="-5">CC -5.0s</option><option value="-2">CC -2.0s</option><option value="-1">CC -1.0s</option><option value="-0.5">CC -0.5s</option><option value="0" selected>CC Sync 0.0s</option><option value="0.5">CC +0.5s</option><option value="1">CC +1.0s</option><option value="2">CC +2.0s</option><option value="5">CC +5.0s</option><option value="10">CC +10.0s</option></select>
          <select id="mediaPlaybackRate" class="mediaPlaybackRate" aria-label="Playback speed"><option value="0.75">0.75×</option><option value="1" selected>1×</option><option value="1.25">1.25×</option><option value="1.5">1.5×</option><option value="2">2×</option></select>
          <button id="mediaFullscreen" class="mediaControlButton" type="button" aria-label="Fullscreen">⛶</button>
        </div>
        ${withStatus?'<div id="mediaPlaybackStatus" class="livePlaybackStatus mediaOverlayStatus">Preparing video…</div>':''}
      </div>
    </div>
  </div>`;
}

function installUnifiedPlayerChrome(video){
  const card=video?.closest('.unifiedVideoPlayer');
  if(!video||!card||card.dataset.chromeInstalled==='1')return;
  card.dataset.chromeInstalled='1';
  const stage=card.querySelector('.mediaPlayerStage');
  const play=card.querySelector('#mediaPlayPause');
  const stop=card.querySelector('#mediaStop');
  stop?.addEventListener('click',e=>{e.stopPropagation();stopCurrentPlayback()});
  installStopMediaSession();
  const center=card.querySelector('#mediaCenterPlay');
  const fullscreen=card.querySelector('#mediaFullscreen');
  const back10=card.querySelector('#mediaBack10'),forward10=card.querySelector('#mediaForward10');
  const mute=card.querySelector('#mediaMute'),volume=card.querySelector('#mediaVolume'),rate=card.querySelector('#mediaPlaybackRate');
  let hideTimer=null;
  const sync=()=>{const icon=video.paused?'▶':'❚❚',label=video.paused?'Play':'Pause';for(const button of [play,center])if(button){button.textContent=icon;button.setAttribute('aria-label',label)}card.classList.toggle('isPaused',video.paused)};
  const hide=()=>{
    if(!isCurrentPlaybackVideo(video)||video.paused||card.querySelector('.mediaPlayerChrome')?.contains(document.activeElement)||document.activeElement===center)return;
    card.classList.remove('controlsVisible');
    card.classList.add('controlsAutoHidden');
  };
  const show=()=>{
    card.classList.add('controlsVisible');
    card.classList.remove('controlsAutoHidden');
    clearTimeout(hideTimer);
    if(!video.paused)hideTimer=setTimeout(hide,3000);
  };
  const toggle=()=>{if(!isCurrentPlaybackVideo(video))return;if(video.paused){video.dataset.userPaused='0';video.play().catch(()=>{})}else{video.dataset.userPaused='1';video.pause()}};
  const toggleFullscreen=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await card.requestFullscreen()}catch{}};
  play?.addEventListener('click',e=>{e.stopPropagation();toggle();show()});
  center?.addEventListener('click',e=>{e.stopPropagation();toggle();show()});
  fullscreen?.addEventListener('click',e=>{e.stopPropagation();toggleFullscreen();show()});
  const skip=seconds=>{if(!isCurrentPlaybackVideo(video))return;const absoluteTarget=safeMediaPosition(video)+seconds;if(typeof video._myOnlineTvSeekAbsolute==='function')video._myOnlineTvSeekAbsolute(absoluteTarget);else video.currentTime=Math.max(0,Math.min(Number.isFinite(video.duration)?video.duration:Infinity,video.currentTime+seconds));show()};
  back10?.addEventListener('click',e=>{e.stopPropagation();skip(-10)});
  forward10?.addEventListener('click',e=>{e.stopPropagation();skip(10)});
  const syncVolume=()=>{if(volume)volume.value=String(video.muted?0:video.volume);if(mute){mute.textContent=(video.muted||video.volume===0)?'🔇':video.volume<.5?'🔉':'🔊';mute.setAttribute('aria-label',video.muted||video.volume===0?'Unmute':'Mute')}};
  mute?.addEventListener('click',e=>{e.stopPropagation();video.muted=!video.muted;syncVolume();show()});
  volume?.addEventListener('input',e=>{e.stopPropagation();video.volume=Math.max(0,Math.min(1,Number(volume.value)||0));video.muted=video.volume===0;syncVolume();show()});
  rate?.addEventListener('change',e=>{e.stopPropagation();video.playbackRate=Number(rate.value)||1;show()});
  video.addEventListener('volumechange',syncVolume);video.addEventListener('ratechange',()=>{if(rate)rate.value=String(video.playbackRate)});
  stage?.addEventListener('click',e=>{if(e.target===stage||e.target===video){toggle();show()}});
  stage?.addEventListener('dblclick',e=>{if(e.target===stage||e.target===video){e.preventDefault();toggleFullscreen()}});
  for(const ev of ['mousemove','pointermove','pointerdown','touchstart'])stage?.addEventListener(ev,show,{passive:true});
  card.addEventListener('focusin',show);
  card.addEventListener('focusout',show);
  card.addEventListener('keydown',e=>{if(e.defaultPrevented||e.target.matches('button,a,input,select,textarea')||(document.documentElement.classList.contains('isTV')&&e.target!==video))return;if(e.key===' '||e.key==='k'){e.preventDefault();toggle();show()}else if(e.key==='f'){e.preventDefault();toggleFullscreen()}else if(e.key==='ArrowRight'){e.preventDefault();skip(10)}else if(e.key==='ArrowLeft'){e.preventDefault();skip(-10)}});
  video.addEventListener('play',()=>{sync();show()});video.addEventListener('pause',()=>{sync();show()});video.addEventListener('ended',sync);
  document.addEventListener('fullscreenchange',()=>{
    const active=document.fullscreenElement===card;
    card.classList.toggle('isFullscreen',active);
    card.classList.remove('controlsAutoHidden');
    show();
  });
  syncVolume();sync();show();
}


async function installAudioTrackSelector(video,token,{name='',mediaId=null,poster='',durationSeconds=0,selectedAudioIndex=null}={}){
  const select=$('#mediaAudioTracks');if(!video||!select||!token)return;
  let data=null;try{data=await api('/api/media/audio-tracks/'+encodeURIComponent(token))}catch{return}
  if(!isCurrentPlaybackVideo(video))return;
  const tracks=Array.isArray(data?.tracks)?data.tracks:[];if(tracks.length<2)return;
  const languageName=code=>{try{return new Intl.DisplayNames([navigator.language||'en'],{type:'language'}).of(code)||code}catch{return code||'Unknown'}};
  select.innerHTML='';
  tracks.forEach((t,i)=>{const o=document.createElement('option');o.value=String(t.index);const lang=languageName(t.language||'und');o.textContent=t.title?`${lang} · ${t.title}`:lang;o.selected=Number.isInteger(selectedAudioIndex)?Number(t.index)===selectedAudioIndex:(!!t.default||(!tracks.some(x=>x.default)&&i===0));select.appendChild(o)});
  select.addEventListener('change',async()=>{
    const streamIndex=Number(select.value);if(!Number.isInteger(streamIndex))return;
    const position=safeMediaPosition(video);
    const st=$('#mediaPlaybackStatus');if(st){st.textContent='Changing audio…';st.className='livePlaybackStatus'}
    await playServerMedia(token,name,mediaId,true,poster,position,durationSeconds,streamIndex);
  });
  select.hidden=false;
}

async function installSubtitleSelector(video,token){
  const select=$('#mediaSubtitles'),delaySelect=$('#mediaSubtitleDelay'),overlay=$('#mediaSubtitleOverlay');if(!video||!select||!overlay||!token)return;
  let data=null;try{data=await api('/api/media/subtitles/'+encodeURIComponent(token))}catch{return}
  if(!isCurrentPlaybackVideo(video))return;
  const tracks=Array.isArray(data?.tracks)?data.tracks:[];if(!tracks.length)return;
  select.innerHTML='<option value="off">CC Off</option>';
  const languageName=code=>{try{return new Intl.DisplayNames([navigator.language||'en'],{type:'language'}).of(code)||code}catch{return code||'Unknown'}};
  const byIndex=new Map();
  for(const t of tracks){const label=t.title||languageName(t.language||'und')||('Subtitle '+t.index);byIndex.set(String(t.index),{...t,label});const o=document.createElement('option');o.value=String(t.index);o.textContent=label;select.appendChild(o)}
  let cues=[],activeIndex='off',aborter=null,lastText='',loadedFrom=0,loadedTo=0,reloadTimer=0,subtitleDelay=0;
  const parseTime=v=>{const p=String(v).trim().replace(',','.').split(':').map(Number);if(p.some(Number.isNaN))return NaN;return p.length===3?p[0]*3600+p[1]*60+p[2]:p.length===2?p[0]*60+p[1]:p[0]};
  const parseVtt=text=>{const normalized=String(text||'').replace(/^\uFEFF/,'').replace(/\r/g,'');const blocks=normalized.split(/\n{2,}/),out=[];for(const block of blocks){const lines=block.split('\n').map(x=>x.trimEnd()).filter(Boolean);const ti=lines.findIndex(x=>x.includes('-->'));if(ti<0)continue;const m=lines[ti].match(/^\s*([^ ]+)\s+-->\s+([^ ]+)/);if(!m)continue;const a=parseTime(m[1]),b=parseTime(m[2]);if(!Number.isFinite(a)||!Number.isFinite(b)||b<=a)continue;const textLines=lines.slice(ti+1).map(x=>x.replace(/<[^>]+>/g,'').trim()).filter(Boolean);if(textLines.length)out.push({start:a,end:b,text:textLines.join('\n')})}return out.sort((a,b)=>a.start-b.start)};
  const render=()=>{if(activeIndex==='off'||!cues.length){overlay.hidden=true;overlay.textContent='';lastText='';return}const now=(Number(video.currentTime)||0)-subtitleDelay;const active=cues.filter(c=>now>=c.start&&now<c.end).map(c=>c.text).join('\n');if(active!==lastText){overlay.textContent=active;lastText=active}overlay.hidden=!active};
  video._myOnlineTvDisposeSubtitles=()=>{aborter?.abort();clearTimeout(reloadTimer);activeIndex='off'};
  const load=async(idx,position=Number(video.currentTime)||0)=>{
    if(!isCurrentPlaybackVideo(video))return;
    const t=byIndex.get(String(idx));if(!t)return;aborter?.abort();aborter=new AbortController();cues=[];lastText='';overlay.hidden=true;
    const st=$('#mediaPlaybackStatus');if(st)st.textContent='Loading subtitles…';
    // v41.3.0 Unified Media Timeline. Backend preserves source timestamps with -copyts.
    // video.currentTime is the only playback clock; subtitleDelay is an explicit user correction only.
    const windowStart=Math.max(0,position-8);loadedFrom=windowStart;loadedTo=windowStart+600;
    try{
      const url=t.url+(t.url.includes('?')?'&':'?')+'v=41.3.0&start='+encodeURIComponent(windowStart.toFixed(3));
      const r=await fetch(url,{credentials:'same-origin',cache:'no-store',signal:aborter.signal});if(!r.ok)throw new Error('HTTP '+r.status);if(!r.body)throw new Error('Subtitle stream unavailable');
      const reader=r.body.getReader(),decoder=new TextDecoder();let text='',firstCue=false;activeIndex=String(idx);
      while(true){const part=await reader.read();if(part.done)break;text+=decoder.decode(part.value,{stream:true});if(!/^\s*WEBVTT/i.test(text)&&text.length>64)throw new Error('Invalid WebVTT');const parsed=parseVtt(text);if(parsed.length){cues=parsed;if(!firstCue){firstCue=true;if(st){st.textContent=`Subtitles: ${t.label}`;st.className='livePlaybackStatus ready'}}render()}}
      text+=decoder.decode();const parsed=parseVtt(text);if(parsed.length)cues=parsed;if(!cues.length)throw new Error('No subtitle cues in this playback window');render();
    }catch(e){if(e?.name==='AbortError')return;activeIndex='off';cues=[];overlay.hidden=true;if(st){st.textContent='Subtitle load failed: '+(e?.message||'unknown error');st.className='livePlaybackStatus error'}}
  };
  const ensureWindow=()=>{if(activeIndex==='off')return;const now=Number(video.currentTime)||0;if(now<loadedFrom-1||now>loadedTo-45){clearTimeout(reloadTimer);reloadTimer=setTimeout(()=>load(activeIndex,now),80)}};
  video.addEventListener('timeupdate',()=>{render();ensureWindow()});
  video.addEventListener('seeked',()=>{render();if(activeIndex!=='off')load(activeIndex,Number(video.currentTime)||0)});
  video.addEventListener('loadedmetadata',render);
  select.addEventListener('change',()=>{if(select.value==='off'){aborter?.abort();activeIndex='off';cues=[];overlay.hidden=true;overlay.textContent=''}else load(select.value,Number(video.currentTime)||0)});
  if(delaySelect){delaySelect.value='0';delaySelect.addEventListener('change',()=>{subtitleDelay=Number(delaySelect.value)||0;render()});delaySelect.hidden=false}
  select.hidden=false;
}
function installNativeVodSeek(video){
  const seekBar=$('#mediaSeekBar');
  if(!video||!seekBar)return;
  let previewing=false;
  const duration=()=>Number.isFinite(video.duration)&&video.duration>0?video.duration:Number(video.dataset.mediaDuration)||0;
  const commit=(value)=>{
    const d=duration();if(!(d>0))return;
    const target=Math.max(0,Math.min(Number(value)||0,Math.max(0,d-.05)));
    const st=$('#mediaPlaybackStatus');
    // v41.2.0: native HTML5 seek. Keep the same media resource attached so the browser
    // issues a byte Range request (206) instead of creating/restarting an FFmpeg/HLS session.
    video.dataset.nativeSeekTarget=String(target);
    try{ if(typeof video.fastSeek==='function') video.fastSeek(target); else video.currentTime=target; }
    catch{ video.currentTime=target; }
    if(st){st.textContent='Seeking…';st.className='livePlaybackStatus'}
  };
  video._myOnlineTvSeekAbsolute=commit;
  seekBar.addEventListener('input',()=>{previewing=true;const target=Number(seekBar.value)||0,c=$('#mediaCurrentTime');if(c)c.textContent=formatMediaTime(target)});
  seekBar.addEventListener('change',()=>{previewing=false;commit(seekBar.value)});
  const ready=()=>{if(!isCurrentPlaybackVideo(video))return;const st=$('#mediaPlaybackStatus');if(st){st.textContent='Playing · native seek';st.className='livePlaybackStatus ready'};delete video.dataset.nativeSeekTarget;video.play().catch(()=>{})};
  video.addEventListener('seeked',ready);
  video.addEventListener('playing',()=>{if(video.dataset.nativeSeekTarget)ready()});
  const sync=()=>{const d=duration();if(d>0){seekBar.max=String(Math.floor(d));if(!previewing&&document.activeElement!==seekBar)seekBar.value=String(Math.min(Math.floor(video.currentTime||0),Math.floor(d)))}};
  video.addEventListener('loadedmetadata',sync);video.addEventListener('durationchange',sync);video.addEventListener('timeupdate',sync);sync();
}

async function tryDirectVodPlayback(token,name,mediaId,poster,requestedResume,video=$('#video')){
  let caps=null;try{caps=await api('/api/media/capabilities/'+encodeURIComponent(token))}catch{return false}
  if(!caps?.direct||!caps?.directUrl||!isCurrentPlaybackVideo(video))return false;
  const st=$('#mediaPlaybackStatus');if(st)st.textContent='Direct play · preparing timeline…';
  video.preload='auto';video.src=caps.directUrl;
  installMediaDurationDisplay(video,Number(caps.durationSeconds)||0);video.dataset.mediaDuration=String(Number(caps.durationSeconds)||0);installVodBufferMonitor(video);installNativeVodSeek(video);applyPendingResume(video,requestedResume);
  const save=installResilientContinueTracking(video,{mediaId,name,url:caps.directUrl,poster});
  installVodRecovery(video,()=>null,save);
  installPlaybackReliability(video,()=>null,save);
  return await new Promise(resolve=>{
    let settled=false,metadata=false;
    const commit=()=>{if(settled)return;settled=true;cleanup();if(st){st.textContent='Direct play';st.className='livePlaybackStatus ready'}resolve(true)};
    const bad=()=>{if(settled)return;settled=true;cleanup();video.pause();video.removeAttribute('src');video.load();resolve(false)};
    const onMeta=()=>{if(!isCurrentPlaybackVideo(video)){cancel();return}metadata=true;applyPendingResume(video,requestedResume);video.play().catch(bad)};
    const onPlaying=()=>{if(metadata)commit()};
    const cleanup=()=>{clearTimeout(timer);delete video._myOnlineTvCancelDirect;video.removeEventListener('loadedmetadata',onMeta);video.removeEventListener('playing',onPlaying);video.removeEventListener('error',bad)};
    const cancel=()=>{if(settled)return;settled=true;cleanup();resolve(false)};
    video._myOnlineTvCancelDirect=cancel;
    const timer=setTimeout(()=>{if(video.readyState>=3&&!video.paused)commit();else bad()},5000);
    video.addEventListener('loadedmetadata',onMeta,{once:true});video.addEventListener('playing',onPlaying,{once:true});video.addEventListener('error',bad,{once:true});
    video.load();
  });
}

function installResumeStartOverChoice({token,name,mediaId,poster,resumeSeconds,durationSeconds=0}){
  const host=$('#mediaResumeChoice');
  const seconds=Math.floor(Number(resumeSeconds)||0);
  if(!host||seconds<30)return;
  host.hidden=false;
  host.innerHTML=`<div class="mediaResumeCard" role="dialog" aria-modal="true" aria-label="Continue watching"><strong>Continue watching</strong><span>Resume from <b>${formatMediaTime(seconds)}</b></span><div class="mediaResumeActions"><button class="btn primaryBtn" id=resumePlaybackChoice>Resume</button><button class=btn id=startOverPlaybackChoice>Start over</button></div></div>`;
  $('#resumePlaybackChoice').onclick=()=>{host.hidden=true};
  $('#startOverPlaybackChoice').onclick=async()=>{host.hidden=true;pendingResumeSeconds=0;await playServerMedia(token,name,mediaId,false,poster,0,durationSeconds)};
}

async function playServerMedia(token,name,mediaId=null,forceTranscode=false,poster='',startAtSeconds=0,knownDurationSeconds=0,audioStreamIndex=null){
  if(!forceTranscode)mediaFallbackTried=false;
  destroyPlayer();
  const wrap=ensureMediaPlayerHost();
  wrap.innerHTML=unifiedPlayerMarkup(name,true);
  const video=wrap.querySelector('#video'),generation=livePlaybackGeneration;
  installUnifiedPlayerChrome(video);
  installSubtitleSelector(video,token);
  installAudioTrackSelector(video,token,{name,mediaId,poster,durationSeconds:knownDurationSeconds,selectedAudioIndex:audioStreamIndex});
  wrap.scrollIntoView({behavior:'smooth',block:'start'});

  const initialResume=Math.max(0,Number(startAtSeconds)||Number(pendingResumeSeconds)||0);
  pendingResumeSeconds=0;
  installResumeStartOverChoice({token,name,mediaId,poster,resumeSeconds:initialResume,durationSeconds:knownDurationSeconds});
  // v41.1.0: Direct Play is also the preferred resume path. Byte-range playback lets the
  // browser seek to the saved position without creating a new FFmpeg session.
  if(!forceTranscode){
    try{if(await tryDirectVodPlayback(token,name,mediaId,poster,initialResume))return}catch(e){console.warn('Direct VOD fallback to compatibility HLS',e)}
  }
  if(generation!==livePlaybackGeneration||!isCurrentPlaybackVideo(video))return;

  try{
    const seekStart=Math.max(0,Number(initialResume)||0);
    const qs=new URLSearchParams();
    qs.set('transcode','true');
    if(seekStart>0)qs.set('startSeconds',String(seekStart));
    if(Number.isInteger(audioStreamIndex))qs.set('audioStreamIndex',String(audioStreamIndex));
    const info=await api('/api/media/start/'+encodeURIComponent(token)+(qs.size?'?'+qs.toString():''),{method:'POST'});
    if(generation!==livePlaybackGeneration||!isCurrentPlaybackVideo(video)){releasePlaybackSession(info.sessionId);return}
    activeMediaSession=info.sessionId;
    activeLiveSession=info.sessionId;

    let state=null;
    const deadline=Date.now()+30000;
    while(Date.now()<deadline&&generation===livePlaybackGeneration){
      state=await api(vodStatusUrl(info.statusUrl||('/api/live/status/'+encodeURIComponent(info.sessionId)),VOD_STARTUP_SEGMENTS));
      if(generation!==livePlaybackGeneration||!isCurrentPlaybackVideo(video))return;
      if(state.status==='ready')break;
      if(state.status==='failed')throw new Error(state.error||'FFmpeg could not prepare this video.');
      await new Promise(r=>setTimeout(r,500));
    }
    if(generation!==livePlaybackGeneration||!isCurrentPlaybackVideo(video))return;
    if(!state||state.status!=='ready')throw new Error('Video startup timed out.');
    const playbackUrl=state.playbackUrl||info.playbackUrl;
    const mediaDurationSeconds=Math.max(0,Number(knownDurationSeconds)||0,Number(state.durationSeconds)||0,Number(info.durationSeconds)||0);
    installMediaDurationDisplay(video,mediaDurationSeconds);
    video.dataset.mediaDuration=String(mediaDurationSeconds||0);
    installVodBufferMonitor(video);
    const seekBar=$('#mediaSeekBar');
    if(seekBar&&mediaDurationSeconds>0){
      seekBar.max=String(Math.floor(mediaDurationSeconds));
      seekBar.value=String(Math.floor(initialResume));
      let seekTimer=0;
      const requestInstantSeek=(target)=>{
        if(!isCurrentPlaybackVideo(video))return;
        clearTimeout(seekTimer);
        const generation=++vodSeekGeneration;
        seekTimer=setTimeout(async()=>{
          if(generation!==vodSeekGeneration)return;
          target=Math.max(0,Math.min(Number(target)||0,Math.max(0,mediaDurationSeconds-1)));
          const st=$('#mediaPlaybackStatus');
          const absoluteNow=(Number(video.dataset.timelineOffset)||0)+(Number(video.currentTime)||0);
          // Instant path: seeking inside the browser's current buffered timeline never restarts FFmpeg.
          try{
            const relativeTarget=target-(Number(video.dataset.timelineOffset)||0);
            for(let i=0;i<video.buffered.length;i++){
              if(relativeTarget>=video.buffered.start(i)&&relativeTarget<=video.buffered.end(i)){
                video.currentTime=relativeTarget;
                if(st){st.textContent='Playing';st.className='livePlaybackStatus ready'}
                return;
              }
            }
          }catch{}
          savePlaybackPosition?.(true);
          const oldSession=activeMediaSession;
          let replacementSession=null;
          if(st)st.textContent='Seeking…';
          try{
            // Prepare replacement in the background. Keep the current frame/session visible until ready.
            const q=new URLSearchParams({transcode:'true',startSeconds:String(target)});
            const replacement=await api('/api/media/start/'+encodeURIComponent(token)+'?'+q.toString(),{method:'POST'});
            replacementSession=replacement.sessionId;
            if(generation!==vodSeekGeneration){releasePlaybackSession(replacementSession);return}
            let replacementState=null;
            const seekDeadline=Date.now()+SEEK_READY_TIMEOUT_MS;
            while(Date.now()<seekDeadline&&generation===vodSeekGeneration){
              replacementState=await api(vodStatusUrl(replacement.statusUrl||('/api/live/status/'+encodeURIComponent(replacement.sessionId)),VOD_SEEK_SEGMENTS));
              if(replacementState.status==='ready')break;
              if(replacementState.status==='failed')throw new Error(replacementState.error||'Seek stream failed.');
              await new Promise(r=>setTimeout(r,50));
            }
            if(generation!==vodSeekGeneration){releasePlaybackSession(replacementSession);return}
            if(!replacementState||replacementState.status!=='ready')throw new Error('Seek timed out.');
            const nextUrl=replacementState.playbackUrl||replacement.playbackUrl;
            activeMediaSession=replacement.sessionId;activeLiveSession=replacement.sessionId;
            video.dataset.timelineOffset=String(Number(replacement.startSeconds??replacementState.startSeconds??target)||target);
            // v41.0.3: a replacement HLS timeline starts at ~0 even though its absolute VOD
            // position is target. Reset the media playhead after the new manifest is parsed;
            // keeping the old relative currentTime can leave the player outside the new seekable range.
            const finishSeekUi=()=>{if(generation!==vodSeekGeneration)return;if(st){st.textContent='Playing';st.className='livePlaybackStatus ready'}};
            video.addEventListener('playing',finishSeekUi,{once:true});
            const seekUiFailsafe=setTimeout(()=>{if(generation===vodSeekGeneration&&st&&st.textContent==='Seeking…'){st.textContent=video.paused?'Buffering…':'Playing';st.className='livePlaybackStatus ready'}},5000);
            video.addEventListener('playing',()=>clearTimeout(seekUiFailsafe),{once:true});
            if(hls){
              hls.stopLoad();
              const onSeekManifest=()=>{
                if(generation!==vodSeekGeneration||!isCurrentPlaybackVideo(video))return;
                try{video.currentTime=0}catch{}
                hls.startLoad(0);
                video.play().catch(()=>{});
              };
              hls.once(Hls.Events.MANIFEST_PARSED,onSeekManifest);
              hls.loadSource(nextUrl);
            }else{
              video.src=nextUrl;video.load();
              video.addEventListener('loadedmetadata',()=>{if(generation!==vodSeekGeneration||!isCurrentPlaybackVideo(video))return;try{video.currentTime=0}catch{};video.play().catch(()=>{})},{once:true});
            }
            if(oldSession&&oldSession!==replacement.sessionId)fetch('/api/live/session/'+encodeURIComponent(oldSession),{method:'DELETE',keepalive:true}).catch(()=>{});
          }catch(e){
            if(replacementSession&&activeMediaSession!==replacementSession)releasePlaybackSession(replacementSession);
            if(generation!==vodSeekGeneration||!isCurrentPlaybackVideo(video))return;
            if(st){st.textContent='Seek failed · continuing current playback';st.className='livePlaybackStatus error'}
            if(Math.abs(absoluteNow-target)>1)await video.play().catch(()=>{});
          }
        },SEEK_DEBOUNCE_MS);
      };
      // v41.0.8 seek root fix: all player controls use the absolute VOD timeline.
      video._myOnlineTvSeekAbsolute=requestInstantSeek;
      // v41.0.3: dragging only previews the requested time. Commit one seek when
      // the user releases/changes the slider so FFmpeg is not restarted repeatedly.
      seekBar.addEventListener('input',()=>{const target=Number(seekBar.value)||0,c=$('#mediaCurrentTime');if(c)c.textContent=formatMediaTime(target)});
      seekBar.addEventListener('change',()=>requestInstantSeek(Number(seekBar.value)||0));
    }

    const requestedResume=initialResume;
    video.dataset.timelineOffset=String(Number(info.startSeconds||seekStart||0));
    if(!(Number(info.startSeconds||seekStart)>0))applyPendingResume(video,requestedResume);
    let savePlaybackPosition=()=>{};
    const installResumeTracking=()=>{
      savePlaybackPosition=installResilientContinueTracking(video,{mediaId,name,poster,durationSeconds:mediaDurationSeconds});
      installVodRecovery(video,()=>hls,savePlaybackPosition);
      installPlaybackReliability(video,()=>hls,savePlaybackPosition);
    };

    video.addEventListener('ended',()=>{
      if(!isCurrentPlaybackVideo(video))return;
      if(mediaId)markMediaWatched(mediaId,true);
      const unified=nextUnifiedEpisode;
      const iptv=nextIptvEpisode;
      nextUnifiedEpisode=null;
      nextIptvEpisode=null;
      const card=video.closest('.playerCard');
      if(!card||(!unified&&!iptv))return;
      card.querySelector('.nextEpisodeBar')?.remove();
      const bar=document.createElement('div');
      bar.className='nextEpisodeBar nextEpisodeCountdown';
      const title=unified?.name||iptv?.title||'Next episode';
      let remaining=NEXT_EPISODE_COUNTDOWN_SECONDS,cancelled=false,timer=null;
      const playNext=()=>{
        if(cancelled)return;cancelled=true;if(timer)clearInterval(timer);
        if(unified)return playUnifiedItem(unified);
        if(iptv)return playEpisode(iptv.id,iptv.extension,iptv.title,iptv.mediaId,iptv.poster,iptv.seriesId,iptv.seriesName,iptv.season,iptv.episode);
      };
      const render=()=>{bar.innerHTML=`<span><small>UP NEXT</small><b>${esc(title)}</b><em>Playing in ${remaining}s</em></span><div><button class="btn primaryBtn" id=playNextMedia>Play now</button><button class=btn id=cancelNextMedia>Cancel</button></div>`;$('#playNextMedia').onclick=playNext;$('#cancelNextMedia').onclick=()=>{cancelled=true;if(timer)clearInterval(timer);bar.remove()}};
      render();card.appendChild(bar);
      timer=setInterval(()=>{if(cancelled||!bar.isConnected){clearInterval(timer);return}remaining--;if(remaining<=0){playNext();return}render()},1000);
    });

    if(window.Hls&&Hls.isSupported()){
      hls=new Hls({enableWorker:true,lowLatencyMode:false,backBufferLength:60,maxBufferLength:60,maxMaxBufferLength:120,maxBufferSize:128*1000*1000,maxBufferHole:0.5,startFragPrefetch:true,fragLoadingTimeOut:20000,fragLoadingMaxRetry:12,fragLoadingRetryDelay:500,fragLoadingMaxRetryTimeout:8000,manifestLoadingTimeOut:10000,manifestLoadingMaxRetry:8,levelLoadingMaxRetry:8});
      hls.loadSource(playbackUrl);hls.attachMedia(video);
      installAdaptiveVodBuffer(video,hls);
      hls.on(Hls.Events.MANIFEST_PARSED,()=>{if(isCurrentPlaybackVideo(video)){installResumeTracking();video.play().catch(()=>{})}});
      hls.on(Hls.Events.ERROR,async(_,d)=>{
        if(!d.fatal||!isCurrentPlaybackVideo(video))return;
        console.warn('Media HLS fatal',d);
        savePlaybackPosition(true);
        if(d.type===Hls.ErrorTypes.NETWORK_ERROR){
          const st=$('#mediaPlaybackStatus');if(st)st.textContent='Buffering · reconnecting…';
          try{hls.startLoad(-1);await video.play().catch(()=>{});return}catch{}
        }
        if(d.type===Hls.ErrorTypes.MEDIA_ERROR){
          try{hls.recoverMediaError();await video.play().catch(()=>{});return}catch{}
        }
        if(!forceTranscode&&!mediaFallbackTried){
          mediaFallbackTried=true;
          pendingResumeSeconds=safeMediaPosition(video)||requestedResume;
          const st=$('#mediaPlaybackStatus');if(st)st.textContent='Codec not browser-compatible · retrying with H.264/AAC…';
          await playServerMedia(token,name,mediaId,true,poster);
          return;
        }
        const st=$('#mediaPlaybackStatus');if(st){st.textContent='Playback error: '+(d.details||d.type||'HLS error');st.className='livePlaybackStatus error'}
      });
    }else if(video.canPlayType('application/vnd.apple.mpegurl')){
      video.src=playbackUrl;
      installResumeTracking();
      await video.play().catch(()=>{});
    }else throw new Error('This browser does not support HLS playback.');

    if(generation!==livePlaybackGeneration||!isCurrentPlaybackVideo(video))return;
    const st=$('#mediaPlaybackStatus');if(st){st.textContent=forceTranscode?'Playing · compatibility mode':'Playing';st.className='livePlaybackStatus ready'}
  }catch(e){
    if(generation!==livePlaybackGeneration||!isCurrentPlaybackVideo(video))return;
    const st=$('#mediaPlaybackStatus');if(st){st.textContent=friendlyError(e);st.className='livePlaybackStatus error'}
  }
}

function playMedia(url,name,mediaId=null){
  destroyPlayer();
  const wrap=ensureMediaPlayerHost();
  wrap.innerHTML=unifiedPlayerMarkup(name,false);
  const video=$('#video');
  installUnifiedPlayerChrome(video);
  installMediaDurationDisplay(video,0);
  const requestedResume=Math.max(0,Number(pendingResumeSeconds)||0);
  pendingResumeSeconds=0;
  applyPendingResume(video,requestedResume);
  const savePlaybackPosition=installResilientContinueTracking(video,{mediaId,name,url});
  installVodRecovery(video,()=>hls,savePlaybackPosition);
  if(window.Hls&&Hls.isSupported()){
    hls=new Hls({enableWorker:true,lowLatencyMode:false,backBufferLength:90,maxBufferLength:60,maxMaxBufferLength:120});
    hls.loadSource(url);hls.attachMedia(video);
    hls.on(Hls.Events.ERROR,(_,d)=>{
      if(!d.fatal||!isCurrentPlaybackVideo(video))return;
      savePlaybackPosition(true);
      if(d.type===Hls.ErrorTypes.NETWORK_ERROR){try{hls.startLoad(-1);return}catch{}}
      if(d.type===Hls.ErrorTypes.MEDIA_ERROR){try{hls.recoverMediaError();return}catch{}}
      console.warn('HLS fatal',d);
    });
  }else if(video.canPlayType('application/vnd.apple.mpegurl')) video.src=url;
  else video.src=url;
  wrap.scrollIntoView({behavior:'smooth',block:'start'});
}
// Stop is different from Pause: release the browser resource and server session,
// invalidate pending starts/seeks and preserve Continue Watching before unloading.
function isCurrentPlaybackVideo(video){
  return !!video&&video.isConnected&&video.dataset.playbackStopped!=='1';
}
function releasePlaybackSession(id){
  if(id)fetch('/api/live/session/'+encodeURIComponent(id),{method:'DELETE',keepalive:true}).catch(()=>{});
}
function installStopMediaSession(){
  if(!('mediaSession' in navigator))return;
  try{navigator.mediaSession.setActionHandler('stop',stopCurrentPlayback)}catch{}
}
function destroyPlayer(){
  ++livePlaybackGeneration;stopLiveReliability();++vodSeekGeneration;liveUserPaused=true;
  const video=$('#video');
  if(video&&video.dataset.playbackStopped!=='1'){
    // Save before HLS detaches or load() resets the absolute timeline.
    video._myOnlineTvSavePosition?.(true);
    video.dataset.playbackStopped='1';
    video.dataset.userPaused='1';
    video._myOnlineTvCancelDirect?.();
    video._myOnlineTvDisposeSubtitles?.();
    playbackReliabilitySessions.get(video)?.dispose();
    adaptiveBufferSessions.get(video)?.dispose();
    video.pause();
  }
  if(hls){try{hls.destroy()}catch{}hls=null}
  if(activeLiveSession)releasePlaybackSession(activeLiveSession);
  if(activeMediaSession&&activeMediaSession!==activeLiveSession)releasePlaybackSession(activeMediaSession);
  activeLiveSession=null;activeMediaSession=null;
  if(video){video.removeAttribute('src');video.load()}
}
function stopCurrentPlayback(){
  const video=$('#video'),card=video?.closest('.playerCard');
  if(!isCurrentPlaybackVideo(video)||!card)return;
  const live=card.classList.contains('livePlayer'),wrap=card.parentElement;
  const channel=live?liveCurrentChannel:null;
  if(document.fullscreenElement&&(card.contains(document.fullscreenElement)||document.fullscreenElement===card||document.fullscreenElement===wrap))
    document.exitFullscreen?.().catch(()=>{});
  destroyPlayer();
  nextUnifiedEpisode=null;nextIptvEpisode=null;pendingResumeSeconds=0;
  document.querySelector('#tvPlaybackOverlay')?.remove();
  if(live){
    liveCurrentChannel=null;
    wrap.innerHTML='<div class="liveEmptyState"><div class="liveEmptyIcon" aria-hidden="true">■</div><h2 aria-live="polite">Playback stopped</h2><p>Choose a channel to continue watching.</p></div>';
    if(channel){
      const replay=document.createElement('button');
      replay.type='button';replay.className='btn';replay.textContent='▶ Play channel again';
      replay.onclick=()=>playLive(channel.key,channel.name);
      wrap.firstElementChild.append(replay);
      replay.focus({preventScroll:true});
    }
  }else{
    if(wrap.classList.contains('mediaPlaybackSurface'))wrap.remove();else card.remove();
    document.documentElement.classList.remove('mediaPlaybackActive');
    const target=playbackReturnFocus?.isConnected&&playbackReturnFocus.getClientRects().length?playbackReturnFocus:
      [...content.querySelectorAll('button:not([disabled]),a[href],input,[tabindex="0"]')].find(el=>el.getClientRects().length&&!el.closest('[hidden],.hidden'));
    (target||document.querySelector('nav [aria-current="page"]'))?.focus({preventScroll:true});
    playbackReturnFocus=null;
  }
}

let guideWindow='now';
function guideStart(kind){
  const d=new Date();
  if(kind==='tonight'){d.setHours(18,0,0,0);if(d.getTime()<Date.now()-3600000)d.setDate(d.getDate()+1)}
  else if(kind==='tomorrow'){d.setDate(d.getDate()+1);d.setHours(0,0,0,0)}
  else d.setMinutes(d.getMinutes()-30);
  return d;
}
let guideLoadGeneration=0,guideEpgState='loading',guidePaintProgrammes=null;
let epgIndexSource=null,epgIndex=new Map();
function epgChannelId(id){return String(id??'').trim().toLowerCase()}
function programmeIndex(){
  if(epgIndexSource===epg)return epgIndex;
  epgIndexSource=epg;epgIndex=new Map();
  for(const p of epg||[]){const id=epgChannelId(p.channel);if(!id)continue;if(!epgIndex.has(id))epgIndex.set(id,[]);epgIndex.get(id).push(p)}
  return epgIndex;
}
function programmesForChannel(c){
  const index=programmeIndex(),ids=new Set([epgChannelId(c.id),epgChannelId(c.epgId)].filter(Boolean));
  const rows=new Map();
  for(const id of ids)for(const p of index.get(id)||[]){const key=JSON.stringify([p.start,p.stop,p.title]);if(!rows.has(key))rows.set(key,p)}
  return [...rows.values()].sort((a,b)=>new Date(a.start)-new Date(b.start));
}
function guideChannels(){
  return channels.filter(c=>!isChannelHidden(c)).map((c,i)=>({c,i,n:String(c.number??'').trim()}))
    .sort((a,b)=>(a.n&&b.n?a.n.localeCompare(b.n,undefined,{numeric:true}):a.n?-1:b.n?1:0)||a.i-b.i).map(x=>x.c);
}
function guideEmptyProgramme(){
  return guideEpgState==='loading'?'Loading programme information…':guideEpgState==='error'?'Programme information unavailable.':'No programme information available.';
}
function updateGuideEpgStatus(){
  const el=$('#guideEpgStatus');if(!el)return;
  el.textContent=guideEpgState==='loading'?'Loading programme information…':guideEpgState==='error'?'Programme guide could not be refreshed. Channels can still be played. Try Refresh.':guideEpgState==='empty'?'No programme information from this source for the selected time. Channels can still be played.':'';
  el.hidden=!el.textContent;
}
async function guide(forceRefresh=false){
  const generation=++guideLoadGeneration;
  if(!await ensureProvider()){if(currentView==='guide'&&generation===guideLoadGeneration)content.innerHTML=noProvider();return}
  if(currentView!=='guide'||generation!==guideLoadGeneration)return;
  const id=currentProvider,scope=privateScope(),windowName=guideWindow,start=guideStart(windowName),hours=windowName==='tomorrow'?24:windowName==='tonight'?10:7;
  const valid=()=>generation===guideLoadGeneration&&currentView==='guide'&&id===currentProvider&&scope===privateScope()&&windowName===guideWindow;
  if($('#playerWrap video'))destroyPlayer();
  content.innerHTML='<div class="card" role="status">Loading channels…</div>';
  try{
    const [rows,prefs]=await Promise.all([perfCachedApi('channels:'+id,'/api/channels/'+id,30000,{timeoutMs:12000,attempts:1}),api('/api/channel-preferences/'+encodeURIComponent(id))]);
    if(!valid())return;
    channelPrefs={hiddenGroups:prefs.hiddenGroups||[],hiddenChannels:prefs.hiddenChannels||[],aliases:prefs.aliases||{}};
    channels=rows;epg=[];guideEpgState='loading';liveChannelsProvider=id;liveChannelsScope=scope;
    renderGuide(start,hours);
    try{
      const url='/api/epg/'+encodeURIComponent(id)+'?hours='+hours+'&start='+encodeURIComponent(start.toISOString())+(forceRefresh===true?'&refresh=true':'');
      const programmes=await api(url,{timeoutMs:60000,attempts:1});
      if(!valid())return;
      epg=Array.isArray(programmes)?programmes:[];guideEpgState=epg.length?'ready':'empty';
    }catch(e){if(!valid())return;epg=[];guideEpgState='error'}
    if(valid()){updateGuideEpgStatus();guidePaintProgrammes?.()}
  }catch(e){if(valid())content.innerHTML=errorCard(e)}
}
function timelineRowV319(c,progs,start,end,span){
  const nowPct=(Date.now()-start.getTime())/span*100;
  const line=nowPct>=0&&nowPct<=100?`<div class=nowLine style="left:${nowPct}%"><span>Now</span></div>`:'';
  const blocks=progs.map(pr=>{
    const a=Math.max(new Date(pr.start).getTime(),start.getTime()),b=Math.min(new Date(pr.stop).getTime(),end.getTime());if(b<=a)return '';
    const left=(a-start.getTime())/span*100,width=Math.max(.8,(b-a)/span*100),isNow=a<=Date.now()&&b>Date.now();
    const payload=encodeURIComponent(JSON.stringify(pr));
    return `<button class="prog ${isNow?'currentProgram':''}" style="left:${left}%;width:${width}%" onclick='showGuideProgramActions(${JSON.stringify(c.key)},${JSON.stringify(channelName(c))},decodeURIComponent("${payload}"))' data-epg-action="play-record" title="Play or record ${escAttr(pr.title)}"><b>${esc(pr.title)}</b><small>${new Date(pr.start).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</small></button>`;
  }).join('');
  return `<div class=timelineRow><button class=timelineChannel onclick='playLive(${JSON.stringify(c.key)},${JSON.stringify(channelName(c))})'>${c.logo?`<img src="${escAttr(c.logo)}">`:''}<span>${esc(channelName(c))}</span><small>▶ Live</small></button><div class=programLane>${line}${blocks}</div></div>`;
}
function showProgramDetails(channelKey,channelNameText,payload){
  playLive(channelKey,channelNameText);
}

let mediaLibraryTabs={plex:'movies',jellyfin:'movies'};

async function mediaLibraryView(type){
  const source=String(type||'').toLowerCase();
  const label=source==='plex'?'Plex':'Jellyfin';
  const configured=(mediaLibraries||[]).filter(x=>x.enabled!==false&&String(x.type||'').toLowerCase()===source);
  if(!configured.length){
    content.innerHTML=`<div class=card>No enabled ${label} connection is configured. Add one in Admin → Media libraries.</div>`;
    return;
  }

  const tab=mediaLibraryTabs[source]||'movies';
  content.innerHTML=`<div class=hero><h2>${label}</h2><p class=muted>${configured.length} connected ${label} server${configured.length===1?'':'s'} · Movies and Series are kept separate from IPTV.</p>
    <div class=mediaSourceTabs>
      <button class="btn ${tab==='movies'?'activeBtn':''}" id=sourceMovies>Movies</button>
      <button class="btn ${tab==='series'?'activeBtn':''}" id=sourceSeries>Series</button>
      <button class=btn id=sourceRefresh>Refresh</button>
    </div>
  </div><div id=mediaPlayer></div><div id=sourceLibraryContent><div class=card>Loading ${label} ${tab}…</div></div>`;

  $('#sourceMovies').onclick=()=>{mediaLibraryTabs[source]='movies';mediaLibraryView(source)};
  $('#sourceSeries').onclick=()=>{mediaLibraryTabs[source]='series';mediaLibraryView(source)};
  $('#sourceRefresh').onclick=()=>mediaLibraryView(source);

  try{
    const endpoint=tab==='movies'?'/api/unified/movies':'/api/unified/series';
    const rows=(await api(endpoint,{timeoutMs:65000}))
      .filter(x=>String(x.source||'').toLowerCase()===source);

    const host=$('#sourceLibraryContent');
    if(!rows.length){
      host.innerHTML=`<div class=card>No ${tab} were returned from the configured ${label} libraries.</div>`;
      return;
    }

    host.innerHTML=`<div class=sourceLibrarySummary><span>${rows.length} ${tab}</span><input id=sourceFilter placeholder="Search ${label} ${tab}"></div><div id=sourcePosterGrid class=posterGrid></div>`;
    const render=()=>{
      const q=($('#sourceFilter')?.value||'').trim().toLowerCase();
      const filtered=rows.filter(x=>!q||String(x.name||'').toLowerCase().includes(q));
      $('#sourcePosterGrid').innerHTML=filtered.map(item=>`<button class=posterCard onclick='playUnifiedItem(${JSON.stringify(tab==='series'?{...item,kind:"series"}:item)})'>${item.poster?`<img loading=lazy decoding=async src="${escAttr(item.poster)}">`:posterPlaceholder()}<div class=posterBody><b>${esc(item.name)}</b><small>${esc(item.year||'')} ${item.rating?'· ★ '+esc(item.rating):''}</small>${configured.length>1?`<small class=sourceBadge>${esc(configured.find(x=>x.id===item.sourceProviderId)?.name||label)}</small>`:''}</div></button>`).join('');
    };
    $('#sourceFilter').oninput=debounce(render);
    render();
  }catch(e){
    const host=$('#sourceLibraryContent');
    if(host)host.innerHTML=errorCard(new Error(`${label} library could not be loaded. ${friendlyError(e)}`));
  }
}

async function movies(){
  if(!await ensureProvider('xtream')){content.innerHTML='<div class=card>Movies require an Xtream-compatible provider.</div>';return}
  content.innerHTML='<div class=card>Loading movies… The first load can take up to 2 minutes for large Xtream libraries.</div>';
  try{
    const cats=await api(`/api/vod/${currentProvider}/categories`);
    content.innerHTML=`<div class="mediaExperienceHead"><div><span class=kicker>MOVIES</span><h1>Movies</h1><p>Browse, search and continue your movie library.</p></div></div>
      <div class="toolbar mediaToolbar">${providerSelect('xtream')}<select id=category aria-label="Category"><option value="">All categories</option>${cats.map(c=>`<option value="${escAttr(c.id)}">${esc(c.name)}</option>`).join('')}</select><input id=mediaq type=search aria-label="Search movies" placeholder="Search movies"><select id=movieSort aria-label="Sort movies"><option value="name">Title</option><option value="year">Newest</option><option value="rating">Rating</option></select><button class=btn id=refreshMovies>Refresh</button><span id=moviesStatus class=muted></span></div><div id=mediaPlayer></div><div id=movieDetailHost></div><div id=mediaGrid class="posterGrid mediaExperienceGrid"></div>`;
    $('#provider').onchange=async e=>{currentProvider=e.target.value;await movies()};
    $('#category').onchange=loadMovies;$('#mediaq').oninput=debounce(filterMedia);$('#movieSort').onchange=filterMedia;$('#refreshMovies').onclick=refreshMovies;
    await loadMovies();
  }catch(e){content.innerHTML=errorCard(new Error(`Movies could not be loaded. The provider may need longer to return the VOD catalogue. ${e.message||e}`))}
}
let mediaItems=[];
async function loadMovies(){
  const grid=$('#mediaGrid');if(grid)grid.innerHTML='<div class=card>Loading movies… The first load can take up to 2 minutes for large Xtream libraries.</div>';
  try{
    const cat=$('#category')?.value||'',key=catalogueCacheKey('movies',currentProvider,cat);mediaItems=readCatalogueCache(key)||await api(`/api/vod/${currentProvider}/items?categoryId=${encodeURIComponent(cat)}`,{timeoutMs:125000});writeCatalogueCache(key,mediaItems);const st=$('#moviesStatus');if(st)st.textContent=`${mediaItems.length} movies`;
    filterMedia();
  }catch(e){if(grid)grid.innerHTML=errorCard(e)}
}
function mediaSortRows(rows,mode){
  const copy=rows.slice();
  if(mode==='year')return copy.sort((a,b)=>(Number(b.year)||0)-(Number(a.year)||0)||String(a.name||'').localeCompare(String(b.name||'')));
  if(mode==='rating')return copy.sort((a,b)=>(Number(b.rating)||0)-(Number(a.rating)||0)||String(a.name||'').localeCompare(String(b.name||'')));
  return copy.sort((a,b)=>String(a.name||'').localeCompare(String(b.name||'')));
}
function filterMedia(){
  const q=($('#mediaq')?.value||'').trim().toLowerCase(),sort=$('#movieSort')?.value||'name';
  const rows=mediaSortRows(mediaItems.filter(x=>!q||String(x.name||'').toLowerCase().includes(q)||String(x.genre||'').toLowerCase().includes(q)),sort).slice(0,1000);
  if(!rows.length){$('#mediaGrid').innerHTML=`<div class=card>${mediaItems.length?'No movies match the current search.':'No movies were returned by the provider for this selection.'}</div>`;return}
  $('#mediaGrid').innerHTML=rows.map(m=>{const mid=`iptv-movie:${currentProvider}:${m.id}`;return `<article class="posterCard mediaPosterCard" tabindex="0" onclick='movieDetails(${JSON.stringify(m.id)})' onkeydown="if(event.target===this&&(event.key==='Enter'||event.key===' ')){event.preventDefault();this.click()}">${m.poster?`<img loading=lazy decoding=async src="${escAttr(m.poster)}">`:'<div class=posterPlaceholder>▶</div>'}<div class=posterBody><b>${esc(m.name)}</b><small>${esc(m.year||'')} ${m.rating?'· ★ '+esc(m.rating):''}</small><small>${esc(m.genre||'')}</small><div class=mediaCardBadges>${isMediaWatched(mid)?'<span class=watchedBadge>✓ Watched</span>':''}${isMediaFav('movie',m.id)?'<span class=favouriteBadge>★</span>':''}</div><div class="row mediaCardActions"><button class="btn primaryBtn" onclick='event.stopPropagation();playMovie(${JSON.stringify(m.id)},${JSON.stringify(m.name)})'>▶ Play</button><button class=btn onclick='event.stopPropagation();toggleMediaFav("movie",${JSON.stringify(m)})'>${isMediaFav('movie',m.id)?'★':'☆'}</button></div></div></article>`}).join('');
}
function movieDetails(id){
  const m=mediaItems.find(x=>String(x.id)===String(id));if(!m)return;
  const host=$('#movieDetailHost');if(!host)return;
  const mid=`iptv-movie:${currentProvider}:${m.id}`,backdrop=m.backdrop||m.backdropPath||m.cover||m.poster||'';
  host.innerHTML=`<section class="cinemaDetail movieCinemaDetail" ${backdrop?`style="--detail-backdrop:url('${escAttr(backdrop)}')"`:''}><div class=cinemaDetailShade></div><button class="btn cinemaBack" onclick="$('#movieDetailHost').innerHTML=''">← Back to movies</button><div class=cinemaDetailContent>${m.poster?`<img class=cinemaPoster src="${escAttr(m.poster)}">`:''}<div class=cinemaMeta><span class=kicker>MOVIE</span><h1>${esc(m.name)}</h1><div class=cinemaFacts>${[m.year,m.genre,m.rating&&('★ '+m.rating)].filter(Boolean).map(x=>`<span>${esc(x)}</span>`).join('')}</div><p>${esc(m.plot||'No description available.')}</p><div class=cinemaActions><button class="btn primaryBtn" onclick='playMovie(${JSON.stringify(m.id)},${JSON.stringify(m.name)})'>▶ Play</button><button class=btn onclick='toggleMediaFav("movie",${JSON.stringify(m)});movieDetails(${JSON.stringify(m.id)})'>${isMediaFav('movie',m.id)?'★ Favourite':'☆ Add favourite'}</button><button class=btn onclick='downloadMovie(${JSON.stringify(m.id)},${JSON.stringify(m.name)})'>↓ Download</button><button class=btn onclick='markMediaWatched(${JSON.stringify(mid)},${!isMediaWatched(mid)});movieDetails(${JSON.stringify(m.id)});filterMedia()'>${isMediaWatched(mid)?'↶ Mark unwatched':'✓ Mark watched'}</button></div></div></div></section>`;
  host.scrollIntoView({behavior:'smooth',block:'start'});
}

async function series(){
  if(!await ensureProvider('xtream')){content.innerHTML='<div class=card>Series require an Xtream-compatible provider.</div>';return}
  content.innerHTML='<div class=card>Loading series…</div>';
  try{
    const cats=await api(`/api/series/${currentProvider}/categories`);
    content.innerHTML=`<div class="mediaExperienceHead"><div><span class=kicker>SERIES</span><h1>Series</h1><p>Seasons, episodes and watch progress in one place.</p></div></div><div class="toolbar mediaToolbar">${providerSelect('xtream')}<select id=category aria-label="Category"><option value="">All categories</option>${cats.map(c=>`<option value="${escAttr(c.id)}">${esc(c.name)}</option>`).join('')}</select><input id=seriesq type=search aria-label="Search series" placeholder="Search series"><select id=seriesSort aria-label="Sort series"><option value="name">Title</option><option value="year">Newest</option><option value="rating">Rating</option></select><button class=btn id=refreshSeries>Refresh</button><span id=seriesStatus class=muted></span></div><div id=mediaPlayer></div><div id=seriesContent></div>`;
    $('#provider').onchange=async e=>{currentProvider=e.target.value;await series()};
    $('#category').onchange=loadSeries;$('#seriesq').oninput=debounce(filterSeries);$('#seriesSort').onchange=filterSeries;$('#refreshSeries').onclick=refreshSeries;
    await loadSeries();
  }catch(e){content.innerHTML=errorCard(e)}
}
let seriesItems=[];
async function loadSeries(){
  const box=$('#seriesContent');if(box)box.innerHTML='<div class=card>Loading series…</div>';
  try{const cat=$('#category')?.value||'',key=catalogueCacheKey('series',currentProvider,cat);seriesItems=readCatalogueCache(key)||await api(`/api/series/${currentProvider}/items?categoryId=${encodeURIComponent(cat)}`);writeCatalogueCache(key,seriesItems);const st=$('#seriesStatus');if(st)st.textContent=`${seriesItems.length} series`;filterSeries()}catch(e){if(box)box.innerHTML=errorCard(e)}
}
function filterSeries(){
  const q=($('#seriesq')?.value||'').trim().toLowerCase(),sort=$('#seriesSort')?.value||'name',rows=mediaSortRows(seriesItems.filter(x=>!q||String(x.name||'').toLowerCase().includes(q)||String(x.genre||'').toLowerCase().includes(q)),sort).slice(0,1000);
  if(!rows.length){$('#seriesContent').innerHTML='<div class=card>No series match this selection.</div>';return}
  $('#seriesContent').innerHTML=`<div class="posterGrid mediaExperienceGrid">${rows.map(s=>`<button class="posterCard seriesButton mediaPosterCard" onclick="openSeries('${escAttr(s.id)}')">${s.poster?`<img loading=lazy decoding=async src="${escAttr(s.poster)}">`:'<div class=posterPlaceholder>▦</div>'}<div class=posterBody><b>${esc(s.name)}</b><small>${esc(s.year||'')} ${s.rating?'· ★ '+esc(s.rating):''}</small><small>${esc(s.genre||'')}</small><span class=mediaFavStar onclick='event.stopPropagation();toggleMediaFav("series",${JSON.stringify(s)})'>${isMediaFav('series',s.id)?'★':'☆'}</span></div></button>`).join('')}</div>`;
}
function watchedKey(){return `myonline-watched-v1:${privateScope()}`}
function getWatchedSet(){try{return new Set(JSON.parse(localStorage.getItem(watchedKey())||'[]'))}catch{return new Set()}}
function isMediaWatched(id){return getWatchedSet().has(String(id))}
function markMediaWatched(id,watched=true){
  const set=getWatchedSet(),key=String(id||'');
  if(!key)return;
  if(watched)set.add(key);else set.delete(key);
  localStorage.setItem(watchedKey(),JSON.stringify([...set].slice(-5000)));
  syncProfileMediaState(key,{title:key,kind:key.startsWith('iptv-episode:')?'episode':key.startsWith('iptv-movie:')?'movie':'media',watched,positionSeconds:0}).catch(()=>{});
}
function toggleEpisodeWatched(id,seriesId){
  markMediaWatched(id,!isMediaWatched(id));
  if(seriesId)openSeries(seriesId);
}
async function playNextIptvUnwatched(){
  const next=iptvEpisodeContext.find(x=>!isMediaWatched(x.mediaId));
  if(!next){alert('All episodes in this series are marked as watched.');return}
  await playEpisode(next.id,next.extension,next.title,next.mediaId,next.poster,next.seriesId,next.seriesName,next.season,next.episode);
}

async function openSeries(id){
  $('#seriesContent').innerHTML='<div class=card>Loading episodes…</div>';
  try{
    const s=await api(`/api/series/${currentProvider}/${encodeURIComponent(id)}`);
    const list=seriesItems.find(x=>String(x.id)===String(id))||{};
    const seriesPoster=s.cover||list.poster||'',backdrop=s.backdrop||list.backdrop||s.cover||list.poster||'';
    const episodes=(s.episodes||[]).slice().sort((a,b)=>Number(a.season||0)-Number(b.season||0)||Number(a.episode||0)-Number(b.episode||0));
    iptvEpisodeContext=episodes.map(e=>({...e,extension:e.extension||'mp4',title:e.title||'Episode',poster:e.poster||seriesPoster||'',seriesId:s.id||id,seriesName:s.name||list.name||'',mediaId:`iptv-episode:${currentProvider}:${e.id}:${e.extension||'mp4'}`}));
    const watched=getWatchedSet(),by={};iptvEpisodeContext.forEach(e=>(by[e.season]??=[]).push(e));
    const seasons=Object.keys(by).sort((a,b)=>Number(a)-Number(b)),nextUnwatched=iptvEpisodeContext.find(e=>!watched.has(e.mediaId));
    const watchedCount=iptvEpisodeContext.filter(e=>watched.has(e.mediaId)).length;
    $('#seriesContent').innerHTML=`<section class="cinemaDetail seriesCinemaDetail" ${backdrop?`style="--detail-backdrop:url('${escAttr(backdrop)}')"`:''}><div class=cinemaDetailShade></div><button class="btn cinemaBack" onclick=filterSeries()>← Back to series</button><div class=cinemaDetailContent>${seriesPoster?`<img class=cinemaPoster src="${escAttr(seriesPoster)}">`:''}<div class=cinemaMeta><span class=kicker>SERIES</span><h1>${esc(s.name||list.name||'Series')}</h1><div class=cinemaFacts>${[list.year||s.year,list.genre||s.genre,(list.rating||s.rating)&&('★ '+(list.rating||s.rating))].filter(Boolean).map(x=>`<span>${esc(x)}</span>`).join('')}<span>${watchedCount}/${iptvEpisodeContext.length} watched</span></div><p>${esc(s.plot||list.plot||'')}</p><div class=cinemaActions>${nextUnwatched?`<button class="btn primaryBtn" onclick="playNextIptvUnwatched()">▶ ${watchedCount?'Continue series':'Start series'}</button>`:'<span class=watchedBadge>✓ All episodes watched</span>'}<button class=btn onclick='toggleMediaFav("series",${JSON.stringify({...list,id:s.id||id,name:s.name||list.name})})'>${isMediaFav('series',s.id||id)?'★ Favourite':'☆ Add favourite'}</button><button class=btn onclick='downloadSeriesBatch(iptvEpisodeContext,${JSON.stringify(s.name||list.name||'Series')})'>↓ Download series</button></div>${nextUnwatched?`<small class=muted>Next: S${esc(nextUnwatched.season)}E${esc(nextUnwatched.episode)} · ${esc(nextUnwatched.title)}</small>`:''}</div></div></section>
      <div class=seasonTabs>${seasons.map((season,i)=>`<button class="btn seasonTab ${i===0?'activeBtn':''}" data-season-tab="${escAttr(season)}" onclick="selectSeriesSeason('${escAttr(season)}',this)">Season ${esc(season)}</button>`).join('')}</div>
      <div class=seasonPanels>${seasons.map((season,i)=>`<section class="seasonPanel ${i===0?'active':''}" data-season-panel="${escAttr(season)}"><div class=row style="margin:12px 0"><button class=btn onclick='downloadSeriesBatch(iptvEpisodeContext.filter(x=>String(x.season)===${JSON.stringify(String(season))}),${JSON.stringify((s.name||list.name||'Series')+' - Season '+season)})'>↓ Download season ${esc(season)}</button></div><div class=episodeGrid>${by[season].map(e=>`<article class="episodeCard ${watched.has(e.mediaId)?'episodeWatched':''}" tabindex="0">${e.poster?`<img loading=lazy src="${escAttr(e.poster)}">`:'<div class=posterPlaceholder>▶</div>'}<div class=episodeCardBody><span class=kicker>S${esc(e.season)} · E${esc(e.episode)}</span><h3>${esc(e.title||'Episode')}</h3><div class=row><button class="btn primaryBtn" onclick='playEpisode(${JSON.stringify(e.id)},${JSON.stringify(e.extension)},${JSON.stringify(e.title)},${JSON.stringify(e.mediaId)},${JSON.stringify(e.poster)},${JSON.stringify(e.seriesId)},${JSON.stringify(e.seriesName)},${JSON.stringify(e.season)},${JSON.stringify(e.episode)})'>${watched.has(e.mediaId)?'↻ Replay':'▶ Play'}</button><button class=btn onclick='toggleEpisodeWatched(${JSON.stringify(e.mediaId)},${JSON.stringify(e.seriesId)})'>${watched.has(e.mediaId)?'↶ Unwatch':'✓ Watched'}</button><button class=btn onclick='downloadEpisode(${JSON.stringify(e.id)},${JSON.stringify(e.extension)},${JSON.stringify((s.name||'Series')+' - S'+season+'E'+e.episode)})'>↓</button></div></div></article>`).join('')}</div></section>`).join('')}</div>`;
  }catch(e){$('#seriesContent').innerHTML=errorCard(e)}
}
function selectSeriesSeason(season,button){
  document.querySelectorAll('.seasonTab').forEach(x=>x.classList.toggle('activeBtn',x===button));
  document.querySelectorAll('.seasonPanel').forEach(x=>x.classList.toggle('active',x.dataset.seasonPanel===String(season)));
}

async function movieToken(id){
  return await api(`/api/vod/${currentProvider}/${encodeURIComponent(id)}/token`,{method:'POST'});
}
async function playMovie(id,name){
  try{
    const item=mediaItems.find(x=>String(x.id)===String(id))||{id,name};
    rememberMediaHistory('movie',{...item,providerId:currentProvider});
    const t=await movieToken(id);
    await playServerMedia(t.playToken,name,`iptv-movie:${currentProvider}:${id}`,false,item.poster||'');
  }catch(e){alert(e.message)}
}
async function downloadMovie(id,name){
  try{const t=await movieToken(id);await startMediaDownload(t.downloadToken,name)}catch(e){alert(e.message)}
}
async function episodeToken(id,ext){
  return await api(`/api/series/${currentProvider}/episode/${encodeURIComponent(id)}/token?ext=${encodeURIComponent(ext||'mp4')}`,{method:'POST'});
}
async function playEpisode(id,ext,name,mediaId,poster='',seriesId=null,seriesName=null,season=null,episode=null){
  try{
    const stableId=mediaId&&mediaId.startsWith('iptv-episode:')?mediaId:`iptv-episode:${currentProvider}:${id}:${ext||'mp4'}`;
    rememberMediaHistory('episode',{id,name,extension:ext,providerId:currentProvider,poster,seriesId,seriesName,season,episode});
    const idx=iptvEpisodeContext.findIndex(x=>String(x.mediaId)===String(stableId));
    nextIptvEpisode=idx>=0&&idx+1<iptvEpisodeContext.length?iptvEpisodeContext[idx+1]:null;
    const t=await episodeToken(id,ext);
    await playServerMedia(t.playToken,name,stableId,false,poster||'');
  }catch(e){alert(e.message)}
}
async function downloadEpisode(id,ext,name){
  try{const t=await episodeToken(id,ext);await startMediaDownload(t.downloadToken,name)}catch(e){alert(e.message)}
}

async function downloadSeriesBatch(episodes,name){
  if(!episodes?.length){alert('No episodes to download.');return}
  const targets=await storageTargets();
  if(!targets.length){alert('Configure a server-side Storage target first. Batch downloads cannot be sent as multiple browser downloads.');return}
  const box=document.createElement('div');box.id='downloadDestinationSheet';box.className='programActionSheet';
  box.innerHTML=`<div class=programActionCard><button class=dialogClose onclick="$('#downloadDestinationSheet')?.remove()">×</button><span class=kicker>BATCH DOWNLOAD</span><h3>${esc(name)}</h3><p class=muted>${episodes.length} episodes will be added to the persistent download queue.</p><div class=destinationList>${targets.map(t=>`<button class=destinationCard data-target="${escAttr(t.id)}"><b>${t.type==='rclone'?'☁':'▣'} ${esc(t.name)}</b><small>${t.defaultDownload?'Default download target · ':''}${esc(t.type)}</small></button>`).join('')}</div></div>`;
  document.body.appendChild(box);
  box.querySelectorAll('[data-target]').forEach(b=>b.onclick=async()=>{
    const targetId=b.dataset.target;b.disabled=true;b.textContent='Adding to queue…';
    let added=0,failed=0;
    for(const e of episodes){try{const t=await episodeToken(e.id,e.extension);await jpost('/api/downloads/media',{token:t.downloadToken,title:`${e.seriesName||name} - S${e.season}E${e.episode} - ${e.title||'Episode'}`,storageTargetId:targetId});added++}catch{failed++}}
    box.remove();show('downloads');if(failed)alert(`${added} added to queue, ${failed} failed.`);
  });
}

async function startMediaDownload(token,name){
  const targets=await storageTargets();
  const box=document.createElement('div');
  box.id='downloadDestinationSheet';box.className='programActionSheet';
  box.innerHTML=`<div class=programActionCard><button class=dialogClose onclick="$('#downloadDestinationSheet')?.remove()">×</button><span class=kicker>DOWNLOAD</span><h3>${esc(name)}</h3><p class=muted>Choose where to save this media.</p><div class=destinationList>
    <button class="destinationCard deviceDestination" id=downloadDevice><b>↓ This device</b><small>Browser download to your phone, tablet or computer</small></button>
    ${targets.map(t=>`<button class=destinationCard data-target="${escAttr(t.id)}"><b>${t.type==='rclone'?'☁':'▣'} ${esc(t.name)}</b><small>${esc(t.type==='rclone'?'Cloud / rclone':'NAS / mounted path')}</small></button>`).join('')}
  </div>${!targets.length?'<p class=muted>No server-side Storage targets configured. Device download is still available.</p>':''}</div>`;
  document.body.appendChild(box);

  $('#downloadDevice').onclick=()=>{
    box.remove();
    window.location.href=`/api/downloads/device/${encodeURIComponent(token)}?title=${encodeURIComponent(name)}`;
  };
  box.querySelectorAll('[data-target]').forEach(b=>b.onclick=async()=>{
    const targetId=b.dataset.target;box.remove();
    try{await jpost('/api/downloads/media',{token,title:name,storageTargetId:targetId});show('downloads')}catch(e){alert(friendlyError(e))}
  });
}

async function downloadView(filter='all'){
  const [jobs,targets,summary]=await Promise.all([api('/api/downloads'),storageTargets(),api('/api/downloads/summary')]);
  const fmtBytes=n=>n>1073741824?(n/1073741824).toFixed(1)+' GB':n>1048576?(n/1048576).toFixed(1)+' MB':n>1024?(n/1024).toFixed(1)+' KB':n+' B';
  const filtered=filter==='all'?jobs:filter==='active'?jobs.filter(j=>['Queued','Checking','Downloading','Downloading HLS','Uploading'].includes(j.status)):filter==='history'?jobs.filter(j=>['Completed','Failed','Cancelled','Interrupted'].includes(j.status)):jobs.filter(j=>j.status===filter);
  content.innerHTML=`<div class=hero><span class=kicker>DOWNLOADS 2.0</span><h2>Download Manager</h2><p class=muted>Persistent per-user queue, live progress, retry/cancel, batch series downloads, storage usage and history.</p><div class=row><button class=btn id=refreshDl>Refresh</button><button class=btn onclick="downloadView('active')">Active ${summary.active+summary.queued}</button><button class=btn onclick="downloadView('history')">History</button><button class=btn onclick="downloadView('all')">All ${summary.total}</button>${authState.role==='Admin'?'<button class=btn onclick="show(\'admin\')">Storage settings</button>':''}</div></div>
  <div class=statsGrid><div class=stat><b>${summary.queued}</b><span>Queued</span></div><div class=stat><b>${summary.active}</b><span>Active</span></div><div class=stat><b>${summary.completed}</b><span>Completed</span></div><div class=stat><b>${summary.failed}</b><span>Failed/interrupted</span></div><div class=stat><b>${fmtBytes(summary.storedBytes)}</b><span>Local completed data</span></div></div>
  <div class=storageSummary>${targets.length?targets.map(t=>`<span class=storageChip>${t.type==='rclone'?'☁':'▣'} ${esc(t.name)}${t.defaultDownload?' · default':''}</span>`).join(''):'<span class=muted>No server-side Storage targets configured.</span>'}</div>
  ${filter==='history'?'<div class=row><button class="btn danger" id=clearDlHistory>Clear failed/cancelled history</button></div>':''}
  <div class=downloadList>${filtered.length?filtered.map(j=>`<article class=downloadCard><div><h3>${esc(j.title)}</h3><span class="status ${['Failed','Interrupted'].includes(j.status)?'bad':''}">${esc(j.status)}</span></div><div class=progress><div style="width:${j.progress<0?35:Math.max(0,j.progress)}%"></div></div><small>${j.progress<0?'Working…':Math.round(j.progress)+'%'} · ${esc(j.storageTargetName||'')} ${j.fileName?'· '+esc(j.fileName):''}${j.bytes?' · '+fmtBytes(j.bytes):''}</small>${j.error?`<p class=danger>${esc(j.error)}</p>`:''}<div class=row>${j.completed&&j.storageType==='path'?`<a class=btn href="/api/downloads/${j.id}/file">Download copy to device</a>`:''}${['Queued','Checking','Downloading','Downloading HLS','Uploading'].includes(j.status)?`<button class=btn onclick="cancelDownload('${j.id}')">Cancel</button>`:''}${['Failed','Cancelled','Interrupted'].includes(j.status)?`<button class=btn onclick="retryDownload('${j.id}')">Retry</button>`:''}<button class=btn onclick="deleteDownload('${j.id}')">Remove</button></div></article>`).join(''):'<div class=card>No downloads in this view.</div>'}</div>`;
  $('#refreshDl').onclick=()=>downloadView(filter);
  if($('#clearDlHistory'))$('#clearDlHistory').onclick=async()=>{if(confirm('Clear failed, cancelled and interrupted history?')){await api('/api/downloads/history',{method:'DELETE'});downloadView('history')}};
  if(summary.active||summary.queued)setTimeout(()=>{if(current==='downloads')downloadView(filter)},3000);
}
async function deleteDownload(id){if(!confirm('Remove this download and its stored file?'))return;await api('/api/downloads/'+id,{method:'DELETE'});downloadView()}



async function sourcesView(){
  providers=await api('/api/providers').catch(()=>[]);mediaLibraries=await api('/api/media-libraries').catch(()=>[]);
  const cards=[...providers.map(x=>({...x,kind:'iptv'})),...mediaLibraries.map(x=>({...x,kind:x.type}))];
  content.innerHTML=`<div class=hero><span class=kicker>PERSONAL SOURCES</span><h2>My Sources</h2><p class=muted>Every connection on this page belongs only to <b>${esc(authState.user)}</b>. There is no source sharing between users.</p><div class=row><button class=btn onclick="firstLoginGuide({sources:{iptv:${providers.length},plex:${mediaLibraries.filter(x=>x.type==='plex').length},jellyfin:${mediaLibraries.filter(x=>x.type==='jellyfin').length}}},true)">Run setup guide</button></div></div>
   <div class=grid>${cards.map(x=>`<article class=card><span class=kicker>${esc(String(x.kind).toUpperCase())}</span><h3>${esc(x.name)}</h3><p class=muted>${esc(x.host||'Personal source')}</p><div class=row>${x.kind==='iptv'?`<button class=btn onclick="testProvider('${escAttr(x.id)}',this)">Test connection</button><button class=btn onclick="editProvider('${escAttr(x.id)}')">Edit</button><button class="btn danger" onclick="removeProvider('${escAttr(x.id)}')">Remove</button>`:`<button class=btn onclick="testMediaLibrary('${escAttr(x.id)}')">Test connection</button><button class=btn onclick="editMediaLibrary('${escAttr(x.id)}')">Edit</button><button class=btn onclick="chooseMediaLibraries('${escAttr(x.id)}')">Libraries</button><button class="btn danger" onclick="removeMediaLibrary('${escAttr(x.id)}')">Remove</button>`}</div><div id="${x.kind==='iptv'?'ptest-':'mlstat-'}${escAttr(x.id)}" class=muted></div></article>`).join('')||`<div class=card><h3>No personal sources yet</h3><p>Use the setup guide to connect IPTV, Plex or Jellyfin.</p><button class=btn onclick="firstLoginGuide({sources:{iptv:0,plex:0,jellyfin:0}},true)">Start setup</button><button class="btn btnSecondary" onclick="skipOnboarding()">Skip for now</button><button class="btn btnGhost" onclick="neverShowOnboarding()">Never show this guide again</button></div>`}</div>`;
}

async function systemView(){
  content.innerHTML='<div class=card>Loading system information…</div>';
  try{
    const [sys,health,backs]=await Promise.all([
      api('/api/system'),
      api('/api/providers/health'),
      api('/api/system/backups')
    ]);
    const gb=n=>(n/1024/1024/1024).toFixed(1);
    const uptime=Math.floor(sys.uptimeSeconds/3600);
    content.innerHTML=`<div class=hero><span class=kicker>APPLIANCE STATUS</span><h2>MyOnline TV System</h2>
      <p class=muted>Version ${esc(sys.version)} · schema ${sys.dataSchemaVersion} · uptime ${uptime} h</p>
      <div class=row><button class=btn id=createBackup>Create backup</button><button class=btn id=refreshSystem>Refresh</button><button class=btn id=recoverSystem>Run recovery</button><button class=btn id=copyDiag>Copy diagnostics</button></div></div>
      <div class=stats>
        <div class=stat><b>${sys.providers}</b><span>Providers</span></div>
        <div class=stat><b>${sys.downloads}</b><span>Downloaded files</span></div>
        <div class=stat><b>${sys.backups}</b><span>Backups</span></div><div class=stat><b>${sys.activeLiveStreams}</b><span>Live streams</span></div><div class=stat><b>${sys.profiles}</b><span>Profiles</span></div><div class=stat><b>${sys.catalogueCacheFiles||0}</b><span>Catalogue cache files</span></div><div class=stat><b>${((sys.catalogueCacheBytes||0)/1024/1024).toFixed(1)} MB</b><span>Catalogue cache</span></div><div class=stat><b>${(sys.processWorkingSetBytes/1024/1024).toFixed(0)} MB</b><span>App memory</span></div>
      </div>
      <div class=grid>
        <div class=card><h3>Runtime</h3><p>${esc(sys.framework)}</p><p class=muted>${esc(sys.os)}</p><p>FFmpeg: <b>${sys.ffmpeg?'OK':'Missing'}</b></p></div>
        <div class=card><h3>Disk</h3><p><b>${gb(sys.disk.usedBytes)} GB</b> used of ${gb(sys.disk.totalBytes)} GB</p><p>${gb(sys.disk.freeBytes)} GB free</p></div>
      </div>
      <h2>Recovery diagnostics</h2>
      <div class=grid>
        <div class=card><h3>Latest catalogue refresh</h3>${Object.keys(sys.lastCatalogueRefreshes||{}).length?Object.entries(sys.lastCatalogueRefreshes).map(([k,v])=>`<p><b>${esc(k)}</b><br><small>${new Date(v).toLocaleString()}</small></p>`).join(''):'<p class=muted>No catalogue refresh recorded since startup.</p>'}</div>
        <div class=card><h3>Recent errors</h3>${(sys.recentErrors||[]).length?sys.recentErrors.map(e=>`<p><b>${esc(e.area)}</b><br><small>${new Date(e.at).toLocaleString()} · ${esc(e.message)}</small></p>`).join(''):'<p class=muted>No recent tracked errors.</p>'}</div>
      </div>
      <h2>Provider health</h2>
      <div class=downloadList>${health.length?health.map(h=>`<article class=downloadCard><div class=row><span class="healthDot ${h.ok?'ok':'fail'}"></span><h3>${esc(h.name)}</h3></div><p>${esc(h.type)} · ${h.latencyMs} ms</p><small>${esc(h.message)}</small></article>`).join(''):'<div class=card>No providers configured.</div>'}</div>
      <h2>Backups</h2>
      <div class=downloadList>${backs.length?backs.map(b=>`<article class=downloadCard><b>${esc(b.fileName)}</b><small>${(b.sizeBytes/1024).toFixed(1)} KiB · ${new Date(b.created).toLocaleString()}</small><button class=btn onclick='restoreBackup(${JSON.stringify(b.fileName)})'>Restore data</button></article>`).join(''):'<div class=card>No backups yet.</div>'}</div>`;
    $('#createBackup').onclick=async()=>{try{const b=await api('/api/system/backup',{method:'POST'});alert('Backup created: '+b.fileName);systemView()}catch(e){alert(e.message)}};
    $('#refreshSystem').onclick=systemView;$('#recoverSystem').onclick=async()=>{try{const r=await api('/api/system/recover',{method:'POST'});alert(`Recovery complete. Cleaned ${r.cleaned} stale item(s).`);systemView()}catch(e){alert(friendlyError(e))}};$('#copyDiag').onclick=()=>navigator.clipboard?.writeText(JSON.stringify({system:sys,providers:health},null,2)).then(()=>alert('Diagnostics copied.')).catch(()=>alert('Could not copy diagnostics.'));
  }catch(e){content.innerHTML=errorCard(e)}
}

async function restoreBackup(fileName){if(!confirm('Restore data from '+fileName+'? Restart is recommended afterwards.'))return;try{await api('/api/system/restore/'+encodeURIComponent(fileName),{method:'POST'});alert('Restore complete. Restart MyOnline TV when convenient.');systemView()}catch(e){alert(friendlyError(e))}}

let editingProviderId=null, editingUserId=null;


let adminSourceAccess={};




async function featureCompletionView(){
  if(authState.role!=='Admin'){content.innerHTML='<div class=card>Administrator access is required.</div>';return}
  try{
    const data=await api('/api/admin/feature-completion');
    const sum=data.summary||{};
    const features=data.features||[];
    const statusLabel={
      fullyImplemented:'FULLY IMPLEMENTED',
      partial:'PARTIAL',
      foundation:'FOUNDATION',
      missing:'MISSING',
      FullyImplemented:'FULLY IMPLEMENTED',
      Partial:'PARTIAL',
      Foundation:'FOUNDATION',
      Missing:'MISSING',
      0:'FULLY IMPLEMENTED',1:'PARTIAL',2:'FOUNDATION',3:'MISSING'
    };
    const statusClass=x=>{
      const v=String(x);
      if(v==='0'||/FullyImplemented|fullyImplemented/.test(v))return 'ok';
      if(v==='1'||/Partial|partial/.test(v))return 'warn';
      if(v==='2'||/Foundation|foundation/.test(v))return 'info';
      return 'danger';
    };
    const groups=[...new Set(features.map(x=>x.area))];
    content.innerHTML=`
      <div class=hero>
        <span class=kicker>v31.2.0 FEATURE COMPLETION</span>
        <h2>Feature Completion audit</h2>
        <p class=muted>This page distinguishes working features from partial implementations, foundations and missing functionality. It intentionally does not count a contract/model as a finished feature.</p>
      </div>
      <div class=statsGrid>
        <div class=statCard><b>${sum.fullyImplemented??0}</b><small>Fully implemented</small></div>
        <div class=statCard><b>${sum.partial??0}</b><small>Partial</small></div>
        <div class=statCard><b>${sum.foundation??0}</b><small>Foundation</small></div>
        <div class=statCard><b>${sum.missing??0}</b><small>Missing</small></div>
      </div>
      <div class="card ${sum.zeroMandatoryCost?'':'danger'}">
        <h3>Cost policy</h3>
        <p><b>Mandatory MyOnline TV runtime cost: 0 SEK</b></p>
        <p class=muted>Paid AI, metadata, monitoring and automation services are not required by the application.</p>
      </div>
      ${groups.map(area=>`<h2>${esc(area)}</h2><div class=manageList>${
        features.filter(x=>x.area===area).map(x=>{
          const raw=x.status;
          const key=typeof raw==='number'?String(raw):String(raw);
          return `<div class="card featureAuditCard">
            <div class=row><h3>${esc(x.name)}</h3><span class="statusBadge ${statusClass(raw)}">${esc(statusLabel[key]||key)}</span></div>
            <p>${esc(x.evidence||'')}</p>
            <p class=muted><b>Next:</b> ${esc(x.nextAction||'')}</p>
          </div>`;
        }).join('')
      }</div>`).join('')}
    `;
  }catch(e){content.innerHTML=errorCard(e)}
}


let uiUpdateStatus=null;
let uiUpdatePollTimer=null;

function renderUpdateIndicator(status){
  const b=$('#updateIndicator');
  if(!b)return;
  const showIt=authState.role==='Admin' && !!status?.updateAvailable;
  b.classList.toggle('hidden',!showIt);
  if(showIt){
    b.textContent=`↑ Update v${status.latestVersion} available`;
    b.classList.toggle('ready',!!status.uiInstallable&&!!status.workerReady);
  }
}

async function checkUiUpdate(force=false){
  if(authState.role!=='Admin')return null;
  const status=await api(force?'/api/admin/update/check':'/api/admin/update/status',{
    method:force?'POST':'GET',timeoutMs:15000,attempts:1
  });
  uiUpdateStatus=status;
  renderUpdateIndicator(status);
  return status;
}

function updateStateLabel(worker){
  const state=String(worker?.state||'').toLowerCase();
  if(!state)return '';
  return ({queued:'Queued',downloading:'Downloading',installing:'Installing',completed:'Completed',failed:'Failed',idle:'Idle'})[state]||state;
}

async function updateView(){
  if(authState.role!=='Admin'){content.innerHTML='<div class=card>Administrator access is required.</div>';return}
  content.innerHTML=`<div class="updatePage"><div class=updateHero><div><span class=admin2Kicker>SYSTEM UPDATE</span><h1>MyOnline TV Update</h1><p>Checking GitHub for the latest stable release…</p></div></div><div class=card>Loading…</div></div>`;
  let st;
  try{st=await checkUiUpdate(false)}catch(e){content.innerHTML=errorCard(e);return}
  renderUpdateView(st);
}

function renderUpdateView(st){
  const worker=st?.worker||{};
  const workerState=updateStateLabel(worker);
  const available=!!st?.updateAvailable;
  const installable=available&&!!st?.uiInstallable&&!!st?.workerReady;
  const checkError=st?.error?`<div class="updateNotice error">${esc(st.error)}</div>`:'';
  const compat=!st?.uiInstallable&&available?`<div class="updateNotice warning">${esc(st.compatibilityMessage||'This release requires the terminal/Proxmox updater.')}</div>`:'';
  const bridge=!st?.workerReady?`<div class="updateNotice warning">The secure update worker is not installed. Run the normal Proxmox updater once, then UI updates become available.</div>`:'';
  const progress=workerState?`<div class="updateProgress ${String(worker.state||'').toLowerCase()}"><b>${esc(workerState)}</b><span>${esc(worker.message||'')}</span>${worker.targetVersion?`<small>Target v${esc(worker.targetVersion)}</small>`:''}</div>`:'';

  content.innerHTML=`<div class="updatePage">
    <div class=updateHero>
      <div><span class=admin2Kicker>SYSTEM UPDATE</span><h1>MyOnline TV Update</h1><p>Update safely from the latest verified GitHub Release.</p></div>
      <button class="btn btnSecondary" onclick="refreshUpdateView()">Check again</button>
    </div>
    ${checkError}${compat}${bridge}
    <div class=updateVersionGrid>
      <div class=updateVersionCard><small>Installed</small><b>v${esc(st.currentVersion||'?')}</b><span>Current running version</span></div>
      <div class="updateVersionCard ${available?'available':''}"><small>GitHub stable</small><b>${st.latestVersion?'v'+esc(st.latestVersion):'Unknown'}</b><span>${available?'A newer version is available':'You are up to date'}</span></div>
    </div>
    ${progress}
    <div class=card>
      <h3>${available?'Update available':'No update available'}</h3>
      <p>${available?`GitHub has <b>v${esc(st.latestVersion)}</b>. The updater downloads the signed release assets, verifies SHA-256, creates a backup, installs the release, restarts the service and rolls back automatically if health checks fail.`:'Your installed version matches the latest stable GitHub release.'}</p>
      <div class=row>
        ${available?`<button class="btn updateInstallBtn" ${installable?'':'disabled'} onclick="installUiUpdate()">Install v${esc(st.latestVersion)}</button>`:''}
        ${st.releaseUrl?`<button class="btn btnSecondary" onclick="window.open('${escAttr(st.releaseUrl)}','_blank','noopener')">View GitHub release</button>`:''}
      </div>
      ${available&&!installable?'<p class=muted>UI installation is disabled until the release and local worker both pass the safety checks above.</p>':''}
    </div>
    <div class=card><h3>Safety</h3><div class=updateSafetyGrid>
      <span>✓ Admin-only action</span><span>✓ Release metadata validation</span><span>✓ SHA-256 verification</span>
      <span>✓ Pre-update data backup</span><span>✓ Health/readiness verification</span><span>✓ Automatic binary rollback</span>
    </div></div>
  </div>`;
}

async function refreshUpdateView(){
  try{
    const st=await checkUiUpdate(true);
    renderUpdateView(st);
  }catch(e){alert(friendlyError(e))}
}

async function installUiUpdate(){
  const st=uiUpdateStatus||await checkUiUpdate(true);
  if(!st?.updateAvailable)return;
  if(!confirm(`Install MyOnline TV v${st.latestVersion} now?\n\nThe web app will restart and can be unavailable for a short time.`))return;
  try{
    const accepted=await api('/api/admin/update/install',{method:'POST',timeoutMs:20000,attempts:1});
    const target=accepted.targetVersion||st.latestVersion;
    content.innerHTML=`<div class="updatePage"><div class=updateHero><div><span class=admin2Kicker>SYSTEM UPDATE</span><h1>Installing v${esc(target)}</h1><p>The service will restart automatically. Keep this page open.</p></div></div><div class="updateProgress installing"><b>Update queued</b><span>${esc(accepted.message||'Preparing update…')}</span></div></div>`;
    pollUiUpdate(target);
  }catch(e){alert(friendlyError(e));await updateView()}
}

function pollUiUpdate(target){
  if(uiUpdatePollTimer)clearTimeout(uiUpdatePollTimer);
  const started=Date.now();
  const poll=async()=>{
    if(Date.now()-started>5*60*1000){
      if(currentView==='update')content.insertAdjacentHTML('beforeend','<div class="updateNotice warning">Update polling timed out. Refresh the page and check System Update.</div>');
      return;
    }
    try{
      const r=await fetch('/api/admin/update/status',{credentials:'same-origin',cache:'no-store'});
      if(r.ok){
        const st=await r.json();
        uiUpdateStatus=st;renderUpdateIndicator(st);
        if(st.currentVersion===target){
          content.innerHTML=`<div class="updatePage"><div class="updateSuccess"><b>✓ MyOnline TV v${esc(target)} is running</b><span>Update completed successfully. Reloading…</span></div></div>`;
          setTimeout(()=>location.reload(),1800);
          return;
        }
        if(String(st.worker?.state||'').toLowerCase()==='failed'){
          renderUpdateView(st);return;
        }
        if(currentView==='update')renderUpdateView(st);
      }else if(currentView==='update'){
        content.innerHTML=`<div class="updatePage"><div class="updateProgress installing"><b>Restarting service…</b><span>Waiting for MyOnline TV to come back online.</span></div></div>`;
      }
    }catch{
      if(currentView==='update')content.innerHTML=`<div class="updatePage"><div class="updateProgress installing"><b>Restarting service…</b><span>Connection temporarily unavailable. Reconnecting automatically.</span></div></div>`;
    }
    uiUpdatePollTimer=setTimeout(poll,2500);
  };
  poll();
}


async function adminView(){
  if(authState.role!=='Admin'){content.innerHTML='<div class=card>Administrator access is required.</div>';return}

  providers=await api('/api/providers');
  const profiles=await api('/api/admin/profiles');
  const users=await api('/api/admin/users');
  const accessCfg=await api('/api/admin/profile-access');
  const sourceCfg=await api('/api/admin/source-access');
  adminSourceAccess=sourceCfg||{};
  mediaLibraries=await api('/api/media-libraries');
  const adminStorage=await api('/api/admin/storage-targets');
  renderMediaLibraryNav();

  const enabledProviders=providers.filter(x=>x.enabled!==false);
  const enabledLibraries=mediaLibraries.filter(x=>x.enabled!==false);
  const enabledStorage=adminStorage.filter(x=>x.enabled!==false);
  const dvrStorage=adminStorage.find(x=>x.defaultDvr&&x.enabled!==false);
  const downloadStorage=adminStorage.find(x=>x.defaultDownload&&x.enabled!==false);
  const adminUsers=users.filter(x=>x.role==='Admin'&&x.enabled!==false);
  const attention=[];
  if(!enabledProviders.length) attention.push({level:'warning',title:'No IPTV source is active',text:'Add or enable an IPTV provider to use Live TV and Guide.',section:'sources'});
  if(!dvrStorage) attention.push({level:'warning',title:'No default DVR storage',text:'Choose a storage target for recordings.',section:'storage'});
  if(!downloadStorage) attention.push({level:'info',title:'No default download storage',text:'Downloads will use the application default until a target is selected.',section:'storage'});
  if(!adminUsers.length) attention.push({level:'error',title:'No enabled administrator',text:'At least one enabled Admin account is recommended.',section:'users'});

  const status=(ok,label)=>`<span class="admin2Badge ${ok?'ok':'warning'}"><span></span>${esc(label)}</span>`;
  const countCard=(icon,title,value,detail,ok=true,section='overview')=>`
    <button class="admin2StatusCard" type="button" onclick="selectAdminSection('${section}')">
      <div class="admin2StatusIcon">${icon}</div>
      <div class="admin2StatusBody"><small>${esc(title)}</small><b>${esc(String(value))}</b><span>${esc(detail)}</span></div>
      ${status(ok,ok?'OK':'Check')}
    </button>`;

  content.innerHTML=`
  <div class="admin2Shell">
    <div class="admin2Hero">
      <div>
        <span class="admin2Kicker">MYONLINE TV v31.2.0</span>
        <h1>Administration</h1>
        <p>Everything needed to configure, monitor and maintain your media center — without one endless settings page.</p>
      </div>
      <div class="admin2HeroActions">
        <button class=btn onclick="show('diagnostics')">Run diagnostics</button>
        <button class=btn onclick="show('appliance')">Backup & recovery</button>
      </div>
    </div>

    <div class="admin2Nav" role="tablist" aria-label="Administration sections">
      <button class="active" data-admin2-tab="overview" onclick="selectAdminSection('overview')">Overview</button>
      <button data-admin2-tab="sources" onclick="selectAdminSection('sources')">Sources</button>
      <button data-admin2-tab="librarymgmt" onclick="selectAdminSection('librarymgmt');libraryManagementView()">Library management</button>
      <button data-admin2-tab="users" onclick="selectAdminSection('users')">Users & profiles</button>
      <button data-admin2-tab="storage" onclick="selectAdminSection('storage')">Storage</button>
      <button data-admin2-tab="navigation" onclick="selectAdminSection('navigation')">Navigation</button>
      <button data-admin2-tab="system" onclick="selectAdminSection('system')">System</button>
    </div>

    <section class="admin2Panel active" data-admin2-panel="overview">
      <div class="admin2SectionHead"><div><h2>System overview</h2><p>See what is working and what needs your attention.</p></div></div>

      <div class="admin2StatusGrid">
        ${countCard('◉','IPTV',enabledProviders.length,enabledProviders.length===1?'1 active provider':`${enabledProviders.length} active providers`,enabledProviders.length>0,'sources')}
        ${countCard('◆','Media libraries',enabledLibraries.length,enabledLibraries.length?enabledLibraries.map(x=>x.type).join(' · '):'No Plex/Jellyfin configured',true,'sources')}
        ${countCard('●','Users',users.length,`${profiles.length} viewer profile${profiles.length===1?'':'s'}`,users.length>0,'users')}
        ${countCard('▰','Storage',enabledStorage.length,dvrStorage?`DVR → ${dvrStorage.name}`:'DVR target missing',!!dvrStorage,'storage')}
      </div>

      <div class="admin2DashboardGrid">
        <div class="admin2Card">
          <div class="admin2CardHead"><div><h3>Needs attention</h3><p>Configuration items worth checking.</p></div>${status(attention.length===0,attention.length===0?'All good':`${attention.length} item${attention.length===1?'':'s'}`)}</div>
          <div class="admin2AttentionList">
            ${attention.length?attention.map(a=>`<button type="button" class="admin2Attention ${a.level}" onclick="selectAdminSection('${a.section}')"><span class="admin2AttentionMark">${a.level==='error'?'!':a.level==='warning'?'!':'i'}</span><span><b>${esc(a.title)}</b><small>${esc(a.text)}</small></span><span>→</span></button>`).join(''):'<div class="admin2Empty"><b>Everything looks configured.</b><span>No obvious configuration problems were found.</span></div>'}
          </div>
        </div>

        <div class="admin2Card">
          <div class="admin2CardHead"><div><h3>Quick actions</h3><p>Common administration tasks.</p></div></div>
          <div class="admin2QuickGrid">
            <button type=button onclick="selectAdminSection('sources');document.querySelector('#pname')?.focus()">＋ Add IPTV</button>
            <button type=button onclick="selectAdminSection('sources');document.querySelector('#mlname')?.focus()">＋ Add library</button>
            <button type=button onclick="openUserEditor()">＋ Add user</button>
            <button type=button onclick="show('diagnostics')">⌁ Diagnostics</button>
            <button type=button onclick="show('appliance')">▣ Backup</button>
            <button type=button onclick="selectAdminSection('navigation')">☰ Menu layout</button>
          </div>
        </div>
      </div>

      <div class="admin2Card">
        <div class="admin2CardHead"><div><h3>Configured services</h3><p>At-a-glance view of your current setup.</p></div></div>
        <div class="admin2ServiceRows">
          <button onclick="selectAdminSection('sources')"><span class="admin2ServiceIcon">◉</span><span><b>IPTV providers</b><small>${enabledProviders.length} enabled · ${providers.length} configured</small></span>${status(enabledProviders.length>0,enabledProviders.length?'Connected':'Not configured')}<span>›</span></button>
          <button onclick="selectAdminSection('sources')"><span class="admin2ServiceIcon">◆</span><span><b>Plex / Jellyfin</b><small>${enabledLibraries.length} enabled media libraries</small></span>${status(true,enabledLibraries.length?'Ready':'Optional')}<span>›</span></button>
          <button onclick="selectAdminSection('storage')"><span class="admin2ServiceIcon">▰</span><span><b>Storage</b><small>${dvrStorage?`DVR: ${esc(dvrStorage.name)}`:'No DVR default'}${downloadStorage?` · Downloads: ${esc(downloadStorage.name)}`:''}</small></span>${status(!!dvrStorage,dvrStorage?'Ready':'Needs setup')}<span>›</span></button>
          <button onclick="selectAdminSection('users')"><span class="admin2ServiceIcon">●</span><span><b>Accounts & profiles</b><small>${users.length} users · ${profiles.length} profiles</small></span>${status(users.length>0,'Ready')}<span>›</span></button>
        </div>
      </div>
    </section>

    <section class="admin2Panel" data-admin2-panel="sources">
      <div class="admin2SectionHead"><div><h2>Sources</h2><p>IPTV, Plex and Jellyfin are private to the signed-in user. Every user adds and manages their own connections; sources are never shared.</p></div></div>
      <div id=sourceSharingEditor class="admin2Card" style="display:none"></div>

      <div class="admin2Card">
        <div class="admin2CardHead"><div><h3>IPTV providers</h3><p>Credentials stay encrypted on the server and existing passwords are never returned to the browser.</p></div>${status(enabledProviders.length>0,enabledProviders.length?`${enabledProviders.length} active`:'None active')}</div>
        <div class="admin2SourceCards">${providers.map(p=>`
          <div class="admin2SourceCard">
            <div class="admin2SourceTitle"><span class="admin2SourceIcon">◉</span><div><b>${esc(p.name)}</b><small>${esc(p.type)} · ${esc(p.host||'')}</small></div>${status(p.enabled!==false,p.enabled===false?'Disabled':'Configured')}</div>
            <div class="admin2SourceMeta"><span>${p.hasEpg?'✓ EPG configured':'○ No explicit EPG'}</span><span>${p.hasCredentials?'✓ Credentials stored':'○ No credentials'}</span></div>
            <div class="admin2Actions"><button class=btn onclick="editProvider('${p.id}')">Edit</button><button class=btn onclick="testProvider('${p.id}',this)">Test connection</button><button class="btn danger" onclick="removeProvider('${p.id}')">Remove</button></div>
            <div id="ptest-${p.id}" class=muted></div>
          </div>`).join('')||'<div class="admin2Empty"><b>No IPTV providers yet.</b><span>Add one below to enable Live TV and Guide.</span></div>'}
        </div>
      </div>

      <details class="admin2Editor" open>
        <summary><span>Add or edit IPTV provider</span><small>M3U/XMLTV or Xtream-compatible</small></summary>
        <div class="admin2EditorBody">
          <input id=pid type=hidden>
          <div class=formGrid>
            <div class=field><label>Name</label><input id=pname placeholder="My IPTV"></div>
            <div class=field><label>Type</label><select id=ptype><option value=m3u>M3U + XMLTV</option><option value=xtream>Xtream-compatible</option></select></div>
            <div class=field><label>M3U playlist URL</label><input id=purl placeholder="https://.../playlist.m3u"></div>
            <div class=field><label>XMLTV EPG URL</label><input id=pepg placeholder="https://.../epg.xml"></div>
            <div class=field><label>Xtream base URL</label><input id=pbase placeholder="https://provider.example:443"></div>
            <div class=field><label>Username</label><input id=puser autocomplete=off></div>
            <div class=field><label>Password</label><input id=ppass type=password autocomplete=new-password placeholder="Leave blank to keep existing password"></div>
          </div>
          <div class=row><button class=btn id=savep>Add provider</button><button class=btn id=cancelProvider disabled>Cancel edit</button></div>
        </div>
      </details>

      <div class="admin2Card">
        <div class="admin2CardHead"><div><h3>Media libraries</h3><p>Add Plex or Jellyfin without mixing them into IPTV settings.</p></div>${status(true,enabledLibraries.length?`${enabledLibraries.length} enabled`:'Optional')}</div>
        <div class="admin2SourceCards">${mediaLibraries.map(x=>`
          <div class="admin2SourceCard">
            <div class="admin2SourceTitle"><span class="admin2SourceIcon">${String(x.type).toLowerCase()==='plex'?'◆':'△'}</span><div><b>${esc(x.name)}</b><small>${esc(x.type)} · ${esc(x.host||'')}</small></div>${status(x.enabled!==false,x.enabled===false?'Disabled':'Enabled')}</div>
            <div class="admin2Actions"><button class=btn onclick="editMediaLibrary('${x.id}')">Edit</button><button class=btn onclick="testMediaLibrary('${x.id}')">Test connection</button><button class=btn onclick="chooseMediaLibraries('${x.id}')">Libraries</button><button class="btn danger" onclick="removeMediaLibrary('${x.id}')">Remove</button></div>
            <div id="mlstat-${x.id}" class=muted></div>
          </div>`).join('')||'<div class="admin2Empty"><b>No Plex/Jellyfin libraries configured.</b><span>This is optional if you only use IPTV.</span></div>'}
        </div>
      </div>

      <details class="admin2Editor">
        <summary><span>Add or edit media library</span><small>Plex or Jellyfin</small></summary>
        <div class="admin2EditorBody">
          <div class=formGrid>
            <div class=field><label>Name</label><input id=mlname placeholder="Living room Plex"></div>
            <div class=field><label>Type</label><select id=mltype><option value=plex>Plex</option><option value=jellyfin>Jellyfin</option></select></div>
            <div class=field><label>Server URL</label><input id=mlbase placeholder="https://plex.example or http://192.168.x.x:8096"></div>
            <div class=field><label>Token / API key</label><input id=mltoken type=password placeholder="Token/API key"></div>
            <div class=field><label>Status</label><label class=checkline><input id=mlenabled type=checkbox checked> Enabled</label></div>
          </div>
          <div class=row><button class=btn id=mlsave>Add media library</button><button class=btn id=mlcancel disabled>Cancel edit</button></div>
        </div>
      </details>

      <div class="admin2Card">
        <div class="admin2CardHead"><div><h3>Channels & groups</h3><p>Hide groups/channels or assign local display names.</p></div></div>
        <div class=row><select id=manageProvider>${providers.map(p=>`<option value="${p.id}" ${p.id===currentProvider?'selected':''}>${esc(p.name)}</option>`).join('')}</select><button class=btn id=manageChannels ${providers.length?'':'disabled'}>Manage channels</button></div><div id=channelManager></div>
      </div>
    </section>

    <section class="admin2Panel" data-admin2-panel="librarymgmt">
      <div class="admin2SectionHead"><div><h2>Library Management</h2><p>Clean, filter and refresh Live TV, Movies and Series without losing your local preferences.</p></div></div>
      <div class="admin2Card"><div class="admin2CardHead"><div><h3>Provider</h3><p>Choose the IPTV source to manage.</p></div></div><div class=row><select id=lmProvider>${providers.map(p=>`<option value="${p.id}" ${p.id===currentProvider?'selected':''}>${esc(p.name)}</option>`).join('')}</select><button class=btn onclick="libraryManagementView()">Load</button><button class=btn onclick="refreshLiveLibrary(this)">↻ Refresh Live</button></div><div id=lmRefreshStatus class=muted></div></div>
      <div class="libraryMgmtTabs"><button class=active data-lm-tab=groups onclick="lmTab('groups',this)">Groups</button><button data-lm-tab=channels onclick="lmTab('channels',this)">Channels</button><button data-lm-tab=movies onclick="lmTab('movies',this)">Movies</button><button data-lm-tab=series onclick="lmTab('series',this)">Series</button><button data-lm-tab=cleanup onclick="lmTab('cleanup',this)">Cleanup</button></div>
      <div id=libraryManagementBody class=admin2Card><p class=muted>Select a provider to load its library.</p></div>
    </section>

    <section class="admin2Panel" data-admin2-panel="users">
      <div class="admin2SectionHead"><div><h2>Users & profiles</h2><p>Accounts control sign-in; viewer profiles control the viewing experience.</p></div></div>

      <div class="admin2Card">
        <div class="admin2CardHead"><div><h3>User accounts</h3><p>Create, edit, disable and remove sign-in accounts. Every user gets a personal viewer profile automatically.</p></div><button class=btn onclick="openUserEditor()">Add user</button></div>
        <div class="admin2UserList">${users.map(u=>{const ua=accessCfg.userAccess[u.username]||{allowedProfileIds:profiles.map(p=>p.id),defaultProfileId:profiles[0]?.id||'default'};return `
          <div class="admin2UserRow">
            <div class="admin2Avatar">${esc((u.username||'?').slice(0,1).toUpperCase())}</div>
            <div><b>${esc(u.username)}</b><small>${esc(u.role)} · ${u.enabled?'Enabled':'Disabled'}${u.requirePasswordChange?' · Password change required':''} · Profile: ${esc(u.profileName||u.username)}</small></div>
            ${status(u.enabled,u.requirePasswordChange?'Temporary password':u.enabled?'Active':'Disabled')}
            <select multiple id="ua-${u.id}" title="Allowed profiles">${profiles.map(p=>`<option value="${p.id}" ${ua.allowedProfileIds.includes(p.id)?'selected':''}>${esc(p.name)}</option>`).join('')}</select>
            <div class=admin2Actions><button class=btn onclick="saveUserAccess('${escAttr(u.id)}','${escAttr(u.username)}')">Save access</button><button class=btn onclick="editUser('${escAttr(u.id)}')">Edit account</button>${u.username.toLowerCase()!==(authState.user||'').toLowerCase()?`<button class=btn onclick="resetUserPassword('${escAttr(u.id)}','${escAttr(u.username)}')">Reset password</button>`:''}<button class=btn onclick="editProfile('${escAttr(u.profileId||'')}')">Edit profile</button><button class="btn danger" onclick="deleteUser('${escAttr(u.id)}','${escAttr(u.username)}')">Remove</button></div>
          </div>`}).join('')}</div>
      </div>

      <details class="admin2Editor" id=userEditor>
        <summary><span>Add or edit user</span><small>Account, role and password</small></summary>
        <div class="admin2EditorBody">
          <div class=formGrid>
            <div class=field><label>Username</label><input id=auser autocomplete=off></div>
            <div class=field><label>Role</label><select id=arole><option value=User>User</option><option value=Admin>Admin</option></select></div>
            <div class=field><label>Password</label><input id=apass type=password autocomplete=new-password placeholder="Required for new user"><div class=row><button type=button class=btn id=generateUserPassword>Generate</button><button type=button class=btn id=copyUserPassword>Copy</button><button type=button class=btn id=showUserPassword>Show</button></div></div>
            <div class=field><label>Status</label><label class=checkline><input id=aenabled type=checkbox checked> Enabled</label><label class=checkline><input id=arequirechange type=checkbox checked> Require password change on next login</label></div>
          </div>
          <div id=generatedPasswordNotice class=muted></div>
          <div class=row><button class=btn id=saveUser>Add user</button><button class=btn id=cancelUser disabled>Cancel edit</button></div>
        </div>
      </details>

      <div id=userSourceAccessEditor class="admin2Card" style="display:none"></div>

      <div class="admin2Card">
        <div class="admin2CardHead"><div><h3>Viewer profiles</h3><p>Each account has its own profile. The profile name defaults to the username but can be changed.</p></div></div>
        <div class="admin2ProfileGrid">${profiles.map(p=>`<div class="admin2ProfileCard"><span>${esc(p.icon)}</span><div><b>${esc(p.name)}</b><small>${p.ownerUsername?`Owner: ${esc(p.ownerUsername)} · `:''}${p.isKids?'Kids profile':'Standard profile'}</small></div><div class=admin2Actions><button class=btn onclick="editProfile('${escAttr(p.id)}')">Edit</button><button class="btn danger" onclick="deleteProfile('${escAttr(p.id)}')">Remove</button></div></div>`).join('')}</div>
        <div class="admin2InlineForm" id=profileEditor>
          <input id=profileId type=hidden>
          <div class=field><label>Owner</label><select id=profileOwner><option value="">Shared / no owner</option>${users.map(u=>`<option value="${escAttr(u.username)}">${esc(u.username)}</option>`).join('')}</select></div>
          <div class=field><label>Profile name</label><input id=profileName placeholder="Defaults to username"></div>
          <div class=field><label>Icon</label><select id=profileIcon><option>👤</option><option>🧑</option><option>👩</option><option>👨</option><option>🧒</option><option>🎬</option></select></div>
          <label class=checkline><input id=profileKids type=checkbox> Kids profile</label>
          <button class=btn id=addProfile>Add profile</button>
          <button class="btn btnSecondary" id=cancelProfile disabled>Cancel edit</button>
        </div>
      </div>

      <div class="admin2Card"><div class="admin2CardHead"><div><h3>Profile permissions</h3><p>Choose media areas, providers and an optional Kids PIN.</p></div></div><div id=permissionMatrix></div></div>

      <div class="admin2Card admin2Security"><div class="admin2CardHead"><div><h3>Security</h3><p>Passwords use PBKDF2-SHA256 with unique salts. Provider credentials are AES-GCM encrypted at rest.</p></div>${status(true,'Protected')}</div><small>Only administrators can manage users/providers or access system administration.</small></div>
    </section>

    <section class="admin2Panel" data-admin2-panel="storage">
      <div class="admin2SectionHead"><div><h2>Storage</h2><p>Configure where DVR recordings and server-side downloads are stored.</p></div></div>

      <div class="admin2StorageGrid">${adminStorage.map(s=>`
        <div class="admin2StorageCard">
          <div class="admin2SourceTitle"><span class="admin2SourceIcon">▰</span><div><b>${esc(s.name)}</b><small>${esc(s.type)} · ${esc(s.destination)}</small></div>${status(s.enabled!==false,s.enabled===false?'Disabled':'Enabled')}</div>
          <div class="admin2StorageTags">${s.defaultDvr?'<span>DVR default</span>':''}${s.defaultDownload?'<span>Downloads default</span>':''}</div>
          <div class=admin2Actions><button class=btn onclick='editStorageTarget(${JSON.stringify(s)})'>Edit</button><button class=btn onclick="testStorageTarget('${escAttr(s.id)}')">Test</button><button class="btn danger" onclick="removeStorageTarget('${escAttr(s.id)}')">Remove</button></div><div id="ststat-${s.id}" class=muted></div>
        </div>`).join('')||'<div class="admin2Empty"><b>No storage targets configured.</b><span>Add a mounted path/NAS or rclone destination.</span></div>'}</div>

      <details class="admin2Editor" open>
        <summary><span>Add or edit storage target</span><small>Mounted path, NAS or rclone</small></summary>
        <div class="admin2EditorBody">
          <p class=muted>For SMB/NFS, mount the share on the LXC/host and use that path. For cloud, configure the rclone remote in the LXC.</p>
          <input id=stid type=hidden>
          <div class=formGrid>
            <div class=field><label>Name</label><input id=stname placeholder="NAS, OneDrive, Google Drive..."></div>
            <div class=field><label>Type</label><select id=sttype><option value=path>Mounted path / NAS</option><option value=rclone>Cloud via rclone</option></select></div>
            <div class=field><label>Destination</label><input id=stdest placeholder="/mnt/media or myremote:MyOnlineTV"></div>
            <div class=field><label>Status</label><label class=checkline><input id=stenabled type=checkbox checked> Enabled</label></div>
            <div class=field><label class=checkline><input id=stdefaultdvr type=checkbox> Default for DVR</label></div>
            <div class=field><label class=checkline><input id=stdefaultdownload type=checkbox> Default for Downloads</label></div>
          </div>
          <div class=row><button class=btn id=stsave>Add storage target</button><button class=btn id=stcancel disabled>Cancel edit</button></div>
        </div>
      </details>

      <div class="admin2Card"><div class="admin2CardHead"><div><h3>DVR & downloads</h3><p>Current default destinations.</p></div></div>
        <div class="admin2SummaryRows"><div><span>DVR recordings</span><b>${dvrStorage?esc(dvrStorage.name):'Not configured'}</b></div><div><span>Downloads</span><b>${downloadStorage?esc(downloadStorage.name):'Application default'}</b></div></div>
      </div>
    </section>

    <section class="admin2Panel" data-admin2-panel="navigation">
      <div class="admin2SectionHead"><div><h2>Menu & navigation</h2><p>Control which main pages are visible and their order.</p></div></div>
      <div class="admin2Card">
        <div class="admin2NavManager" id=navigationManager>${(navigationConfig?.items||[]).map((x,i)=>`<div class="admin2NavRow" data-nav-id="${escAttr(x.id)}"><span class="admin2Drag">${String(i+1).padStart(2,'0')}</span><b>${esc(navigationLabels[x.id]||x.id)}</b><label class=checkline><input type=checkbox ${x.enabled?'checked':''} ${x.id==='home'||x.id==='admin'?'disabled':''}> Visible</label><div class=row><button class=btn type=button onclick="moveNavigationItem('${escAttr(x.id)}',-1)" aria-label="Move up">↑</button><button class=btn type=button onclick="moveNavigationItem('${escAttr(x.id)}',1)" aria-label="Move down">↓</button></div></div>`).join('')}</div>
        <div class="admin2StickyActions"><span class=muted>Home and Admin are always visible.</span><button class=btn id=saveNavigation>Save menu</button></div>
      </div>
    </section>

    <section class="admin2Panel" data-admin2-panel="system">
      <div class="admin2SectionHead"><div><h2>System</h2><p>Health, diagnostics, backup, recovery and advanced platform information.</p></div></div>
      <div class="admin2ToolGrid">
        <button onclick="show('platform')"><span>▣</span><div><b>System overview</b><small>Platform status, configured services and capabilities.</small></div><i>→</i></button>
        <button onclick="show('diagnostics')"><span>⌁</span><div><b>Diagnostics</b><small>FFmpeg, FFprobe, rclone, storage, providers and disk space.</small></div><i>→</i></button>
        <button onclick="show('appliance')"><span>◫</span><div><b>Backup & recovery</b><small>Health, backup, restore and appliance maintenance.</small></div><i>→</i></button>
        <button onclick="show('completion')"><span>✓</span><div><b>Feature completion</b><small>Audited status of implemented, partial and planned features.</small></div><i>→</i></button>
        <button onclick="show('update')"><span>↑</span><div><b>System Update</b><small>Check GitHub and install verified updates from the UI.</small></div><i id="adminUpdateArrow">→</i></button>
      </div>
      <div class="admin2Card admin2Security"><div class="admin2CardHead"><div><h3>Security baseline</h3><p>Credentials stay server-side. Passwords are salted and provider secrets are encrypted at rest.</p></div>${status(true,'Secure')}</div></div>
    </section>
  </div>`;

  const pm=$('#permissionMatrix');
  pm.innerHTML=profiles.map(p=>{
    const pol=accessCfg.policies[p.id]||{live:true,movies:true,series:true,downloads:true,allowedProviderIds:[]};
    return `<div class="admin2PermissionRow">
      <div><b>${esc(p.icon)} ${esc(p.name)}</b><small>${p.isKids?'Kids profile':'Viewer profile'}</small></div>
      <div class="admin2PermissionChecks">
        <label><input type=checkbox id="pl-${p.id}" ${pol.live!==false?'checked':''}> Live/Guide</label>
        <label><input type=checkbox id="pm-${p.id}" ${pol.movies!==false?'checked':''}> Movies</label>
        <label><input type=checkbox id="ps-${p.id}" ${pol.series!==false?'checked':''}> Series</label>
        <label><input type=checkbox id="pd-${p.id}" ${pol.downloads!==false?'checked':''}> Downloads</label>
      </div>
      <select multiple id="pp-${p.id}" title="Allowed IPTV providers">${providers.map(x=>`<option value="${x.id}" ${(pol.allowedProviderIds||[]).includes(x.id)?'selected':''}>${esc(x.name)}</option>`).join('')}</select>
      <input id="pin-${p.id}" type=password placeholder="New Kids PIN">
      <button class=btn onclick="saveProfilePolicy('${p.id}')">Save</button>
    </div>`;
  }).join('');

  $('#saveNavigation').onclick=saveNavigationManager;
  $('#manageChannels').onclick=manageChannels;
  $('#addProfile').onclick=saveAdminProfile;
  $('#cancelProfile').onclick=resetProfileEditor;
  $('#stsave').onclick=saveStorageTarget;$('#stcancel').onclick=()=>adminView();
  $('#mlsave').onclick=saveMediaLibrary;$('#mlcancel').onclick=()=>{editingMediaLibraryId=null;adminView()};
  $('#saveUser').onclick=saveAdminUser;
  $('#generateUserPassword').onclick=generateUserPassword;
  $('#copyUserPassword').onclick=()=>copyText($('#apass').value,'Password copied.');
  $('#showUserPassword').onclick=()=>{const f=$('#apass'),show=f.type==='password';f.type=show?'text':'password';$('#showUserPassword').textContent=show?'Hide':'Show'};
  $('#cancelUser').onclick=()=>{editingUserId=null;openUserEditor()};
  $('#savep').onclick=saveProvider;
  $('#cancelProvider').onclick=()=>{editingProviderId=null;adminView()};
}

function selectAdminSection(id){
  document.querySelectorAll('[data-admin2-tab]').forEach(x=>x.classList.toggle('active',x.dataset.admin2Tab===id));
  document.querySelectorAll('[data-admin2-panel]').forEach(x=>x.classList.toggle('active',x.dataset.admin2Panel===id));
  try{sessionStorage.setItem('myonline-admin-section',id)}catch{}
  document.querySelector('.admin2Shell')?.scrollIntoView({behavior:'smooth',block:'start'});
}

function editStorageTarget(s){
  $('#stid').value=s.id||'';$('#stname').value=s.name||'';$('#sttype').value=s.type||'path';$('#stdest').value=s.destination||'';
  $('#stdefaultdvr').checked=!!s.defaultDvr;$('#stdefaultdownload').checked=!!s.defaultDownload;$('#stenabled').checked=s.enabled!==false;
  $('#stsave').textContent='Save storage target';$('#stcancel').disabled=false;$('#stname').scrollIntoView({behavior:'smooth',block:'center'});
}
async function saveStorageTarget(){
  const body={id:$('#stid').value||'',name:$('#stname').value,type:$('#sttype').value,destination:$('#stdest').value,
    defaultDvr:$('#stdefaultdvr').checked,defaultDownload:$('#stdefaultdownload').checked,enabled:$('#stenabled').checked};
  try{await jpost('/api/admin/storage-targets',body);adminView()}catch(e){alert(friendlyError(e))}
}
async function testStorageTarget(id){
  const box=$('#ststat-'+id);if(box)box.textContent='Testing…';
  try{const r=await jpost('/api/admin/storage-targets/'+encodeURIComponent(id)+'/test',{});if(box)box.textContent=r.message||'OK'}catch(e){if(box)box.textContent=friendlyError(e)}
}
async function removeStorageTarget(id){
  if(!confirm('Remove this storage target? Existing files are not deleted.'))return;
  try{await api('/api/admin/storage-targets/'+encodeURIComponent(id),{method:'DELETE'});adminView()}catch(e){alert(friendlyError(e))}
}


function openUserEditor(){
  selectAdminSection('users');
  const d=$('#userEditor');if(d)d.open=true;
  editingUserId=null;
  $('#auser').value='';
  $('#arole').value='User';
  $('#aenabled').checked=true;
  $('#arequirechange').checked=true;
  $('#apass').value='';$('#apass').type='password';
  $('#apass').placeholder='Required for new user';
  if($('#generatedPasswordNotice'))$('#generatedPasswordNotice').textContent='';
  $('#saveUser').textContent='Add user';
  $('#cancelUser').disabled=true;
  setTimeout(()=>$('#auser')?.focus(),40);
}

function resetProfileEditor(){
  $('#profileId').value='';
  $('#profileOwner').value='';
  $('#profileName').value='';
  $('#profileIcon').value='👤';
  $('#profileKids').checked=false;
  $('#addProfile').textContent='Add profile';
  $('#cancelProfile').disabled=true;
}

async function editProfile(id){
  if(!id){alert('No personal profile is assigned yet. Reload Admin and try again.');return}
  const rows=await api('/api/profiles');
  const p=rows.find(x=>x.id===id);if(!p)return;
  selectAdminSection('users');
  $('#profileId').value=p.id||'';
  $('#profileOwner').value=p.ownerUsername||'';
  $('#profileName').value=p.name||'';
  $('#profileIcon').value=p.icon||'👤';
  $('#profileKids').checked=!!p.isKids;
  $('#addProfile').textContent='Save profile';
  $('#cancelProfile').disabled=false;
  $('#profileEditor')?.scrollIntoView({behavior:'smooth',block:'center'});
  setTimeout(()=>$('#profileName')?.focus(),40);
}

async function saveAdminProfile(){
  const owner=$('#profileOwner').value||'';
  const typed=($('#profileName').value||'').trim();
  const name=typed||(owner||'Profile');
  try{
    await jpost('/api/profiles',{
      id:$('#profileId').value||null,
      name,
      isKids:$('#profileKids').checked,
      icon:$('#profileIcon').value,
      ownerUsername:owner||null
    });
    resetProfileEditor();
    const profiles=await api('/api/admin/profiles');
    await adminView();
    selectAdminSection('users');
  }catch(e){alert(friendlyError(e))}
}

async function editUser(id){
  const users=await api('/api/admin/users');
  const u=users.find(x=>x.id===id);if(!u)return;
  editingUserId=id;
  selectAdminSection('users');
  const d=$('#userEditor');if(d)d.open=true;
  $('#auser').value=u.username;$('#arole').value=u.role;$('#aenabled').checked=u.enabled;$('#arequirechange').checked=u.requirePasswordChange===true;$('#apass').value='';$('#apass').type='password';
  $('#apass').placeholder='Leave blank to keep current password';
  if($('#generatedPasswordNotice'))$('#generatedPasswordNotice').textContent='';
  $('#saveUser').textContent='Save user';$('#cancelUser').disabled=false;$('#auser').focus();
}

async function generateUserPassword(){
  try{
    const r=await jpost('/api/admin/password/generate',{});
    $('#apass').value=r.password||'';$('#apass').type='text';$('#arequirechange').checked=true;
    $('#showUserPassword').textContent='Hide';
    if($('#generatedPasswordNotice'))$('#generatedPasswordNotice').textContent='Generated password is shown once here. Copy it before saving or leaving this form.';
    $('#apass').focus();$('#apass').select();
  }catch(e){alert(friendlyError(e))}
}

async function resetUserPassword(id,username){
  if(!confirm(`Reset password for ${username}? A new temporary password will be generated and the user must change it at next login.`))return;
  try{
    const r=await jpost('/api/admin/users/'+encodeURIComponent(id)+'/reset-password',{});
    try{await navigator.clipboard.writeText(r.password||'')}catch{}
    prompt(`Temporary password for ${username} (shown once; it has also been copied when clipboard access is available):`,r.password||'');
    await adminView();selectAdminSection('users');
  }catch(e){alert(friendlyError(e))}
}

async function saveAdminUser(){
  try{
    const body={id:editingUserId||'',username:$('#auser').value,password:$('#apass').value,role:$('#arole').value,enabled:$('#aenabled').checked,requirePasswordChange:$('#arequirechange').checked};
    await jpost('/api/admin/users',body);editingUserId=null;await adminView();
  }catch(e){alert(friendlyError(e))}
}

async function deleteUser(id,username){
  if(username.toLowerCase()===(authState.user||'').toLowerCase()){alert('You cannot remove the account you are signed in with.');return}
  if(!confirm('Remove user '+username+'?'))return;
  try{await api('/api/admin/users/'+encodeURIComponent(id),{method:'DELETE'});adminView()}catch(e){alert(friendlyError(e))}
}

async function editProvider(id){
  try{
    const p=await api('/api/providers/'+encodeURIComponent(id)+'/edit');
    editingProviderId=id;
    // My Sources has no Admin editor controls. Open its dedicated IPTV editor instead.
    if(currentView==='sources'||!$('#pname')){await openPersonalIptvEditor(id,p);return}
    $('#pid').value=p.id;$('#pname').value=p.name;$('#ptype').value=p.type;
    $('#purl').value=p.playlistUrl||'';$('#pepg').value=p.epgUrl||'';$('#pbase').value=p.baseUrl||'';
    $('#puser').value=p.username||'';$('#ppass').value='';
    $('#ppass').placeholder=p.passwordStored?'Leave blank to keep existing password':'Password';
    $('#savep').textContent='Save provider';$('#cancelProvider').disabled=false;
    $('#pname').scrollIntoView({behavior:'smooth',block:'center'});$('#pname').focus();
  }catch(e){alert(friendlyError(e))}
}

let personalSourceEditorProviderId=null;
let personalEditorEpoch=0,personalItemEpoch=0;
let cataloguePrefs={hiddenVodCategories:[],hiddenVodItems:[],hiddenSeriesCategories:[],hiddenSeriesItems:[]};

async function openPersonalIptvEditor(id,prefetched=null){
  try{
    const p=prefetched||await api('/api/providers/'+encodeURIComponent(id)+'/edit');
    personalSourceEditorProviderId=id;currentProvider=id;
    content.innerHTML=`<div class=hero><span class=kicker>IPTV MANAGER 2.0</span><h2>Edit ${esc(p.name)}</h2><p class=muted>Change the connection and choose exactly which Live TV groups/channels, Movies and Series are visible.</p><div class=row><button class=btn onclick="sourcesView()">← My Sources</button></div></div>
    <div class="sourceEditTabs iptvManagerTabs" aria-label="Source settings">
      <button class="btn active" data-source-tab=overview onclick="showPersonalSourceTab('overview',this)">Dashboard</button>
      <button class=btn data-source-tab=connection onclick="showPersonalSourceTab('connection',this)">Connection</button>
      <button class=btn data-source-tab=live onclick="showPersonalSourceTab('live',this)">Live TV</button>
      ${p.type==='xtream'?`<button class=btn data-source-tab=vod onclick="showPersonalSourceTab('vod',this)">Movies</button><button class=btn data-source-tab=series onclick="showPersonalSourceTab('series',this)">Series</button><button class=btn data-source-tab=rules onclick="showPersonalSourceTab('rules',this)">Smart Filters</button>`:''}
    </div>
    <section id=personalSourcePanel class="card sourceConfigPanel"></section>`;
    window._personalProvider=p;await showPersonalSourceTab('overview',document.querySelector('[data-source-tab=overview]'));
  }catch(e){alert(friendlyError(e))}
}

async function showPersonalSourceTab(tab,button){
  ++personalEditorEpoch;
  document.querySelectorAll('[data-source-tab]').forEach(x=>{x.classList.toggle('active',x===button);x.setAttribute('aria-pressed',String(x===button))});
  const p=window._personalProvider,box=$('#personalSourcePanel');if(!p||!box)return;
  if(tab==='overview'){await renderIptvManagerOverview();return}
  if(tab==='rules'){renderIptvSmartFilters();return}
  if(tab==='connection'){
    box.innerHTML=`<h3>Connection</h3><div class=grid2><div class=field><label>Name</label><input id=srcName value="${escAttr(p.name)}"></div><div class=field><label>Type</label><select id=srcType disabled><option>${esc(p.type)}</option></select></div></div>
      ${p.type==='m3u'?`<div class=field><label>M3U URL</label><input id=srcPlaylist value="${escAttr(p.playlistUrl||'')}"></div><div class=field><label>EPG URL</label><input id=srcEpg value="${escAttr(p.epgUrl||'')}"></div>`:`<div class=field><label>Xtream server URL</label><input id=srcBase value="${escAttr(p.baseUrl||'')}"></div><div class=grid2><div class=field><label>Username</label><input id=srcUser value="${escAttr(p.username||'')}"></div><div class=field><label>Password</label><input id=srcPass type=password placeholder="${p.passwordStored?'Leave blank to keep existing password':'Password'}"></div></div>`}
      <div class=row><button class=btn onclick=savePersonalIptvConnection()>Save connection</button><button class=btn onclick="testProvider('${escAttr(p.id)}',this)">Test connection</button></div><div id="ptest-${escAttr(p.id)}" class=muted></div>`;
    return;
  }
  if(tab==='live'){await renderPersonalLiveVisibility();return}
  if(tab==='vod'||tab==='series'){await renderPersonalCatalogueVisibility(tab);return}
}

async function savePersonalIptvConnection(){
  const p=window._personalProvider;if(!p)return;
  const body={id:p.id,name:$('#srcName').value,type:p.type,playlistUrl:p.type==='m3u'?$('#srcPlaylist').value:'',epgUrl:p.type==='m3u'?$('#srcEpg').value:'',baseUrl:p.type==='xtream'?$('#srcBase').value:'',username:p.type==='xtream'?$('#srcUser').value:'',password:p.type==='xtream'?$('#srcPass').value:'',keepExistingConnection:false,keepExistingPassword:p.type==='xtream'&&!$('#srcPass').value};
  try{await jpost('/api/providers',body);window._personalProvider=await api('/api/providers/'+encodeURIComponent(p.id)+'/edit');alert('IPTV source saved.')}catch(e){alert(friendlyError(e))}
}

async function renderPersonalLiveVisibility(){
  const box=$('#personalSourcePanel'),epoch=++personalEditorEpoch,id=personalSourceEditorProviderId;box.innerHTML='<p class=muted>Loading Live TV groups and channels…</p>';
  try{currentProvider=id;const all=await api('/api/channels/'+encodeURIComponent(id)+'?includeHidden=true');const prefs=await api('/api/channel-preferences/'+encodeURIComponent(id));if(!box.isConnected||epoch!==personalEditorEpoch)return;channelPrefs={hiddenGroups:prefs.hiddenGroups||[],hiddenChannels:prefs.hiddenChannels||[],aliases:prefs.aliases||{}};const groups=[...new Set(all.map(c=>c.group).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
    const adultGroups=groups.filter(lmIsAdultGroup),adultChannels=all.filter(c=>lmIsAdultGroup(c.group));
    box.innerHTML=`<div class=sectionHead><div><h3>Live TV visibility</h3><p class=muted>Changes save immediately. Hiding a group also hides its channels; individual choices are preserved.</p></div><button class=btn onclick=resetPersonalLiveVisibility()>Show all</button></div><div class=obSelectionSummary id=personalLiveSummary aria-live=polite></div><div class=sourceSaveStatus role=status></div><div class=sourceLiveGrid><section class=sourceConfigSection><div class=iptvStats><b>${groups.length}</b> groups · <b>${all.length}</b> channels loaded · <b>${adultGroups.length}</b> Adult (18+) groups · <b>${adultChannels.length}</b> Adult channels</div><div class=iptvFilterToolbar><input id=personalGroupSearch aria-label="Search groups" placeholder="Search groups…" oninput=filterPersonalLiveGroups()><select id=personalGroupFilter aria-label="Group visibility filter" onchange=filterPersonalLiveGroups()><option value=all>All groups</option><option value=adult>Adult (18+)</option><option value=active>Active only</option><option value=inactive>Inactive only</option></select><button class="btn danger" onclick=personalSetAdultGroups(true)>Enable Adult (18+)</button><button class=btn onclick=personalSetAdultGroups(false)>Disable Adult</button><button class=btn onclick=refreshPersonalLiveDiagnostics()>Reload Live TV</button></div><div id=personalAdultDiagnostic class=muted>${adultGroups.length?`Detected Adult groups: ${adultGroups.map(esc).join(', ')}`:'No Adult (18+) groups detected in the loaded channel catalogue.'}</div><div class=obPickerHead><div><h4>Groups</h4><small id=personalGroupMatchCount class=muted></small></div><div class=obBulkActions><button class=btn onclick=personalSetVisibleGroups(true)>Select matches</button><button class=btn onclick=personalSetVisibleGroups(false)>Uncheck matches</button><button class=btn onclick=personalClearGroupFilters()>Clear filter</button></div></div><div class=manageList id=personalGroupList>${groups.map(g=>`<label data-personal-group-row data-name="${escAttr(g.toLowerCase())}" data-adult="${lmIsAdultGroup(g)?'true':'false'}"><input data-personal-group value="${escAttr(g)}" type=checkbox ${channelPrefs.hiddenGroups.includes(g)?'':'checked'} onchange='personalLiveChanged(this,"group")'> ${esc(g)} ${lmIsAdultGroup(g)?'<span class="adultGroupBadge">18+</span>':''}</label>`).join('')||'<span class=muted>No groups found.</span>'}</div></section><section class=sourceConfigSection><div class=obPickerHead><div><h4>Channels</h4><small id=personalChannelMatchCount class=muted></small></div><div class=obBulkActions><button class=btn onclick=personalSetAllChannels(true)>Show matches</button><button class=btn onclick=personalSetAllChannels(false)>Hide matches</button></div></div><div class=iptvFilterToolbar><input id=sourceLiveSearch aria-label="Search channels" placeholder="Search channels" oninput=filterPersonalLiveChannels()><select id=personalChannelGroup aria-label="Channel group" onchange=filterPersonalLiveChannels()><option value="">All groups</option>${groups.map(g=>`<option value="${escAttr(g)}">${esc(g)}</option>`).join('')}</select><select id=personalChannelFilter aria-label="Channel visibility" onchange=filterPersonalLiveChannels()><option value=all>All channels</option><option value=active>Visible</option><option value=inactive>Hidden</option></select></div><div id=sourceLiveChannels class=manageList>${all.map(c=>personalLiveChannelRow(c)).join('')}</div></section></div>`;window._personalLiveChannels=all;personalLiveSummary();
    filterPersonalLiveGroups();filterPersonalLiveChannels();
  }catch(e){if(box.isConnected&&epoch===personalEditorEpoch)box.innerHTML=errorCard(e)}
}
function personalLiveChannelRow(c){return `<label class=manageChannel data-source-search="${escAttr((channelName(c)+' '+(c.group||'')).toLowerCase())}" data-channel-group="${escAttr(c.group||'')}"><input data-personal-channel value="${escAttr(c.key)}" type=checkbox ${channelPrefs.hiddenChannels.includes(c.key)?'':'checked'} onchange='personalLiveChanged(this,"channel")'><span><b>${esc(channelName(c))}</b><small>${esc(c.group||'Ungrouped')}</small><small class=channelVisibilityBadge></small></span></label>`}
function filterPersonalLiveChannels(){
  const q=($('#sourceLiveSearch')?.value||'').trim().toLowerCase(),group=$('#personalChannelGroup')?.value||'',mode=$('#personalChannelFilter')?.value||'all';
  const hiddenGroups=new Set([...document.querySelectorAll('[data-personal-group]')].filter(x=>!x.checked).map(x=>x.value));
  let shown=0,total=0;
  document.querySelectorAll('#sourceLiveChannels [data-source-search]').forEach(row=>{
    total++;const checked=row.querySelector('input').checked,groupHidden=hiddenGroups.has(row.dataset.channelGroup),visible=checked&&!groupHidden;
    row.querySelector('.channelVisibilityBadge').textContent=groupHidden?'Group hidden':visible?'Visible':'Hidden';
    row.hidden=!row.dataset.sourceSearch.includes(q)||(group&&row.dataset.channelGroup!==group)||(mode==='active'&&!visible)||(mode==='inactive'&&visible);if(!row.hidden)shown++;
  });
  const count=$('#personalChannelMatchCount');if(count)count.textContent=`${shown} of ${total} channels shown`;
}
function filterPersonalLiveGroups(){const q=($('#personalGroupSearch')?.value||'').trim().toLowerCase(),mode=$('#personalGroupFilter')?.value||'all';let shown=0,total=0;document.querySelectorAll('[data-personal-group-row]').forEach(row=>{total++;const cb=row.querySelector('[data-personal-group]'),adult=row.dataset.adult==='true',match=(!q||(row.dataset.name||'').includes(q))&&(mode==='all'||(mode==='adult'&&adult)||(mode==='active'&&cb?.checked)||(mode==='inactive'&&!cb?.checked));row.hidden=!match;row.style.display=match?'':'none';if(match)shown++});const count=$('#personalGroupMatchCount');if(count)count.textContent=`${shown} of ${total} groups shown`}
function personalClearGroupFilters(){const q=$('#personalGroupSearch'),f=$('#personalGroupFilter');if(q)q.value='';if(f)f.value='all';filterPersonalLiveGroups()}
async function personalSetVisibleGroups(checked){const boxes=[...document.querySelectorAll('[data-personal-group-row]:not([hidden]) [data-personal-group]')];await personalSaveLiveMatches('group',boxes,checked)}
async function personalSetAdultGroups(active){if(active&&!confirm('Enable all detected Adult (18+) groups for this IPTV provider?'))return;try{const r=await jpost('/api/providers/'+encodeURIComponent(personalSourceEditorProviderId)+'/adult-groups',{active});alert(`${r.groups||0} Adult (18+) group(s) ${active?'enabled':'disabled'}.`);await renderPersonalLiveVisibility()}catch(e){alert(friendlyError(e))}}
async function refreshPersonalLiveDiagnostics(){const el=$('#personalAdultDiagnostic');if(el)el.textContent='Reloading provider Live TV catalogue…';try{await api('/api/providers/'+encodeURIComponent(personalSourceEditorProviderId)+'/refresh-live-preview',{method:'POST',timeoutMs:60000,attempts:1});await renderPersonalLiveVisibility()}catch(e){if(el)el.textContent='Reload failed: '+friendlyError(e)}}
async function setPersonalLiveGroup(group,hidden){await jpost('/api/channel-preferences/'+encodeURIComponent(personalSourceEditorProviderId)+'/group',{group,hidden});await loadChannelPrefs()}
async function setPersonalLiveChannel(key,hidden){await jpost('/api/channel-preferences/'+encodeURIComponent(personalSourceEditorProviderId)+'/channel',{channelKey:key,hidden,alias:channelPrefs.aliases?.[key]??null});await loadChannelPrefs()}
async function resetPersonalLiveVisibility(){if(!confirm('Show all Live TV groups and channels again, including hidden Adult (18+) groups?'))return;try{await jpost('/api/channel-preferences/'+encodeURIComponent(personalSourceEditorProviderId)+'/bulk',{hiddenGroups:[],hiddenChannels:[]});await renderPersonalLiveVisibility()}catch(e){alert(friendlyError(e))}}
function personalLiveSummary(){
  const gs=[...document.querySelectorAll('[data-personal-group]')],cs=[...document.querySelectorAll('[data-personal-channel]')],hidden=new Set(gs.filter(x=>!x.checked).map(x=>x.value)),visible=cs.filter(x=>x.checked&&!hidden.has(x.closest('[data-channel-group]')?.dataset.channelGroup)).length;
  if($('#personalLiveSummary'))$('#personalLiveSummary').textContent=`${gs.filter(x=>x.checked).length} of ${gs.length} groups visible · ${visible} of ${cs.length} channels visible`;
}
async function personalBulkSave(){const gs=[...document.querySelectorAll('[data-personal-group]')],cs=[...document.querySelectorAll('[data-personal-channel]')];await jpost('/api/channel-preferences/'+encodeURIComponent(personalSourceEditorProviderId)+'/bulk',{groupScope:gs.map(x=>x.value),channelScope:cs.map(x=>x.value),hiddenGroups:gs.filter(x=>!x.checked).map(x=>x.value),hiddenChannels:cs.filter(x=>!x.checked).map(x=>x.value)});await loadChannelPrefs();personalLiveSummary()}
async function personalSetAllGroups(checked){document.querySelectorAll('[data-personal-group]').forEach(x=>x.checked=checked);await personalBulkSave()}
async function personalSetAllChannels(checked){
  await personalSaveLiveMatches('channel',[...document.querySelectorAll('#sourceLiveChannels [data-source-search]:not([hidden]) [data-personal-channel]')],checked)
}
async function sourceSaveChanges(path,body,boxes,previous,refresh){
  const panel=$('#personalSourcePanel'),epoch=personalEditorEpoch,status=panel?.querySelector('.sourceSaveStatus'),disabled=[...document.querySelectorAll('#personalSourcePanel button,#personalSourcePanel input,#personalSourcePanel select,[data-source-tab]')].filter(x=>!x.disabled),focus=document.activeElement;
  disabled.forEach(x=>x.disabled=true);if(status)status.textContent='Saving…';
  let ok=false;
  try{const saved=await jpost(path,body);ok=true;if(panel.isConnected&&epoch===personalEditorEpoch&&saved){if(path.includes('/channel-preferences/'))channelPrefs={hiddenGroups:saved.hiddenGroups||[],hiddenChannels:saved.hiddenChannels||[],aliases:saved.aliases||{}};else cataloguePrefs={hiddenVodCategories:[],hiddenVodItems:[],hiddenSeriesCategories:[],hiddenSeriesItems:[],...saved}}}
  catch(e){boxes.forEach((box,i)=>box.checked=previous[i]);if(status)status.textContent='Not saved: '+friendlyError(e)}
  finally{disabled.forEach(x=>x.disabled=false)}
  if(panel.isConnected&&epoch===personalEditorEpoch){if(ok&&status)status.textContent='Saved';refresh?.();if(focus?.isConnected&&!focus.hidden&&focus.offsetParent!==null)focus.focus({preventScroll:true})}
  return ok;
}
async function personalSaveLiveMatches(scope,boxes,checked){
  if(!boxes.length)return;
  if(!confirm(`${checked?'Show':'Hide'} ${boxes.length} matching ${scope==='group'?'group(s)':'channel(s)'}?`))return;
  const previous=boxes.map(x=>x.checked);boxes.forEach(x=>x.checked=checked);
  await personalWriteLive(scope,boxes,previous)
}
async function personalLiveChanged(box,scope){await personalWriteLive(scope,[box],[!box.checked])}
async function personalWriteLive(scope,boxes,previous){
  const body=scope==='group'?{groupScope:boxes.map(x=>x.value),hiddenGroups:boxes.filter(x=>!x.checked).map(x=>x.value)}:{channelScope:boxes.map(x=>x.value),hiddenChannels:boxes.filter(x=>!x.checked).map(x=>x.value)};
  await sourceSaveChanges('/api/channel-preferences/'+encodeURIComponent(personalSourceEditorProviderId)+'/bulk',body,boxes,previous,()=>{personalLiveSummary();filterPersonalLiveGroups();filterPersonalLiveChannels()});
}
async function loadCataloguePrefs(){
  try{cataloguePrefs=await api('/api/catalogue-preferences/'+encodeURIComponent(personalSourceEditorProviderId))}catch{cataloguePrefs={}}
  cataloguePrefs.hiddenVodCategories=cataloguePrefs.hiddenVodCategories||[];cataloguePrefs.hiddenVodItems=cataloguePrefs.hiddenVodItems||[];cataloguePrefs.hiddenSeriesCategories=cataloguePrefs.hiddenSeriesCategories||[];cataloguePrefs.hiddenSeriesItems=cataloguePrefs.hiddenSeriesItems||[];
}
async function renderPersonalCatalogueVisibility(kind){
  const box=$('#personalSourcePanel'),label=kind==='vod'?'Movies':'Series',id=personalSourceEditorProviderId,epoch=++personalEditorEpoch;
  box.innerHTML=`<p class=muted>Loading ${label.toLowerCase()} groups…</p>`;
  try{
    const [prefs,cats]=await Promise.all([api('/api/catalogue-preferences/'+encodeURIComponent(id)),api(`/api/${kind}/${encodeURIComponent(id)}/categories?includeHidden=true`,{timeoutMs:30000})]);
    if(!box.isConnected||epoch!==personalEditorEpoch)return;
    cataloguePrefs={hiddenVodCategories:[],hiddenVodItems:[],hiddenSeriesCategories:[],hiddenSeriesItems:[],...prefs};
    const hidden=kind==='vod'?cataloguePrefs.hiddenVodCategories:cataloguePrefs.hiddenSeriesCategories;
    window._iptvCatalogueCategories=cats;
    window._iptvCatalogueKind=kind;
    box.innerHTML=`<div class=iptvManagerHead><div><span class=kicker>UNIFIED IPTV FILTER</span><h3>${label} visibility</h3><p class=muted>Exactly like Live TV: checked = visible. Uncheck groups or individual titles you do not want to see.</p></div><div class=iptvManagerHeadActions><button class=btn onclick="iptvExportFilters()">Export</button><button class=btn onclick="iptvImportFilters()">Import</button><button class=btn onclick="resetPersonalCatalogueVisibility('${kind}')">Show all</button></div></div>
      <div class=iptvStats id=iptvCatalogueStats></div><div class=sourceSaveStatus role=status></div>
      <div class=iptvFilterToolbar>
        <input id=iptvCategorySearch aria-label="Search categories" placeholder="Search ${label.toLowerCase()} groups…" oninput="iptvFilterCategories(this.value)">
        <label class=checkline><input id=iptvShowHidden type=checkbox onchange="iptvFilterCategories($('#iptvCategorySearch').value)"> Hidden only</label>
        <button class=btn onclick="iptvSetAllCategories('${kind}',true)">Select all</button>
        <button class=btn onclick="iptvSetAllCategories('${kind}',false)">Uncheck all</button>
        <button class=btn onclick="iptvSelectCategoryMatches('${kind}',true)">Select matches</button>
        <button class=btn onclick="iptvSelectCategoryMatches('${kind}',false)">Uncheck matches</button>
      </div>
      <div class="manageList iptvCategoryList" id=iptvCategoryList>${cats.map(c=>iptvCategoryRow(kind,c,!hidden.includes(String(c.id)))).join('')||'<span class=muted>No categories found.</span>'}</div>
      <div class=iptvItemManager>
        <div class=sectionHead><div><h4>${label}</h4><p class=muted>Choose a group, then fine-tune individual titles.</p></div></div>
        <div class=iptvFilterToolbar><select id=sourceCatalogueCategory aria-label="Choose title category" onchange="loadPersonalCatalogueItems('${kind}',this.value)"><option value="">Choose group/category…</option>${cats.map(c=>`<option value="${escAttr(c.id)}">${esc(c.name)}</option>`).join('')}</select></div>
        <div id=sourceCatalogueItems class=manageList><span class=muted>Choose a group to manage individual titles.</span></div>
      </div>`;
    iptvCatalogueSummary(kind);
  }catch(e){if(box.isConnected&&epoch===personalEditorEpoch)box.innerHTML=errorCard(e)}
}
function iptvCategoryRow(kind,c,visible){
  const id=String(c.id),name=c.name||c.categoryName||id;
  return `<label class=iptvCategoryRow data-iptv-category data-filter="${escAttr(name.toLowerCase())}" data-visible="${visible?'1':'0'}"><input data-iptv-category-check value="${escAttr(id)}" type=checkbox ${visible?'checked':''} onchange="iptvCatalogueCategoryChanged('${kind}',this)"> <span><b>${esc(name)}</b><small>${visible?'Visible':'Hidden'}</small></span></label>`;
}
function iptvFilterCategories(q){
  q=(q||'').trim().toLowerCase();const hiddenOnly=$('#iptvShowHidden')?.checked;
  document.querySelectorAll('[data-iptv-category]').forEach(row=>{const cb=row.querySelector('input'),match=!q||row.dataset.filter.includes(q),hidden=!cb.checked;row.hidden=!match||(hiddenOnly&&!hidden)});
}
function iptvCatalogueSummary(kind){
  const rows=[...document.querySelectorAll('[data-iptv-category-check]')],visible=rows.filter(x=>x.checked).length;
  const el=$('#iptvCatalogueStats');if(el)el.innerHTML=`<div><b>${rows.length}</b><small>groups</small></div><div><b>${visible}</b><small>visible</small></div><div><b>${rows.length-visible}</b><small>hidden</small></div><div><b>${kind==='vod'?'Movies':'Series'}</b><small>filter scope</small></div>`;
}
async function iptvCatalogueCategoryChanged(kind,cb){await iptvSaveCategorySelection(kind,[cb],[!cb.checked])}
async function iptvSaveCategorySelection(kind,boxes,previous){
  const body={kind,categoryScope:boxes.map(x=>x.value),hiddenCategories:boxes.filter(x=>!x.checked).map(x=>x.value)};
  await sourceSaveChanges('/api/catalogue-preferences/'+encodeURIComponent(personalSourceEditorProviderId)+'/bulk',body,boxes,previous,()=>{
    document.querySelectorAll('[data-iptv-category]').forEach(row=>{const cb=row.querySelector('input');row.dataset.visible=cb.checked?'1':'0';row.querySelector('small').textContent=cb.checked?'Visible':'Hidden'});
    iptvCatalogueSummary(kind);iptvFilterCategories($('#iptvCategorySearch')?.value);iptvItemSummary()
  })
}
async function iptvSetAllCategories(kind,checked){
  await iptvBulkSelection(kind,checked,[...document.querySelectorAll('[data-iptv-category-check]')],iptvSaveCategorySelection,'categories')
}
async function iptvSelectCategoryMatches(kind,checked){
  await iptvBulkSelection(kind,checked,[...document.querySelectorAll('[data-iptv-category]:not([hidden]) [data-iptv-category-check]')],iptvSaveCategorySelection,'matching categories')
}
async function loadPersonalCatalogueItems(kind,categoryId){
  const box=$('#sourceCatalogueItems'),epoch=++personalItemEpoch,tabEpoch=personalEditorEpoch,id=personalSourceEditorProviderId;if(!box)return;if(!categoryId){box.innerHTML='<span class=muted>Choose a group to manage individual titles.</span>';return}
  box.innerHTML='<span class=muted>Loading…</span>';
  try{
    const [prefs,rows]=await Promise.all([api('/api/catalogue-preferences/'+encodeURIComponent(id)),api(`/api/${kind}/${encodeURIComponent(id)}/items?categoryId=${encodeURIComponent(categoryId)}&includeHidden=true`,{timeoutMs:120000,attempts:1})]);
    if(!box.isConnected||epoch!==personalItemEpoch||tabEpoch!==personalEditorEpoch)return;
    cataloguePrefs={hiddenVodCategories:[],hiddenVodItems:[],hiddenSeriesCategories:[],hiddenSeriesItems:[],...prefs};
    const hidden=kind==='vod'?cataloguePrefs.hiddenVodItems:cataloguePrefs.hiddenSeriesItems;
    window._iptvCatalogueItems=rows;
    box.innerHTML=`<div class=iptvFilterToolbar><input id=sourceCatalogueSearch aria-label="Search titles" placeholder="Search titles…" oninput=filterPersonalCatalogueItems(this.value)><label class=checkline><input id=iptvItemsHiddenOnly type=checkbox onchange="filterPersonalCatalogueItems($('#sourceCatalogueSearch').value)"> Hidden only</label><button class=btn onclick="iptvSetVisibleItems('${kind}',true)">Show this category</button><button class=btn onclick="iptvSetVisibleItems('${kind}',false)">Hide this category’s titles</button><button class=btn onclick="iptvSetMatchedItems('${kind}',true)">Select matches</button><button class=btn onclick="iptvSetMatchedItems('${kind}',false)">Uncheck matches</button></div><div class=iptvItemStats id=iptvItemStats aria-live=polite></div><div class=sourceTitleRows>`+
      rows.map(x=>{const id=String(x.id),visible=!hidden.includes(id),name=x.name||x.title||id;return `<label class=manageChannel data-iptv-item data-source-search="${escAttr((name+' '+(x.year||'')).toLowerCase())}"><input data-iptv-item-check value="${escAttr(id)}" type=checkbox ${visible?'checked':''} onchange="iptvItemChanged('${kind}',this)"> <span><b>${esc(name)}</b><small>${esc(x.year||'')} · ${visible?'Visible':'Hidden'}</small></span></label>`}).join('')+'</div>';
    iptvItemSummary();
  }catch(e){if(box.isConnected&&epoch===personalItemEpoch&&tabEpoch===personalEditorEpoch)box.innerHTML=errorCard(e)}
}
function filterPersonalCatalogueItems(q){q=(q||'').toLowerCase();const hiddenOnly=$('#iptvItemsHiddenOnly')?.checked;document.querySelectorAll('#sourceCatalogueItems [data-iptv-item]').forEach(x=>{const cb=x.querySelector('[data-iptv-item-check]');x.hidden=(!x.dataset.sourceSearch.includes(q))||(hiddenOnly&&cb.checked)})}
function iptvItemSummary(){
  const x=[...document.querySelectorAll('[data-iptv-item-check]')],v=x.filter(i=>i.checked).length,cat=$('#sourceCatalogueCategory')?.value,category=[...document.querySelectorAll('[data-iptv-category-check]')].find(i=>i.value===cat);
  if($('#iptvItemStats'))$('#iptvItemStats').textContent=`${v} of ${x.length} titles selected · ${x.length-v} hidden${category&&!category.checked?' · Category hidden (titles will remain hidden)':''}`;
}
async function iptvItemChanged(kind,cb){await iptvSaveItemSelection(kind,[cb],[!cb.checked])}
async function iptvSaveItemSelection(kind,boxes,previous){
  const body={kind,itemScope:boxes.map(x=>x.value),hiddenItems:boxes.filter(x=>!x.checked).map(x=>x.value)};
  await sourceSaveChanges('/api/catalogue-preferences/'+encodeURIComponent(personalSourceEditorProviderId)+'/bulk',body,boxes,previous,()=>{
    document.querySelectorAll('[data-iptv-item]').forEach(row=>{const cb=row.querySelector('input'),label=row.querySelector('small');label.textContent=(label.textContent.split(' · ')[0]||'')+' · '+(cb.checked?'Visible':'Hidden')});
    iptvItemSummary();filterPersonalCatalogueItems($('#sourceCatalogueSearch')?.value)
  })
}
async function iptvSetVisibleItems(kind,checked){
  await iptvBulkSelection(kind,checked,[...document.querySelectorAll('[data-iptv-item-check]')],iptvSaveItemSelection,'titles in this category')
}
async function iptvSetMatchedItems(kind,checked){
  await iptvBulkSelection(kind,checked,[...document.querySelectorAll('[data-iptv-item]:not([hidden]) [data-iptv-item-check]')],iptvSaveItemSelection,'matching titles')
}
async function iptvBulkSelection(kind,checked,boxes,save,label){
  if(!boxes.length||!confirm(`${checked?'Show':'Hide'} ${boxes.length} ${label}?`))return;
  const previous=boxes.map(x=>x.checked);boxes.forEach(x=>x.checked=checked);await save(kind,boxes,previous)
}
async function setCatalogueCategory(kind,categoryId,hidden){await jpost('/api/catalogue-preferences/'+encodeURIComponent(personalSourceEditorProviderId)+'/category',{kind,categoryId,hidden});await loadCataloguePrefs()}
async function setCatalogueItem(kind,itemId,hidden){await jpost('/api/catalogue-preferences/'+encodeURIComponent(personalSourceEditorProviderId)+'/item',{kind,itemId,hidden});await loadCataloguePrefs()}
async function resetPersonalCatalogueVisibility(kind){if(!confirm(`Show all ${kind==='vod'?'movies':'series'} again?`))return;await jpost('/api/catalogue-preferences/'+encodeURIComponent(personalSourceEditorProviderId)+'/reset',{kind});await renderPersonalCatalogueVisibility(kind)}

function iptvRuleStorageKey(){return `myonline-iptv-rules-${privateScope()}-${personalSourceEditorProviderId}`}
function iptvLoadRules(){try{return JSON.parse(localStorage.getItem(iptvRuleStorageKey())||'[]')}catch{return []}}
function iptvSaveRules(rules){localStorage.setItem(iptvRuleStorageKey(),JSON.stringify(rules))}
function renderIptvSmartFilters(){
  const box=$('#personalSourcePanel'),rules=iptvLoadRules();
  box.innerHTML=`<div class=iptvManagerHead><div><span class=kicker>SMART FILTERS</span><h3>Automatic group rules</h3><p class=muted>Create simple rules and apply them to Live TV, Movies or Series. Rules are stored per IPTV provider.</p></div></div>
  <div class="card iptvRuleBuilder"><select id=iptvRuleScope><option value=all>All</option><option value=live>Live TV</option><option value=vod>Movies</option><option value=series>Series</option></select><select id=iptvRuleAction><option value=show>Show</option><option value=hide>Hide</option></select><select id=iptvRuleMatch><option value=contains>contains</option><option value=starts>starts with</option><option value=ends>ends with</option></select><input id=iptvRuleText placeholder="e.g. Sweden, Sport, Adult, 4K"><button class=btn onclick=iptvAddRule()>Add rule</button></div>
  <div class=iptvPresetRow><button class=btn onclick="iptvAddPreset('nordic')">+ Nordic</button><button class=btn onclick="iptvAddPreset('sports')">+ Sports</button><button class=btn onclick="iptvAddPreset('kids')">+ Kids</button><button class=btn onclick="iptvAddPreset('hideadult')">Hide Adult</button></div>
  <div id=iptvRulesList class=manageList>${rules.map((r,i)=>`<div class=manageChannel><span><b>${esc(r.action.toUpperCase())} ${esc(r.scope)}</b><small>${esc(r.match)} "${esc(r.text)}"</small></span><button class=btn onclick="iptvDeleteRule(${i})">Remove</button></div>`).join('')||'<span class=muted>No smart filters yet.</span>'}</div>
  <div class=row><button class="btn primaryBtn" onclick=iptvApplyRules()>Apply rules now</button><button class=btn onclick=iptvExportFilters()>Export filters</button><button class=btn onclick=iptvImportFilters()>Import filters</button></div>`;
}
function iptvAddRule(){const text=$('#iptvRuleText').value.trim();if(!text)return;const r=iptvLoadRules();r.push({scope:$('#iptvRuleScope').value,action:$('#iptvRuleAction').value,match:$('#iptvRuleMatch').value,text});iptvSaveRules(r);renderIptvSmartFilters()}
function iptvDeleteRule(i){const r=iptvLoadRules();r.splice(i,1);iptvSaveRules(r);renderIptvSmartFilters()}
function iptvAddPreset(name){const p={nordic:[['all','show','contains','Sweden'],['all','show','contains','Nordic']],sports:[['all','show','contains','Sport']],kids:[['all','show','contains','Kids']],hideadult:[['all','hide','contains','Adult']]};const r=iptvLoadRules();(p[name]||[]).forEach(x=>r.push({scope:x[0],action:x[1],match:x[2],text:x[3]}));iptvSaveRules(r);renderIptvSmartFilters()}
function iptvRuleMatches(name,r){name=(name||'').toLowerCase();const q=(r.text||'').toLowerCase();return r.match==='starts'?name.startsWith(q):r.match==='ends'?name.endsWith(q):name.includes(q)}
async function iptvApplyRules(){
  const rules=iptvLoadRules();if(!rules.length){alert('Add at least one rule first.');return}
  const id=personalSourceEditorProviderId;
  try{
    const live=await api('/api/channels/'+encodeURIComponent(id)),groups=[...new Set(live.map(x=>x.group).filter(Boolean))];
    await loadChannelPrefs();let hiddenLive=new Set(channelPrefs.hiddenGroups);
    for(const r of rules.filter(x=>x.scope==='all'||x.scope==='live'))for(const g of groups)if(iptvRuleMatches(g,r)){if(r.action==='hide')hiddenLive.add(g);else hiddenLive.delete(g)}
    await jpost('/api/channel-preferences/'+encodeURIComponent(id)+'/bulk',{hiddenGroups:[...hiddenLive],hiddenChannels:channelPrefs.hiddenChannels||[]});
    for(const kind of ['vod','series']){
      const cats=await api(`/api/${kind}/${encodeURIComponent(id)}/categories?includeHidden=true`),pref=await api('/api/catalogue-preferences/'+encodeURIComponent(id));
      const current=kind==='vod'?pref.hiddenVodCategories:pref.hiddenSeriesCategories,hidden=new Set(current||[]);
      for(const r of rules.filter(x=>x.scope==='all'||x.scope===kind))for(const c of cats)if(iptvRuleMatches(c.name||'',r)){if(r.action==='hide')hidden.add(String(c.id));else hidden.delete(String(c.id))}
      await jpost('/api/catalogue-preferences/'+encodeURIComponent(id)+'/bulk',{kind,hiddenCategories:[...hidden]});
    }
    alert('Smart filters applied to Live TV, Movies and Series.');
    await renderIptvManagerOverview();
  }catch(e){alert(friendlyError(e))}
}
async function renderIptvManagerOverview(){
  const box=$('#personalSourcePanel'),p=window._personalProvider,id=personalSourceEditorProviderId,epoch=++personalEditorEpoch;box.innerHTML='<p class=muted>Loading IPTV Manager…</p>';
  try{
    currentProvider=id;const [live,syncDiag,mp]=await Promise.all([api('/api/channels/'+encodeURIComponent(id)),api('/api/providers/'+encodeURIComponent(id)+'/sync-diagnostics').catch(()=>null),api('/api/catalogue-preferences/'+encodeURIComponent(id))]);const cp=await api('/api/channel-preferences/'+encodeURIComponent(id));
    let vod=[],series=[];if(p?.type==='xtream'){[vod,series]=await Promise.all([api(`/api/vod/${encodeURIComponent(id)}/categories?includeHidden=true`),api(`/api/series/${encodeURIComponent(id)}/categories?includeHidden=true`)])}
    if(!box.isConnected||epoch!==personalEditorEpoch)return;
    channelPrefs={hiddenGroups:cp.hiddenGroups||[],hiddenChannels:cp.hiddenChannels||[],aliases:cp.aliases||{}};cataloguePrefs={hiddenVodCategories:[],hiddenVodItems:[],hiddenSeriesCategories:[],hiddenSeriesItems:[],...mp};
    const liveGroups=[...new Set(live.map(x=>x.group).filter(Boolean))],visibleChannels=live.filter(x=>!channelPrefs.hiddenGroups.includes(x.group)&&!channelPrefs.hiddenChannels.includes(x.key)).length;
    const adultGroups=liveGroups.filter(lmIsAdultGroup),adultChannels=live.filter(x=>lmIsAdultGroup(x.group));
    box.innerHTML=`<div class=iptvManagerHead><div><span class=kicker>IPTV MANAGER</span><h3>${esc(p?.name||'IPTV')} content control</h3><p class=muted>One place to decide what is visible in Live TV, Guide, Movies and Series.</p></div><div class=iptvManagerHeadActions><button class=btn onclick=iptvExportFilters()>Export</button><button class=btn onclick=iptvImportFilters()>Import</button></div></div>
    <div class=iptvDashboard>
      <button onclick="showPersonalSourceTab('live',document.querySelector('[data-source-tab=live]'))"><b>${visibleChannels}/${live.length}</b><span>Live channels</span><small>${liveGroups.filter(g=>!channelPrefs.hiddenGroups.includes(g)).length}/${liveGroups.length} groups visible</small></button>
      <button onclick="showPersonalSourceTab('live',document.querySelector('[data-source-tab=live]'))"><b>${adultGroups.length}</b><span>Adult (18+) groups</span><small>${adultChannels.length} channels · explicit opt-in</small></button>
      ${p?.type==='xtream'?`<button onclick="showPersonalSourceTab('vod',document.querySelector('[data-source-tab=vod]'))"><b>${vod.filter(c=>!cataloguePrefs.hiddenVodCategories.includes(String(c.id))).length}/${vod.length}</b><span>Movie groups</span><small>${cataloguePrefs.hiddenVodCategories.length} hidden</small></button><button onclick="showPersonalSourceTab('series',document.querySelector('[data-source-tab=series]'))"><b>${series.filter(c=>!cataloguePrefs.hiddenSeriesCategories.includes(String(c.id))).length}/${series.length}</b><span>Series groups</span><small>${cataloguePrefs.hiddenSeriesCategories.length} hidden</small></button>`:''}
      <button onclick="showPersonalSourceTab('rules',document.querySelector('[data-source-tab=rules]'))"><b>${iptvLoadRules().length}</b><span>Smart rules</span><small>Automatic filtering</small></button>
    </div>
    <div class="card iptvManagerSync"><div class=sectionHead><div><h4>Provider sync</h4><p class=muted>${syncDiag?`${esc(syncDiag.mode||'manual')} · ${syncDiag.recentFailures||0} recent failures`:'Sync status unavailable'}</p></div><div class=row><button class=btn onclick="previewPersonalIptvChanges(this)">Preview changes</button><button class="btn primaryBtn" onclick="reloadPersonalIptv(this)">↻ Reload Live TV</button><button class=btn onclick="openIptvSyncDiagnostics()">Diagnostics</button></div></div><div id=personalIptvSyncResult class=muted></div></div>
    <div class="card iptvHelp"><h4>Fast filtering examples</h4><div class=iptvExamples><button onclick="iptvQuickRule('all','show','Sweden')">Show Sweden</button><button onclick="iptvQuickRule('all','show','Sport')">Show Sport</button><button onclick="iptvQuickRule('all','hide','Adult')">Hide Adult</button><button onclick="iptvQuickRule('live','show','4K')">Show Live 4K</button><button onclick="iptvQuickRule('vod','show','Kids')">Show Kids Movies</button><button onclick="iptvQuickRule('series','show','Nordic')">Show Nordic Series</button></div><p class=muted>Tip: use Search + “Uncheck matches” when you want manual control; use Smart Filters when the provider refreshes its groups often.</p></div>`;
  }catch(e){if(box.isConnected&&epoch===personalEditorEpoch)box.innerHTML=errorCard(e)}
}
async function previewPersonalIptvChanges(btn){const id=personalSourceEditorProviderId,box=$('#personalIptvSyncResult');if(!id)return;btn&&(btn.disabled=true);if(box)box.textContent='Comparing current library with provider…';try{const r=await jpost('/api/providers/'+encodeURIComponent(id)+'/refresh-live-preview',{});if(box)box.innerHTML=`<b>Preview:</b> +${r.added} new · ~${r.updated} updated · −${r.removed} removed · ${r.unchanged} unchanged · ${r.total} total`;}catch(e){if(box)box.textContent=friendlyError(e)}finally{btn&&(btn.disabled=false)}}
async function reloadPersonalIptv(btn){const id=personalSourceEditorProviderId,box=$('#personalIptvSyncResult');if(!id||!confirm('Reload Live TV from this provider? Existing visibility choices are preserved.'))return;btn&&(btn.disabled=true);try{const r=await jpost('/api/providers/'+encodeURIComponent(id)+'/refresh-live',{});if(box)box.innerHTML=`<b>Reload complete:</b> +${r.added} new · ~${r.updated} updated · −${r.removed} removed · ${r.unchanged} unchanged`;await renderIptvManagerOverview()}catch(e){if(box)box.textContent=friendlyError(e)}finally{btn&&(btn.disabled=false)}}
async function openIptvSyncDiagnostics(){const id=personalSourceEditorProviderId,box=$('#personalIptvSyncResult');if(!id||!box)return;box.textContent='Loading sync diagnostics…';try{const d=await api('/api/providers/'+encodeURIComponent(id)+'/sync-diagnostics'),rows=d.history||[];box.innerHTML=`<div class=lmSyncDiag><b>Sync diagnostics</b><small>${esc(d.mode||'manual')} · every ${d.intervalHours||24}h · ${d.recentFailures||0} recent failures</small><div class=manageList>${rows.slice(0,10).map(x=>`<div><b>${x.ok?'✓':'!'} ${new Date(x.at).toLocaleString()} · ${esc(x.trigger||'sync')}</b><small>${x.ok?`+${x.added} · ~${x.updated} · −${x.removed} · ${x.unchanged} unchanged`:esc(x.error||'Sync failed')}</small></div>`).join('')||'<span class=muted>No sync history yet.</span>'}</div></div>`}catch(e){box.textContent=friendlyError(e)}}

function iptvQuickRule(scope,action,text){const r=iptvLoadRules();r.push({scope,action,match:'contains',text});iptvSaveRules(r);showPersonalSourceTab('rules',document.querySelector('[data-source-tab=rules]'))}
async function iptvExportFilters(){
  try{await loadChannelPrefs();await loadCataloguePrefs();const data={version:1,providerId:personalSourceEditorProviderId,exported:new Date().toISOString(),live:{hiddenGroups:channelPrefs.hiddenGroups||[],hiddenChannels:channelPrefs.hiddenChannels||[]},movies:{hiddenCategories:cataloguePrefs.hiddenVodCategories||[],hiddenItems:cataloguePrefs.hiddenVodItems||[]},series:{hiddenCategories:cataloguePrefs.hiddenSeriesCategories||[],hiddenItems:cataloguePrefs.hiddenSeriesItems||[]},rules:iptvLoadRules()};const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=`iptv-filters-${personalSourceEditorProviderId}.json`;a.click();URL.revokeObjectURL(a.href)}catch(e){alert(friendlyError(e))}
}
function iptvImportFilters(){const i=document.createElement('input');i.type='file';i.accept='.json,application/json';i.onchange=async()=>{try{const data=JSON.parse(await i.files[0].text());await jpost('/api/channel-preferences/'+encodeURIComponent(personalSourceEditorProviderId)+'/bulk',{hiddenGroups:data.live?.hiddenGroups||[],hiddenChannels:data.live?.hiddenChannels||[]});await jpost('/api/catalogue-preferences/'+encodeURIComponent(personalSourceEditorProviderId)+'/bulk',{kind:'vod',hiddenCategories:data.movies?.hiddenCategories||[],hiddenItems:data.movies?.hiddenItems||[],replaceItems:true});await jpost('/api/catalogue-preferences/'+encodeURIComponent(personalSourceEditorProviderId)+'/bulk',{kind:'series',hiddenCategories:data.series?.hiddenCategories||[],hiddenItems:data.series?.hiddenItems||[],replaceItems:true});iptvSaveRules(data.rules||[]);alert('IPTV filters imported.');await renderIptvManagerOverview()}catch(e){alert('Could not import filters: '+friendlyError(e))}};i.click()}

async function saveProvider(){
  const p={id:editingProviderId||'',name:$('#pname').value,type:$('#ptype').value,playlistUrl:$('#purl').value,epgUrl:$('#pepg').value,baseUrl:$('#pbase').value,username:$('#puser').value,password:$('#ppass').value,keepExistingConnection:false,keepExistingPassword:!!editingProviderId&&!$('#ppass').value};
  try{await jpost('/api/providers',p);editingProviderId=null;providers=await api('/api/providers');await adminView()}catch(e){alert(friendlyError(e))}
}


async function deleteProfile(id){if(!confirm('Remove this viewer profile?'))return;try{await api('/api/profiles/'+encodeURIComponent(id),{method:'DELETE'});profiles=await api('/api/profiles');if(currentProfile===id){currentProfile=profiles[0].id;localStorage.setItem('myonline-profile:'+userScope(),currentProfile)}renderProfileBadge();adminView()}catch(e){alert(friendlyError(e))}}

async function manageChannels(){
  currentProvider=$('#manageProvider').value;await loadChannelPrefs();const box=$('#channelManager');box.innerHTML='<p class=muted>Loading…</p>';
  try{channels=await api('/api/channels/'+encodeURIComponent(currentProvider));const groups=[...new Set(channels.map(c=>c.group).filter(Boolean))].sort();
    box.innerHTML=`<h4>Groups</h4><div class=manageList>${groups.map(g=>`<label><input type=checkbox ${channelPrefs.hiddenGroups.includes(g)?'checked':''} onchange='manageGroup(${JSON.stringify(g)},this.checked)'> Hide ${esc(g)}</label>`).join('')}</div><h4>Channels</h4><div class=manageList>${channels.slice(0,3000).map(c=>`<div class=manageChannel><label><input type=checkbox ${channelPrefs.hiddenChannels.includes(c.key)?'checked':''} onchange='manageHidden(${JSON.stringify(c.key)},this.checked)'> Hide</label><span>${esc(c.name)}</span><input value="${escAttr(channelPrefs.aliases?.[c.key]||'')}" placeholder="Local name" onchange='manageAlias(${JSON.stringify(c.key)},this.value)'></div>`).join('')}</div><button class=btn onclick=resetChannelPrefs()>Reset channel settings</button>`;
  }catch(e){box.innerHTML=errorCard(e)}
}
async function manageGroup(group,hidden){await jpost('/api/channel-preferences/'+encodeURIComponent(currentProvider)+'/group',{group,hidden});await loadChannelPrefs()}
async function manageHidden(key,hidden){await jpost('/api/channel-preferences/'+encodeURIComponent(currentProvider)+'/channel',{channelKey:key,hidden,alias:channelPrefs.aliases?.[key]??null});await loadChannelPrefs()}
async function manageAlias(key,alias){await jpost('/api/channel-preferences/'+encodeURIComponent(currentProvider)+'/channel',{channelKey:key,hidden:channelPrefs.hiddenChannels.includes(key),alias});await loadChannelPrefs()}
async function resetChannelPrefs(){if(!confirm('Reset all channel settings?'))return;await api('/api/channel-preferences/'+encodeURIComponent(currentProvider)+'/reset',{method:'POST'});await manageChannels()}

async function testProvider(id,button){
  const box=$('#ptest-'+id);
  if(box)box.textContent='Testing provider…';
  if(button)button.disabled=true;
  try{
    const r=await api('/api/providers/'+encodeURIComponent(id)+'/test');
    let details='';
    if(r.type==='xtream'){
      const a=r.auth||{},l=r.live||{};
      details=`Auth: ${a.statusCode??'-'} ${a.message||''}; Live: ${l.statusCode??'-'} ${l.message||''}`;
    }else{
      const p=r.playlist||{};details=`Playlist: ${p.statusCode??'-'} ${p.message||''}`;
    }
    if(box){box.className=r.ok?'muted':'danger';box.textContent=(r.ok?'OK · ':'Failed · ')+details+` · ${r.latencyMs} ms`;}
  }catch(e){if(box){box.className='danger';box.textContent=e.message}}
  finally{if(button)button.disabled=false}
}

async function removeProvider(id){if(!confirm('Remove this provider?'))return;await api('/api/providers/'+id,{method:'DELETE'});providers=await api('/api/providers');if(currentProvider===id)currentProvider=null;adminView()}

function noProvider(){return '<div class=card>No IPTV provider configured. Open Settings and add one.</div>'}
function errorCard(e){return `<div class="card danger"><b>Error</b><p>${esc(friendlyError(e))}</p><button class=btn onclick="show(currentView)">Retry</button></div>`}
function esc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function escAttr(s){return esc(s)}

// v0.7.0 catalogue cache
const CATALOG_CACHE_PREFIX='myonline-catalog-v1:';
function catalogueCacheKey(kind,provider,category){return `${CATALOG_CACHE_PREFIX}${privateScope()}:${kind}:${provider}:${category||'all'}`}
function readCatalogueCache(key,maxAgeMs=10*60*1000){
  try{const x=JSON.parse(sessionStorage.getItem(key)||'null');return x&&Date.now()-x.saved<maxAgeMs?x.items:null}catch{return null}
}
function writeCatalogueCache(key,items){
  try{sessionStorage.setItem(key,JSON.stringify({saved:Date.now(),items}))}catch{}
}

// v0.7.0 player cleanup
window.addEventListener('pagehide',()=>destroyPlayer());
window.addEventListener('beforeunload',()=>destroyPlayer());

// v0.7.0 movie favourites
function mediaFavKey(){return `myonline-media-favourites-v2:${privateScope()}`}
function getMediaFavs(){try{return JSON.parse(localStorage.getItem(mediaFavKey())||'[]')}catch{return []}}
function isMediaFav(type,id){return getMediaFavs().some(x=>x.type===type&&String(x.id)===String(id))}
function toggleMediaFav(type,item){
  let rows=getMediaFavs().filter(x=>!(x.type===type&&String(x.id)===String(item.id)));
  if(!isMediaFav(type,item.id))rows.unshift({type,id:String(item.id),name:item.name,poster:item.poster||'',providerId:currentProvider});
  localStorage.setItem(mediaFavKey(),JSON.stringify(rows.slice(0,500)));
  const enabled=rows.some(x=>x.type===type&&String(x.id)===String(item.id));
  syncProfileMediaState(`${type}:${item.id}`,{title:item.name||item.title||String(item.id),kind:type,watched:isMediaWatched(`${type}:${item.id}`),favourite:enabled,poster:item.poster||'',positionSeconds:0}).catch(()=>{});
  if(type==='movie')filterMedia();else filterSeries();
}

// v0.7.0 watch history
function historyKey(){return `myonline-media-history-v2:${privateScope()}`}
function getMediaHistory(){try{return JSON.parse(localStorage.getItem(historyKey())||'[]')}catch{return []}}
function rememberMediaHistory(type,item){
  let rows=getMediaHistory().filter(x=>!(x.type===type&&String(x.id)===String(item.id)));
  rows.unshift({
    type,
    id:String(item.id),
    name:item.name||item.title||'Untitled',
    poster:item.poster||'',
    providerId:item.providerId||currentProvider,
    seriesId:item.seriesId||null,
    seriesName:item.seriesName||null,
    extension:item.extension||null,
    season:item.season??null,
    episode:item.episode??null,
    updated:Date.now()
  });
  localStorage.setItem(historyKey(),JSON.stringify(rows.slice(0,100)));
  syncProfileMediaState(`${type}:${item.id}`,{title:item.name||item.title||'Untitled',kind:type,watched:isMediaWatched(`${type}:${item.id}`),favourite:isMediaFav(type,item.id),poster:item.poster||'',positionSeconds:Number(item.positionSeconds||0)}).catch(()=>{});
}

// v0.7.0 home rails
function homeMediaRails(historyRows=null){
  const hist=(historyRows||getMediaHistory()).slice(0,14);
  return `${hist.length?`<div class=sectionHead><h2>Recently watched</h2><button class=linkButton onclick="clearRecentlyWatched()">Clear all</button></div><div class="continueRow mediaHistoryRail">${hist.map(x=>`<div class="continueCard historyCard"><button class=historyMain onclick='openRecentlyWatched(${JSON.stringify(x)})'>${mediaPosterMarkup(x.poster,x.name)}<div class=historyCardBody><b>${esc(x.name)}</b><small>${new Date(x.updated).toLocaleString()}</small></div></button><button class=historyRemove title="Remove from Recently Watched" onclick='removeRecentlyWatched(${JSON.stringify(x.type)},${JSON.stringify(x.id)})'>×</button></div>`).join('')}</div>`:''}`;
}

function saveMediaHistory(rows){
  localStorage.setItem(historyKey(),JSON.stringify(rows.slice(0,100)));
}
async function removeRecentlyWatched(type,id){
  saveMediaHistory(getMediaHistory().filter(x=>!(x.type===type&&String(x.id)===String(id))));
  await home();
}
async function clearRecentlyWatched(){
  if(!confirm('Remove all Recently Watched items?'))return;
  localStorage.removeItem(historyKey());
  await home();
}
async function removeContinueWatching(id){
  try{await api('/api/continue/'+encodeURIComponent(id),{method:'DELETE'});await home()}catch(e){alert(friendlyError(e))}
}
async function markContinueWatched(id){
  try{await api('/api/continue/'+encodeURIComponent(id),{method:'DELETE'});await home()}catch(e){alert(friendlyError(e))}
}
async function clearContinueWatching(){
  if(!confirm('Remove all Continue Watching items?'))return;
  try{await api('/api/continue',{method:'DELETE'});await home()}catch(e){alert(friendlyError(e))}
}

async function openRecentlyWatched(item){
  try{
    if(item.providerId)currentProvider=item.providerId;

    if(item.type==='movie'){
      await show('movies');
      const match=mediaItems.find(x=>String(x.id)===String(item.id));
      if(match){
        movieDetails(match.id);
        return;
      }
      const q=$('#mediaq');
      if(q){q.value=item.name||'';filterMedia()}
      return;
    }

    if(item.type==='episode'){
      // New v0.8.2 entries retain exact episode metadata and can start directly.
      if(item.extension){
        await show('series');
        await playEpisode(item.id,item.extension,item.name||'Episode',
          `iptv-episode:${item.providerId||currentProvider}:${item.id}:${item.extension}`,
          item.poster||'',item.seriesId||null,item.seriesName||null,item.season??null,item.episode??null);
        return;
      }
      // Legacy history items did not store extension/series id. Fall back to exact title search.
      await show('series');
      const q=$('#seriesq');
      if(q){q.value=item.seriesName||item.name||'';filterSeries()}
      return;
    }

    if(item.type==='series'&&item.id){
      await show('series');
      await openSeries(item.id);
      return;
    }

    await show(item.type==='movie'?'movies':'series');
  }catch(e){alert(friendlyError(e))}
}

// v0.7.0 quick search
function homeQuickSearch(){
  const q=($('#homeSearch')?.value||'').trim();rememberSearch(q);
  if(!q)return;
  window.__pendingGlobalSearch=q;
  show('search');
}

// v0.7.0 TV & Remote UX
let tvRemoteMode=false;
let tvLastFocusByView={};

function tvFocusables(){
  const scope=document.querySelector('dialog[open],#tvProductLauncher,#tvRemoteHelp,#tvPlaybackOverlay,#programActionSheet,#profilePicker')||document;
  return [...scope.querySelectorAll(
    'button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])'
  )].filter(x=>{
    if(!x.getClientRects().length||x.closest('[hidden],.hidden,.navConfigHidden,[inert],[aria-hidden="true"]')||x.tabIndex<0)return false;
    const s=getComputedStyle(x);
    return s.visibility!=='hidden'&&s.display!=='none';
  });
}

function tvCenter(el){
  const r=el.getBoundingClientRect();
  return {x:r.left+r.width/2,y:r.top+r.height/2,r};
}

function tvMoveSpatial(direction){
  const items=tvFocusables();
  if(!items.length)return;
  let current=document.activeElement;
  if(!items.includes(current)){
    const preferred=items.find(el=>el.closest('#content'));
    (preferred||items[0]).focus();
    return;
  }

  const c=tvCenter(current);
  let best=null,bestScore=Infinity;
  for(const el of items){
    if(el===current)continue;
    const p=tvCenter(el);
    const dx=p.x-c.x,dy=p.y-c.y;

    let primary=0,cross=0,valid=false;
    if(direction==='left'  && dx < -6){primary=-dx;cross=Math.abs(dy);valid=true}
    if(direction==='right' && dx >  6){primary= dx;cross=Math.abs(dy);valid=true}
    if(direction==='up'    && dy < -6){primary=-dy;cross=Math.abs(dx);valid=true}
    if(direction==='down'  && dy >  6){primary= dy;cross=Math.abs(dx);valid=true}
    if(!valid)continue;

    // Prefer controls in the intended direction and roughly on the same row/column.
    const score=primary + cross*2.25;
    if(score<bestScore){bestScore=score;best=el}
  }

  if(best){
    best.focus({preventScroll:true});
    best.scrollIntoView({block:'nearest',inline:'nearest',behavior:'auto'});
  }else{
    tvScrollRailFromFocused(direction);
  }
}

function tvScrollRailFromFocused(direction){
  const focused=document.activeElement;
  const rail=focused?.closest?.('.posterRail,.continueRow,.mediaHistoryRail');
  if(!rail)return false;
  if(direction!=='left'&&direction!=='right')return false;
  const delta=Math.max(220,Math.floor(rail.clientWidth*.72))*(direction==='left'?-1:1);
  rail.scrollBy({left:delta,behavior:'smooth'});
  return true;
}

function tvActivateFocused(){
  const el=document.activeElement;
  if(!el||el===document.body)return false;
  if(el.tagName==='SELECT'){el.focus();return true}
  if(el.tagName==='INPUT'){el.focus();return true}
  if(typeof el.click==='function'){el.click();return true}
  return false;
}

function tvFocusFirst(){
  const remembered=tvLastFocusByView[currentView];
  if(remembered){
    const found=[...tvFocusables()].find(x=>x.dataset?.tvFocusId===remembered);
    if(found){found.focus({preventScroll:true});return}
  }
  const items=tvFocusables();
  const first=items.find(el=>el.closest('#content'))||items[0];
  first?.focus({preventScroll:true});
}

document.addEventListener('focusin',e=>{
  const el=e.target;
  if(!el?.matches?.('button,a[href],input,select,[tabindex]'))return;
  if(!el.dataset.tvFocusId){
    window.__tvFocusSeq=(window.__tvFocusSeq||0)+1;
    el.dataset.tvFocusId='tv-'+window.__tvFocusSeq;
  }
  if(currentView)tvLastFocusByView[currentView]=el.dataset.tvFocusId;
});

document.addEventListener('keydown',e=>{
  if(e.defaultPrevented||!document.documentElement.classList.contains('isTV'))return;
  const key=e.keyCode===10009||e.keyCode===461?'BrowserBack':e.key;
  const focused=document.activeElement;
  const editing=focused?.matches('input,textarea,select,[contenteditable=true]');
  const back=['Escape','Backspace','BrowserBack','GoBack'].includes(key);
  tvRemoteMode=true;document.documentElement.classList.add('tvRemoteMode');
  if(editing&&!back)return;
  if(editing&&back&&key==='Backspace')return;
  if(document.fullscreenElement)return;
  if(back){
    const dialog=document.querySelector('dialog[open]');
    if(dialog){if(key!=='Escape'){e.preventDefault();dialog.close()}return;}
    const picker=$('#profilePicker');if(picker){e.preventDefault();picker.remove();return}
    const sheet=$('#programActionSheet');if(sheet){e.preventDefault();closeProgramActions();return}
    if(editing){focused.blur();e.preventDefault();return}
    if(typeof mobileRoute!=='undefined'&&mobileRoute?.steps?.length){e.preventDefault();history.back();return}
    if(currentView!=='home'&&!$('#app').classList.contains('hidden')){e.preventDefault();show('home')}
    return;
  }
  if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(key)){
    if(focused?.tagName==='VIDEO')return;
    e.preventDefault();tvMoveSpatial(key.slice(5).toLowerCase());return;
  }
  // Native controls already activate with Enter. Custom focusable cards without
  // a keyboard handler need a single explicit click.
  if(key==='Enter'&&focused?.matches('[tabindex]:not(button):not(a):not(input):not(select):not(video)')&&!focused.onkeydown){
    e.preventDefault();tvActivateFocused();
  }
});

// Common Smart TV / media-remote keys.
document.addEventListener('keydown',e=>{
  if(e.defaultPrevented)return;
  const v=$('#video');
  if(!isCurrentPlaybackVideo(v))return;
  if(e.key==='MediaStop'){e.preventDefault();stopCurrentPlayback();return}
  if(e.key===' '&&document.activeElement?.matches('button,a,input,select,textarea,[contenteditable=true]'))return;

  if(e.key==='MediaPlayPause'||e.key===' '){
    if(!['INPUT','TEXTAREA'].includes(document.activeElement?.tagName)){
      v.paused?v.play().catch(()=>{}):v.pause();
      e.preventDefault();
    }
  }
  if(e.key==='MediaPlay')v.play().catch(()=>{});
  if(e.key==='MediaPause')v.pause();

  // VOD only: seek with media keys / J-L. Live playback is left untouched.
  const isVod=currentView==='movies'||currentView==='series';
  if(isVod&&(e.key==='MediaRewind'||e.key==='j'||e.key==='J')){
    if(Number.isFinite(v.duration))v.currentTime=Math.max(0,v.currentTime-10);
    e.preventDefault();
  }
  if(isVod&&(e.key==='MediaFastForward'||e.key==='l'||e.key==='L')){
    if(Number.isFinite(v.duration))v.currentTime=Math.min(v.duration||Infinity,v.currentTime+10);
    e.preventDefault();
  }

  if(e.key==='f'||e.key==='F'){
    (v.closest('.playerCard')||v).requestFullscreen?.();
    e.preventDefault();
  }
  if(e.key==='Escape'&&document.fullscreenElement)document.exitFullscreen?.();
});


// v0.7.0 profiles polish
document.addEventListener('click',e=>{if(!e.target.closest?.('#profilePicker')&&!e.target.closest?.('.profileBadge'))$('#profilePicker')?.remove()});

// v0.7.0 debounce
function debounce(fn,ms=180){let t;return (...a)=>{clearTimeout(t);t=setTimeout(()=>fn(...a),ms)}}

// v0.7.0 player recovery
function installVideoRecovery(video){
  if(!video||video.dataset.recoveryInstalled)return;
  video.dataset.recoveryInstalled='1';
  let lastKick=0;
  video.addEventListener('stalled',()=>{if(Date.now()-lastKick<5000)return;lastKick=Date.now();if(!video.paused)video.play().catch(()=>{})});
  video.addEventListener('waiting',()=>{const s=$('#mediaPlaybackStatus')||$('#livePlaybackStatus');if(s&&!s.classList.contains('error'))s.textContent='Buffering…'});
  video.addEventListener('playing',()=>{const s=$('#mediaPlaybackStatus')||$('#livePlaybackStatus');if(s&&!s.classList.contains('error'))s.textContent='Playing'});
}
document.addEventListener('play',e=>{if(e.target?.tagName==='VIDEO')installVideoRecovery(e.target)},true);

// v0.7.0 system auto refresh
let systemRefreshTimer=null;document.addEventListener('visibilitychange',()=>{if(!document.hidden&&currentView==='system')systemView().catch(()=>{})});

// v0.7.0 accessibility
function syncNavAria(){
  document.querySelectorAll('nav button[data-view]').forEach(b=>b.setAttribute('aria-current',b.dataset.view===currentView?'page':'false'));
}
const originalShowForAria=show;
show=async function(v){
  await originalShowForAria(v);
  syncNavAria();
  if(document.documentElement.classList.contains('isTV'))setTimeout(tvFocusFirst,0);
}

async function refreshMovies(){
  try{
    const st=$('#moviesStatus');if(st)st.textContent='Refreshing…';
    sessionStorage.removeItem(catalogueCacheKey('movies',currentProvider,$('#category')?.value||''));
    await api('/api/catalogue-cache/clear/'+encodeURIComponent(currentProvider),{method:'POST'});
    await loadMovies();
  }catch(e){const st=$('#moviesStatus');if(st)st.textContent='Refresh failed: '+friendlyError(e)}
}

async function refreshSeries(){
  try{
    const st=$('#seriesStatus');if(st)st.textContent='Refreshing…';
    sessionStorage.removeItem(catalogueCacheKey('series',currentProvider,$('#category')?.value||''));
    await api('/api/catalogue-cache/clear/'+encodeURIComponent(currentProvider),{method:'POST'});
    await loadSeries();
  }catch(e){const st=$('#seriesStatus');if(st)st.textContent='Refresh failed: '+friendlyError(e)}
}


function ensureTvRemoteHint(){
  if($('#tvRemoteHint'))return;
  const hint=document.createElement('div');
  hint.id='tvRemoteHint';
  hint.className='tvRemoteHint';
  hint.textContent='Remote: arrows navigate · OK/Enter select · Back/Esc Home · F fullscreen · J/L ±10s in VOD';
  document.body.appendChild(hint);
}
document.addEventListener('keydown',e=>{
  if(document.documentElement.classList.contains('isTV')&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Enter'].includes(e.key)){
    ensureTvRemoteHint();
    const h=$('#tvRemoteHint');
    h.classList.add('visible');
    clearTimeout(window.__tvHintTimer);
    window.__tvHintTimer=setTimeout(()=>h.classList.remove('visible'),3500);
  }
});

async function saveUserAccess(id,username){
  try{
    const sel=[...document.querySelectorAll('#ua-'+CSS.escape(id)+' option:checked')].map(x=>x.value);
    if(!sel.length){alert('Select at least one profile.');return}
    await jpost('/api/admin/profile-access/user/'+encodeURIComponent(username),{allowedProfileIds:sel,defaultProfileId:sel[0]});
    alert('Profile access saved.');
  }catch(e){alert(friendlyError(e))}
}
async function saveProfilePolicy(id){
  try{
    const providerIds=[...document.querySelectorAll('#pp-'+CSS.escape(id)+' option:checked')].map(x=>x.value);
    await jpost('/api/admin/profile-access/profile/'+encodeURIComponent(id),{
      live:$('#pl-'+id).checked,movies:$('#pm-'+id).checked,series:$('#ps-'+id).checked,downloads:$('#pd-'+id).checked,
      allowedProviderIds:providerIds,pin:$('#pin-'+id).value||null,clearPin:false
    });
    alert('Profile permissions saved.');
  }catch(e){alert(friendlyError(e))}
}

let globalSearchFilter='all';
let lastGlobalSearchResult={live:[],movies:[],series:[]};


function toLocalInputValue(d){
  const x=new Date(d),pad=n=>String(n).padStart(2,'0');
  return `${x.getFullYear()}-${pad(x.getMonth()+1)}-${pad(x.getDate())}T${pad(x.getHours())}:${pad(x.getMinutes())}`;
}

async function storageTargets(){
  try{return await api('/api/storage-targets')}catch{return []}
}

async function recordLiveNow(channelKey,channelName){
  const targets=await storageTargets();
  const dvrTarget=targets.find(x=>x.defaultDvr)||targets[0];
  if(!dvrTarget){alert('No DVR storage is configured. Open Admin → Storage first.');return}
  const minsRaw=prompt('Record Live TV for how many minutes?','60');
  if(minsRaw===null)return;
  const minutes=Math.max(1,Math.min(1440,Number(minsRaw)||60));
  const start=new Date(),end=new Date(start.getTime()+minutes*60000);
  try{
    await jpost('/api/recordings',{
      providerId:currentProvider,channelKey,channelName,title:channelName,
      start:start.toISOString(),end:end.toISOString(),storageTargetId:dvrTarget.id
    });
    alert(`Recording started/scheduled to ${dvrTarget.name}.`);
  }catch(e){alert(friendlyError(e))}
}

function closeProgramActions(){$('#programActionSheet')?.remove()}
function showGuideProgramActions(channelKey,channelName,programJson){
  closeProgramActions();
  let pr;try{pr=JSON.parse(programJson)}catch{return}
  const box=document.createElement('div');
  box.id='programActionSheet';box.className='programActionSheet';
  box.innerHTML=`<div class=programActionCard><button class=dialogClose onclick="closeProgramActions()">×</button><span class=kicker>TV GUIDE</span><h3>${esc(pr.title||channelName)}</h3><p>${esc(channelName)} · ${new Date(pr.start).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}–${new Date(pr.stop).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</p><div class=row><button class=btn id=guidePlay>▶ Play channel</button><button class="btn recordBtn" id=guideRecord>● Record programme</button><button class=btn id=guideSeries>● Record series</button></div></div>`;
  document.body.appendChild(box);
  $('#guidePlay').onclick=()=>{closeProgramActions();playLive(channelKey,channelName)};
  $('#guideRecord').onclick=()=>{closeProgramActions();scheduleGuideRecording(channelKey,channelName,programJson)};$('#guideSeries').onclick=()=>{closeProgramActions();createSeriesDvrRule(channelKey,channelName,programJson)};
}

async function createSeriesDvrRule(channelKey,channelName,programJson){
  try{
    const pr=JSON.parse(programJson),targets=await storageTargets(),target=targets.find(x=>x.defaultDvr)||targets[0];
    if(!target){alert('Configure DVR Storage first.');return}
    await jpost('/api/dvr/rules',{providerId:currentProvider,channelKey,channelName,titlePattern:pr.title||channelName,newOnly:true,enabled:true,paddingBeforeMinutes:5,paddingAfterMinutes:10,keepLatest:5,storageTargetId:target.id});
    alert('Series recording rule created.');
  }catch(e){alert(friendlyError(e))}
}
async function scheduleGuideRecording(channelKey,channelName,programJson){
  try{
    const pr=JSON.parse(programJson);
    const targets=await storageTargets();
    const dvrTarget=targets.find(x=>x.defaultDvr)||targets[0];
    if(!dvrTarget){alert('No DVR storage is configured. Open Admin → Storage first.');return}
    await jpost('/api/recordings',{
      providerId:currentProvider,
      channelKey,
      channelName,
      title:pr.title||channelName,
      start:pr.start,
      end:pr.stop,
      storageTargetId:dvrTarget.id
    });
    alert('Recording scheduled: '+(pr.title||channelName));
  }catch(e){alert(friendlyError(e))}
}

async function recordingsView(){
  if(!await ensureProvider()){content.innerHTML=noProvider();return}
  const [rows,targets,dvrRules,dvrStatus,dvrConflicts]=await Promise.all([api('/api/recordings'),storageTargets(),api('/api/dvr/rules'),api('/api/dvr/status'),api('/api/dvr/conflicts')]);
  const ch=await api('/api/channels/'+currentProvider);
  const now=new Date(),later=new Date(now.getTime()+60*60*1000);
  content.innerHTML=`<div class=hero><h2>DVR · Live TV recordings</h2><p class=muted>Record Live TV now or schedule programmes from Guide. Recordings are written to your configured Storage target, not kept permanently in the LXC.</p><div class=row><button class=btn onclick="show('live')">● Record Live TV</button><button class=btn onclick="show('guide')">▤ Schedule from Guide</button>${authState.role==='Admin'?'<button class=btn onclick="show(\'admin\')">Storage settings</button>':''}</div></div>
  ${!targets.length?'<div class="card warningCard"><b>No DVR storage configured.</b><p>Add a Storage target in Admin → Storage before recording.</p></div>':''}
  <div class=card><h3>New recording</h3><div class=recordForm>
    ${providerSelect()}
    <select id=recStorage>${targets.map(t=>`<option value="${escAttr(t.id)}" ${t.defaultDvr?'selected':''}>${esc(t.name)}${t.defaultDvr?' · DVR default':''}</option>`).join('')}</select>
    <select id=recChannel>${ch.map(x=>`<option value="${escAttr(x.key)}">${esc(x.name)}</option>`).join('')}</select>
    <input id=recTitle placeholder="Recording title">
    <label>Start <input id=recStart type=datetime-local value="${toLocalInputValue(now)}"></label>
    <label>End <input id=recEnd type=datetime-local value="${toLocalInputValue(later)}"></label>
    <button class=btn id=recSchedule>Schedule recording</button>
  </div></div>
  <div class=dvrStatusBar><span>Scheduled <b>${dvrStatus.scheduled}</b></span><span>Recording <b>${dvrStatus.recording}</b></span><span>Completed <b>${dvrStatus.completed}</b></span><span>Failed <b>${dvrStatus.failed}</b></span><span>Conflicts <b>${dvrConflicts.length}</b></span></div>${dvrConflicts.length?`<div class="card warningCard"><b>DVR conflicts detected</b><p>${dvrConflicts.length} overlapping recording pair(s). Review scheduled recordings.</p></div>`:''}<div class=card><h3>Series recording rules</h3>${dvrRules.length?dvrRules.map(r=>`<div class=episode><span><b>${esc(r.titlePattern)}</b><small>${esc(r.channelName)} · ${r.newOnly?'New episodes only':'All episodes'} · ${r.paddingBeforeMinutes}m before / ${r.paddingAfterMinutes}m after · keep ${r.keepLatest}</small></span><button class=btn onclick="deleteDvrRule('${r.id}')">Remove</button></div>`).join(''):'<p class=muted>No series recording rules yet. Create one from Guide.</p>'}</div><div class=sectionHead><h2>DVR Library</h2></div>${dvrLibraryMarkup(rows)}<div class=recordingList>${rows.length?rows.map(recordingCard).join(''):'<div class=card>No recordings scheduled yet.</div>'}</div>`;

  $('#provider').onchange=async e=>{currentProvider=e.target.value;await recordingsView()};
  $('#recSchedule').onclick=async()=>{
    const c=$('#recChannel'),opt=c.options[c.selectedIndex];
    const start=new Date($('#recStart').value),end=new Date($('#recEnd').value);
    if(!(end>start)){alert('End must be after start.');return}
    try{
      await jpost('/api/recordings',{
        providerId:currentProvider,channelKey:c.value,channelName:opt?.textContent||'Channel',
        title:$('#recTitle').value||opt?.textContent||'Recording',
        start:start.toISOString(),end:end.toISOString(),storageTargetId:$('#recStorage')?.value||null
      });
      recordingsView();
    }catch(e){alert(friendlyError(e))}
  };
}

function recordingCard(r){
  const duration=Math.max(0,Math.round((new Date(r.end)-new Date(r.start))/60000));
  return `<article class=recordingCard><div><span class="recordDot ${r.status==='Recording'?'active':''}">●</span><h3>${esc(r.title)}</h3><p>${esc(r.channelName)} · ${new Date(r.start).toLocaleString()} · ${duration} min</p><small class=muted>${r.storageTargetName?'Saved to '+esc(r.storageTargetName):'Storage target selected when recording starts'}</small>${r.error?`<p class=danger>${esc(r.error)}</p>`:''}</div>
  <div class=row><span class="status ${r.status==='Failed'?'bad':''}">${esc(r.status)}</span>
  ${r.playable?`<a class=btn href="/api/recordings/${r.id}/file">Play / save</a>`:r.completed?'<span class=muted>Stored externally</span>':''}
  ${r.status==='Scheduled'||r.status==='Recording'?`<button class=btn onclick="cancelRecording('${r.id}')">Cancel</button>`:''}
  <button class=btn onclick="deleteRecording('${r.id}')">Remove</button></div></article>`;
}
async function cancelRecording(id){await jpost('/api/recordings/'+id+'/cancel',{});recordingsView()}
async function deleteRecording(id){if(!confirm('Remove recording and its stored file?'))return;await api('/api/recordings/'+id,{method:'DELETE'});recordingsView()}

async function searchView(){
  content.innerHTML=`<div class=hero><span class=kicker>SEARCH</span><h2>Search everything</h2><p class=muted>Movies, series, media libraries, DVR recordings and Live TV.</p><div class=row><input id=globalq type=search aria-label="Search all sources" placeholder="Search all sources"><button class=btn id=globalSearchBtn>Search</button></div></div><div id=globalSearchResults></div>`;
  const run=async()=>{
    const q=$('#globalq').value.trim().toLowerCase();if(!q){$('#globalSearchResults').innerHTML='';return}
    $('#globalSearchResults').innerHTML='<div class=card>Searching…</div>';
    try{
      const tasks=[
        api('/api/unified/movies',{timeoutMs:65000}).catch(()=>[]),
        api('/api/unified/series',{timeoutMs:65000}).catch(()=>[]),
        api('/api/recordings').catch(()=>[]),
        currentProvider?api('/api/channels/'+currentProvider).catch(()=>[]):Promise.resolve([])
      ];
      const [movies,series,recs,channels]=await Promise.all(tasks);
      const media=[...movies.map(x=>({...x,resultType:'Movie'})),...series.map(x=>({...x,resultType:'Series',kind:'series'}))].filter(x=>(x.name||'').toLowerCase().includes(q));
      const rr=recs.filter(x=>(x.title||'').toLowerCase().includes(q));
      const cc=channels.filter(x=>(x.name||'').toLowerCase().includes(q));
      $('#globalSearchResults').innerHTML=`${media.length?`<h2>Movies & Series</h2><div class=posterGrid>${media.slice(0,30).map(x=>`<button class=posterCard onclick='playUnifiedItem(${JSON.stringify(x)})'>${x.poster?`<img src="${escAttr(x.poster)}">`:posterPlaceholder()}<div class=posterBody><b>${esc(x.name)}</b><small>${esc(x.resultType)} · ${esc(x.source||'')}</small></div></button>`).join('')}</div>`:''}${cc.length?`<h2>Live TV</h2><div class=grid>${cc.slice(0,20).map(c=>`<button class=card onclick='playLive(${JSON.stringify(c.key)},${JSON.stringify(c.name)})'><b>${esc(c.name)}</b><small>Live channel</small></button>`).join('')}</div>`:''}${rr.length?`<h2>DVR</h2>${dvrLibraryMarkup(rr)}`:''}${!media.length&&!cc.length&&!rr.length?'<div class=card>No matches.</div>':''}`;
    }catch(e){$('#globalSearchResults').innerHTML=errorCard(e)}
  };
  $('#globalSearchBtn').onclick=run;$('#globalq').onkeydown=e=>{if(e.key==='Enter')run()};$('#globalq').focus();
}
async function runGlobalSearch(){
  const original=$('#globalSearchBox').value.trim(),q=original.toLowerCase();
  if(q.length<2){$('#globalSearchStatus').textContent='Enter at least 2 characters.';return}
  if(!currentProvider){$('#globalSearchStatus').textContent='No provider selected.';return}
  $('#globalSearchStatus').textContent='Searching…';
  $('#globalSearchResults').innerHTML='';
  try{
    const p=currentPolicy(),tasks=[];
    if(p.live!==false)tasks.push(api('/api/channels/'+currentProvider).then(x=>({kind:'live',rows:x})).catch(()=>({kind:'live',rows:[]})));
    if(p.movies!==false){
      tasks.push(api('/api/vod/'+currentProvider+'/items?categoryId=',{timeoutMs:125000}).then(x=>({kind:'movies',rows:x})).catch(()=>({kind:'movies',rows:[]})));
      tasks.push(api('/api/unified/movies',{timeoutMs:65000}).then(x=>({kind:'movies-extra',rows:x})).catch(()=>({kind:'movies-extra',rows:[]})));
    }
    if(p.series!==false){
      tasks.push(api('/api/series/'+currentProvider+'/items?categoryId=',{timeoutMs:60000}).then(x=>({kind:'series',rows:x})).catch(()=>({kind:'series',rows:[]})));
      tasks.push(api('/api/unified/series',{timeoutMs:65000}).then(x=>({kind:'series-extra',rows:x})).catch(()=>({kind:'series-extra',rows:[]})));
    }
    const groups=await Promise.all(tasks),result={live:[],movies:[],series:[]};
    for(const g of groups){
      const rk=g.kind==='movies-extra'?'movies':g.kind==='series-extra'?'series':g.kind;
      result[rk]=[...(result[rk]||[]),...(g.rows||[]).filter(x=>searchScore(x,q)<999)];
    }
    for(const kind of Object.keys(result))
      result[kind]=result[kind].sort((a,b)=>searchScore(a,q)-searchScore(b,q)).slice(0,80);
    lastGlobalSearchResult=result;
    renderGlobalSearchResults(original);
  }catch(e){$('#globalSearchStatus').textContent='Search failed: '+friendlyError(e)}
}

function renderGlobalSearchResults(original=''){
  const result=lastGlobalSearchResult||{live:[],movies:[],series:[]};
  const visible=k=>globalSearchFilter==='all'||globalSearchFilter===k;
  const total=(visible('live')?result.live.length:0)+(visible('movies')?result.movies.length:0)+(visible('series')?result.series.length:0);
  $('#globalSearchStatus').textContent=`${total} result${total===1?'':'s'}${original?' for “'+original+'”':''}`;
  $('#globalSearchResults').innerHTML=`
    ${visible('live')&&result.live.length?`<h2>Live TV</h2><div class=grid>${result.live.map(c=>`<button class="card actionCard" onclick="show('live').then(()=>{const q=$('#q');if(q){q.value=${JSON.stringify(c.name||c.title||'')};renderFilter()}})"><h3>${esc(c.name||c.title||'Channel')}</h3><p>${esc(c.group||'')}</p></button>`).join('')}</div>`:''}
    ${visible('movies')&&result.movies.length?`<h2>Movies</h2><div class=posterGrid>${result.movies.map(m=>`<button class=posterCard onclick='searchOpenMovie(${JSON.stringify(m)})'>${m.poster?`<img loading=lazy decoding=async src="${escAttr(m.poster)}">`:posterPlaceholder()}<div class=posterBody><b>${esc(m.name)}</b><small>${m.source?`<span class=sourceBadge>${esc(m.source)}</span> `:''}${esc(m.year||'')} ${esc(m.rating||'')}</small></div></button>`).join('')}</div>`:''}
    ${visible('series')&&result.series.length?`<h2>Series</h2><div class=posterGrid>${result.series.map(s=>`<button class=posterCard onclick='searchOpenSeries(${JSON.stringify(s)})'>${s.poster?`<img loading=lazy decoding=async src="${escAttr(s.poster)}">`:posterPlaceholder()}<div class=posterBody><b>${esc(s.name)}</b><small>${s.source?`<span class=sourceBadge>${esc(s.source)}</span> `:''}${esc(s.year||'')} ${esc(s.rating||'')}</small></div></button>`).join('')}</div>`:''}
    ${!total?'<div class=card>No matching channels, movies or series were found.</div>':''}`;
}

async function searchOpenMovie(item){
  if(item?.source)return playUnifiedItem(item);
  await show('movies');
  const q=$('#mediaq');if(q){q.value=item.name||'';filterMedia()}
}
async function searchOpenSeries(item){
  if(item?.source)return playUnifiedItem({...item,kind:'series'});
  await show('series');
  const q=$('#seriesq');if(q){q.value=item.name||'';filterSeries()}
}

let editingMediaLibraryId=null;
let editingMediaLibraryIds=[];
async function editMediaLibrary(id){
  const x=await api('/api/media-libraries/'+encodeURIComponent(id)+'/edit');editingMediaLibraryId=id;
  editingMediaLibraryIds=Array.isArray(x.libraryIds)?x.libraryIds:[];
  $('#mlname').value=x.name;$('#mltype').value=x.type;$('#mlbase').value=x.baseUrl;$('#mltoken').value='';$('#mltoken').placeholder=x.tokenStored?'Leave blank to keep existing token':'Token/API key';$('#mlenabled').checked=x.enabled;
  $('#mlsave').textContent='Save media library';$('#mlcancel').disabled=false;$('#mlname').focus();
}
async function saveMediaLibrary(){
  try{
    await jpost('/api/media-libraries',{
      id:editingMediaLibraryId||'',
      name:$('#mlname').value,
      type:$('#mltype').value,
      baseUrl:$('#mlbase').value,
      token:$('#mltoken').value,
      enabled:$('#mlenabled').checked,
      libraryIds:editingMediaLibraryId?editingMediaLibraryIds:[],
      keepExistingToken:!!editingMediaLibraryId&&!$('#mltoken').value
    });
    editingMediaLibraryId=null;editingMediaLibraryIds=[];await refreshMediaLibraryNav();adminView()
  }catch(e){alert(friendlyError(e))}
}
async function testMediaLibrary(id){try{const r=await jpost('/api/media-libraries/'+id+'/test',{});$('#mlstat-'+id).textContent=r.ok?'Connection OK':'Connection failed: '+(r.error||r.status)}catch(e){$('#mlstat-'+id).textContent=friendlyError(e)}}
async function removeMediaLibrary(id){if(!confirm('Remove media library?'))return;try{await api('/api/media-libraries/'+id,{method:'DELETE'});await refreshMediaLibraryNav();adminView()}catch(e){alert(friendlyError(e))}}
async function chooseMediaLibraries(id){
  try{
    const [rows,current]=await Promise.all([
      api('/api/media-libraries/'+id+'/libraries'),
      api('/api/media-libraries/'+id+'/edit')
    ]);
    const host=$('#mlstat-'+id);
    if(!host)return;
    if(!rows.length){host.innerHTML='<div class="libraryPicker empty">No libraries returned by the server.</div>';return}
    const selected=new Set(current.libraryIds||[]);
    host.innerHTML=`<div class=libraryPicker>
      <b>Select libraries</b>
      ${rows.map((x,i)=>`<label class=libraryChoice><input type=checkbox data-library-id="${escAttr(x.id||'')}" ${selected.has(x.id)?'checked':''}> <span>${esc(x.name||'Unnamed')}</span><small>${esc(x.type||'library')}</small></label>`).join('')}
      <div class=row><button class=btn id="mlselect-${id}">Save selection</button><button class=btn onclick="$('#mlstat-${id}').innerHTML=''">Cancel</button></div>
    </div>`;
    $('#mlselect-'+id).onclick=async()=>{
      const ids=[...host.querySelectorAll('input[data-library-id]:checked')].map(x=>x.dataset.libraryId).filter(Boolean);
      await jpost('/api/media-libraries/'+id+'/libraries/selection',{libraryIds:ids});
      host.innerHTML=`<span class=ok>${ids.length} librar${ids.length===1?'y':'ies'} selected.</span>`;
    };
  }catch(e){alert(friendlyError(e))}
}

async function playUnifiedItem(item){
  try{
    if(item?.kind==='series'){
      await unifiedSeriesDetails(item);
      return true;
    }
    const parts=String(item.id||'').split(':');
    if(parts.length<3)return false;
    const source=parts[0],providerId=parts[1],itemId=parts.slice(2).join(':');

    nextUnifiedEpisode=null;
    if(item?.kind==='episode'&&Array.isArray(unifiedEpisodeContext)){
      const idx=unifiedEpisodeContext.findIndex(x=>String(x.id)===String(item.id));
      if(idx>=0&&idx+1<unifiedEpisodeContext.length)
        nextUnifiedEpisode={...unifiedEpisodeContext[idx+1],kind:'episode'};
    }

    const r=await api(`/api/unified/${encodeURIComponent(source)}/${encodeURIComponent(providerId)}/${encodeURIComponent(itemId)}/play`);
    rememberMediaHistory(item?.kind==='episode'?'episode':'movie',{
      id:item.id,
      name:item.name||'Media',
      poster:item.poster||'',
      providerId,
      extension:null,
      seriesId:item.seriesId||null,
      seriesName:item.seriesName||null,
      season:item.seasonNumber??null,
      episode:item.episodeNumber??null
    });
    await playServerMedia(r.playToken,item.name||'Media','unified:'+String(item.id||''),false,item.poster||'');
    return true;
  }catch(e){alert(friendlyError(e));return true}
}

async function unifiedSeriesDetails(item){
  const parts=String(item.id||'').split(':');
  if(parts.length<3)return;
  const source=parts[0],providerId=parts[1],seriesId=parts.slice(2).join(':');
  content.innerHTML=`<div class=hero><button class=btn onclick="show('series')">← Series</button><h2>${esc(item.name||'Series')}</h2><p class=muted><span class=sourceBadge>${esc(source)}</span> Loading episodes…</p></div><div id=unifiedEpisodeList></div><div id=mediaPlayer></div>`;
  try{
    const episodes=await api(`/api/unified/${encodeURIComponent(source)}/${encodeURIComponent(providerId)}/${encodeURIComponent(seriesId)}/episodes`,{timeoutMs:65000});
    unifiedEpisodeContext=episodes.map(x=>({...x,kind:'episode'}));
    const watched=getWatchedSet();
    const nextUnwatched=unifiedEpisodeContext.find(x=>!watched.has('unified:'+String(x.id||'')));
    const host=$('#unifiedEpisodeList');
    if(!episodes.length){host.innerHTML='<div class=empty>No episodes found.</div>';return}
    let lastSeason=null,html=nextUnwatched?`<div class=seriesNextBar><button class="btn primaryBtn" onclick='playUnifiedItem(${JSON.stringify(nextUnwatched)})'>▶ Play next unwatched</button><span>${esc(nextUnwatched.name||'Next episode')}</span></div>`:'<div class=seriesNextBar><span class=watchedBadge>✓ All episodes watched</span></div>';
    for(const e of episodes){
      if(e.seasonNumber!==lastSeason){lastSeason=e.seasonNumber;html+=`<h3>Season ${e.seasonNumber||'Specials'}</h3><div class=episodeGrid>`}
      const label=e.seasonNumber>0&&e.episodeNumber>0?`S${String(e.seasonNumber).padStart(2,'0')}E${String(e.episodeNumber).padStart(2,'0')}`:'Episode';
      html+=`<button class="episodeCard ${watched.has('unified:'+String(e.id||''))?'episodeWatched':''}" onclick='playUnifiedItem(${JSON.stringify({...e,kind:"episode",id:e.id})})'>${e.poster?`<img loading=lazy decoding=async src="${escAttr(e.poster)}">`:posterPlaceholder()}<span><b>${watched.has('unified:'+String(e.id||''))?'✓ ':''}${esc(label+' · '+e.name)}</b><small>${esc(e.year||'')} ${e.rating?'· '+esc(e.rating):''}</small></span></button>`;
      const next=episodes[episodes.indexOf(e)+1];
      if(!next||next.seasonNumber!==lastSeason)html+='</div>';
    }
    host.innerHTML=html;
  }catch(e){const host=$('#unifiedEpisodeList');if(host)host.innerHTML=`<div class=error>${esc(friendlyError(e))}</div>`}
}

async function resumeContinueItem(item){
  if(!item?.__fromPlaybackEngine) return playbackFromContinue(item);
  pendingResumeSeconds=Math.max(0,Number(item?.positionSeconds)||0);
  const id=String(item?.id||'');

  if(id.startsWith('unified:')){
    const unifiedId=id.substring('unified:'.length);
    const parts=unifiedId.split(':');
    if(parts.length>=3)return playUnifiedItem({id:unifiedId,kind:'episode',name:item.title||'Media'});
  }

  if(id.startsWith('iptv-movie:')){
    const parts=id.split(':');
    if(parts.length>=3){
      currentProvider=parts[1];
      const movieId=parts.slice(2).join(':');
      const t=await api(`/api/vod/${currentProvider}/${encodeURIComponent(movieId)}/token`,{method:'POST'});
      return playServerMedia(t.playToken,item.title||'Movie',id,false,item.poster||'',0,Number(item.durationSeconds)||0);
    }
  }

  if(id.startsWith('iptv-episode:')){
    const parts=id.split(':');
    if(parts.length>=4){
      currentProvider=parts[1];
      const ext=parts.pop()||'mp4';
      const episodeId=parts.slice(2).join(':');
      const t=await api(`/api/series/${currentProvider}/episode/${encodeURIComponent(episodeId)}/token?ext=${encodeURIComponent(ext)}`,{method:'POST'});
      return playServerMedia(t.playToken,item.title||'Episode',id,false,item.poster||'',0,Number(item.durationSeconds)||0);
    }
  }

  // Backward compatibility for v0.8.1 movie entries.
  if(id.startsWith('movie:')){
    const movieId=id.substring('movie:'.length);
    if(currentProvider&&movieId){
      const t=await api(`/api/vod/${currentProvider}/${encodeURIComponent(movieId)}/token`,{method:'POST'});
      return playServerMedia(t.playToken,item.title||'Movie',id,false,item.poster||'',0,Number(item.durationSeconds)||0);
    }
  }

  if(item?.url)return playbackEngine({kind:'direct',url:item.url,name:item.title||'Continue watching',mediaId:item.id,resumeSeconds:item.positionSeconds||0});

  // v39.9.2 compatibility resolver: older Continue Watching rows can lack a
  // playable URL/stable id. Rehydrate them from the profile-scoped history or
  // favourites before giving up. This keeps the lookup inside the current
  // user's privateScope.
  const wanted=String(item?.title||item?.name||'').trim().toLowerCase();
  const candidate=[...getMediaHistory(),...getMediaFavs()].find(x=>
    wanted && String(x.name||x.title||'').trim().toLowerCase()===wanted
  );
  if(candidate){
    if(candidate.providerId)currentProvider=candidate.providerId;
    if(candidate.type==='movie'){
      const t=await api(`/api/vod/${currentProvider}/${encodeURIComponent(candidate.id)}/token`,{method:'POST'});
      return playServerMedia(t.playToken,item.title||candidate.name||'Movie',`iptv-movie:${currentProvider}:${candidate.id}`,false,item.poster||candidate.poster||'');
    }
    if(candidate.type==='episode'&&candidate.extension){
      const t=await api(`/api/series/${currentProvider}/episode/${encodeURIComponent(candidate.id)}/token?ext=${encodeURIComponent(candidate.extension)}`,{method:'POST'});
      return playServerMedia(t.playToken,item.title||candidate.name||'Episode',`iptv-episode:${currentProvider}:${candidate.id}:${candidate.extension}`,false,item.poster||candidate.poster||'');
    }
  }
  pendingResumeSeconds=0;
  alert('This older Continue Watching entry does not contain enough playback information. Remove it and play the item once again to create a new resumable entry.');
  return false;
}

async function deleteDvrRule(id){if(!confirm('Remove DVR rule?'))return;await api('/api/dvr/rules/'+encodeURIComponent(id),{method:'DELETE'});recordingsView()}

function normalizedMediaKey(x){
  return String(x?.name||x?.title||'').toLowerCase().replace(/\(\d{4}\)/g,'').replace(/[^a-z0-9]+/g,' ').trim();
}
function mergeUnifiedSources(rows){
  const map=new Map();
  for(const x of rows||[]){
    const key=normalizedMediaKey(x);
    if(!key)continue;
    const cur=map.get(key)||{...x,sources:[]};
    cur.sources.push(x);
    if(!cur.poster&&x.poster)cur.poster=x.poster;
    map.set(key,cur);
  }
  return [...map.values()];
}
async function unifiedLibraryView(){
  content.innerHTML='<div class=card>Loading unified library…</div>';
  try{
    const [movies,series]=await Promise.all([api('/api/unified/movies',{timeoutMs:65000}),api('/api/unified/series',{timeoutMs:65000})]);
    const rows=mergeUnifiedSources([...movies.map(x=>({...x,mediaKind:'movie'})),...series.map(x=>({...x,mediaKind:'series'}))]);
    content.innerHTML=`<div class=hero><span class=kicker>LIBRARY 2.0</span><h2>All your media, one library</h2><p class=muted>Duplicates are grouped and every available source stays selectable.</p><div class=row><input id=unifiedLibrarySearch placeholder="Search library"><select id=librarySort><option value=title>Title</option><option value=year>Year</option><option value=added>Recently added</option></select></div></div><div id=unifiedLibraryGrid class=posterGrid>${rows.map(unifiedLibraryCard).join('')}</div>`;
    $('#unifiedLibrarySearch').oninput=e=>{const q=e.target.value.toLowerCase();$('#unifiedLibraryGrid').innerHTML=rows.filter(x=>(x.name||'').toLowerCase().includes(q)).map(unifiedLibraryCard).join('')};
    $('#librarySort').onchange=e=>{$('#unifiedLibraryGrid').innerHTML=library2Sort(rows,e.target.value).map(unifiedLibraryCard).join('')};
  }catch(e){content.innerHTML=errorCard(e)}
}
function unifiedLibraryCard(x){
  const best=bestUnifiedSource(x);
  return `<article class=posterCard>${x.poster?`<img loading=lazy decoding=async src="${escAttr(x.poster)}">`:posterPlaceholder()}<div class=posterBody><b>${esc(x.name)}</b><small>${esc(x.mediaKind)} · ${x.sources.length} source${x.sources.length===1?'':'s'}</small><button class="btn primaryLibraryPlay" onclick='playBestUnified(${JSON.stringify(x)})'>▶ Play best${best?' · '+esc(best.source):''}</button><details class=sourceDetails><summary>Sources (${x.sources.length})</summary><div class=sourceChoices>${x.sources.map(s=>`<button class=btn onclick='playUnifiedItem(${JSON.stringify(x.mediaKind==="series"?{...s,kind:"series"}:s)})'>${esc(s.source||'Play')} ${esc(s.year||'')}</button>`).join('')}</div></details></div></article>`;
}

function recordingSeriesName(title){
  return String(title||'Recording').replace(/\s+[Ss]\d{1,2}[Ee]\d{1,3}.*$/,'').replace(/\s+-\s+Episode.*$/i,'').trim();
}
function dvrLibraryGroups(rows){
  const groups=new Map();
  for(const r of rows.filter(x=>x.completed)){
    const key=recordingSeriesName(r.title);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(r);
  }
  return [...groups.entries()].sort((a,b)=>a[0].localeCompare(b[0]));
}
function dvrLibraryMarkup(rows){
  const groups=dvrLibraryGroups(rows);
  if(!groups.length)return '<div class=card>No completed recordings yet.</div>';
  return `<div class=dvrLibrary>${groups.map(([name,items])=>`<section class=card><h3>${esc(name)}</h3><small>${items.length} recording${items.length===1?'':'s'}</small><div class=episodeList>${items.sort((a,b)=>new Date(b.start)-new Date(a.start)).map(r=>`<div class=episode><span><b>${esc(r.title)}</b><small>${esc(r.channelName)} · ${new Date(r.start).toLocaleString()} · ${esc(r.storageTargetName||'Storage')}</small></span><div class=row>${r.playable?`<a class=btn href="/api/recordings/${r.id}/file">Play</a>`:'<span class=muted>External storage</span>'}</div></div>`).join('')}</div></section>`).join('')}</div>`;
}

async function roomsView(){
  const rooms=await api('/api/rooms');
  content.innerHTML=`<div class=hero><span class=kicker>MULTI-ROOM</span><h2>Your screens</h2><p class=muted>Register browsers/TVs and see the latest media handoff state.</p><div class=row><input id=roomName placeholder="Living room TV"><button class=btn id=registerRoom>Register this device</button></div></div><div class=grid>${rooms.map(r=>`<div class=card><h3>${esc(r.name)}</h3><p>${esc(r.deviceType)} · ${new Date(r.updated).toLocaleString()}</p>${r.activeTitle?`<small>Last handoff: ${esc(r.activeTitle)} · ${formatMediaTime(r.positionSeconds)}</small>`:''}</div>`).join('')}</div>`;
  $('#registerRoom').onclick=async()=>{const name=$('#roomName').value.trim();if(!name)return;await jpost('/api/rooms/register',{name,deviceType:document.documentElement.classList.contains('isTV')?'TV':'Browser'});roomsView()};
}

if('serviceWorker' in navigator){window.addEventListener('load',()=>navigator.serviceWorker.register('/sw.js').catch(()=>{}));}

async function enableBrowserNotifications(){
  if(!('Notification' in window)){alert('Notifications are not supported by this browser.');return}
  const p=await Notification.requestPermission();alert(p==='granted'?'Browser notifications enabled.':'Notification permission was not granted.');
}
async function notificationsView(){
  const rows=await api('/api/notifications');
  content.innerHTML=`<div class=hero><span class=kicker>NOTIFICATIONS</span><h2>Alerts</h2><p class=muted>DVR, storage and media alerts in one place.</p><button class=btn id=enableNotify>Enable browser notifications</button></div><div class=notificationList>${rows.length?rows.map(n=>`<div class="card ${n.read?'':'unreadNotification'}"><div class=row><b>${esc(n.title)}</b><small>${new Date(n.created).toLocaleString()}</small></div><p>${esc(n.message)}</p>${!n.read?`<button class=btn onclick="readNotification('${n.id}')">Mark read</button>`:''}</div>`).join(''):'<div class=card>No notifications.</div>'}</div>`;
  $('#enableNotify').onclick=enableBrowserNotifications;
}
async function readNotification(id){await jpost('/api/notifications/'+encodeURIComponent(id)+'/read',{});notificationsView()}

async function applianceView(){
  const h=await api('/api/appliance/health');
  const pct=h.diskTotalBytes?Math.round((1-h.diskFreeBytes/h.diskTotalBytes)*100):0;
  content.innerHTML=`<div class=hero><span class=kicker>MYONLINE TV 2.0</span><h2>Appliance</h2><div class=row><button class=btn onclick="installMyOnlineTv()">Install app</button><button class=btn onclick="mobileShareCurrent()">Share</button></div><p class=muted>Health, backup and setup status for the self-hosted MyOnline TV appliance.</p></div><div class=statsGrid><div class=statCard><b>v${esc(h.version)}</b><small>Version</small></div><div class=statCard><b>${h.storageTargets}</b><small>Storage targets</small></div><div class=statCard><b>${h.dvrRules}</b><small>DVR rules</small></div><div class=statCard><b>${h.rooms}</b><small>Rooms</small></div></div><div class=card><h3>System storage</h3><div class=progress><div style="width:${pct}%"></div></div><p>${pct}% used · ${Math.round(h.diskFreeBytes/1073741824)} GB free</p></div>${authState.role==='Admin'?`<div class=card><h3>Backup</h3><p>Download the core MyOnline TV configuration as a ZIP backup.</p><a class=btn href="/api/appliance/backup">Download backup</a></div>`:''}<div class=card><h3>Setup checklist</h3><p>${h.storageTargets?'✓':'○'} Storage configured</p><p>${h.dvrRules?'✓':'○'} Smart DVR rules</p><p>${h.rooms?'✓':'○'} Multi-room device registered</p><p>✓ PWA install support</p></div>`;
}



async function diagnosticsView(){
  content.innerHTML='<div class=card>Running diagnostics…</div>';
  try{
    const d=await api('/api/diagnostics');
    content.innerHTML=`<div class=hero><span class=kicker>STABILITY & DIAGNOSTICS</span><h2>Diagnostics</h2><p class=muted>Runtime prerequisites and configuration health.</p><button class=btn onclick="diagnosticsView()">Run diagnostics</button></div><div class=diagGrid>${d.checks.map(c=>`<div class="card diagCard ${c.ok?'diagOk':'diagBad'}"><b>${c.ok?'✓':'!'} ${esc(c.name)}</b><small>${esc(c.detail)}</small></div>`).join('')}</div>`;
  }catch(e){content.innerHTML=errorCard(e)}
}




async function hydrateProfileMediaState(){
  const rows=await serverProfileState();
  if(!rows.length)return;
  const watched=new Set(), favs=[], history=[];
  for(const x of rows){
    if(x.watched)watched.add(String(x.mediaId));
    if(x.favourite)favs.push({type:x.kind,id:String(x.mediaId).replace(/^[^:]+:/,''),name:x.title,poster:x.poster||'',providerId:x.providerId||currentProvider});
    if((x.positionSeconds||0)>0||x.watched)history.push({type:x.kind,id:String(x.mediaId).replace(/^[^:]+:/,''),name:x.title,poster:x.poster||'',providerId:currentProvider,updated:new Date(x.updated).getTime()||Date.now()});
  }
  localStorage.setItem(watchedKey(),JSON.stringify([...watched].slice(-5000)));
  if(favs.length)localStorage.setItem(mediaFavKey(),JSON.stringify(favs.slice(0,500)));
  if(history.length)localStorage.setItem(historyKey(),JSON.stringify(history.slice(0,100)));
}
async function serverProfileState(){
  if(!currentProfile)return [];
  try{return await api('/api/profile-state/'+encodeURIComponent(currentProfile))}catch{return []}
}
async function syncProfileMediaState(mediaId,state){
  if(!currentProfile||!mediaId)return;
  try{await api('/api/profile-state/'+encodeURIComponent(currentProfile)+'/'+encodeURIComponent(mediaId),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(state)})}catch{}
}
async function profileSyncView(){
  const rows=await serverProfileState();
  content.innerHTML=`<div class=hero><span class=kicker>PROFILE SYNC</span><h2>Synced watch state</h2><p class=muted>Server-side state follows the selected profile across browsers and TVs.</p></div><div class=grid>${rows.length?rows.slice(0,100).map(x=>`<div class=card><b>${esc(x.title)}</b><small>${esc(x.kind)} · ${x.watched?'Watched':formatMediaTime(x.positionSeconds)}</small></div>`).join(''):'<div class=card>No synced state yet.</div>'}</div>`;
}




function epgNowNext(programmes,now=new Date()){
  const n=now.getTime();
  const sorted=[...(programmes||[])].sort((a,b)=>new Date(a.start)-new Date(b.start));
  const current=sorted.find(p=>new Date(p.start).getTime()<=n&&new Date(p.stop).getTime()>n);
  const next=sorted.find(p=>new Date(p.start).getTime()>n);
  return {current,next};
}
function epgProgress(pr){
  if(!pr)return 0;const now=Date.now(),a=new Date(pr.start).getTime(),b=new Date(pr.stop).getTime();
  return Math.max(0,Math.min(100,((now-a)/(b-a))*100));
}




function installPlayer2(video,context={}){
  if(!video)return;
  video.dataset.player2='true';
  video.addEventListener('loadedmetadata',()=>{
    try{
      if(context.resumeSeconds>5 && context.resumeSeconds<video.duration-10) video.currentTime=context.resumeSeconds;
    }catch{}
  },{once:true});
  video.addEventListener('ended',()=>document.body.classList.add('playerEnded'),{once:true});
}
function player2Tracks(video){
  if(!video)return {audio:0,text:0};
  return {audio:video.audioTracks?.length||0,text:video.textTracks?.length||0};
}
function togglePlayerFit(){
  const v=document.querySelector('video');if(!v)return;
  v.classList.toggle('playerContain');
}




function libraryFacetValues(rows,key){
  return [...new Set((rows||[]).map(x=>x?.[key]).filter(Boolean))].sort();
}
function library2Sort(rows,mode){
  const r=[...(rows||[])];
  if(mode==='title')r.sort((a,b)=>(a.name||'').localeCompare(b.name||''));
  if(mode==='year')r.sort((a,b)=>(Number(b.year)||0)-(Number(a.year)||0));
  if(mode==='added')r.sort((a,b)=>new Date(b.addedAt||0)-new Date(a.addedAt||0));
  return r;
}




async function cancelDownload(id){await jpost('/api/downloads/'+encodeURIComponent(id)+'/cancel',{});downloadView()}
async function retryDownload(id){await jpost('/api/downloads/'+encodeURIComponent(id)+'/retry',{});downloadView()}




function showTvMiniGuide(){
  if(!document.documentElement.classList.contains('isTV'))return;
  let box=$('#tvMiniGuide');if(box){box.remove();return}
  box=document.createElement('div');box.id='tvMiniGuide';box.className='tvMiniGuide';
  box.innerHTML=`<b>TV quick menu</b><button onclick="show('guide');$('#tvMiniGuide')?.remove()">Guide</button><button onclick="show('recordings');$('#tvMiniGuide')?.remove()">DVR</button><button onclick="show('search');$('#tvMiniGuide')?.remove()">Search</button>`;
  document.body.appendChild(box);box.querySelector('button')?.focus();
}
window.addEventListener('keydown',e=>{
  if(!document.documentElement.classList.contains('isTV'))return;
  if(e.key==='g'||e.key==='G'||e.key==='Guide'){e.preventDefault();showTvMiniGuide()}
});




let deferredInstallPrompt=null;
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();deferredInstallPrompt=e});
async function installMyOnlineTv(){
  if(!deferredInstallPrompt){alert('Use your browser menu to install/add MyOnline TV to the home screen.');return}
  deferredInstallPrompt.prompt();await deferredInstallPrompt.userChoice;deferredInstallPrompt=null;
}
function mobileShareCurrent(){
  if(navigator.share)navigator.share({title:'MyOnline TV',url:location.href}).catch(()=>{});
}




async function platformView(){
  const s=await api('/api/platform/status');
  content.innerHTML=`<div class="hero platformHero"><span class=kicker>MYONLINE TV 3.0</span><h2>${esc(s.platform)}</h2><p>One self-hosted platform for Live TV, DVR, Movies, Series and personal media.</p></div><div class=statsGrid><div class=statCard><b>${s.providers}</b><small>IPTV providers</small></div><div class=statCard><b>${s.storageTargets}</b><small>Storage targets</small></div><div class=statCard><b>${s.dvrRules}</b><small>DVR rules</small></div><div class=statCard><b>${s.rooms}</b><small>Rooms</small></div></div><div class=card><h3>Platform capabilities</h3><div class=capabilityGrid>${s.features.map(x=>`<span>✓ ${esc(x)}</span>`).join('')}</div></div><div class=row><button class=btn onclick="show('diagnostics')">Run diagnostics</button><button class=btn onclick="show('appliance')">Appliance</button><button class=btn onclick="show('library')">Library</button><button class=btn onclick="show('recordings')">DVR</button></div>`;
}



// v3.1.0 Source architecture
let effectiveSources=null;
async function refreshEffectiveSources(){try{effectiveSources=await api('/api/sources/effective')}catch{effectiveSources=null}}


// v3.2.0 Player 3.0 shortcuts and preferences
document.addEventListener('keydown',e=>{
 if(e.defaultPrevented)return;
 const v=document.querySelector('video'),focused=document.activeElement;
 if(!v||focused?.matches('button,a,input,textarea,select,[contenteditable=true]'))return;
 if(e.key===' '){e.preventDefault();v.paused?v.play().catch(()=>{}):v.pause()}
 if(currentView!=='live'&&focused===v&&Number.isFinite(v.duration)){
   if(e.key==='ArrowRight'){e.preventDefault();v.currentTime=Math.min(v.duration,v.currentTime+10)}
   if(e.key==='ArrowLeft'){e.preventDefault();v.currentTime=Math.max(0,v.currentTime-10)}
 }
 if(e.key.toLowerCase()==='m')v.muted=!v.muted;
 if(e.key.toLowerCase()==='f'&&v.requestFullscreen)v.requestFullscreen().catch(()=>{});
});


// v3.3.0 DVR helpers
async function dvrEngineStatus(){try{return await api('/api/dvr/engine')}catch{return null}}


// v3.4.0 Live mini-guide state
let miniGuideEnabled=true;
function toggleMiniGuide(){miniGuideEnabled=!miniGuideEnabled;document.body.classList.toggle('miniGuideOff',!miniGuideEnabled)}


// v3.5.0 Unified-library preference helper
async function libraryPreferences(){try{return await api('/api/library/preferences')}catch{return {mergeDuplicates:true,preferredSource:'auto'}}}


// v3.7.0 Admin overview helper
async function adminOverview(){try{return await api('/api/admin/overview')}catch{return null}}


// v3.9.0 TV/mobile focus recovery
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&matchMedia('(pointer:coarse)').matches){document.querySelector('nav button:not(.hidden):not(.navConfigHidden)')?.focus({preventScroll:true})}});
window.addEventListener('pageshow',()=>updateResponsiveMode());
window.addEventListener('orientationchange',()=>setTimeout(updateResponsiveMode,80));


// v4.2.0 Sources 2.0
async function refreshSourceAvailability(){
  try{
    const s=await api('/api/sources/effective');
    document.body.dataset.iptvSourceMode=(s&&s.iptv&&s.iptv.mode)||'unknown';
    document.body.dataset.plexSourceMode=(s&&s.plex&&s.plex.mode)||'unknown';
    document.body.dataset.jellyfinSourceMode=(s&&s.jellyfin&&s.jellyfin.mode)||'unknown';
    document.querySelectorAll('[data-requires-source]').forEach(el=>{
      const k=el.dataset.requiresSource, state=s&&s[k];
      el.classList.toggle('sourceUnavailable',!!state&&!state.available);
      el.setAttribute('aria-disabled',state&&!state.available?'true':'false');
    });
    return s;
  }catch{return null;}
}
window.addEventListener('pageshow',refreshSourceAvailability);


// v4.3.0 Unified Home
const homeSections=['continue','live','nextup','recent','favorites','library'];
function applyHomeLayout(order){
 const host=document.querySelector('#homeView,#view-home,[data-view="home"]'); if(!host)return;
 (order||homeSections).forEach(id=>{const el=host.querySelector(`[data-home-section="${id}"]`);if(el)host.appendChild(el)});
}
function personalizeHome(){
 const h=new Date().getHours();
 document.body.dataset.daypart=h<11?'morning':h<17?'day':h<22?'evening':'night';
 applyHomeLayout();
}
window.addEventListener('pageshow',personalizeHome);


// v4.4.0 Player 4.0
function attachPlayerRecovery(video){
 if(!video||video.dataset.recoveryAttached)return; video.dataset.recoveryAttached='1';
 let retries=0;
 video.addEventListener('stalled',()=>{
   if(isCurrentPlaybackVideo(video)&&video.dataset.userPaused!=='1'&&retries++<2&&video.currentTime>0){
     const pos=video.currentTime; video.load();
     try{video.currentTime=pos}catch{}
     video.play().catch(()=>{});
   }
 });
 video.addEventListener('playing',()=>{retries=0});
 video.addEventListener('dblclick',()=>video.requestFullscreen&&video.requestFullscreen().catch(()=>{}));
}
function scanPlayers(){document.querySelectorAll('video').forEach(attachPlayerRecovery)}
new MutationObserver(scanPlayers).observe(document.documentElement,{childList:true,subtree:true});
window.addEventListener('pageshow',scanPlayers);


// v4.5.0 Live TV & EPG 4.0
document.addEventListener('keydown',e=>{
 if(!['PageUp','PageDown'].includes(e.key))return;
 const rows=[...document.querySelectorAll('[data-channel-key],.channelRow,.liveChannel')].filter(x=>x.offsetParent!==null);
 if(!rows.length)return;
 const current=rows.indexOf(document.activeElement);
 const i=current<0?0:current;
 const n=e.key==='PageDown'?Math.min(rows.length-1,i+1):Math.max(0,i-1);
 if(rows[n]&&rows[n].focus){rows[n].focus();rows[n].scrollIntoView({block:'nearest'});e.preventDefault()}
});


// v4.6.0 DVR 4.0
async function refreshDvrOverview(){
 try{
  const values=await Promise.all([api('/api/dvr/engine'),api('/api/dvr/upcoming'),api('/api/dvr/conflicts')]);
  window.__myOnlineDvr={engine:values[0],upcoming:values[1],conflicts:values[2],refreshedAt:new Date().toISOString()};
  document.body.dataset.dvrConflicts=Array.isArray(values[2])&&values[2].length?'true':'false';
  return window.__myOnlineDvr;
 }catch{return null;}
}
window.addEventListener('pageshow',refreshDvrOverview);


// v4.7.0 Household
async function refreshHouseholdState(){
 try{
  const values=await Promise.all([api('/api/household/preferences'),api('/api/household/sync-status')]);
  window.__myOnlineHousehold={prefs:values[0],sync:values[1]};
  document.body.dataset.handoffEnabled=values[0]&&values[0].handoffEnabled===false?'false':'true';
  return window.__myOnlineHousehold;
 }catch{return null;}
}
window.addEventListener('pageshow',refreshHouseholdState);


// v4.8.0 PWA 3.0
let myOnlineInstallPrompt=null;
window.addEventListener('online',()=>{document.body.dataset.network='online'});
window.addEventListener('offline',()=>{document.body.dataset.network='offline'});
window.addEventListener('beforeinstallprompt',e=>{
 e.preventDefault();
 myOnlineInstallPrompt=e;
 document.body.dataset.pwaInstallable='true';
});
async function installMyOnlineTv(){
 if(!myOnlineInstallPrompt)return false;
 myOnlineInstallPrompt.prompt();
 await myOnlineInstallPrompt.userChoice;
 myOnlineInstallPrompt=null;
 document.body.dataset.pwaInstallable='false';
 return true;
}
window.addEventListener('pageshow',()=>{document.body.dataset.network=navigator.onLine?'online':'offline'});


// v4.9.0 Appliance Manager
async function applianceManagerSnapshot(){
 try{
  const values=await Promise.all([
   api('/api/appliance/health'),
   api('/api/appliance/readiness'),
   api('/api/platform/status'),
   api('/api/system/backup-readiness')
  ]);
  window.__myOnlineAppliance={health:values[0],readiness:values[1],platform:values[2],backup:values[3],checkedAt:new Date().toISOString()};
  return window.__myOnlineAppliance;
 }catch{return null;}
}


// v5.0.0 Unified Media Appliance
window.MYONLINE_PRODUCT={name:'MyOnline TV',version:null,generation:5,experience:'Unified Media Appliance'};
async function unifiedMediaReadiness(){
 const result={version:window.MYONLINE_PRODUCT?.version||null,network:navigator.onLine,checkedAt:new Date().toISOString()};
 try{result.sources=await api('/api/sources/effective')}catch{}
 try{result.appliance=await api('/api/appliance/readiness')}catch{}
 return result;
}


// v5.1.0 Stability & Performance
window.MYONLINE_RUNTIME={requests:0,failures:0,lastFailure:null,startedAt:new Date().toISOString()};
window.addEventListener('error',e=>{window.MYONLINE_RUNTIME.failures++;window.MYONLINE_RUNTIME.lastFailure=String(e.message||'error')});
window.addEventListener('unhandledrejection',e=>{window.MYONLINE_RUNTIME.failures++;window.MYONLINE_RUNTIME.lastFailure=String(e.reason||'promise rejection')});
function runtimeSnapshot(){return {...window.MYONLINE_RUNTIME,online:navigator.onLine,visibility:document.visibilityState,at:new Date().toISOString()}}


// v5.2.0 Source Engine 3.0
window.MyOnlineSourceEngine={
 state:null,
 async refresh(){try{this.state=await api('/api/sources/effective');return this.state}catch{this.state=null;return null}},
 mode(type){return this.state&&this.state[type]?this.state[type].mode:'unknown'},
 available(type){return !!(this.state&&this.state[type]&&this.state[type].available)},
 async require(type){if(!this.state)await this.refresh();return this.available(type)}
};
window.addEventListener('pageshow',()=>window.MyOnlineSourceEngine.refresh());


// v5.3.0 Smart Player
window.MyOnlineSmartPlayer={
 attach(video){
  if(!video||video.dataset.smartPlayer)return; video.dataset.smartPlayer='1';
  video.addEventListener('loadedmetadata',()=>{video.dataset.durationKnown=Number.isFinite(video.duration)?'true':'false'});
  video.addEventListener('waiting',()=>document.body.dataset.playerState='buffering');
  video.addEventListener('playing',()=>document.body.dataset.playerState='playing');
  video.addEventListener('pause',()=>document.body.dataset.playerState='paused');
  video.addEventListener('ended',()=>document.body.dataset.playerState='ended');
 },
 scan(){document.querySelectorAll('video').forEach(v=>this.attach(v))}
};
new MutationObserver(()=>window.MyOnlineSmartPlayer.scan()).observe(document.documentElement,{subtree:true,childList:true});
window.addEventListener('pageshow',()=>window.MyOnlineSmartPlayer.scan());


// v5.4.0 Live TV Experience
window.MyOnlineChannelHistory={
 get key(){return 'myonline-channel-history:'+privateScope()},
 load(){try{return JSON.parse(localStorage.getItem(this.key)||'[]')}catch{return []}},
 add(channel){if(!channel)return;let a=this.load().filter(x=>x.id!==channel.id);a.unshift(channel);localStorage.setItem(this.key,JSON.stringify(a.slice(0,12)))},
 clear(){localStorage.removeItem(this.key)}
};
let numericChannelBuffer='',numericChannelTimer=null;
document.addEventListener('keydown',e=>{
 if(!/^[0-9]$/.test(e.key)||['INPUT','TEXTAREA'].includes(document.activeElement&&document.activeElement.tagName))return;
 numericChannelBuffer=(numericChannelBuffer+e.key).slice(-4);
 document.body.dataset.channelNumber=numericChannelBuffer;
 clearTimeout(numericChannelTimer);
 numericChannelTimer=setTimeout(()=>{window.dispatchEvent(new CustomEvent('myonline:channel-number',{detail:numericChannelBuffer}));numericChannelBuffer='';delete document.body.dataset.channelNumber},900);
});


// v5.5.0 DVR Scheduler
window.MyOnlineDvrScheduler={
 state:null,
 async refresh(){
  try{
   const r=await Promise.all([api('/api/dvr/engine'),api('/api/dvr/upcoming'),api('/api/dvr/conflicts')]);
   this.state={engine:r[0],upcoming:r[1],conflicts:r[2],at:new Date().toISOString()};
   document.body.dataset.dvrConflict=this.state.conflicts&&this.state.conflicts.length?'true':'false';
   return this.state;
  }catch{return null}
 },
 next(){return this.state&&this.state.upcoming&&this.state.upcoming.length?this.state.upcoming[0]:null}
};
window.addEventListener('pageshow',()=>window.MyOnlineDvrScheduler.refresh());


// v5.6.0 Unified Library 4.0
window.MyOnlineLibrary={
 normalizeTitle(s){return String(s||'').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu,' ').trim()},
 key(item){return [this.normalizeTitle(item&&item.title),item&&item.year||''].join('|')},
 group(items){const m=new Map();(items||[]).forEach(x=>{const k=this.key(x);if(!m.has(k))m.set(k,[]);m.get(k).push(x)});return [...m.values()]},
 preferred(group,source){return (group||[]).find(x=>x.source===source)||(group||[])[0]||null}
};


// v5.7.0 Recommendations
window.MyOnlineRecommendations={
 score(item){
  let s=0;
  if(item&&item.continueWatching)s+=100;
  if(item&&item.nextEpisode)s+=80;
  if(item&&item.favorite)s+=40;
  if(item&&item.recentlyAdded)s+=20;
  if(item&&item.available===false)s-=1000;
  return s;
 },
 rank(items,limit=24){return [...(items||[])].sort((a,b)=>this.score(b)-this.score(a)).slice(0,limit)}
};


// v5.8.0 Multi-room & Remote
window.MyOnlineRemote={
 send(command,detail={}){window.dispatchEvent(new CustomEvent('myonline:remote',{detail:{command,...detail,at:Date.now()}}))},
 play(){this.send('play')},pause(){this.send('pause')},next(){this.send('next')},previous(){this.send('previous')},
 volume(value){this.send('volume',{value})}
};
window.addEventListener('myonline:remote',e=>{
 const v=document.querySelector('video'); if(!v)return;
 if(e.detail.command==='play')v.play().catch(()=>{});
 if(e.detail.command==='pause')v.pause();
 if(e.detail.command==='volume'&&Number.isFinite(Number(e.detail.value)))v.volume=Math.max(0,Math.min(1,Number(e.detail.value)));
});


// v5.9.0 Appliance Operations
window.MyOnlineOperations={
 snapshot:null,
 async refresh(){
  try{
   const r=await Promise.all([api('/api/appliance/health'),api('/api/appliance/readiness'),api('/api/system/backup-readiness'),api('/api/platform/status')]);
   this.snapshot={health:r[0],readiness:r[1],backup:r[2],platform:r[3],at:new Date().toISOString()};
   return this.snapshot;
  }catch{return null}
 },
 exportSupportSummary(){
  const data={product:window.MYONLINE_PRODUCT||null,runtime:runtimeSnapshot?runtimeSnapshot():null,operations:this.snapshot};
  return JSON.stringify(data,null,2);
 }
};


// v31.2.0 Native Client Generation
window.MYONLINE_PRODUCT={name:'MyOnline TV',version:null,generation:6,experience:'Server + Web/PWA + Native Client API'};
window.MyOnlineClientBridge={
 version:1,
 capabilities(){return {sourceEngine:true,player:true,live:true,guide:true,library:true,dvr:true,profiles:true,rooms:true,remote:true}},
 emit(name,detail={}){window.dispatchEvent(new CustomEvent('myonline:client',{detail:{name,...detail,at:Date.now()}}))}
};


// v31.2.0 — Performance Engine
const perfCache=new Map();
function perfCacheGet(key,maxAgeMs){
  const x=perfCache.get(privateScope()+':'+key);
  return x && Date.now()-x.at<maxAgeMs ? x.value : null;
}
async function perfCachedApi(key,url,maxAgeMs=30000,options={}){
  const cached=perfCacheGet(key,maxAgeMs);
  if(cached!==null)return cached;
  const value=await api(url,options);
  perfCache.set(privateScope()+':'+key,{at:Date.now(),value});
  return value;
}
async function prefetchViewData(view){
  try{
    if(!currentProvider)return;
    if(view==='live'){
      await perfCachedApi('channels:'+currentProvider,'/api/channels/'+currentProvider,30000,{timeoutMs:12000,attempts:1});
    }else if(view==='guide'){
      await perfCachedApi('channels:'+currentProvider,'/api/channels/'+currentProvider,30000,{timeoutMs:12000,attempts:1});
    }else if(view==='library'){
      await Promise.all([
        perfCachedApi('unified:movies','/api/unified/movies',120000,{timeoutMs:20000,attempts:1}),
        perfCachedApi('unified:series','/api/unified/series',120000,{timeoutMs:20000,attempts:1})
      ]);
    }
  }catch{}
}
document.addEventListener('pointerover',e=>{
  const b=e.target.closest?.('[data-view]');
  if(b?.dataset?.view)prefetchViewData(b.dataset.view);
},{passive:true});


// v31.2.0 — Live TV 3.0
let liveNumberBuffer='',liveNumberTimer=null;
function showLiveZapOverlay(c){
  let box=$('#liveZapOverlay');
  if(!box){box=document.createElement('div');box.id='liveZapOverlay';box.className='liveZapOverlay';document.body.appendChild(box)}
  const pg=liveProgramFor(c);
  box.innerHTML=`<div class=zapLogo>${c.logo?`<img src="${escAttr(c.logo)}">`:''}</div><div><b>${esc(c.number?c.number+' · ':'')}${esc(channelName(c))}</b><span>${esc(pg.now?.title||'Live TV')}</span>${pg.next?`<small>Next: ${esc(pg.next.title)}</small>`:''}</div>`;
  box.classList.add('visible');
  clearTimeout(box._hide);box._hide=setTimeout(()=>box.classList.remove('visible'),2600);
}
function tuneLiveNumber(){
  if(!liveNumberBuffer)return;
  const n=Number(liveNumberBuffer);liveNumberBuffer='';
  const c=livePlayerChannelRows().find(x=>Number(x.number)===n);
  if(c){showLiveZapOverlay(c);playLive(c.key,c.name)}
}
document.addEventListener('keydown',e=>{
  if(currentView!=='live'||['INPUT','SELECT','TEXTAREA'].includes(document.activeElement?.tagName))return;
  if(/^[0-9]$/.test(e.key)){
    e.preventDefault();liveNumberBuffer=(liveNumberBuffer+e.key).slice(-4);
    let box=$('#liveNumberOverlay');
    if(!box){box=document.createElement('div');box.id='liveNumberOverlay';box.className='liveNumberOverlay';document.body.appendChild(box)}
    box.textContent=liveNumberBuffer;box.classList.add('visible');
    clearTimeout(liveNumberTimer);
    liveNumberTimer=setTimeout(()=>{box.classList.remove('visible');tuneLiveNumber()},900);
  }
});


// v31.2.0 — Guide 3.0
function scrollGuideToNow(){
  const wrap=document.querySelector('.timelineWrap');
  const line=document.querySelector('.programLane .nowLine');
  if(!wrap||!line)return;
  const lane=line.parentElement;
  const x=line.offsetLeft - wrap.clientWidth*.35 + lane.offsetLeft;
  wrap.scrollTo({left:Math.max(0,x),behavior:'smooth'});
}
function guideKeyboard(e){
  if(e.defaultPrevented||currentView!=='guide'||['INPUT','SELECT','TEXTAREA'].includes(document.activeElement?.tagName))return;
  if(e.key==='Home'||e.key.toLowerCase()==='n'){e.preventDefault();scrollGuideToNow()}
}
document.addEventListener('keydown',guideKeyboard);


// v31.2.0 — Unified Library End-to-End
function unifiedSourceScore(s){
  let score=0;
  if(s.poster)score+=2;
  if(s.rating)score+=1;
  if(String(s.source).toLowerCase()==='plex')score+=2;
  if(String(s.source).toLowerCase()==='jellyfin')score+=1;
  return score;
}
function bestUnifiedSource(group){
  return [...(group?.sources||[])].sort((a,b)=>unifiedSourceScore(b)-unifiedSourceScore(a))[0]||null;
}
async function playBestUnified(group){
  const best=bestUnifiedSource(group);
  if(group.mediaKind==='series')return playUnifiedItem({...best,kind:'series'});return playUnifiedWithFallback(group);
}


// v31.2.0 — Unified Playback Engine
async function tryUnifiedPlaybackSource(item){
  const parts=String(item?.id||'').split(':');
  if(parts.length<3)throw new Error('Invalid unified media source.');
  const source=parts[0],providerId=parts[1],itemId=parts.slice(2).join(':');
  const r=await api(`/api/unified/${encodeURIComponent(source)}/${encodeURIComponent(providerId)}/${encodeURIComponent(itemId)}/play`,{timeoutMs:20000,attempts:1});
  await playServerMedia(r.playToken,item.name||'Media','unified:'+String(item.id||''),false,item.poster||'');
  return true;
}
async function playUnifiedWithFallback(group){
  const candidates=[...(group?.sources||[])].sort((a,b)=>unifiedSourceScore(b)-unifiedSourceScore(a));
  let last=null;
  for(const candidate of candidates){
    try{
      await tryUnifiedPlaybackSource(candidate);
      liveStatus?.(`Playing from ${candidate.source||'media'}`,'ready');
      return true;
    }catch(e){last=e}
  }
  if(last)alert(friendlyError(last));
  return false;
}


// v31.2.0 — Home 3.0
const HOME3_DEFAULT=['continue','live','next','recordings','favourites','new'];
function home3Key(){return `myonline-home3:${privateScope()}`}
function getHome3Order(){try{return JSON.parse(localStorage.getItem(home3Key())||'null')||HOME3_DEFAULT}catch{return HOME3_DEFAULT}}
function saveHome3Order(order){localStorage.setItem(home3Key(),JSON.stringify(order))}
function home3Customize(){
  const current=getHome3Order();
  const value=prompt('Home sections, comma separated:\\ncontinue, live, next, recordings, favourites, new',current.join(', '));
  if(value===null)return;
  const allowed=new Set(HOME3_DEFAULT);
  const order=value.split(',').map(x=>x.trim()).filter(x=>allowed.has(x));
  if(order.length){saveHome3Order([...new Set(order)]);home()}
}


// v31.2.0 — Search 3.0
function searchHistoryKey(){return `myonline-search-history:${privateScope()}`}
function rememberSearch(q){
  q=String(q||'').trim();if(q.length<2)return;
  const rows=JSON.parse(localStorage.getItem(searchHistoryKey())||'[]').filter(x=>x.toLowerCase()!==q.toLowerCase());
  rows.unshift(q);localStorage.setItem(searchHistoryKey(),JSON.stringify(rows.slice(0,8)));
}
function recentSearches(){try{return JSON.parse(localStorage.getItem(searchHistoryKey())||'[]')}catch{return []}}
document.addEventListener('keydown',e=>{
  if(e.key==='/'&&!['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName)){
    e.preventDefault();show('search').then(()=>setTimeout(()=>document.querySelector('#globalSearch,#searchInput,input[placeholder*="Search"]')?.focus(),50));
  }
});


// v31.2.0 — DVR End-to-End
async function dvrHealthPanel(){
  const [status,conflicts,upcoming]=await Promise.all([
    api('/api/dvr/status').catch(()=>null),
    api('/api/dvr/conflicts').catch(()=>[]),
    api('/api/dvr/upcoming').catch(()=>[])
  ]);
  return {status,conflicts:Array.isArray(conflicts)?conflicts:[],upcoming:Array.isArray(upcoming)?upcoming:[]};
}
async function showDvrOperations(){
  try{
    const x=await dvrHealthPanel();
    let box=$('#dvrOperations');
    if(!box){box=document.createElement('div');box.id='dvrOperations';box.className='card dvrOperations';content.prepend(box)}
    box.innerHTML=`<h3>DVR operations</h3><div class=statsGrid><div class=statCard><b>${x.upcoming.length}</b><small>Upcoming</small></div><div class=statCard><b>${x.conflicts.length}</b><small>Conflicts</small></div><div class=statCard><b>${x.status?.active??0}</b><small>Active</small></div></div>${x.conflicts.length?`<p class=warning>Resolve ${x.conflicts.length} recording conflict${x.conflicts.length===1?'':'s'} before airtime.</p>`:'<p class=ok>No known recording conflicts.</p>'}`;
  }catch(e){console.warn('DVR operations',e)}
}


// v31.2.0 — Production Edition
window.MyOnlineTvProduction={
  version:null,
  clientMode:()=>document.body.dataset.clientMode||'unknown',
  runtimeSummary:()=>({
    online:navigator.onLine,
    clientMode:document.body.dataset.clientMode||'unknown',
    hls:!!window.Hls,
    serviceWorker:'serviceWorker' in navigator,
    reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches
  })
};


// v31.2.0 performance diagnostics
window.MyOnlinePerf={samples:[],mark(name,start){this.samples.push({name,ms:Math.round(performance.now()-start),at:Date.now()});this.samples=this.samples.slice(-200)},snapshot(){return [...this.samples]}};


// v31.2.0 Live TV 4.0 state
let livePreviousChannelKey=null,liveCurrentChannelKey=null;
function rememberLiveTune(key){if(key&&key!==liveCurrentChannelKey){livePreviousChannelKey=liveCurrentChannelKey;liveCurrentChannelKey=key}}
function previousLiveChannel(){const c=livePlayerChannelRows().find(x=>x.key===livePreviousChannelKey);if(c)return playLive(c.key,c.name)}


// v31.2.0 local phone remote client
async function remoteCommand(deviceId,command,value=null){return api('/api/devices/'+encodeURIComponent(deviceId)+'/command',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({command,value})})}


// v31.2.0 provider/device capability gate
async function advancedTvCapabilities(){try{return await api('/api/platform/v25/capabilities',{timeoutMs:5000,attempts:1})}catch{return {productionVerified:false}}}


// v31.2.0 — Admin UX Foundation
window.AdminUx = {
  sections: [
    {id:'overview',label:'Overview'},
    {id:'sources',label:'Sources'},
    {id:'users',label:'Users'},
    {id:'dvr',label:'DVR'},
    {id:'storage',label:'Storage'},
    {id:'devices',label:'Devices'},
    {id:'system',label:'System'}
  ],
  renderNav(active='overview'){
    return `<nav class="adminTopNav">${this.sections.map(x=>`<button class="adminTopNavBtn ${x.id===active?'active':''}" data-admin-section="${x.id}">${x.label}</button>`).join('')}</nav>`;
  },
  statusBadge(status,text){
    const s=(status||'unknown').toLowerCase();
    return `<span class="adminStatusBadge ${s}"><span class="dot"></span>${text||status||'Unknown'}</span>`;
  }
};
document.addEventListener('click',e=>{
  const b=e.target.closest?.('[data-admin-section]');
  if(!b)return;
  document.querySelectorAll('[data-admin-section]').forEach(x=>x.classList.toggle('active',x===b));
  document.querySelectorAll('.adminSection').forEach(x=>x.hidden=x.dataset.adminPanel!==b.dataset.adminSection);
});


// v31.2.0 — Admin Overview & Health
async function renderAdminOverviewV2(target){
  const host=typeof target==='string'?document.querySelector(target):target;
  if(!host)return;
  host.innerHTML='<div class="adminSkeleton">Loading system health…</div>';
  try{
    const x=await api('/api/admin/overview-v2',{timeoutMs:6000,attempts:1});
    host.innerHTML=`<section class="adminOverview">
      <div class="adminCardGrid">
        <article class="adminCard"><div>${AdminUx.statusBadge(x.health,'System healthy')}</div><h3>MyOnline TV</h3><p>Version ${esc(x.version)}</p></article>
        <article class="adminCard"><h3>Runtime</h3><p>.NET ${esc(x.runtime)}</p><small>${esc(x.machine)}</small></article>
        <article class="adminCard"><h3>Uptime</h3><p>${Math.round((x.uptime||0)/3600000)} hours</p><small>Updated ${new Date(x.timestamp).toLocaleTimeString()}</small></article>
      </div>
      <div id="adminNeedsAttention" class="adminAttention"></div>
    </section>`;
  }catch(e){host.innerHTML=`<div class="adminError">Could not load health overview: ${esc(friendlyError(e))}</div>`}
}


// v31.2.0 — Admin Sources
function adminSourceCard(s){
  return `<article class="adminCard adminSourceCard">
    <div class="adminCardHead"><div><h3>${esc(s.name||s.type||'Source')}</h3><small>${esc(s.detail||'')}</small></div>${AdminUx.statusBadge(s.status||'unknown',s.statusText||s.status||'Unknown')}</div>
    <div class="adminSourceStats">${(s.stats||[]).map(x=>`<div><b>${esc(String(x.value))}</b><small>${esc(x.label)}</small></div>`).join('')}</div>
    <div class="adminActions"><button class="btn" data-source-test="${escAttr(s.id||'')}">Test connection</button><button class="btn" data-source-refresh="${escAttr(s.id||'')}">Refresh</button><button class="btn" data-source-edit="${escAttr(s.id||'')}">Edit</button></div>
  </article>`;
}


// v31.2.0 — Admin DVR & Storage
function adminDvrSummary(x){
  return `<div class="adminCardGrid">
    ${[['Active',x.active],['Upcoming',x.upcoming],['Failed',x.failed],['Conflicts',x.conflicts]].map(([k,v])=>`<article class="adminCard adminMetric"><b>${Number(v||0)}</b><small>${k}</small></article>`).join('')}
  </div>`;
}
function adminStorageBar(used,total){
  const pct=total>0?Math.min(100,Math.max(0,used/total*100)):0;
  return `<div class="storageBar"><span style="width:${pct.toFixed(1)}%"></span></div><small>${pct.toFixed(0)}% used</small>`;
}


// v31.2.0 — Admin Users & Devices
function adminUserRow(u){
  return `<div class="adminListRow"><div><b>${esc(u.name||u.username||'User')}</b><small>${esc((u.roles||[]).join(', '))}</small></div><div>${AdminUx.statusBadge(u.enabled===false?'warning':'ok',u.enabled===false?'Disabled':'Enabled')}<button class="btn" data-user-edit="${escAttr(u.id||'')}">Edit</button></div></div>`;
}
function adminDeviceRow(d){
  return `<div class="adminListRow"><div><b>${esc(d.name||'Device')}</b><small>${esc(d.kind||'')} · ${esc(d.room||'Unassigned')}</small></div><div>${AdminUx.statusBadge(d.online?'ok':'warning',d.online?'Online':'Offline')}<button class="btn" data-device-manage="${escAttr(d.id||'')}">Manage</button></div></div>`;
}


// v31.2.0 — Admin Diagnostics
function diagnosticGrade(ms){
  return ms<500?['excellent','Excellent']:ms<1000?['good','Good']:ms<2000?['warning','Slow']:['error','Very slow'];
}
function diagnosticTimingRow(name,ms){
  const [cls,label]=diagnosticGrade(Number(ms||0));
  const pct=Math.min(100,Math.max(4,Number(ms||0)/25));
  return `<div class="diagRow"><div><b>${esc(name)}</b><small>${Math.round(ms||0)} ms · ${label}</small></div><div class="diagMeter ${cls}"><span style="width:${pct}%"></span></div></div>`;
}


// v31.2.0 — Backup, Update & Recovery
function adminRecoveryCard(x){
  return `<article class="adminCard">
    <div class="adminCardHead"><div><h3>Backup & Recovery</h3><small>Safe update workflow</small></div>${AdminUx.statusBadge(x?.healthy?'ok':'warning',x?.healthy?'Ready':'Check required')}</div>
    <div class="recoverySteps"><span>1. Backup</span><span>2. Verify</span><span>3. Update</span><span>4. Health check</span><span>5. Rollback if needed</span></div>
    <div class="adminActions"><button class="btn" data-admin-backup>Create backup</button><button class="btn" data-admin-update>Update MyOnline TV</button></div>
  </article>`;
}


// v31.2.0 — Mobile Admin
function adminMobileClass(){
  document.documentElement.classList.toggle('adminCompact',matchMedia('(max-width:720px)').matches);
}
addEventListener('resize',adminMobileClass,{passive:true});adminMobileClass();


// v31.2.0 Stream Doctor
function streamDoctorMetric(label,value,state='ok'){return `<div class="streamDoctorRow"><span>${esc(label)}</span><b class="${state}">${esc(String(value))}</b></div>`}
function renderStreamDoctor(x){return `<section class="card streamDoctor"><h3>Stream Doctor</h3>${streamDoctorMetric('Provider',x.provider||'Unknown',x.providerOk?'ok':'error')}${streamDoctorMetric('Codec',x.codec||'—')}${streamDoctorMetric('Resolution',x.resolution||'—')}${streamDoctorMetric('Bitrate',x.bitrate||'—')}${streamDoctorMetric('FPS',x.fps||'—')}${streamDoctorMetric('Buffer',x.buffer||'—')}${streamDoctorMetric('Playback mode',x.mode||'—')}</section>`}


// v31.2.0 Notification Center
const NotificationCenter={get key(){return 'myonline-notifications:'+privateScope()},all(){try{return JSON.parse(localStorage.getItem(this.key)||'[]')}catch{return[]}},push(n){const a=this.all();a.unshift({id:String(Date.now())+Math.random(),at:Date.now(),read:false,...n});localStorage.setItem(this.key,JSON.stringify(a.slice(0,100)));return a[0]},read(id){localStorage.setItem(this.key,JSON.stringify(this.all().map(x=>x.id===id?{...x,read:true}:x)))}};


// v31.2.0 What's On Tonight
function tonightFilter(rows,kind='all'){const now=new Date();return (rows||[]).filter(x=>{const d=new Date(x.start||x.startTime);return d.toDateString()===now.toDateString()&&d.getHours()>=17&&(kind==='all'||String(x.category||x.kind||'').toLowerCase().includes(kind))}).sort((a,b)=>new Date(a.start||a.startTime)-new Date(b.start||b.startTime))}


// v31.2.0 Unified Watchlist
const UnifiedWatchlist={key(){return `myonline-watchlist:${privateScope()}`},all(){try{return JSON.parse(localStorage.getItem(this.key())||'[]')}catch{return[]}},toggle(item){let a=this.all();const i=a.findIndex(x=>x.id===item.id);if(i>=0)a.splice(i,1);else a.unshift(item);localStorage.setItem(this.key(),JSON.stringify(a.slice(0,500)));return i<0}};


// v31.2.0 Sports Hub
function sportsMatches(rows,teams=[]){const n=teams.map(x=>String(x).toLowerCase()).filter(Boolean);return (rows||[]).filter(x=>{const t=String(x.title||'').toLowerCase();return n.some(q=>t.includes(q))||/(football|soccer|hockey|champions league|premier league|allsvenskan|match)/i.test(t)})}


// v31.2.0 Guest Mode
function enterGuestMode(){sessionStorage.setItem('myonline-guest:'+userScope(),'1');currentProfile='guest';show('home')} function isGuestMode(){return sessionStorage.getItem('myonline-guest:'+userScope())==='1'}


// v28.2 — shared safe async action wrapper
async function uiAction(action,{busyText='Working…',errorTitle='Action failed'}={}){
  try{return await action()}catch(e){console.error(errorTitle,e);alert(`${errorTitle}: ${friendlyError(e)}`);throw e}
}
window.MyOnlineRelease={version:null,qualityGate:'stabilization'};


// v28.3 — reusable UI states
function uiLoading(title='Loading…',detail='Please wait'){return `<div class="uiState loading"><span class="uiSpinner"></span><div><b>${esc(title)}</b><small>${esc(detail)}</small></div></div>`}
function uiEmpty(title='Nothing here yet',detail='',action=''){return `<div class="uiState empty"><b>${esc(title)}</b>${detail?`<small>${esc(detail)}</small>`:''}${action||''}</div>`}
function uiError(title='Could not load',detail=''){return `<div class="uiState error"><b>${esc(title)}</b><small>${esc(detail)}</small></div>`}


// v28.4 — consistent keyboard focus helper
function focusFirstInteractive(root=document){requestAnimationFrame(()=>root.querySelector('button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),[tabindex="0"]')?.focus())}
document.addEventListener('keydown',e=>{if(e.key==='Escape'){document.querySelector('[data-close]:not([hidden])')?.click()}});


// v39.13.0 — Playback Engine 3.0
// One playback contract for Live TV, Movies, Series, Continue Watching,
// Favorites, Search, unified libraries, direct URLs and downloaded media.
async function playbackEngine(request){
  if(!request) throw new Error('Playback request is required');
  const r={...request};
  const kind=String(r.kind||'').toLowerCase();
  const name=r.name||r.title||'Playback';

  try{
    if(Number(r.resumeSeconds)>0) pendingResumeSeconds=Math.max(0,Number(r.resumeSeconds)||0);

    if(kind==='continue' && r.item)
      return await resumeContinueItem({...r.item,__fromPlaybackEngine:true});

    if(kind==='live' || r.live){
      const live=r.live||r;
      return await recoverLivePlayback(live.channelKey||live.key,name);
    }

    if(kind==='unified' || kind==='movie' || kind==='series' || kind==='episode' || r.unified){
      const item=r.unified||r.item||r;
      return await playUnifiedWithFallback(item);
    }

    if(kind==='server-token' && r.token){
      await playServerMedia(r.token,name,r.mediaId||null,!!r.forceTranscode,r.poster||'');
      return {mode:'server-token'};
    }

    if(kind==='download' && r.url){
      playMedia(r.url,name,r.mediaId||r.id||null);
      return {mode:'download'};
    }

    if(r.url){
      playMedia(r.url,name,r.mediaId||r.id||null);
      return {mode:'direct-url'};
    }

    throw new Error('Unsupported playback request');
  }catch(error){
    console.error('Playback Engine 3.0 failed', {kind,name,error});
    throw error;
  }
}

function playbackFromContinue(item){
  return playbackEngine({kind:'continue',item,name:item?.title||item?.name||'Continue watching',resumeSeconds:item?.positionSeconds||0});
}

function playbackFromFavourite(item){
  if(item?.url) return playbackEngine({kind:'direct',url:item.url,name:item.title||item.name||'Favourite',mediaId:item.id});
  return openHomeFavourite(item);
}

function playbackFromSearch(item){
  return playbackEngine({kind:'unified',unified:item,name:item?.name||item?.title||'Search result'});
}


// v28.6 — Live TV recovery wrapper
async function recoverLivePlayback(channelKey,name){
  try{return await playLive(channelKey,name,false)}
  catch(first){console.warn('Live direct/remux failed; retrying transcoded',first);return await playLive(channelKey,name,true)}
}


// v28.8 — deterministic unified identity helper
function unifiedMediaIdentity(x){return `${String(x.kind||x.type||'media').toLowerCase()}|${String(x.title||'').toLowerCase().replace(/[^a-z0-9]+/g,'')}|${x.year||0}`}


// v28.9 — DVR health summary from real existing endpoints
async function dvrProductionHealth(){
  const [status,conflicts,upcoming]=await Promise.all([api('/api/dvr/status'),api('/api/dvr/conflicts'),api('/api/dvr/upcoming')]);
  return {status,conflicts,upcoming,ok:!(conflicts||[]).length};
}


// v29.2 — local recommendation score; no cloud dependency
function localRecommendationScore(x){return Number(x.metadataScore||0)+(x.favourite?30:0)+(x.inProgress?20:0)+(x.recentlyWatched?8:0)}


// v29.3 — server notification read helper
async function markNotificationRead(id){await api('/api/notifications/'+encodeURIComponent(id)+'/read',{method:'POST'});return true}


// v29.7 — tiny local timing API for diagnostics
const PerfMark={start:n=>performance.mark(n+':start'),end:n=>{performance.mark(n+':end');try{return performance.measure(n,n+':start',n+':end').duration}catch{return null}}};


async function personalHomeModel(){
  return await api('/api/home/personal');
}
function personalHomeEmptyState(){
  return `<section class="personalHomeEmpty"><span class=eyebrow>MY ONLINE TV</span><h2>Add your first media source</h2><p>Connect your own IPTV, Plex or Jellyfin account to build your personal Home screen.</p><button class=btn onclick="restartOnboarding()">Open setup guide</button></section>`;
}


async function sourceDoctorSummary(){return await api('/api/source-doctor/summary')}


async function playbackEngineV4Capabilities(){return await api('/api/playback/engine-v4')}


function unifiedMediaKey(x){return `${String(x.type||'').toLowerCase()}|${String(x.title||'').trim().toLowerCase()}|${x.year||''}`}
function dedupeUnifiedMedia(items){
  const map=new Map();
  for(const x of (items||[])){const k=unifiedMediaKey(x);if(!map.has(k))map.set(k,x)}
  return [...map.values()];
}


async function skipOnboarding(){
  try{
    await api('/api/onboarding/skip',{method:'POST'});
    providers=await api('/api/providers').catch(()=>[]);
    mediaLibraries=await api('/api/media-libraries').catch(()=>[]);
    renderMediaLibraryNav();
    if(!currentProvider&&providers.length)currentProvider=providers[0].id;
    show('home');
  }catch(e){
    const target=document.querySelector('#onboardingBody');
    if(target) target.insertAdjacentHTML('beforeend',`<div class=error>${friendlyError(e)}</div>`);
  }
}

async function neverShowOnboarding(){
  try{
    await api('/api/onboarding/never-show',{method:'POST'});
    providers=await api('/api/providers').catch(()=>[]);
    mediaLibraries=await api('/api/media-libraries').catch(()=>[]);
    renderMediaLibraryNav();
    if(!currentProvider&&providers.length)currentProvider=providers[0].id;
    show('home');
  }catch(e){
    const target=document.querySelector('#onboardingBody');
    if(target) target.insertAdjacentHTML('beforeend',`<div class=error>${friendlyError(e)}</div>`);
  }
}

async function restartOnboarding(){
  try{
    await api('/api/onboarding/restart',{method:'POST'});
    const state=await api('/api/onboarding/status');
    await firstLoginGuide(state);
  }catch(e){console.error(e)}
}

document.addEventListener('change',e=>{
  if(e.target?.id==='profileOwner'){
    const name=$('#profileName');
    if(name && !name.value.trim()) name.value=e.target.value||'';
  }
});


// v32.0.0 — Playback & Stability
async function releaseV32Status(){return await api('/api/v32/playback-stability')}
async function playbackDiagnosticSnapshot(){
  const [release,providers,diag]=await Promise.all([
    api('/api/v32/playback-stability'),
    api('/api/providers/health').catch(e=>({error:friendlyError(e)})),
    api('/api/diagnostics').catch(e=>({error:friendlyError(e)}))
  ]);
  return {generatedAt:new Date().toISOString(),release,providers,diagnostics:diag};
}
async function copyPlaybackDiagnostics(){
  try{
    const snapshot=await playbackDiagnosticSnapshot();
    await navigator.clipboard.writeText(JSON.stringify(snapshot,null,2));
    alert('Playback diagnostics copied.');
  }catch(e){alert(friendlyError(e))}
}



// v33.0.0 — TV Experience
async function releaseV33Experience(){return await api('/api/v33/tv-experience')}
function tvFocusRing(root=document){
  const nodes=[...root.querySelectorAll('button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),[tabindex="0"]')]
    .filter(x=>x.offsetParent!==null);
  return {nodes,first:()=>nodes[0]?.focus(),last:()=>nodes.at(-1)?.focus()};
}
function tvHomeJump(section){
  const map={continue:'.continueRow',live:'.liveNowRail',new:'.posterRail',favourites:'.mediaFavStar'};
  const el=document.querySelector(map[section]||section);
  if(el){el.scrollIntoView({block:'center',behavior:'smooth'});el.querySelector?.('button,a,[tabindex="0"]')?.focus();return true}
  return false;
}



// v34.3.0 — Cleanup release
async function releaseV34Advanced(){return await api('/api/v34/advanced-features')}
async function advancedPlatformSnapshot(){
  const [advanced,rooms,search,watchlist]=await Promise.all([
    api('/api/v34/advanced-features'),
    api('/api/rooms/capabilities').catch(()=>null),
    api('/api/search/v4/capabilities').catch(()=>null),
    api('/api/watchlist/capabilities').catch(()=>null)
  ]);
  return {advanced,rooms,search,watchlist};
}



// v35.1.0 — Live TV Experience
// Device-friendly channel zapping, remote keys, mobile swipe and guarded stall recovery.
window.MyOnlineLiveExperience={
  version:'runtime',
  recoveryAttempts:0,
  recoveryTimer:null,
  lastPlayingAt:0,
  install(video){
    if(!video||video.dataset.live351==='1')return;
    video.dataset.live351='1';
    this.recoveryAttempts=0;
    const healthy=()=>{this.lastPlayingAt=Date.now();this.recoveryAttempts=0;clearTimeout(this.recoveryTimer)};
    video.addEventListener('playing',healthy);
    video.addEventListener('timeupdate',()=>{if(!video.paused)healthy()},{passive:true});
    // The active player owns buffering and reconnection; this legacy layer only handles input.
    this.installSwipe(video);
    this.installMediaSession();
  },
  armRecovery(video){
    clearTimeout(this.recoveryTimer);
    this.recoveryTimer=setTimeout(()=>{
      if(!isCurrentPlaybackVideo(video)||video.paused||video.ended||!liveCurrentChannel)return;
      if(this.recoveryAttempts>=1){liveStatus('Stream stalled — press Enter to retry','error');return}
      this.recoveryAttempts++;
      liveStatus('Stream stalled — recovering…','loading');
      playLive(liveCurrentChannel.key,liveCurrentChannel.name,true);
    },12000);
  },
  installSwipe(video){
    let x=0,y=0,active=false;
    video.addEventListener('pointerdown',e=>{if(e.pointerType==='mouse')return;active=true;x=e.clientX;y=e.clientY},{passive:true});
    video.addEventListener('pointerup',e=>{
      if(!active)return;active=false;
      const dx=e.clientX-x,dy=e.clientY-y;
      if(Math.abs(dx)>70&&Math.abs(dx)>Math.abs(dy)*1.4)stepLiveChannel(dx<0?1:-1);
    },{passive:true});
  },
  installMediaSession(){
    if(!('mediaSession' in navigator))return;
    try{
      navigator.mediaSession.setActionHandler('nexttrack',()=>stepLiveChannel(1));
      navigator.mediaSession.setActionHandler('previoustrack',()=>stepLiveChannel(-1));
    }catch{}
  }
};

// Attach v35.1 behavior whenever a live player is created.
new MutationObserver(()=>{
  if(currentView!=='live')return;
  const v=document.querySelector('.livePlayer video');
  if(v)window.MyOnlineLiveExperience.install(v);
}).observe(document.documentElement,{subtree:true,childList:true});

document.addEventListener('keydown',e=>{
  if(currentView!=='live'||['INPUT','SELECT','TEXTAREA'].includes(document.activeElement?.tagName))return;
  if(e.key==='PageUp'||e.key==='MediaTrackPrevious'){e.preventDefault();stepLiveChannel(-1)}
  else if(e.key==='PageDown'||e.key==='MediaTrackNext'){e.preventDefault();stepLiveChannel(1)}
  else if((e.key==='Enter'||e.key==='MediaPlayPause')&&liveCurrentChannel&&document.activeElement===document.body){
    const v=document.querySelector('.livePlayer video');
    if(v){e.preventDefault();if(v.paused)v.play().catch(()=>{});else v.pause()}
  }
});


// Runtime product identity: never hard-code the release version in the frontend.
(async()=>{
  try{
    const v=await api('/api/appliance/version');
    const runtimeVersion=v?.version||null;
    if(window.MYONLINE_PRODUCT)window.MYONLINE_PRODUCT.version=runtimeVersion;
    if(window.MyOnlineTvProduction)window.MyOnlineTvProduction.version=runtimeVersion;
    if(window.MyOnlineRelease)window.MyOnlineRelease.version=runtimeVersion;
    document.documentElement.dataset.appVersion=runtimeVersion||'';
  }catch{}
})();

// v35.3.0 — TV Guide Experience
const GUIDE_REMINDER_KEY='myonlinetv-guide-reminders-v353';
function guideReminders(){try{return JSON.parse(localStorage.getItem(GUIDE_REMINDER_KEY+':'+privateScope())||'[]')}catch{return []}}
function guideReminderId(channelKey,pr){return `${currentProvider}|${channelKey}|${pr.start}|${pr.title||''}`}
function hasGuideReminder(channelKey,pr){const id=guideReminderId(channelKey,pr);return guideReminders().some(x=>x.id===id)}
function toggleGuideReminder(channelKey,channelName,programJson){
  let pr;try{pr=JSON.parse(programJson)}catch{return}
  const id=guideReminderId(channelKey,pr),rows=guideReminders(),idx=rows.findIndex(x=>x.id===id);
  if(idx>=0){rows.splice(idx,1);localStorage.setItem(GUIDE_REMINDER_KEY+':'+privateScope(),JSON.stringify(rows));alert('Reminder removed.');return}
  rows.push({id,providerId:currentProvider,channelKey,channelName,title:pr.title||channelName,start:pr.start,stop:pr.stop,created:new Date().toISOString()});
  localStorage.setItem(GUIDE_REMINDER_KEY+':'+privateScope(),JSON.stringify(rows));alert('Reminder added. Keep MyOnline TV open to receive it.');
}
function checkGuideReminders(){
  const now=Date.now();
  for(const x of guideReminders()){
    const start=new Date(x.start).getTime();
    if(start>now&&start-now<=60000&&!sessionStorage.getItem('guide-reminder:'+x.id)){
      sessionStorage.setItem('guide-reminder:'+x.id,'1');
      if('Notification'in window&&Notification.permission==='granted')new Notification(x.title,{body:`Starting now on ${x.channelName}`});
    }
  }
}
setInterval(checkGuideReminders,30000);

// Override the legacy guide with the v35.3 ten-foot timeline.
function renderGuide(start,hours){
  const end=new Date(start.getTime()+hours*3600000),span=end-start;
  const eligible=guideChannels();let limit=80;
  const ticks=[];for(let d=new Date(start);d<end;d=new Date(d.getTime()+1800000))ticks.push(d);
  content.innerHTML=`<div class="guideHeader guide353Header"><div><span class=kicker>TV GUIDE</span><h1>Programme guide</h1><p>Browse the timeline, play live, record or set a reminder.</p></div><div class="toolbar guide353Toolbar">${providerSelect()}<button class="btn ${guideWindow==='now'?'activeBtn':''}" onclick="guideWindow='now';guide()">Now</button><button class="btn ${guideWindow==='tonight'?'activeBtn':''}" onclick="guideWindow='tonight';guide()">Tonight</button><button class="btn ${guideWindow==='tomorrow'?'activeBtn':''}" onclick="guideWindow='tomorrow';guide()">Tomorrow</button><button class=btn id=guideNow>◎ Jump to now</button><button class=btn id=refreshGuide>↻ Refresh</button></div></div><div id=playerWrap></div><p id=guideEpgStatus role=status class="guideEpgStatus" hidden></p><div id=guideTimelineTools class=guideTimelineTools><label for=guideTimelineSearch>Find a channel</label><input id=guideTimelineSearch type=search placeholder="Search channels"><span id=guideTimelineCount class=muted role=status></span></div><div class="timelineWrap premiumGuide guide353"><div class=timelineHead><div class=channelHead>Channel</div><div class=timeAxis style="grid-template-columns:repeat(${ticks.length},minmax(90px,1fr))">${ticks.map(x=>`<span>${x.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</span>`).join('')}</div></div><div class=timeline></div></div><button id=guideTimelineMore class="btn guideLoadMore">Show more channels</button><div class=guide353Help>Remote: ↑ ↓ channels · ← → programmes · Enter details · N/Home jumps to Now</div>`;
  const search=$('#guideTimelineSearch'),timeline=$('.guide353 .timeline'),more=$('#guideTimelineMore'),count=$('#guideTimelineCount');
  function paint(){
    if(!timeline.isConnected)return;
    const q=search.value.trim().toLowerCase(),matching=eligible.filter(c=>!q||channelName(c).toLowerCase().includes(q)||String(c.number??'')===q);
    timeline.innerHTML=matching.slice(0,limit).map(c=>timelineRowV353(c,programmesForChannel(c),start,end,span)).join('')||'<p class="guideEmptyRow">No matching channels.</p>';
    count.textContent=`${Math.min(limit,matching.length)} of ${matching.length} channels`;more.hidden=limit>=matching.length;
  }
  guidePaintProgrammes=paint;search.oninput=()=>{limit=80;paint()};more.onclick=()=>{limit+=80;paint()};
  $('#provider').onchange=async e=>{currentProvider=e.target.value;await guide()};$('#refreshGuide').onclick=()=>guide(true);$('#guideNow').onclick=scrollGuideToNow;
  updateGuideEpgStatus();paint();if(guideWindow==='now')setTimeout(()=>{if(timeline.isConnected)scrollGuideToNow()},80);
}
function timelineRowV353(c,progs,start,end,span){
  const nowPct=(Date.now()-start.getTime())/span*100;
  const line=nowPct>=0&&nowPct<=100?`<div class=nowLine style="left:${nowPct}%"><span>NOW</span></div>`:'';
  const blocks=progs.map(pr=>{
    const a=Math.max(new Date(pr.start).getTime(),start.getTime()),b=Math.min(new Date(pr.stop).getTime(),end.getTime());if(b<=a)return '';
    const left=(a-start.getTime())/span*100,width=Math.max(.8,(b-a)/span*100),isNow=new Date(pr.start)<=new Date()&&new Date(pr.stop)>new Date();
    const payload=encodeURIComponent(JSON.stringify(pr));
    return `<button class="prog guide353Prog ${isNow?'currentProgram':''}" style="left:${left}%;width:${width}%" onclick='showGuideProgramActions(${JSON.stringify(c.key)},${JSON.stringify(channelName(c))},decodeURIComponent("${payload}"))' title="${escAttr(pr.title)}"><b>${esc(pr.title)}</b><small>${new Date(pr.start).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}–${new Date(pr.stop).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</small></button>`;
  }).join('');
  return `<div class=timelineRow><button class=timelineChannel onclick='playLive(${JSON.stringify(c.key)},${JSON.stringify(channelName(c))})'>${c.logo?`<img src="${escAttr(c.logo)}">`:''}<span>${c.number?`<small>${esc(c.number)}</small>`:''}<b>${esc(channelName(c))}</b></span></button><div class=programLane>${line}${blocks||`<span class="guideEmptyProgramme">${guideEmptyProgramme()}</span>`}</div></div>`;
}
function showGuideProgramActions(channelKey,channelName,programJson){
  closeProgramActions();let pr;try{pr=JSON.parse(programJson)}catch{return}
  const now=Date.now(),start=new Date(pr.start).getTime(),stop=new Date(pr.stop).getTime(),live=start<=now&&stop>now;
  const box=document.createElement('div');box.id='programActionSheet';box.className='programActionSheet';
  box.innerHTML=`<div class="programActionCard guide353Details"><button class=dialogClose onclick="closeProgramActions()">×</button><span class=kicker>${live?'ON NOW':'TV GUIDE'}</span><h2>${esc(pr.title||channelName)}</h2><p class=guide353Meta>${esc(channelName)} · ${new Date(pr.start).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}–${new Date(pr.stop).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</p>${pr.description?`<p class=guide353Description>${esc(pr.description)}</p>`:''}<div class="row guide353Actions"><button class="btn primaryBtn" id=guidePlay>▶ ${live?'Watch now':'Play channel'}</button><button class="btn recordBtn" id=guideRecord>● Record</button><button class=btn id=guideSeries>● Record series</button><button class=btn id=guideReminder>${hasGuideReminder(channelKey,pr)?'✓ Reminder set':'🔔 Remind me'}</button></div></div>`;
  document.body.appendChild(box);
  $('#guidePlay').onclick=()=>{closeProgramActions();playLive(channelKey,channelName)};
  $('#guideRecord').onclick=()=>{closeProgramActions();scheduleGuideRecording(channelKey,channelName,programJson)};
  $('#guideSeries').onclick=()=>{closeProgramActions();createSeriesDvrRule(channelKey,channelName,programJson)};
  $('#guideReminder').onclick=()=>{if('Notification'in window&&Notification.permission==='default')Notification.requestPermission().catch(()=>{});toggleGuideReminder(channelKey,channelName,programJson);closeProgramActions()};
  setTimeout(()=>$('#guidePlay')?.focus(),20);
}

// =========================================================
// v36.0.0 — TV Product Experience
// Ten-foot product shell layered on the existing application.
// =========================================================
window.MyOnlineTvProduct={
  active:false,
  launcherOpen:false,
  helpOpen:false,
  idleTimer:null,
  activate(){
    const tv=document.documentElement.classList.contains('isTV');
    this.active=tv;
    document.documentElement.classList.toggle('tvProductExperience',tv);
    if(tv){
      document.body.dataset.tvProduct='36';
      this.ensureShell();
      this.wake();
      setTimeout(()=>tvFocusFirst(),80);
    }else{
      delete document.body.dataset.tvProduct;
      this.closeLauncher();
      this.closeHelp();
    }
  },
  ensureShell(){
    if(!document.querySelector('#tvProductHud')){
      const hud=document.createElement('div');
      hud.id='tvProductHud';hud.className='tvProductHud';
      hud.innerHTML='<span>MyOnline TV</span><small>HOME Menu · BACK Home · ? Remote help</small>';
      document.body.appendChild(hud);
    }
  },
  wake(){
    if(!this.active)return;
    document.documentElement.classList.remove('tvProductIdle');
    clearTimeout(this.idleTimer);
    this.idleTimer=setTimeout(()=>{
      const playing=[...document.querySelectorAll('video')].some(v=>!v.paused&&!v.ended);
      if(playing&&!this.launcherOpen&&!this.helpOpen)
        document.documentElement.classList.add('tvProductIdle');
    },6500);
  },
  openLauncher(){
    if(!this.active||$('#app').classList.contains('hidden'))return;
    this.closeHelp();
    let host=document.querySelector('#tvProductLauncher');
    if(!host){host=document.createElement('div');host.id='tvProductLauncher';document.body.appendChild(host)}
    const items=[...document.querySelectorAll('#app > aside nav button[data-view]')].filter(b=>!b.classList.contains('hidden')&&!b.classList.contains('navConfigHidden')&&(!b.hasAttribute('data-admin-only')||authState.role==='Admin')&&viewAllowed(b.dataset.view)).map(b=>[b.dataset.view,b.textContent.trim().split(' ')[0],navigationLabels[b.dataset.view]||b.textContent.trim()]);
    host.className='tvProductLauncher';
    host.innerHTML=`<div class=tvLauncherPanel><div class=tvLauncherBrand><b>MyOnline TV</b><small>Choose where to go</small></div><div class=tvLauncherGrid>${items.map(([view,icon,label])=>`<button data-tv-launch="${view}" class="${currentView===view?'current':''}"><span>${icon}</span><b>${label}</b></button>`).join('')}</div><div class=tvLauncherHint>← ↑ ↓ → Navigate &nbsp; · &nbsp; OK Select &nbsp; · &nbsp; Back Close</div></div>`;
    host.querySelectorAll('[data-tv-launch]').forEach(b=>b.onclick=()=>{const v=b.dataset.tvLaunch;this.closeLauncher();show(v)});
    this.launcherOpen=true;this.wake();
    setTimeout(()=>(host.querySelector(`[data-tv-launch="${currentView}"]`)||host.querySelector('button'))?.focus(),30);
  },
  closeLauncher(){const h=document.querySelector('#tvProductLauncher');if(h)h.remove();this.launcherOpen=false},
  openHelp(){
    if(!this.active)return;this.closeLauncher();
    let h=document.querySelector('#tvRemoteHelp');if(!h){h=document.createElement('div');h.id='tvRemoteHelp';document.body.appendChild(h)}
    h.className='tvRemoteHelp';h.innerHTML=`<div class=tvRemoteHelpCard><span class=kicker>REMOTE CONTROL</span><h2>Remote shortcuts</h2><div class=tvHelpGrid><div><kbd>↑ ↓ ← →</kbd><b>Navigate</b></div><div><kbd>OK / Enter</kbd><b>Select</b></div><div><kbd>Back</kbd><b>Close / Home</b></div><div><kbd>Home / Menu</kbd><b>TV launcher</b></div><div><kbd>Play/Pause</kbd><b>Playback</b></div><div><kbd>G</kbd><b>Mini guide</b></div><div><kbd>F</kbd><b>Fullscreen</b></div><div><kbd>0–9</kbd><b>Channel number</b></div></div><button class="btn primaryBtn" id=tvHelpClose>Close</button></div>`;
    h.onclick=e=>{if(e.target===h)this.closeHelp()};h.querySelector('#tvHelpClose').onclick=()=>this.closeHelp();
    this.helpOpen=true;this.wake();setTimeout(()=>h.querySelector('#tvHelpClose')?.focus(),20);
  },
  closeHelp(){const h=document.querySelector('#tvRemoteHelp');if(h)h.remove();this.helpOpen=false},
  togglePlaybackOverlay(){
    if(!this.active)return;
    let h=document.querySelector('#tvPlaybackOverlay');
    if(h){h.remove();return}
    const video=document.querySelector('video');if(!video)return;
    h=document.createElement('div');h.id='tvPlaybackOverlay';h.className='tvPlaybackOverlay';
    h.innerHTML=`<div class=tvPlaybackActions><button data-tv-action=play>${video.paused?'▶ Play':'Ⅱ Pause'}</button><button data-tv-action=stop>■ Stop</button>${video.closest('.livePlayer')?'<button data-tv-action=channels>Channels</button>':''}<button data-tv-action=live>▣ Live TV</button><button data-tv-action=guide>▤ Guide</button><button data-tv-action=home>⌂ Home</button></div>`;
    (document.fullscreenElement||document.body).appendChild(h);
    const channelsButton=h.querySelector('[data-tv-action=channels]');if(channelsButton)channelsButton.onclick=()=>{h.remove();openLiveChannelPicker()};
    h.querySelector('[data-tv-action=play]').onclick=()=>{video.paused?video.play().catch(()=>{}):video.pause();h.remove()};
    h.querySelector('[data-tv-action=stop]').onclick=stopCurrentPlayback;
    h.querySelector('[data-tv-action=live]').onclick=()=>{h.remove();show('live')};
    h.querySelector('[data-tv-action=guide]').onclick=()=>{h.remove();show('guide')};
    h.querySelector('[data-tv-action=home]').onclick=()=>{h.remove();show('home')};
    setTimeout(()=>h.querySelector('button')?.focus(),20);
  }
};

(function installTvProductExperience(){
  const p=window.MyOnlineTvProduct;
  const refresh=()=>p.activate();
  window.addEventListener('resize',debounce(refresh,180));
  window.addEventListener('pageshow',refresh);
  document.addEventListener('mousemove',()=>p.wake(),{passive:true});
  document.addEventListener('keydown',e=>{
    if(!p.active||e.defaultPrevented||document.querySelector('dialog[open]')||$('#app').classList.contains('hidden')||document.activeElement?.matches('input,textarea,select,[contenteditable=true]'))return;
    p.wake();
    const k=e.keyCode===10009||e.keyCode===461?'BrowserBack':String(e.key||'');
    if(['Home','Menu','ContextMenu','BrowserHome'].includes(k)){
      e.preventDefault();p.launcherOpen?p.closeLauncher():p.openLauncher();return;
    }
    if(k==='?'||k==='Help'){e.preventDefault();p.helpOpen?p.closeHelp():p.openHelp();return}
    if((k==='Escape'||k==='Backspace'||k==='BrowserBack')&&p.launcherOpen){e.preventDefault();p.closeLauncher();tvFocusFirst();return}
    if((k==='Escape'||k==='Backspace'||k==='BrowserBack')&&p.helpOpen){e.preventDefault();p.closeHelp();tvFocusFirst();return}
    if(k==='MediaSelect'||k==='Info'){e.preventDefault();p.togglePlaybackOverlay();return}
  },true);
  document.addEventListener('focusin',e=>{
    if(!p.active)return;
    const el=e.target;if(!el?.scrollIntoView)return;
    // Do not move a mouse/touch target between pointer-down and click.
    if(el.matches('button:focus-visible,a[href]:focus-visible,[tabindex]:focus-visible,input:focus-visible,select:focus-visible'))el.scrollIntoView({block:'nearest',inline:'nearest'});
  });
  new MutationObserver(()=>{if(p.active)p.ensureShell()}).observe(document.body,{childList:true,subtree:false});
  setTimeout(refresh,0);
})();

// =========================================================
// v36.1.0 — TV Home Experience
// A content-first 10-foot home surface layered on the existing
// profile-aware Home APIs. Desktop/mobile keep the standard Home.
// =========================================================
function tvHome361IsActive(){return document.documentElement.classList.contains('isTV')}
function tvHome361Hero(continueItems,liveRows,movies,series){
  const c=(continueItems||[])[0];
  if(c)return {kind:'continue',title:c.title||c.name||'Continue watching',subtitle:'Continue watching',poster:c.poster||'',item:c,action:`resumeContinueItem(${JSON.stringify(c)})`};
  const l=(liveRows||[])[0];
  if(l)return {kind:'live',title:l.program?.title||channelName(l.channel),subtitle:`Live now · ${channelName(l.channel)}`,poster:l.channel?.logo||'',item:l,action:`show('live').then(()=>playLive(${JSON.stringify(l.channel.key)},${JSON.stringify(l.channel.name)}))`};
  const m=(movies||[])[0]||(series||[])[0];
  if(m)return {kind:'media',title:m.name||m.title||'MyOnline TV',subtitle:m.year?String(m.year):'Movie & Series',poster:m.backdrop||m.poster||'',item:m,action:`playUnifiedItem(${JSON.stringify(m)})`};
  return {title:'Everything you watch. One place.',subtitle:'Live TV · Movies · Series',poster:'',action:`show('live')`};
}
function tvHome361Poster(item,kind='media'){
  const title=item?.title||item?.name||'Media',poster=item?.backdrop||item?.backdropUrl||item?.fanart||item?.poster||'';
  const action=kind==='continue'?`resumeContinueItem(${JSON.stringify(item)})`:(kind==='favourite'?`openHomeFavourite(${JSON.stringify(item)})`:`playUnifiedItem(${JSON.stringify(item)})`);
  return `<button class=tv361MediaCard onclick='${action}'>${poster?`<img loading=lazy decoding=async src="${escAttr(poster)}">`:posterPlaceholder()}<span><b>${esc(title)}</b>${kind==='continue'&&item.durationSeconds?`<i class=tv361Progress><i style="width:${continueProgress(item)}%"></i></i>`:''}</span></button>`;
}
function tvHome361Live(row){return `<button class=tv361LiveCard onclick='show("live").then(()=>playLive(${JSON.stringify(row.channel.key)},${JSON.stringify(row.channel.name)}))'>${row.channel.logo?`<img src="${escAttr(row.channel.logo)}">`:''}<span><small>LIVE</small><b>${esc(channelName(row.channel))}</b><em>${esc(row.program?.title||'Live TV')}</em></span></button>`}
function renderTvHome361({unifiedMovies=[],unifiedSeries=[],continueItems=[],homeLiveNow=[]}){
  const hero=tvHome361Hero(continueItems,homeLiveNow,unifiedMovies,unifiedSeries);
  const mediaFavs=getMediaFavs().slice(0,12);
  const recentMovies=[...unifiedMovies].sort((a,b)=>new Date(b.addedAt||0)-new Date(a.addedAt||0)).slice(0,12);
  const recentSeries=[...unifiedSeries].sort((a,b)=>new Date(b.addedAt||0)-new Date(a.addedAt||0)).slice(0,12);
  content.innerHTML=`<div class=tv361Home>
    <section class=tv361Hero style="--tv361-art:${hero.poster?`url('${escAttr(hero.poster)}')`:'none'}"><div class=tv361HeroShade></div><div class=tv361HeroCopy><span>${esc(hero.subtitle||'Featured')}</span><h1>${esc(hero.title)}</h1><p>Your television, movies and series — ready from the sofa.</p><div><button class="btn primaryBtn" onclick='${hero.action}'>▶ Watch now</button><button class=btn onclick="show('guide')">▤ TV Guide</button><button class=btn onclick="show('search')">⌕ Search</button></div></div></section>
    ${continueItems.length?`<section class=tv361Section><header><h2>Continue Watching</h2></header><div class=tv361Rail>${continueItems.slice(0,12).map(x=>tvHome361Poster(x,'continue')).join('')}</div></section>`:''}
    ${homeLiveNow.length?`<section class=tv361Section><header><h2>Live Now</h2><button onclick="show('guide')">View Guide ›</button></header><div class="tv361Rail tv361LiveRail">${homeLiveNow.slice(0,12).map(tvHome361Live).join('')}</div></section>`:''}
    ${mediaFavs.length?`<section class=tv361Section><header><h2>My List</h2></header><div class=tv361Rail>${mediaFavs.map(x=>tvHome361Poster(x,'favourite')).join('')}</div></section>`:''}
    ${recentMovies.length?`<section class=tv361Section><header><h2>Movies</h2><button onclick="show('movies')">View all ›</button></header><div class=tv361Rail>${recentMovies.map(x=>tvHome361Poster(x)).join('')}</div></section>`:''}
    ${recentSeries.length?`<section class=tv361Section><header><h2>Series</h2><button onclick="show('series')">View all ›</button></header><div class=tv361Rail>${recentSeries.map(x=>tvHome361Poster({...x,kind:'series'})).join('')}</div></section>`:''}
  </div>`;
  requestAnimationFrame(()=>{const first=document.querySelector('.tv361Home button');if(first&&tvHome361IsActive())first.focus({preventScroll:true})});
}


// =========================================================
// v36.2.0 — Desktop Home Experience
// Information-rich desktop/laptop Home while TV keeps v36.1.
// =========================================================
function desktopHome362IsActive(){
  return document.body.dataset.clientMode==='desktop';
}
function desktop362Hero(continueItems,liveRows,movies,series){
  const cleanTitle=v=>String(v||'').toLowerCase().replace(/[^a-z0-9åäö]+/g,' ').replace(/\b(19|20)\d{2}\b/g,' ').replace(/\s+/g,' ').trim();
  const media=[...(movies||[]),...(series||[])];
  const c=(continueItems||[])[0];
  if(c){
    // Continue-state often only contains a portrait poster. Prefer the matching
    // library item's landscape backdrop so desktop Hero gets true hero artwork.
    const ct=cleanTitle(c.title||c.name);
    const match=media.find(x=>{const mt=cleanTitle(x.title||x.name);return mt&&ct&&(mt===ct||mt.includes(ct)||ct.includes(mt))});
    const backdrop=c.backdrop||match?.backdrop||match?.backdropUrl||match?.fanart||'';
    const poster=c.poster||match?.poster||'';
    return {title:c.title||c.name||'Continue watching',eyebrow:'CONTINUE WATCHING',description:'Pick up exactly where you left off.',art:backdrop||poster,artMode:backdrop?'backdrop':(poster?'poster':'none'),poster,primary:`resumeContinueItem(${JSON.stringify(c)})`,primaryText:'▶ Continue'};
  }
  const m=(movies||[])[0]||(series||[])[0];
  if(m){const backdrop=m.backdrop||m.backdropUrl||m.fanart||'';const poster=m.poster||'';return {title:m.name||m.title||'Featured',eyebrow:'FEATURED FOR YOU',description:[m.year,m.genre].filter(Boolean).join(' · ')||'Movie & Series',art:backdrop||poster,artMode:backdrop?'backdrop':(poster?'poster':'none'),poster,primary:`playUnifiedItem(${JSON.stringify(m)})`,primaryText:'▶ Watch now'}};
  const l=(liveRows||[])[0];
  if(l)return {title:l.program?.title||channelName(l.channel),eyebrow:'LIVE NOW',description:channelName(l.channel),art:l.channel?.logo||'',artMode:'poster',poster:l.channel?.logo||'',primary:`show('live').then(()=>playLive(${JSON.stringify(l.channel.key)},${JSON.stringify(l.channel.name)}))`,primaryText:'▶ Watch live'};
  return {title:'Everything you watch. One place.',eyebrow:'MYONLINE TV',description:'Live television, movies, series and your personal media.',art:'',artMode:'none',poster:'',primary:`show('live')`,primaryText:'▶ Watch live'};
}
function desktop362MediaCard(item,kind='media'){
  const title=item?.title||item?.name||'Media',poster=item?.backdrop||item?.backdropUrl||item?.fanart||item?.poster||'';
  const action=kind==='continue'?`resumeContinueItem(${JSON.stringify(item)})`:(kind==='favourite'?`openHomeFavourite(${JSON.stringify(item)})`:`playUnifiedItem(${JSON.stringify(item)})`);
  return `<article class=desktop362Card><button class=desktop362CardMain onclick='${action}'>${poster?`<img loading=lazy decoding=async src="${escAttr(poster)}">`:posterPlaceholder()}<span><b>${esc(title)}</b>${item?.year?`<small>${esc(item.year)}</small>`:''}${kind==='continue'&&item.durationSeconds?`<i class=desktop362Progress><i style="width:${continueProgress(item)}%"></i></i>`:''}</span></button><div class=desktop362Hover><button title="Play" onclick='${action}'>▶</button><button title="More info" onclick='${action}'>ⓘ</button></div></article>`;
}
function desktop362LiveCard(row){
  const pr=row.program||{},start=new Date(pr.start),stop=new Date(pr.stop),now=Date.now();
  const pct=Math.max(0,Math.min(100,(now-start)/(stop-start)*100||0));
  return `<button class=desktop362Live onclick='show("live").then(()=>playLive(${JSON.stringify(row.channel.key)},${JSON.stringify(row.channel.name)}))'>${row.channel.logo?`<img src="${escAttr(row.channel.logo)}">`:''}<span><i>LIVE</i><b>${esc(channelName(row.channel))}</b><em>${esc(pr.title||'Live TV')}</em><small>${esc(liveProgramTimes(pr))}</small><u><u style="width:${pct}%"></u></u></span></button>`;
}
function renderDesktopHome362({unifiedMovies=[],unifiedSeries=[],continueItems=[],homeLiveNow=[]}){
  const favs=getMediaFavs().slice(0,12);
  const movies=[...unifiedMovies].sort((a,b)=>new Date(b.addedAt||0)-new Date(a.addedAt||0)).slice(0,12);
  const series=[...unifiedSeries].sort((a,b)=>new Date(b.addedAt||0)-new Date(a.addedAt||0)).slice(0,12);
  const cleanTitle=v=>String(v||'').toLowerCase().replace(/[^a-z0-9åäö]+/g,' ').replace(/\b(19|20)\d{2}\b/g,' ').replace(/\s+/g,' ').trim();
  const media=[...unifiedMovies,...unifiedSeries];
  const desktopContinue=continueItems.map(c=>{const ct=cleanTitle(c.title||c.name);const m=media.find(x=>{const mt=cleanTitle(x.title||x.name);return mt&&ct&&(mt===ct||mt.includes(ct)||ct.includes(mt))});return {...c,backdrop:c.backdrop||m?.backdrop||m?.backdropUrl||m?.fanart||''}});
  content.innerHTML=`<div class="desktop362Home desktop363Home">
    ${desktopContinue.length?`<section class="desktop362Section desktop363Section desktop363Continue"><header><h2>Continue Watching</h2><button onclick="show('search')">See all ›</button></header><div class="desktop362Rail desktop363Rail">${desktopContinue.slice(0,10).map(x=>desktop362MediaCard(x,'continue')).join('')}</div></section>`:''}
    ${homeLiveNow.length?`<section class="desktop362Section desktop363Section"><header><h2>Live Now</h2><button onclick="show('guide')">Guide ›</button></header><div class="desktop362Rail desktop362LiveRail desktop363LiveRail">${homeLiveNow.slice(0,10).map(desktop362LiveCard).join('')}</div></section>`:''}
    ${favs.length?`<section class="desktop362Section desktop363Section"><header><h2>My List</h2><button onclick="show('search')">See all ›</button></header><div class="desktop362Rail desktop363Rail">${favs.map(x=>desktop362MediaCard(x,'favourite')).join('')}</div></section>`:''}
    ${movies.length?`<section class="desktop362Section desktop363Section"><header><h2>Recently Added Movies</h2><button onclick="show('movies')">See all ›</button></header><div class="desktop362Rail desktop363Rail">${movies.map(x=>desktop362MediaCard(x)).join('')}</div></section>`:''}
    ${series.length?`<section class="desktop362Section desktop363Section"><header><h2>Continue Series</h2><button onclick="show('series')">See all ›</button></header><div class="desktop362Rail desktop363Rail">${series.map(x=>desktop362MediaCard({...x,kind:'series'})).join('')}</div></section>`:''}
  </div>`;
}


// v36.4.0 — Mobile Experience
// A dedicated thumb-first Home surface. TV and desktop renderers remain independent.
function mobileHome364IsActive(){
  return document.body?.dataset?.clientMode==='mobile';
}
function mobile364Artwork(item){
  return item?.backdrop||item?.art||item?.fanart||item?.poster||item?.image||'';
}
function mobile364ContinueCard(item){
  const art=mobile364Artwork(item), title=item?.title||item?.name||'Continue watching';
  return `<article class=mobile364Continue><button onclick='resumeContinueItem(${JSON.stringify(item)})'>${art?`<img loading=lazy decoding=async src="${escAttr(art)}">`:posterPlaceholder()}<span><b>${esc(title)}</b>${item?.durationSeconds?`<i><i style="width:${continueProgress(item)}%"></i></i>`:''}<small>${item?.durationSeconds?`${formatMediaTime(item.positionSeconds||0)} / ${formatMediaTime(item.durationSeconds)}`:'Continue'}</small></span></button></article>`;
}
function mobile364LiveCard(row){
  const c=row.channel,p=row.program;
  const start=new Date(p.start).getTime(), stop=new Date(p.stop).getTime(), now=Date.now();
  const pct=Math.max(0,Math.min(100,((now-start)/Math.max(1,stop-start))*100));
  return `<button class=mobile364Live onclick='show("live").then(()=>playLive(${JSON.stringify(c.key)},${JSON.stringify(c.name)}))'>${c.logo?`<img src="${escAttr(c.logo)}">`:`<span class=mobile364ChannelFallback>TV</span>`}<span><i>LIVE</i><b>${esc(channelName(c))}</b><em>${esc(p.title||'Live television')}</em><u><u style="width:${pct}%"></u></u><small>${esc(liveProgramTimes(p))}</small></span><strong>▶</strong></button>`;
}
function mobile364Poster(item,kind){
  const name=item?.name||item?.title||'Media'; const art=item?.poster||item?.image||mobile364Artwork(item);
  const payload=kind==='series'?{...item,kind:'series'}:item;
  return `<button class=mobile364Poster onclick='playUnifiedItem(${JSON.stringify(payload)})'>${art?`<img loading=lazy decoding=async src="${escAttr(art)}">`:posterPlaceholder()}<b>${esc(name)}</b>${item?.year?`<small>${esc(item.year)}</small>`:''}</button>`;
}
function renderMobileHome364({unifiedMovies=[],unifiedSeries=[],continueItems=[],homeHistory=[],homeLiveNow=[]}){
  const mediaFavs=getMediaFavs().slice(0,12);
  const continueSeries=(homeHistory||[]).filter(x=>String(x.kind||x.type||'').toLowerCase().includes('series')||x.season||x.episode).slice(0,10);
  content.innerHTML=`<div class=mobile364Home>
    <section class=mobile364Welcome><span>${esc(authState.user||'')}</span><h1>${new Date().getHours()<12?'Good morning':new Date().getHours()<18?'Good afternoon':'Good evening'}</h1></section>
    <button class=mobile364Search onclick="show('search')"><span>⌕</span><span>Search movies, series, channels…</span></button>
    ${mobileHomeStatus('Continue Watching',homeSectionState.continue,continueItems.length)}
    ${continueItems.length?`<section class=mobile364Section><header><h2>Continue Watching</h2><button onclick="openMobileCollection('continue')">See all ›</button></header><div class=mobile364LandscapeRail>${continueItems.slice(0,10).map(mobile364ContinueCard).join('')}</div></section>`:''}
    ${mobileHomeStatus('Live Now',homeSectionState.live,homeLiveNow.length)}
    ${homeLiveNow.length?`<section class=mobile364Section><header><h2>Live Now</h2><button onclick="show('guide')">Guide ›</button></header><div class=mobile364LiveStack>${homeLiveNow.slice(0,5).map(mobile364LiveCard).join('')}</div></section>`:''}
    ${continueSeries.length?`<section class=mobile364Section><header><h2>Continue Series</h2><button onclick="show('series')">See all ›</button></header><div class=mobile364LandscapeRail>${continueSeries.map(x=>mobile364Poster(x,'series')).join('')}</div></section>`:''}
    ${mobileHomeStatus('Movies',homeSectionState.movies,unifiedMovies.length)}
    ${unifiedMovies.length?`<section class=mobile364Section><header><h2>Movies</h2><button onclick="show('movies')">See all ›</button></header><div class=mobile364PosterRail>${unifiedMovies.slice(0,12).map(x=>mobile364Poster(x,'movie')).join('')}</div></section>`:''}
    <section class=mobile364Section><header><h2>My List</h2><button onclick="openMobileCollection('favourites')">See all ›</button></header>${mediaFavs.length?`<div class=mobile364PosterRail>${mediaFavs.map(x=>`<button class=mobile364Poster onclick='openHomeFavourite(${JSON.stringify(x)})'>${x.poster?`<img loading=lazy decoding=async src="${escAttr(x.poster)}">`:posterPlaceholder()}<b>${esc(x.name||x.title||'Favourite')}</b></button>`).join('')}</div>`:'<p>Add favourites to build your list.</p>'}</section>
    ${mobileHomeStatus('Series',homeSectionState.series,unifiedSeries.length)}
    ${unifiedSeries.length?`<section class=mobile364Section><header><h2>Series</h2><button onclick="show('series')">See all ›</button></header><div class=mobile364PosterRail>${unifiedSeries.slice(0,12).map(x=>mobile364Poster(x,'series')).join('')}</div></section>`:''}
    <div id=mediaPlayer></div>
  </div>`;
}


// v36.5.0 — Tablet Experience
// Dedicated touch-first tablet Home between phone and desktop layouts.
function tabletHome365IsActive(){
  return document.body?.dataset?.clientMode==='tablet' && !document.documentElement.classList.contains('isTV');
}
function tablet365Section(title,actionLabel,action,body,extra=''){
  if(!body)return '';
  return `<section class="tablet365Section ${extra}"><header><h2>${esc(title)}</h2><button onclick="${action}">${esc(actionLabel)} ›</button></header>${body}</section>`;
}
function tablet365ContinueCard(item){
  const art=mobile364Artwork(item), title=item?.title||item?.name||'Continue watching';
  return `<article class=tablet365Continue><button onclick='resumeContinueItem(${JSON.stringify(item)})'>${art?`<img loading=lazy decoding=async src="${escAttr(art)}">`:posterPlaceholder()}<span><b>${esc(title)}</b><small>${item?.durationSeconds?`${formatMediaTime(item.positionSeconds||0)} left off`:'Continue watching'}</small>${item?.durationSeconds?`<i><i style="width:${continueProgress(item)}%"></i></i>`:''}</span></button></article>`;
}
function tablet365LiveCard(row){
  const c=row.channel,p=row.program,start=new Date(p.start).getTime(),stop=new Date(p.stop).getTime(),pct=Math.max(0,Math.min(100,((Date.now()-start)/Math.max(1,stop-start))*100));
  return `<button class=tablet365Live onclick='show("live").then(()=>playLive(${JSON.stringify(c.key)},${JSON.stringify(c.name)}))'>${c.logo?`<img src="${escAttr(c.logo)}">`:`<span class=tablet365ChannelFallback>TV</span>`}<span><i>LIVE</i><b>${esc(channelName(c))}</b><em>${esc(p.title||'Live television')}</em><small>${esc(liveProgramTimes(p))}</small><u><u style="width:${pct}%"></u></u></span><strong>▶</strong></button>`;
}
function tablet365Poster(item,kind='movie'){
  const art=item?.poster||item?.image||mobile364Artwork(item), name=item?.name||item?.title||'Media', payload=kind==='series'?{...item,kind:'series'}:item;
  return `<button class=tablet365Poster onclick='playUnifiedItem(${JSON.stringify(payload)})'>${art?`<img loading=lazy decoding=async src="${escAttr(art)}">`:posterPlaceholder()}<span><b>${esc(name)}</b>${item?.year?`<small>${esc(item.year)}</small>`:''}</span></button>`;
}
function renderTabletHome365({unifiedMovies=[],unifiedSeries=[],continueItems=[],homeHistory=[],homeLiveNow=[]}){
  const favs=getMediaFavs().slice(0,10);
  const seriesHistory=(homeHistory||[]).filter(x=>String(x.kind||x.type||'').toLowerCase().includes('series')||x.season||x.episode).slice(0,8);
  const continueBody=continueItems.length?`<div class=tablet365LandscapeRail>${continueItems.slice(0,8).map(tablet365ContinueCard).join('')}</div>`:'';
  const liveBody=homeLiveNow.length?`<div class=tablet365LiveGrid>${homeLiveNow.slice(0,6).map(tablet365LiveCard).join('')}</div>`:'';
  const seriesBody=seriesHistory.length?`<div class=tablet365LandscapeRail>${seriesHistory.map(x=>tablet365Poster(x,'series')).join('')}</div>`:'';
  const moviesBody=unifiedMovies.length?`<div class=tablet365PosterRail>${unifiedMovies.slice(0,10).map(x=>tablet365Poster(x,'movie')).join('')}</div>`:'';
  const favBody=favs.length?`<div class=tablet365PosterRail>${favs.map(x=>`<button class=tablet365Poster onclick='openHomeFavourite(${JSON.stringify(x)})'>${x.poster?`<img loading=lazy decoding=async src="${escAttr(x.poster)}">`:posterPlaceholder()}<span><b>${esc(x.name||x.title||'Favourite')}</b></span></button>`).join('')}</div>`:'';
  const allSeries=unifiedSeries.length?`<div class=tablet365PosterRail>${unifiedSeries.slice(0,10).map(x=>tablet365Poster(x,'series')).join('')}</div>`:'';
  content.innerHTML=`<div class=tablet365Home>
    <div class=tablet365Intro><div><span>MYONLINE TV</span><h1>What do you want to watch?</h1></div><button class=tablet365Search onclick="show('search')"><span>⌕</span><b>Search</b><small>Movies, series, channels & programmes</small></button></div>
    ${tablet365Section('Continue Watching','See all',"show('search')",continueBody,'tablet365ContinueSection')}
    ${tablet365Section('Live Now','Guide',"show('guide')",liveBody,'tablet365LiveSection')}
    ${tablet365Section('Continue Series','Series',"show('series')",seriesBody)}
    ${tablet365Section('Movies','See all',"show('movies')",moviesBody)}
    ${tablet365Section('My List','See all',"show('search')",favBody)}
    ${tablet365Section('Series','See all',"show('series')",allSeries)}
    <div id=mediaPlayer></div>
  </div>`;
}


// v37.0.0 Library Management & Provider Refresh
let lmState={tab:'groups',snapshot:null,channels:[],vodCats:[],seriesCats:[]};
function lmProviderId(){return $('#lmProvider')?.value||currentProvider||providers?.[0]?.id||''}
function lmTab(tab,b){lmState.tab=tab;document.querySelectorAll('[data-lm-tab]').forEach(x=>x.classList.toggle('active',x===b));renderLibraryManagementTab()}
async function libraryManagementView(){const id=lmProviderId();if(!id)return;currentProvider=id;const body=$('#libraryManagementBody');if(body)body.innerHTML='<p class=muted>Loading library…</p>';try{const [snap,ch]=await Promise.all([api('/api/library-management/'+encodeURIComponent(id)),api('/api/channels/'+encodeURIComponent(id)+'?includeHidden=true')]);lmState.snapshot=snap;lmState.channels=ch;await loadChannelPrefs();renderLmRefresh(snap.refresh);await renderLibraryManagementTab()}catch(e){if(body)body.innerHTML=errorCard(e)}}
function renderLmRefresh(r){
 const x=$('#lmRefreshStatus');if(!x||!r)return;
 x.innerHTML=`<div class=lmRefreshPanel><div><b>Live TV provider sync</b><small>Last reload: ${r.lastRefresh?new Date(r.lastRefresh).toLocaleString():'Never'}${r.lastRefresh?` · +${r.lastAdded||0} new · ~${r.lastUpdated||0} changed · −${r.lastRemoved||0} removed`:''}</small></div>
 <div class=row><button class=btn onclick="previewLiveLibrary(this)">Preview provider changes</button><button class="btn primaryBtn" onclick="refreshLiveLibrary(this)">↻ Reload Live TV now</button><button class=btn onclick="showLmSyncDiagnostics()">Sync diagnostics</button></div>
 <div class=row><label>Automatic sync <select id=lmRefreshMode onchange="saveLmRefreshSettings()"><option value=manual ${r.mode==='manual'?'selected':''}>Manual</option><option value=interval ${r.mode==='interval'?'selected':''}>Every X hours</option><option value=daily ${r.mode==='daily'?'selected':''}>Daily</option></select></label>
 <label>Hours <input id=lmRefreshHours type=number min=1 max=168 value="${r.intervalHours||24}" onchange="saveLmRefreshSettings()"></label>
 <label class=checkline><input id=lmNewChannelsActive type=checkbox ${r.newChannelsActive!==false?'checked':''} onchange="saveLmRefreshSettings()"> New channels active</label></div><div id=lmRefreshPreview></div></div>`;
}
async function saveLmRefreshSettings(){await jpost('/api/providers/'+encodeURIComponent(lmProviderId())+'/refresh-settings',{mode:$('#lmRefreshMode').value,intervalHours:+$('#lmRefreshHours').value||24,newChannelsActive:$('#lmNewChannelsActive')?.checked!==false})}
async function previewLiveLibrary(btn){
 const id=lmProviderId();if(!id)return;const box=$('#lmRefreshPreview');btn.disabled=true;box.innerHTML='<p class=muted>Reading current provider list…</p>';
 try{const r=await jpost('/api/providers/'+encodeURIComponent(id)+'/refresh-live-preview',{});
 box.innerHTML=`<div class=lmDiff><b>Preview</b><span>+${r.added} new</span><span>~${r.updated} updated</span><span>−${r.removed} removed</span><span>${r.unchanged} unchanged</span><small>Total after reload: ${r.total}. Your existing group/channel selections are preserved.</small></div>`}
 catch(e){box.innerHTML=errorCard(e)}finally{btn.disabled=false}
}
async function refreshLiveLibrary(btn){
 const id=lmProviderId();if(!id)return;
 if(!confirm('Reload all Live TV channels from the provider now? Existing group/channel visibility choices will be preserved.'))return;
 btn&&(btn.disabled=true);const x=$('#lmRefreshPreview');if(x)x.textContent='Reloading Live TV from provider…';
 try{const r=await jpost('/api/providers/'+encodeURIComponent(id)+'/refresh-live',{});
 if(x)x.innerHTML=`<div class=lmDiff><b>Reload complete</b><span>+${r.added} new</span><span>~${r.updated} updated</span><span>−${r.removed} removed</span><span>${r.unchanged} unchanged</span></div>`;
 await libraryManagementView()}catch(e){if(x)x.innerHTML=errorCard(e)}finally{btn&&(btn.disabled=false)}
}
async function showLmSyncDiagnostics(){
 const id=lmProviderId(),box=$('#lmRefreshPreview');box.innerHTML='<p class=muted>Loading sync history…</p>';
 try{const d=await api('/api/providers/'+encodeURIComponent(id)+'/sync-diagnostics');
 const rows=d.history||[];box.innerHTML=`<div class=lmSyncDiag><h4>IPTV sync diagnostics</h4><p>${esc(d.mode)} · every ${d.intervalHours}h · ${d.recentFailures} recent failures</p><div class=manageList>${rows.map(x=>`<div><b>${x.ok?'✓':'!'} ${new Date(x.at).toLocaleString()} · ${esc(x.trigger)}</b><small>${x.ok?`+${x.added} · ~${x.updated} · −${x.removed} · ${x.unchanged} unchanged`:esc(x.error||'Sync failed')}</small></div>`).join('')||'<span class=muted>No sync history yet.</span>'}</div></div>`}
 catch(e){box.innerHTML=errorCard(e)}
}
function qualityChecks(g){const allowed=g.quality?.allowed||[];return ['RAW','4K','FHD','HD','SD','Unknown'].map(q=>`<label><input type=checkbox data-q="${q}" ${!allowed.length||allowed.includes(q)?'checked':''}> ${q}</label>`).join('')}
async function saveGroupQuality(group,el){const card=el.closest('.lmGroupCard'),allowed=[...card.querySelectorAll('[data-q]:checked')].map(x=>x.dataset.q),bestOnly=card.querySelector('[data-best]').checked,priority=card.querySelector('[data-priority]').value.split(',').map(x=>x.trim()).filter(Boolean);await jpost('/api/library-management/'+encodeURIComponent(lmProviderId())+'/quality',{group,allowed,bestOnly,priority});el.textContent='Saved ✓';setTimeout(()=>el.textContent='Save quality',1200)}
async function lmHideGroup(group,hidden){await jpost('/api/channel-preferences/'+encodeURIComponent(lmProviderId())+'/group',{group,hidden});await libraryManagementView()}
async function renderLibraryManagementTab(){const body=$('#libraryManagementBody');if(!body||!lmState.snapshot)return;const id=lmProviderId();if(lmState.tab==='groups'){
 const active=lmState.snapshot.groups.filter(g=>!g.hidden).length,total=lmState.snapshot.groups.length;
 body.innerHTML=`<div class=admin2CardHead><div><h3>Live TV groups</h3><p>Choose exactly which provider groups are active. Group state is separate from individual channel state.</p></div><span class=countPill>${active} / ${total} active</span></div>
 <div class="row lmFilterBar"><input id=lmSearch placeholder="Search groups…" oninput="lmApplyGroupFilters()"><select id=lmGroupState onchange="lmApplyGroupFilters()"><option value=all>All groups</option><option value=active>Active only</option><option value=inactive>Inactive only</option><option value=adult>Adult (18+)</option></select><button class=btn onclick="lmSetVisibleGroups(false)">Activate matches</button><button class=btn onclick="lmSetVisibleGroups(true)">Deactivate matches</button><button class="btn danger" onclick="lmSetAdultGroups(true)">Enable Adult (18+)</button><button class=btn onclick="lmSetAdultGroups(false)">Disable Adult</button></div>
 <div class=lmGrid>${lmState.snapshot.groups.map(g=>`<article class=lmGroupCard data-lm-filter="${escAttr(g.name.toLowerCase())}" data-hidden="${g.hidden?'true':'false'}" data-adult="${lmIsAdultGroup(g.name)?'true':'false'}"><div class=lmTitle><div><b>${esc(g.name||'Ungrouped')} ${lmIsAdultGroup(g.name)?'<span class="adultGroupBadge">18+</span>':''}</b><small>${g.count} channels · ${Object.entries(g.qualities||{}).map(([q,n])=>q+' '+n).join(' · ')}</small></div><label class=checkline><input type=checkbox ${!g.hidden?'checked':''} onchange='lmHideGroup(${JSON.stringify(g.name)},!this.checked)'> Active</label></div><div class=lmQualities>${qualityChecks(g)}</div><label class=checkline><input data-best type=checkbox ${g.quality?.bestOnly?'checked':''}> Best available only</label><label>Priority <input data-priority value="${escAttr((g.quality?.priority||['RAW','4K','FHD','HD','SD','Unknown']).join(','))}"></label><button class=btn onclick='saveGroupQuality(${JSON.stringify(g.name)},this)'>Save quality</button></article>`).join('')}</div>`;return}
if(lmState.tab==='channels'){
 const groups=[...new Set(lmState.channels.map(c=>c.group||'').filter(Boolean))].sort();
 body.innerHTML=`<div class=admin2CardHead><div><h3>Live TV channels</h3><p>Filter by group/status, then bulk activate or deactivate only the matching channels.</p></div><span id=lmChannelVisibleCount class=countPill></span></div>
 <div class="row lmFilterBar"><input id=lmChannelSearch placeholder="Search channels…" oninput="lmApplyChannelFilters()"><select id=lmChannelGroup onchange="lmApplyChannelFilters()"><option value="">All groups</option>${groups.map(g=>`<option value="${escAttr(g)}">${esc(g)}</option>`).join('')}</select><select id=lmChannelState onchange="lmApplyChannelFilters()"><option value=all>All channels</option><option value=active>Active only</option><option value=inactive>Inactive only</option></select><button class=btn onclick="lmSelectVisible(true)">Select matches</button><button class=btn onclick="lmSelectVisible(false)">Clear</button><button class=btn onclick="lmBulkHideChannels(false)">Activate selected</button><button class="btn danger" onclick="lmBulkHideChannels(true)">Deactivate selected</button></div>
 <div class=lmTable>${lmState.channels.map(c=>{const hidden=(channelPrefs.hiddenChannels||[]).includes(c.key);return `<label class=lmChannelRow data-lm-row data-group="${escAttr(c.group||'')}" data-hidden="${hidden?'true':'false'}" data-filter="${escAttr(((c.name||'')+' '+(c.group||'')+' '+(c.quality||'')).toLowerCase())}"><input type=checkbox data-lm-channel value="${escAttr(c.key)}"><span>${c.logo?`<img src="${escAttr(c.logo)}" loading=lazy>`:''}</span><b>${esc(c.name)}</b><small>${esc(c.group||'')}</small><em>${hidden?'Inactive':'Active'} · ${esc(c.quality||'Unknown')}</em></label>`}).join('')}</div>`;lmApplyChannelFilters();return}
if(lmState.tab==='movies'||lmState.tab==='series'){const kind=lmState.tab==='movies'?'vod':'series',label=lmState.tab==='movies'?'Movies':'Series';body.innerHTML=`<div class=admin2CardHead><div><h3>${label}</h3><p>Hide categories or individual titles. Hidden items remain blocked after provider refresh.</p></div><button class=btn onclick="lmLoadCatalogue('${kind}')">Load ${label}</button></div><div id=lmCatalogue><p class=muted>Press Load ${label} to fetch the current provider catalogue.</p></div>`;return}
body.innerHTML=`<div class=admin2CardHead><div><h3>Cleanup Center</h3><p>Find duplicate-looking channels, empty groups and missing metadata before hiding anything.</p></div><button class=btn onclick=lmRunCleanup()>Scan library</button></div><div id=lmCleanup></div>`}
function lmFilterCards(q){q=(q||'').toLowerCase();document.querySelectorAll('[data-lm-filter]').forEach(x=>x.hidden=!x.dataset.lmFilter.includes(q))}
function lmIsAdultGroup(name){const g=String(name||'').trim().toLowerCase();return ['adult','adults','xxx','xx ','18+','18 +','18plus','18 plus','18 years','erotic','erotica','porn','porno','sex','playboy','redlight','red light','hot xxx'].some(x=>g.includes(x))}
function lmApplyGroupFilters(){const q=($('#lmSearch')?.value||'').toLowerCase(),s=$('#lmGroupState')?.value||'all';document.querySelectorAll('.lmGroupCard[data-lm-filter]').forEach(x=>{const text=x.dataset.lmFilter||'',hidden=x.dataset.hidden==='true',adult=x.dataset.adult==='true';x.hidden=!(text.includes(q)&&(s==='all'||(s==='active'&&!hidden)||(s==='inactive'&&hidden)||(s==='adult'&&adult)))})}
async function lmSetVisibleGroups(hidden){const cards=[...document.querySelectorAll('.lmGroupCard[data-lm-filter]:not([hidden])')],adultSkipped=!hidden?cards.filter(x=>x.dataset.adult==='true').length:0,names=cards.filter(x=>hidden||x.dataset.adult!=='true').map(x=>x.querySelector('.lmTitle b')?.childNodes[0]?.textContent?.trim()||'').filter(Boolean);if(!names.length){if(adultSkipped)alert('Adult (18+) groups are protected. Use Enable Adult (18+) explicitly.');return}if(!confirm(`${hidden?'Deactivate':'Activate'} ${names.length} matching groups?${adultSkipped?` ${adultSkipped} Adult group(s) stay inactive.`:''}`))return;for(const group of names)await jpost('/api/channel-preferences/'+encodeURIComponent(lmProviderId())+'/group',{group,hidden});await libraryManagementView()}
async function lmSetAdultGroups(active){if(active&&!confirm('Enable all detected Adult (18+) groups for this IPTV provider?'))return;const r=await jpost('/api/providers/'+encodeURIComponent(lmProviderId())+'/adult-groups',{active});if(window.UXConsistency)UXConsistency.toast(`${r.groups||0} Adult group(s) ${active?'enabled':'disabled'}`,active?'info':'success');await libraryManagementView()}
function lmApplyChannelFilters(){const q=($('#lmChannelSearch')?.value||'').toLowerCase(),g=$('#lmChannelGroup')?.value||'',s=$('#lmChannelState')?.value||'all';let n=0;document.querySelectorAll('[data-lm-row]').forEach(x=>{const hidden=x.dataset.hidden==='true',ok=(x.dataset.filter||'').includes(q)&&(!g||x.dataset.group===g)&&(s==='all'||(s==='active'&&!hidden)||(s==='inactive'&&hidden));x.hidden=!ok;if(ok)n++});const c=$('#lmChannelVisibleCount');if(c)c.textContent=`${n} matching`;}
function lmFilterRows(q){const e=$('#lmChannelSearch');if(e)e.value=q||'';lmApplyChannelFilters()}
function lmSelectVisible(on){document.querySelectorAll('[data-lm-row]:not([hidden]) [data-lm-channel]').forEach(x=>x.checked=on)}
async function lmBulkHideChannels(hidden){const keys=[...document.querySelectorAll('[data-lm-channel]:checked')].map(x=>x.value);if(!keys.length)return;await jpost('/api/library-management/'+encodeURIComponent(lmProviderId())+'/bulk-channels',{channelKeys:keys,hidden});await libraryManagementView()}
async function lmLoadCatalogue(kind){const id=lmProviderId(),box=$('#lmCatalogue');box.innerHTML='<p class=muted>Loading…</p>';try{const cats=await api(`/api/${kind}/${encodeURIComponent(id)}/categories?includeHidden=true`);const prefs=await api('/api/catalogue-preferences/'+encodeURIComponent(id));box.innerHTML=`<input placeholder="Search categories…" oninput="lmFilterCards(this.value)"><div class=lmGrid>${cats.map(c=>{const cid=c.id||c.categoryId||'',name=c.name||c.categoryName||'Unnamed',set=kind==='vod'?prefs.hiddenVodCategories:prefs.hiddenSeriesCategories,hidden=(set||[]).includes(cid);return `<article class=lmGroupCard data-lm-filter="${escAttr(name.toLowerCase())}"><b>${esc(name)}</b><label class=checkline><input type=checkbox ${hidden?'checked':''} onchange="lmCatalogueCategory('${kind}','${escAttr(cid)}',this.checked)"> Hidden</label><button class=btn onclick="lmLoadItems('${kind}','${escAttr(cid)}',this)">Manage titles</button><div class=lmItems></div></article>`}).join('')}</div>`}catch(e){box.innerHTML=errorCard(e)}}
async function lmCatalogueCategory(kind,id,hidden){await jpost('/api/catalogue-preferences/'+encodeURIComponent(lmProviderId())+'/category',{kind,categoryId:id,hidden})}
async function lmLoadItems(kind,cat,btn){const box=btn.parentElement.querySelector('.lmItems');box.innerHTML='Loading…';try{const rows=await api(`/api/${kind}/${encodeURIComponent(lmProviderId())}/items?categoryId=${encodeURIComponent(cat)}&includeHidden=true`);box.innerHTML=rows.slice(0,1000).map(x=>`<label><input type=checkbox onchange="lmCatalogueItem('${kind}','${escAttr(x.id)}',this.checked)"> Hide ${esc(x.name||x.title||x.id)}</label>`).join('')}catch(e){box.textContent=friendlyError(e)}}
async function lmCatalogueItem(kind,id,hidden){await jpost('/api/catalogue-preferences/'+encodeURIComponent(lmProviderId())+'/item',{kind,itemId:id,hidden})}
function lmRunCleanup(){const rows=lmState.channels||[],norm=n=>(n||'').toUpperCase().replace(/\b(RAW|4K|UHD|FHD|HD|SD|2160P?|1080P?|720P?)\b/g,'').replace(/\s+/g,' ').trim(),m=new Map();rows.forEach(c=>{const k=norm(c.name);if(!m.has(k))m.set(k,[]);m.get(k).push(c)});const dup=[...m.values()].filter(x=>x.length>1),missing=rows.filter(x=>!x.logo).length;$('#lmCleanup').innerHTML=`<div class=admin2StatusGrid><div class=admin2Card><b>${dup.length}</b><small>duplicate-looking channel sets</small></div><div class=admin2Card><b>${missing}</b><small>channels without logos</small></div><div class=admin2Card><b>${lmState.snapshot.groups.filter(g=>!g.name).length}</b><small>ungrouped sets</small></div></div><h4>Duplicate candidates</h4><div class=manageList>${dup.slice(0,200).map(g=>`<div><b>${esc(norm(g[0].name))}</b><small>${g.map(x=>esc(x.name)+' ['+esc(x.quality||'')+']').join(' · ')}</small></div>`).join('')||'<p>No duplicate-looking channels found.</p>'}</div>`}


// v39.14.0 — Movies & Series 3.0
// Shared VOD experience helpers. Playback is deliberately delegated to Playback Engine 3.0.
const MOVIES_SERIES_3_VERSION='39.14.0';

function vod3Progress(item){
  const pos=Math.max(0,Number(item?.positionSeconds)||0);
  const dur=Math.max(0,Number(item?.durationSeconds)||0);
  return {positionSeconds:pos,durationSeconds:dur,percent:dur>0?Math.min(100,Math.round(pos*100/dur)):0};
}

function vod3EpisodeLabel(ep){
  const s=Number(ep?.season||ep?.seasonNumber||0);
  const e=Number(ep?.episode||ep?.episodeNumber||0);
  const prefix=(s>0&&e>0)?`S${String(s).padStart(2,'0')}E${String(e).padStart(2,'0')}`:'Episode';
  return `${prefix}${ep?.title||ep?.name?` · ${ep.title||ep.name}`:''}`;
}

function vod3GroupEpisodes(episodes){
  const groups=new Map();
  for(const ep of (episodes||[])){
    const season=Number(ep?.season||ep?.seasonNumber||0);
    if(!groups.has(season))groups.set(season,[]);
    groups.get(season).push(ep);
  }
  for(const list of groups.values())list.sort((a,b)=>Number(a?.episode||a?.episodeNumber||0)-Number(b?.episode||b?.episodeNumber||0));
  return [...groups.entries()].sort((a,b)=>a[0]-b[0]).map(([season,items])=>({season,episodes:items}));
}

function vod3PlaybackRequest(item,{restart=false}={}){
  const kind=String(item?.kind||item?.type||'').toLowerCase();
  const resume=restart?0:Math.max(0,Number(item?.positionSeconds)||0);
  if(kind==='episode'||item?.episodeId)return {kind:'episode',item,name:item?.title||item?.name||'Episode',resumeSeconds:resume};
  return {kind:'movie',item,name:item?.title||item?.name||'Movie',resumeSeconds:resume};
}

async function vod3Play(item,options={}){
  return playbackEngine(vod3PlaybackRequest(item,options));
}

async function vod3Resume(item){ return vod3Play(item,{restart:false}); }
async function vod3Restart(item){ return vod3Play(item,{restart:true}); }

function vod3DetailModel(item){
  const progress=vod3Progress(item);
  return {
    id:item?.id||'',
    kind:item?.kind||item?.type||'movie',
    title:item?.title||item?.name||'',
    overview:item?.overview||item?.plot||item?.description||'',
    poster:item?.poster||item?.posterUrl||item?.cover||'',
    backdrop:item?.backdrop||item?.backdropUrl||'',
    year:item?.year||'',
    rating:item?.rating||item?.voteAverage||'',
    favourite:!!(item?.favourite||item?.favorite),
    ...progress
  };
}

function vod3Search(items,query){
  const q=String(query||'').trim().toLocaleLowerCase();
  if(!q)return [...(items||[])];
  return (items||[]).filter(x=>`${x?.title||x?.name||''} ${x?.overview||x?.plot||''}`.toLocaleLowerCase().includes(q));
}

function vod3Sort(items,mode='title'){
  const out=[...(items||[])];
  if(mode==='year') return out.sort((a,b)=>Number(b?.year||0)-Number(a?.year||0));
  if(mode==='recent') return out.sort((a,b)=>String(b?.updated||b?.added||'').localeCompare(String(a?.updated||a?.added||'')));
  return out.sort((a,b)=>String(a?.title||a?.name||'').localeCompare(String(b?.title||b?.name||''),undefined,{sensitivity:'base'}));
}

function vod3NextEpisode(episodes,current){
  const flat=vod3GroupEpisodes(episodes).flatMap(x=>x.episodes);
  const id=String(current?.id||current?.episodeId||'');
  const i=flat.findIndex(x=>String(x?.id||x?.episodeId||'')===id);
  return i>=0&&i+1<flat.length?flat[i+1]:null;
}



// v39.15.0 — Search & Discovery 2.0
// Unified client-side discovery model across Live TV, Movies, Series and Episodes.
// Playback remains delegated to Playback Engine 3.0.
const SEARCH_DISCOVERY_2_VERSION='39.15.0';

function discovery2Normalize(item,source='library'){
  const kind=String(item?.kind||item?.type||source||'').toLowerCase();
  return {
    ...item,
    discoverySource:source,
    discoveryKind:kind,
    discoveryTitle:String(item?.title||item?.name||''),
    discoveryDescription:String(item?.overview||item?.plot||item?.description||''),
    discoveryGroup:String(item?.group||item?.category||item?.genre||''),
    discoveryYear:Number(item?.year||0),
    discoveryUpdated:String(item?.updated||item?.added||'')
  };
}

function discovery2Index({live=[],movies=[],series=[],episodes=[]}={}){
  return [
    ...live.map(x=>discovery2Normalize(x,'live')),
    ...movies.map(x=>discovery2Normalize(x,'movie')),
    ...series.map(x=>discovery2Normalize(x,'series')),
    ...episodes.map(x=>discovery2Normalize(x,'episode'))
  ];
}

function discovery2Search(index,query,{kinds=[],group='',limit=100}={}){
  const q=String(query||'').trim().toLocaleLowerCase();
  const allowed=new Set((kinds||[]).map(x=>String(x).toLowerCase()));
  const g=String(group||'').trim().toLocaleLowerCase();
  return (index||[])
    .filter(x=>!allowed.size||allowed.has(String(x.discoveryKind||'').toLowerCase()))
    .filter(x=>!g||String(x.discoveryGroup||'').toLocaleLowerCase()===g)
    .filter(x=>!q||`${x.discoveryTitle} ${x.discoveryDescription} ${x.discoveryGroup}`.toLocaleLowerCase().includes(q))
    .slice(0,Math.max(1,Number(limit)||100));
}

function discovery2Sections(results){
  const order=['live','movie','series','episode'];
  return order
    .map(kind=>({kind,items:(results||[]).filter(x=>x.discoveryKind===kind)}))
    .filter(x=>x.items.length);
}

function discovery2RecentStoreKey(profileId){
  return `myonlinetv.discovery.recent.${String(profileId||'default')}`;
}

function discovery2RecentGet(profileId){
  try{return JSON.parse(localStorage.getItem(discovery2RecentStoreKey(profileId))||'[]');}
  catch{return [];}
}

function discovery2RecentAdd(profileId,query){
  const q=String(query||'').trim();
  if(!q)return discovery2RecentGet(profileId);
  const next=[q,...discovery2RecentGet(profileId).filter(x=>String(x).toLocaleLowerCase()!==q.toLocaleLowerCase())].slice(0,10);
  localStorage.setItem(discovery2RecentStoreKey(profileId),JSON.stringify(next));
  return next;
}

function discovery2RecentClear(profileId){
  localStorage.removeItem(discovery2RecentStoreKey(profileId));
}

function discovery2Suggestions(index,query,limit=8){
  const q=String(query||'').trim().toLocaleLowerCase();
  if(!q)return [];
  const seen=new Set();
  const out=[];
  for(const x of (index||[])){
    const title=String(x.discoveryTitle||'');
    if(!title.toLocaleLowerCase().includes(q))continue;
    const key=title.toLocaleLowerCase();
    if(seen.has(key))continue;
    seen.add(key); out.push(title);
    if(out.length>=limit)break;
  }
  return out;
}

async function discovery2Play(item){
  const kind=String(item?.discoveryKind||item?.kind||item?.type||'').toLowerCase();
  if(kind==='live') return playbackEngine({kind:'live',live:item,name:item?.title||item?.name||'Live TV'});
  if(kind==='movie'||kind==='series'||kind==='episode')
    return playbackEngine({kind,unified:item,name:item?.title||item?.name||'Media',resumeSeconds:item?.positionSeconds||0});
  return playbackEngine({kind:'unified',unified:item,name:item?.title||item?.name||'Media'});
}



// v39.16.0 — Profiles & Family 3.0
// Client-side profile policy helpers. Server-side authorization and existing
// multi-user isolation remain authoritative for access to user data.
const PROFILES_FAMILY_3_VERSION='39.16.0';

function profile3Normalize(profile){
  return {
    id:String(profile?.id||profile?.profileId||'default'),
    name:String(profile?.name||'Profile'),
    avatar:String(profile?.avatar||''),
    isKids:!!profile?.isKids,
    adultEnabled:!!profile?.adultEnabled,
    pinProtected:!!profile?.pinProtected
  };
}

function profile3ScopeKey(profileId,area){
  return `myonlinetv.profile.${String(profileId||'default')}.${String(area||'state')}`;
}

function profile3Policy(profile){
  const p=profile3Normalize(profile);
  return {
    profileId:p.id,
    allowAdult:!p.isKids && p.adultEnabled,
    requirePin:p.pinProtected,
    kidsMode:p.isKids
  };
}

function profile3CanShow(item,profile){
  const policy=profile3Policy(profile);
  const adult=!!(item?.adult||item?.isAdult||String(item?.group||item?.category||'').toLowerCase().includes('adult'));
  if(adult && !policy.allowAdult)return false;
  if(policy.kidsMode && item?.kidsAllowed===false)return false;
  return true;
}

function profile3Filter(items,profile){
  return (items||[]).filter(x=>profile3CanShow(x,profile));
}

function profile3LocalGet(profileId,area,fallback=[]){
  try{
    const raw=localStorage.getItem(profile3ScopeKey(profileId,area));
    return raw===null?fallback:JSON.parse(raw);
  }catch{return fallback;}
}

function profile3LocalSet(profileId,area,value){
  localStorage.setItem(profile3ScopeKey(profileId,area),JSON.stringify(value));
  return value;
}

function profile3ClearLocal(profileId){
  const prefix=`myonlinetv.profile.${String(profileId||'default')}.`;
  const keys=[];
  for(let i=0;i<localStorage.length;i++){
    const key=localStorage.key(i);
    if(key?.startsWith(prefix))keys.push(key);
  }
  for(const key of keys)localStorage.removeItem(key);
  return keys.length;
}

function profile3MigrateDiscoveryHistory(profileId){
  const oldKey=discovery2RecentStoreKey(profileId);
  const values=discovery2RecentGet(profileId);
  profile3LocalSet(profileId,'search-history',values);
  return {source:oldKey,count:values.length};
}

function profile3Areas(){
  return ['favorites','continue-watching','history','search-history','downloads','recent-channels'];
}



// v39.17.0 — Downloads 2.1
// Offline-library and storage-management helpers. Existing download APIs remain
// authoritative; these helpers normalize queue/history/recovery presentation.
const DOWNLOADS_21_VERSION='39.17.0';

function downloads21Normalize(item){
  const total=Math.max(0,Number(item?.totalBytes)||0);
  const done=Math.max(0,Number(item?.downloadedBytes)||0);
  return {
    ...item,
    id:String(item?.id||item?.downloadId||''),
    title:String(item?.title||item?.name||'Download'),
    status:String(item?.status||'queued').toLowerCase(),
    totalBytes:total,
    downloadedBytes:done,
    percent:total>0?Math.min(100,Math.round(done*100/total)):0,
    retries:Math.max(0,Number(item?.retries)||0),
    mediaKind:String(item?.mediaKind||item?.kind||item?.type||'media').toLowerCase(),
    seriesId:String(item?.seriesId||''),
    seasonNumber:Number(item?.seasonNumber||item?.season||0),
    episodeNumber:Number(item?.episodeNumber||item?.episode||0)
  };
}

function downloads21Queue(items){
  const rank={downloading:0,queued:1,retrying:2,paused:3,failed:4,completed:5,cancelled:6};
  return (items||[]).map(downloads21Normalize)
    .sort((a,b)=>(rank[a.status]??99)-(rank[b.status]??99));
}

function downloads21CanRetry(item,maxRetries=3){
  const d=downloads21Normalize(item);
  return d.status==='failed' && d.retries<Math.max(0,Number(maxRetries)||3);
}

function downloads21RetryDelay(retries){
  const n=Math.max(0,Number(retries)||0);
  return Math.min(30000,1000*Math.pow(2,n));
}

function downloads21Storage(items,capacityBytes=0){
  const list=(items||[]).map(downloads21Normalize);
  const used=list.filter(x=>x.status==='completed').reduce((n,x)=>n+x.totalBytes,0);
  const partial=list.filter(x=>x.status!=='completed'&&x.status!=='cancelled').reduce((n,x)=>n+x.downloadedBytes,0);
  const capacity=Math.max(0,Number(capacityBytes)||0);
  return {usedBytes:used,partialBytes:partial,capacityBytes:capacity,freeBytes:capacity?Math.max(0,capacity-used-partial):0};
}

function downloads21OfflineLibrary(items){
  return (items||[]).map(downloads21Normalize)
    .filter(x=>x.status==='completed')
    .sort((a,b)=>String(a.title).localeCompare(String(b.title),undefined,{sensitivity:'base'}));
}

function downloads21SeriesGroups(items){
  const map=new Map();
  for(const d of downloads21OfflineLibrary(items).filter(x=>x.mediaKind==='episode'||x.seriesId)){
    const key=d.seriesId||d.title;
    if(!map.has(key))map.set(key,[]);
    map.get(key).push(d);
  }
  return [...map.entries()].map(([seriesId,episodes])=>({
    seriesId,
    episodes:episodes.sort((a,b)=>(a.seasonNumber-b.seasonNumber)||(a.episodeNumber-b.episodeNumber))
  }));
}

function downloads21CleanupCandidates(items,{keepCompleted=50,failedOlderThanMs=7*24*60*60*1000,now=Date.now()}={}){
  const list=(items||[]).map(downloads21Normalize);
  const completed=list.filter(x=>x.status==='completed')
    .sort((a,b)=>String(b.completedAt||b.updated||'').localeCompare(String(a.completedAt||a.updated||'')));
  const removeCompleted=completed.slice(Math.max(0,Number(keepCompleted)||50));
  const staleFailed=list.filter(x=>x.status==='failed' && (now-Date.parse(x.updated||x.failedAt||0))>failedOlderThanMs);
  return [...new Map([...removeCompleted,...staleFailed].map(x=>[x.id,x])).values()];
}

function downloads21ProfileFilter(items,profileId){
  const pid=String(profileId||'default');
  return (items||[]).filter(x=>String(x?.profileId||'default')===pid);
}

async function downloads21Play(item){
  const d=downloads21Normalize(item);
  if(d.status!=='completed')throw new Error('Download is not available offline');
  return playbackEngine({kind:'download',url:d.url||d.localUrl,name:d.title,mediaId:d.id});
}



// v39.18.0 — Performance & Reliability
// Bounded client cache, request coalescing, health sampling and lightweight
// runtime diagnostics. Existing server-side health/self-healing remains authoritative.
const PERFORMANCE_RELIABILITY_VERSION='39.18.0';

const perf18Cache=new Map();
const perf18Inflight=new Map();
const perf18Metrics={cacheHits:0,cacheMisses:0,coalesced:0,errors:0,lastError:'',samples:[]};

function perf18CacheSet(key,value,{ttlMs=60000,maxEntries=250}={}){
  const now=Date.now();
  perf18Cache.set(String(key),{value,expires:now+Math.max(1000,Number(ttlMs)||60000),touched:now});
  while(perf18Cache.size>Math.max(10,Number(maxEntries)||250)){
    const oldest=[...perf18Cache.entries()].sort((a,b)=>a[1].touched-b[1].touched)[0];
    if(!oldest)break;
    perf18Cache.delete(oldest[0]);
  }
  return value;
}

function perf18CacheGet(key){
  const k=String(key);
  const hit=perf18Cache.get(k);
  if(!hit){perf18Metrics.cacheMisses++;return null;}
  if(hit.expires<=Date.now()){perf18Cache.delete(k);perf18Metrics.cacheMisses++;return null;}
  hit.touched=Date.now(); perf18Metrics.cacheHits++; return hit.value;
}

function perf18CacheClear(prefix=''){
  const p=String(prefix);
  let count=0;
  for(const key of [...perf18Cache.keys()]){
    if(!p||key.startsWith(p)){perf18Cache.delete(key);count++;}
  }
  return count;
}

async function perf18Coalesce(key,factory){
  const k=String(key);
  if(perf18Inflight.has(k)){perf18Metrics.coalesced++;return perf18Inflight.get(k);}
  const promise=Promise.resolve().then(factory)
    .catch(error=>{
      perf18Metrics.errors++;
      perf18Metrics.lastError=String(error?.message||error);
      throw error;
    })
    .finally(()=>perf18Inflight.delete(k));
  perf18Inflight.set(k,promise);
  return promise;
}

async function perf18Cached(key,factory,{ttlMs=60000,maxEntries=250}={}){
  const hit=perf18CacheGet(key);
  if(hit!==null)return hit;
  return perf18Coalesce(key,async()=>perf18CacheSet(key,await factory(),{ttlMs,maxEntries}));
}

function perf18Chunk(items,size=250){
  const n=Math.max(25,Math.min(1000,Number(size)||250));
  const out=[];
  for(let i=0;i<(items||[]).length;i+=n)out.push(items.slice(i,i+n));
  return out;
}

function perf18Sample(label,startedAt=performance.now()){
  const durationMs=Math.max(0,performance.now()-startedAt);
  const sample={label:String(label||'operation'),durationMs,at:new Date().toISOString()};
  perf18Metrics.samples.push(sample);
  if(perf18Metrics.samples.length>100)perf18Metrics.samples.splice(0,perf18Metrics.samples.length-100);
  return sample;
}

function perf18Diagnostics(){
  return {
    cacheEntries:perf18Cache.size,
    inflight:perf18Inflight.size,
    cacheHits:perf18Metrics.cacheHits,
    cacheMisses:perf18Metrics.cacheMisses,
    coalesced:perf18Metrics.coalesced,
    errors:perf18Metrics.errors,
    lastError:perf18Metrics.lastError,
    recentSamples:perf18Metrics.samples.slice(-20)
  };
}

async function perf18Health(fetcher=fetch){
  const started=performance.now();
  try{
    const response=await fetcher('/api/health',{cache:'no-store'});
    const result={ok:response.ok,status:response.status,latencyMs:Math.round(performance.now()-started)};
    perf18Sample('health',started);
    return result;
  }catch(error){
    perf18Metrics.errors++; perf18Metrics.lastError=String(error?.message||error);
    return {ok:false,status:0,latencyMs:Math.round(performance.now()-started),error:perf18Metrics.lastError};
  }
}

function perf18MemorySnapshot(){
  const memory=performance?.memory;
  return memory?{
    usedJSHeapSize:Number(memory.usedJSHeapSize||0),
    totalJSHeapSize:Number(memory.totalJSHeapSize||0),
    jsHeapSizeLimit:Number(memory.jsHeapSizeLimit||0)
  }:{supported:false};
}



// v39.19.0 — Experience Migration
// Compatibility-first design-system bridge. Existing pages remain functional while
// shared tokens/components are introduced ahead of v40.0.0.
const EXPERIENCE_MIGRATION_VERSION='39.19.0';

const experience19Tokens=Object.freeze({
  spacing:{xs:4,sm:8,md:12,lg:20,xl:32},
  radius:{sm:6,md:10,lg:16,pill:999},
  typography:{caption:12,body:14,title:20,hero:32},
  motion:{fast:120,normal:200,slow:320},
  breakpoints:{mobile:640,tablet:1024,tv:1600}
});

function experience19Device(width){
  // The actual device mode is the source of truth for shared surfaces.
  // Width-only previews use compact/standard breakpoints, never assume a TV.
  if(width===undefined&&document.body?.dataset.clientMode)return document.body.dataset.clientMode;
  const w=Math.max(0,Number(width??window.innerWidth)||0);
  return w<720?'mobile':w<1180?'tablet':'desktop';
}

function experience19Class(component,variant='default',device=experience19Device()){
  return `mtv-${String(component||'component')} mtv-${String(component||'component')}--${String(variant||'default')} mtv-device-${device}`;
}

function experience19MediaCard(item,{variant='poster',device=experience19Device()}={}){
  return {
    component:'MediaCard',
    className:experience19Class('media-card',variant,device),
    id:String(item?.id||''),
    title:String(item?.title||item?.name||''),
    subtitle:String(item?.subtitle||item?.year||item?.group||''),
    image:String(item?.poster||item?.posterUrl||item?.logo||''),
    progress:vod3Progress(item),
    device
  };
}

function experience19Hero(item,{device=experience19Device()}={}){
  return {
    component:'Hero',
    className:experience19Class('hero','default',device),
    title:String(item?.title||item?.name||''),
    description:String(item?.overview||item?.plot||item?.description||''),
    backdrop:String(item?.backdrop||item?.backdropUrl||item?.poster||''),
    device
  };
}

function experience19Rail(title,items,{variant='poster',device=experience19Device()}={}){
  return {
    component:'Rail',
    className:experience19Class('rail',variant,device),
    title:String(title||''),
    items:(items||[]).map(x=>experience19MediaCard(x,{variant,device})),
    device
  };
}

function experience19Navigation(items,activeId,{device=experience19Device()}={}){
  return {
    component:'Navigation',
    className:experience19Class('navigation','primary',device),
    items:(items||[]).map(x=>({...x,active:String(x?.id||'')===String(activeId||'')})),
    device
  };
}

function experience19Dialog({title='',body='',actions=[]}={},device=experience19Device()){
  return {
    component:'Dialog',
    className:experience19Class('dialog','modal',device),
    title:String(title),
    body:String(body),
    actions:[...(actions||[])],
    device
  };
}

function experience19Capabilities(){
  return {
    components:['MediaCard','Hero','Rail','Navigation','Dialog'],
    devices:['mobile','tablet','desktop','tv'],
    playbackEngine3:true,
    profileIsolation:true,
    legacyCompatible:true
  };
}




// v40.2.0 — Home Experience 3.1
const HOME_EXPERIENCE_3_VERSION='40.2.0';
function homeExperience3Hero(movies=[],series=[],cont=[]){
 const x=cont.find(v=>v?.title),f=[...movies,...series].find(v=>v&&(v.backdrop||v.poster));
 if(x)return {title:x.title,eyebrow:'CONTINUE WATCHING',subtitle:x.durationSeconds?`${formatMediaTime(x.positionSeconds||0)} of ${formatMediaTime(x.durationSeconds)}`:'Pick up where you left off',image:x.backdrop||x.poster||'',action:`resumeContinueItem(${JSON.stringify(x)})`,label:'▶ Continue'};
 if(f)return {title:f.name||f.title,eyebrow:'FEATURED',subtitle:[f.year,f.source].filter(Boolean).join(' · '),image:f.backdrop||f.poster||'',action:`playUnifiedItem(${JSON.stringify(f)})`,label:'▶ Play'};
 return {title:'Everything you watch. One place.',eyebrow:'MYONLINE TV',subtitle:'Live TV, movies, series and personal media on every screen.',image:'',action:`show('live')`,label:'▶ Watch Live'};
}
function homeExperience3Card(x,kind='media'){
 const title=x.title||x.name||x.channel?.name||'Untitled', image=x.poster||x.logo||x.channel?.logo||'';
 let action=`playUnifiedItem(${JSON.stringify(x)})`;
 if(kind==='continue')action=`resumeContinueItem(${JSON.stringify(x)})`;
 if(kind==='favorite')action=`openHomeFavourite(${JSON.stringify(x)})`;
 if(kind==='live')action=`show("live").then(()=>playLive(${JSON.stringify(x.channel?.key||x.key)},${JSON.stringify(x.channel?.name||x.name||title)}))`;
 return `<button class="hx3Card hx3-${kind}" onclick='${action}'><div class=hx3Artwork>${image?`<img loading=lazy decoding=async src="${escAttr(image)}">`:posterPlaceholder()}${kind==='live'?'<span class=hx3Live>LIVE</span>':''}</div><div class=hx3CardBody><b>${esc(title)}</b><small>${esc(x.subtitle||x.year||x.source||x.program?.title||'')}</small>${kind==='continue'&&x.durationSeconds?`<div class=hx3Progress><span style="width:${continueProgress(x)}%"></span></div>`:''}</div></button>`;
}
function homeExperience3Rail(title,items,kind='media',more=''){
 if(!items?.length)return '';
 return `<section class=hx3Section><div class=hx3SectionHead><h2>${esc(title)}</h2>${more}</div><div class="hx3Rail hx3Rail--${kind}">${items.map(x=>homeExperience3Card(x,kind)).join('')}</div></section>`;
}
function renderHomeExperience3({unifiedMovies=[],unifiedSeries=[],continueItems=[],homeHistory=[],homeLiveNow=[]}){
 const hero=homeExperience3Hero(unifiedMovies,unifiedSeries,[]), favs=getMediaFavs().slice(0,16);
 const recent=[...unifiedMovies,...unifiedSeries].filter(x=>x.addedAt).sort((a,b)=>new Date(b.addedAt)-new Date(a.addedAt)).slice(0,18);
 const live=homeLiveNow.slice(0,14).map(x=>({...x.channel,channel:x.channel,program:x.program,subtitle:x.program?.title||''}));
 const allowed=new Set(mobileNavigationItems().map(b=>b.dataset.view));
 const shortcuts=[['live','▣','Live TV'],['guide','▤','Guide'],['movies','▶','Movies'],['series','▦','Series']].filter(([view])=>allowed.has(view));
 content.innerHTML=`<div class="homeExperience3 mtv-device-${experience19Device()}" data-home-version="${HOME_EXPERIENCE_3_VERSION}">
 <section class=hx3Hero${hero.image?` style="--hx3-hero-image:url('${escAttr(hero.image)}')"`:''}><div class=hx3HeroShade></div><div class=hx3HeroContent><span class=hx3Eyebrow>${esc(hero.eyebrow)}</span><h1>${esc(hero.title)}</h1><p>${esc(hero.subtitle)}</p><div class=hx3HeroActions><button class="btn primaryBtn" onclick='${hero.action}'>${esc(hero.label)}</button><button class=btn onclick="openMobileCollection('favourites')">☆ My List</button></div><div class=hx3Search><input id=homeSearch aria-label="Search MyOnlineTV" placeholder="Search movies, series, channels…"><button class=btn id=homeSearchButton>Search</button></div></div></section>
 ${shortcuts.length?`<div class="homeShortcuts" role="navigation" aria-label="Watch options">${shortcuts.map(([view,icon,label])=>`<button class="homeShortcut" onclick="show('${view}')"><span aria-hidden="true">${icon}</span><b>${label}</b></button>`).join('')}</div>`:''}
 ${continueItems?.length?homeExperience3Rail('Continue Watching',continueItems.slice(0,16),'continue','<div class="homeSectionActions"><button class="linkButton" onclick="openMobileCollection(\'continue\')">See all</button><button class="linkButton continueClearButton" onclick="clearContinueWatching()">Clear Continue Watching</button></div>'):'<section class="hx3Section hx3ContinueEmpty"><div class=hx3SectionHead><h2>Continue Watching</h2></div><p>Start a movie or episode and it will appear here.</p></section>'}
 ${homeExperience3Rail('Live Now',live,'live',`<button class=linkButton onclick="show('guide')">Open Guide</button>`)}
 ${homeExperience3Rail('My List',favs,'favorite',`<button class="linkButton" onclick="openMobileCollection('favourites')">See all</button>`)}
 ${homeExperience3Rail('Recently Added',recent)}
 ${homeExperience3Rail('Movies',unifiedMovies.slice(0,18),'media',`<button class=linkButton onclick="show('movies')">See all</button>`)}
 ${homeExperience3Rail('Series',unifiedSeries.slice(0,18).map(x=>({...x,kind:"series"})),'media',`<button class=linkButton onclick="show('series')">See all</button>`)}<div id=mediaPlayer></div></div>`;
 $('#homeSearchButton').onclick=homeQuickSearch; $('#homeSearch').onkeydown=e=>{if(e.key==='Enter')homeQuickSearch()}; return true;
}
function homeExperience3Capabilities(){return {version:HOME_EXPERIENCE_3_VERSION,responsive:true,hero:true,continueWatching:true,favorites:true,liveNow:true,quickNavigation:true,keyboardAndRemote:true,sharedPlayback:true};}

// v40.0.0 — MyOnlineTV Experience 2.0
// Activates the shared v39.19 experience contracts as the v40 presentation layer
// while retaining legacy-compatible routes and Playback Engine 3.0.
const MYONLINETV_EXPERIENCE_2_VERSION='40.1.0';

function experience40Surface(name,{title='',hero=null,items=[],navigation=[],activeNav='',variant='poster'}={}){
  const device=experience19Device();
  return {
    version:MYONLINETV_EXPERIENCE_2_VERSION,
    surface:String(name||'home'),
    device,
    title:String(title||''),
    navigation:experience19Navigation(navigation,activeNav,{device}),
    hero:hero?experience19Hero(hero,{device}):null,
    rail:experience19Rail(title,items,{variant,device}),
    capabilities:experience19Capabilities()
  };
}

function experience40Home({hero=null,continueWatching=[],favorites=[],liveNow=[],navigation=[],activeNav='home'}={}){
  const device=experience19Device();
  return {
    version:MYONLINETV_EXPERIENCE_2_VERSION,
    surface:'home',
    device,
    navigation:experience19Navigation(navigation,activeNav,{device}),
    hero:hero?experience19Hero(hero,{device}):null,
    rails:[
      experience19Rail('Continue Watching',continueWatching,{device}),
      experience19Rail('Favorites',favorites,{device}),
      experience19Rail('Live Now',liveNow,{variant:'landscape',device})
    ]
  };
}

function experience40Library({title='Library',items=[],kind='all',query='',navigation=[],activeNav='library'}={}){
  const device=experience19Device();
  const normalized=discovery2Index({
    live:kind==='live'||kind==='all'?items.filter(x=>String(x?.kind||x?.type||'').toLowerCase()==='live'):[],
    movies:kind==='movie'||kind==='all'?items.filter(x=>String(x?.kind||x?.type||'').toLowerCase()==='movie'):[],
    series:kind==='series'||kind==='all'?items.filter(x=>String(x?.kind||x?.type||'').toLowerCase()==='series'):[],
    episodes:kind==='episode'||kind==='all'?items.filter(x=>String(x?.kind||x?.type||'').toLowerCase()==='episode'):[]
  });
  const results=discovery2Search(normalized,query);
  return {
    version:MYONLINETV_EXPERIENCE_2_VERSION,
    surface:'library',
    device,
    title,
    navigation:experience19Navigation(navigation,activeNav,{device}),
    sections:discovery2Sections(results).map(s=>experience19Rail(s.kind,s.items,{device}))
  };
}

function experience40PlayerChrome({title='',subtitle='',live=false,canRestart=true,canFavorite=true}={}){
  return {
    component:'PlayerChrome',
    className:experience19Class('player-chrome',live?'live':'vod'),
    title:String(title),
    subtitle:String(subtitle),
    actions:{
      restart:!!canRestart,
      favorite:!!canFavorite,
      diagnostics:true
    }
  };
}

function experience40ProfileShell(profile){
  const p=profile3Normalize(profile);
  return {
    component:'ProfileShell',
    className:experience19Class('profile-shell',p.isKids?'kids':'standard'),
    profile:p,
    policy:profile3Policy(p),
    areas:profile3Areas()
  };
}

function experience40RoutePlayback(item,source='library'){
  const kind=String(item?.kind||item?.type||'').toLowerCase();
  if(source==='continue')return playbackFromContinue(item);
  if(source==='favorite')return playbackFromFavourite(item);
  if(kind==='live')return playbackEngine({kind:'live',live:item,name:item?.title||item?.name||'Live TV'});
  if(kind==='movie'||kind==='series'||kind==='episode')return vod3Play(item);
  if(kind==='download')return downloads21Play(item);
  return playbackEngine({kind:'unified',unified:item,name:item?.title||item?.name||'Media'});
}

function experience40Capabilities(){
  return {
    version:MYONLINETV_EXPERIENCE_2_VERSION,
    designSystem:'Experience Migration v39.19',
    playback:'Playback Engine 3.0',
    devices:['mobile','tablet','desktop','tv'],
    surfaces:['home','live-tv','movies','series','search','downloads','profiles','settings'],
    legacyCompatible:true
  };
}

