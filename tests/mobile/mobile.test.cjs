const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const root = path.resolve(__dirname, '../../app/wwwroot');
const server = http.createServer(async (req, res) => {
  const name = new URL(req.url, 'http://localhost').pathname;
  const file = path.resolve(root, '.' + (name === '/' ? '/index.html' : name));
  if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
  try {
    const body = await fs.readFile(file);
    res.setHeader('Content-Type', ({'.js':'text/javascript','.css':'text/css','.html':'text/html','.svg':'image/svg+xml'})[path.extname(file)] || 'application/octet-stream');
    res.end(body);
  } catch { res.writeHead(404).end(); }
});

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({headless:true,...(process.env.MOBILE_BROWSER_EXECUTABLE?{executablePath:process.env.MOBILE_BROWSER_EXECUTABLE}:process.env.MOBILE_BROWSER_CHANNEL?{channel:process.env.MOBILE_BROWSER_CHANNEL}:{})});
  try {
    const page = await browser.newPage({viewport:{width:390,height:844},screen:{width:390,height:844},isMobile:true,hasTouch:true});
    const screenshotDir=process.env.MOBILE_DEVICE_SCREENSHOTS;
    if(screenshotDir)await fs.mkdir(screenshotDir,{recursive:true});
    const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error('Browser error:',e.message);});
    let failCatalogue=false,searchFixture=false,bridgeAvailable=false,guideFixture=false,failEpg=false;
    const now=Date.now();
    const channels=Array.from({length:30},(_,i)=>({id:String(i),key:'c'+i,name:'Channel '+i,group:'News',epgId:'epg'+i}));
    const epg=channels.flatMap(c=>[{channel:c.id,title:'Current programme',start:new Date(now-1800000),stop:new Date(now+1800000)},{channel:c.id,title:'Next programme',start:new Date(now+1800000),stop:new Date(now+3600000)}]);
    let continueItems=[{id:'iptv-movie:p:1',title:'Ångström',positionSeconds:90,durationSeconds:500}];
    let playbackCounter=0,heldStart=null;
    let livePrefs={hiddenGroups:[],hiddenChannels:[],aliases:{}};
    let cataloguePrefsFixture={hiddenVodCategories:[],hiddenVodItems:[],hiddenSeriesCategories:[],hiddenSeriesItems:[]};
    let failSave=false;
    const scoped=(old,hidden,scope)=>[...new Set([...old.filter(x=>!scope.includes(x)),...hidden.filter(x=>scope.includes(x))])];
    const releasedSessions=[];
    function holdPlaybackStart(){
      let release,seen;
      const gate={ready:new Promise(r=>{release=r}),arrived:new Promise(r=>{seen=r}),release:()=>release(),seen:id=>seen(id)};
      heldStart=gate;return gate;
    }
    const apiRoutes=async route=>{
      const url=new URL(route.request().url());
      if(url.hostname!=='127.0.0.1'){await route.fulfill({body:'',status:200});return;}
      if(!url.pathname.startsWith('/api/')){await route.continue();return;}
      const p=url.pathname;let body=[];
      if(p==='/api/auth/status')body={configured:false,authenticated:false};
      else if(p==='/api/youtube/resolve'){
        if(!bridgeAvailable){await route.fulfill({status:502,contentType:'application/json',body:JSON.stringify({error:'Optional bridge not available'})});return;}
        body={stream:'https://example.invalid/mock-clip.mp4'};
      }
      else if(p.startsWith('/api/live/start/')||p.startsWith('/api/media/start/')){
        const sessionId='mock-stop-'+(++playbackCounter);
        const gate=heldStart;
        if(gate){heldStart=null;gate.seen(sessionId);await gate.ready;}
        body={sessionId,statusUrl:'/api/live/status/'+sessionId,playbackUrl:'/mock-stream.m3u8'};
      }
      else if(p.startsWith('/api/live/status/'))body={status:'ready',playbackUrl:'/mock-stream.m3u8',durationSeconds:600};
      else if(p.startsWith('/api/live/session/')&&route.request().method()==='DELETE'){
        releasedSessions.push(decodeURIComponent(p.slice('/api/live/session/'.length)));body={};
      }
      else if(p==='/api/providers')body=[{id:'p',name:'Test source',type:'xtream'},{id:'p2',name:'Second source',type:'xtream'}];
      else if(p.startsWith('/api/channel-preferences/')){
        if(p.endsWith('/bulk')&&route.request().method()==='POST'){
          if(failSave){await route.fulfill({status:500,body:'Save failed'});return;}
          const req=route.request().postDataJSON();
          if(req.groupScope)livePrefs.hiddenGroups=scoped(livePrefs.hiddenGroups,req.hiddenGroups,req.groupScope);
          if(req.channelScope)livePrefs.hiddenChannels=scoped(livePrefs.hiddenChannels,req.hiddenChannels,req.channelScope);
        }
        body=livePrefs;
      }
      else if(p.startsWith('/api/catalogue-preferences/')){
        if(p.endsWith('/bulk')&&route.request().method()==='POST'){
          const req=route.request().postDataJSON(),prefix=req.kind==='vod'?'hiddenVod':'hiddenSeries';
          if(req.categoryScope)cataloguePrefsFixture[prefix+'Categories']=scoped(cataloguePrefsFixture[prefix+'Categories'],req.hiddenCategories,req.categoryScope);
          if(req.itemScope)cataloguePrefsFixture[prefix+'Items']=scoped(cataloguePrefsFixture[prefix+'Items'],req.hiddenItems,req.itemScope);
        }
        body=cataloguePrefsFixture;
      }
      else if(p.startsWith('/api/channels/'))body=channels;
      else if(p.startsWith('/api/epg/')){if(failEpg){await route.fulfill({status:502,body:'Test EPG unavailable'});return;}body=guideFixture?epg.filter(x=>!['0','1'].includes(x.channel)).map(x=>x.channel==='2'?{...x,channel:' EPG2 '}:x):epg;}
      else if(p==='/api/continue'&&route.request().method()==='DELETE')continueItems=[];
      else if(p==='/api/continue')body=continueItems;
      else if(p.startsWith('/api/continue/')&&route.request().method()==='DELETE')continueItems=continueItems.filter(x=>x.id!==decodeURIComponent(p.slice('/api/continue/'.length)));
      else if(p.endsWith('/categories'))body=[{id:'a',name:'Drama'}];
      else if(p.includes('/vod/')&&p.endsWith('/items'))body=[{id:'1',name:'Ångström',year:2024},{id:'2',name:'Other movie',year:2023}];
      else if(p.includes('/series/')&&p.endsWith('/items'))body=[{id:'s1',name:'Test series'}];
      else if(p==='/api/series/p/s1')body={id:'s1',name:'Test series',episodes:[{id:'e1',season:1,episode:1,title:'First',extension:'mp4'}]};
      else if(p.startsWith('/api/unified/')){
        await new Promise(resolve=>setTimeout(resolve,100));
        if(failCatalogue){await route.fulfill({status:500,body:'Test catalogue unavailable'});return;}
        if(searchFixture&&p==='/api/unified/series')body=[{id:'plex:library:s1',name:'Search series',kind:'series'}];
        if(searchFixture&&p.endsWith('/episodes'))body=[{id:'plex:library:e1',name:'First episode',seasonNumber:1,episodeNumber:1}];
      }
      await route.fulfill({contentType:'application/json',body:JSON.stringify(body)});
    };
    const manifest=JSON.parse(await fs.readFile(path.join(root,'manifest.webmanifest'),'utf8'));
    for(const icon of manifest.icons)await fs.access(path.join(root,icon.src));
    for(const shortcut of manifest.shortcuts)assert.match(shortcut.url,/view=(live|guide|recordings)/);
    await page.route('**/*',apiRoutes);
    await page.goto('http://127.0.0.1:'+server.address().port);
    await page.waitForFunction(()=>typeof mobileNavigationItems==='function');
    await page.waitForSelector('#auth:not(.hidden)');
    assert.equal(await page.locator('#app').evaluate(el=>getComputedStyle(el).display),'none','Signed-out users must not see the application shell');
    await page.evaluate(()=>{
      $('#auth').classList.add('hidden');$('#app').classList.remove('hidden');
      authState={user:'Mobile test',role:'Admin'};providers=[{id:'p',name:'Test source',type:'xtream'},{id:'p2',name:'Second source',type:'xtream'}];currentProvider='p';
      renderMobileNavigation();
    });

    // Menu parity, one active destination, configuration and role filtering.
    await page.evaluate(()=>show('series'));
    assert.equal(await page.locator('#mobileBottomNav .active').count(),1);
    await page.locator('#mobileMoreButton').click();
    for(const label of ['Library','Alerts','Rooms','Display layout','Sign out'])assert.ok((await page.locator('#mobileMoreSheet').innerText()).includes(label));
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('body').evaluate(el=>el.classList.contains('mobileSheetOpen')),false);
    await page.locator('#mobileMoreButton').click();
    await page.getByRole('button',{name:'Display layout'}).click();
    await page.waitForSelector('#displayModeDialog[open]');
    await page.getByRole('button',{name:'Cancel',exact:true}).click();
    await page.waitForSelector('#displayModeDialog',{state:'detached'});
    await page.locator('#mobileMoreButton').click();
    await page.locator('main > header').click({position:{x:5,y:5}});
    assert.equal(await page.locator('body').evaluate(el=>el.classList.contains('mobileSheetOpen')),false);
    await page.evaluate(()=>{authState.role='User';navigationConfig={items:[{id:'movies',enabled:false}]};applyNavigationConfig();});
    await page.locator('#mobileMoreButton').click();
    assert.equal(await page.locator('#mobileMoreSheet button').filter({hasText:'Admin'}).count(),0);
    assert.equal(await page.locator('#mobileBottomNav [data-mobile-view="movies"]').count(),0);
    await page.keyboard.press('Escape');
    // YouTube must be present in the responsive navigation and render in-app.
    assert.equal(await page.locator('#app > aside nav button[data-view="youtube"]').count(),1);
    await page.evaluate(()=>show('youtube'));
    await page.waitForSelector('#content iframe[src="/youtube.html"]');
    assert.equal(await page.locator('#title').innerText(),'YouTube');
    // The standard player must remain usable with no separately installed bridge.
    // All media requests are intercepted by apiRoutes; no actual video is fetched.
    const youtube=page.frameLocator('#content iframe[src="/youtube.html"]');
    await youtube.locator('#videoUrl').fill('https://www.youtube.com/watch?v=fixture0001');
    await youtube.locator('#videoUrl').press('Enter');
    await youtube.locator('#videoPlayer').waitFor({state:'visible'});
    await youtube.locator('#directPlay').click();
    await youtube.locator('#directStatus').filter({hasText:'Optional bridge unavailable'}).waitFor({state:'visible'});
    assert.equal(await youtube.locator('#videoPlayer').isVisible(),true,'Official player remains visible if bridge is absent');
    bridgeAvailable=true;
    await youtube.locator('#directPlay').click();
    await youtube.locator('#directVideo').waitFor({state:'visible'});
    assert.equal(await youtube.locator('#directVideo').getAttribute('src'),'https://example.invalid/mock-clip.mp4');
    assert.equal(await youtube.locator('#videoPlayer').isVisible(),false,'Existing compatible bridge contract still works');
    bridgeAvailable=false;
    console.log('PASS optional YouTube bridge and official-player fallback');
    await page.evaluate(()=>show('home'));
    console.log('PASS navigation and menu dismissal');

    // Movie details -> Back restores catalogue filters and selection.
    await page.evaluate(()=>{authState.role='Admin';navigationConfig={items:[{id:'movies',enabled:true}]};applyNavigationConfig();return show('movies');});
    await page.locator('#mediaq').fill('Ång');
    await page.waitForFunction(()=>document.querySelectorAll('#mediaGrid .posterCard').length===1);
    await page.locator('#mediaGrid .posterCard').click();
    await page.waitForSelector('.movieCinemaDetail');
    await page.goBack();
    await page.waitForFunction(()=>!document.querySelector('.movieCinemaDetail')&&document.querySelector('#mediaq')?.value==='Ång');
    assert.equal(await page.locator('#mediaGrid .posterCard').count(),1);
    assert.notEqual(await page.locator('.mediaCardActions').evaluate(el=>getComputedStyle(el).display),'none');
    await page.getByRole('button',{name:'More actions for Ångström'}).click();
    await page.getByRole('dialog').getByRole('button',{name:'Add favourite',exact:true}).click();
    assert.equal(await page.evaluate(()=>isMediaFav('movie','1')),true);
    console.log('PASS detail history, filters and visible actions');

    // Search -> series -> episode -> Back twice restores both details and query.
    searchFixture=true;
    await page.evaluate(()=>{
      window.savedPlayback=playServerMedia;
      playServerMedia=async()=>{const video=document.createElement('video');video.dataset.testPlayback='true';$('#mediaPlayer').replaceChildren(video);};
      return show('search');
    });
    await page.locator('#globalq').fill('Search series');
    await page.locator('#globalSearchBtn').click();
    await page.locator('#globalSearchResults .posterCard').click();
    await page.locator('#unifiedEpisodeList .episodeCard').click();
    await page.waitForSelector('video[data-test-playback]');
    await page.goBack();
    await page.waitForSelector('#unifiedEpisodeList .episodeCard');
    assert.equal(await page.locator('video').count(),0);
    await page.goBack();
    await page.waitForFunction(()=>document.querySelector('#globalq')?.value==='Search series'&&!document.querySelector('#unifiedEpisodeList'));
    await page.waitForSelector('#globalSearchResults .posterCard');
    await page.evaluate(()=>{playServerMedia=window.savedPlayback;delete window.savedPlayback;});
    searchFixture=false;
    console.log('PASS search -> series -> episode history');

    guideFixture=true;
    await page.evaluate(()=>show('guide'));
    assert.equal(await page.locator('.mobileGuideList .card').count(),30);
    assert.match(await page.locator('.mobileGuideList .card').first().innerText(),/Channel 0.*No programme information available/s);
    assert.match(await page.locator('.mobileGuideList .card').nth(1).innerText(),/Channel 1.*No programme information available/s);
    assert.equal(await page.locator('.mobileGuideList .card').nth(2).locator('.mobileGuideProgramme').count(),2);
    await page.locator('#guideChannelSearch').fill('Channel 12');
    assert.equal(await page.locator('.mobileGuideList .card').count(),1);
    await page.locator('#guideChannelSearch').fill('');
    await page.locator('.mobileGuideProgramme').first().click();
    await page.waitForSelector('#programActionSheet');
    await page.evaluate(()=>closeProgramActions());
    await page.getByRole('button',{name:'Timeline',exact:true}).click();
    await page.waitForSelector('.timelineWrap');
    await page.waitForFunction(()=>document.querySelector('.guide353 .timelineRow:nth-child(3) .guide353Prog'));
    assert.equal(await page.locator('.guide353 .timelineRow').count(),30);
    assert.match(await page.locator('.guide353 .timelineRow').first().innerText(),/Channel 0.*No programme information available/s);
    assert.ok(await page.locator('.guide353').evaluate(el=>getComputedStyle(el).maxHeight==='none'&&el.scrollHeight<=el.clientHeight+2),'Guide must not have a second vertical scroll');
    await page.locator('#guideTimelineSearch').fill('Channel 12');
    assert.equal(await page.locator('.guide353 .timelineRow').count(),1);
    await page.locator('#guideTimelineSearch').fill('');
    failEpg=true;
    await page.evaluate(()=>guide(true));
    assert.equal(await page.locator('.guide353 .timelineRow').count(),30);
    assert.match(await page.locator('#guideEpgStatus').innerText(),/could not be refreshed/);
    failEpg=false;
    await page.evaluate(()=>guide(true));
    assert.equal(await page.locator('#guideEpgStatus').isVisible(),false);
    assert.ok(await page.locator('.guide353 .guide353Prog').count()>0);
    guideFixture=false;
    console.log('PASS guide lists channels missing EPG, normalises alternate IDs, avoids nested scroll and recovers from feed failure');

    await page.evaluate(()=>show('live'));
    for (const id of ['p2','p']) {
      const previous = await page.locator('#provider').elementHandle();
      await page.locator('#provider').selectOption(id);
      await page.waitForFunction(el=>!el.isConnected, previous);
      await page.waitForFunction(id=>currentProvider===id&&document.querySelector('#provider')?.value===id&&document.querySelectorAll('.mobile371Channel').length===30,id);
      await previous.dispose();
    }
    await page.locator('#q').fill('not-a-channel');
    await page.getByRole('button',{name:'Show all channels'}).click();
    assert.equal(await page.locator('.mobile371Channel').count(),30);
    await page.locator('.mobile371GroupButton').click();
    await page.locator('#channelGroupSearch').fill('News');
    assert.equal(await page.locator('.mobile371GroupList button:not([hidden])').count(),1);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#mobileLiveGroupSheet').count(),0);
    assert.equal(await page.locator('.mobile371GroupButton').evaluate(el=>el===document.activeElement),true);
    await page.evaluate(()=>{fav=new Set(['1']);mobileLiveQuickFilter('__favorites');});
    assert.equal(await page.locator('.mobile371Channel').count(),1);
    await page.evaluate(()=>{
      mobileLiveQuickFilter('');const video=document.createElement('video');video.dataset.identity='retained';$('#playerWrap').replaceChildren(video);
    });
    await page.evaluate(()=>window.scrollTo(0,900));
    await page.waitForSelector('.mobile371PlayerStage.isMini');
    await page.setViewportSize({width:844,height:390});
    await page.waitForTimeout(200);
    assert.equal(await page.locator('body').getAttribute('data-client-mode'),'mobile');
    assert.equal(await page.locator('video').getAttribute('data-identity'),'retained');
    await page.evaluate(()=>mobile371OpenGroups());
    assert.equal(await page.locator('.mobile371Sheet').evaluate(el=>getComputedStyle(el).position),'fixed');
    await page.locator('.mobile371Sheet header button').click();
    await page.setViewportSize({width:390,height:844});
    console.log('PASS live favourites, miniplayer and rotation');
    // Stop while a server request is outstanding: a late response must be
    // released rather than creating a new player or triggering recovery.
    await page.evaluate(()=>show('live'));
    for(const mode of ['live','vod']){
      const gate=holdPlaybackStart();
      await page.evaluate(mode=>{
        window.pendingStopTest=mode==='live'?playLive('c1','Channel 1'):playServerMedia('stop-fixture','Movie fixture','stop-fixture',true);
      },mode);
      let sessionId;
      try{
        sessionId=await Promise.race([gate.arrived,new Promise((_,reject)=>setTimeout(()=>reject(new Error('No mock start for '+mode)),10000).unref())]);
        const stop=page.locator(mode==='live'?'#liveStop':'#mediaStop');
        await stop.waitFor({state:'visible'});
        assert.equal(await stop.getAttribute('aria-label'),'Stop playback');
        await stop.tap();
        assert.equal(await page.locator('#video').count(),0);
      }finally{gate.release()}
      await page.evaluate(()=>window.pendingStopTest);
      await page.waitForFunction(()=>activeLiveSession===null&&activeMediaSession===null);
      for(let i=0;i<40&&!releasedSessions.includes(sessionId);i++)await new Promise(r=>setTimeout(r,25));
      assert.ok(releasedSessions.includes(sessionId),'Late '+mode+' session is released');
      assert.equal(await page.locator('#video').count(),0,'Stopped '+mode+' cannot restart');
    }
    await page.evaluate(()=>playLive('c1','Channel 1'));
    const activeId=await page.evaluate(()=>activeLiveSession);
    assert.ok(activeId);
    await page.locator('#liveStop').tap();
    await page.getByRole('heading',{name:'Playback stopped'}).waitFor();
    for(let i=0;i<40&&!releasedSessions.includes(activeId);i++)await new Promise(r=>setTimeout(r,25));
    assert.ok(releasedSessions.includes(activeId),'Active live session is released');
    assert.equal(await page.locator('#video').count(),0);
    console.log('PASS Stop playback releases live/VOD sessions, including late arrivals');
    // Filtered channel selections never touch channels outside the scope; a
    // failed save restores the checkbox, and hidden groups affect the count.
    livePrefs.hiddenChannels=['outside-catalogue','c8'];
    await page.evaluate(()=>openPersonalIptvEditor('p',{id:'p',name:'Test source',type:'xtream'}));
    await page.locator('[data-source-tab=live]').click();
    await page.waitForSelector('#sourceLiveChannels [data-personal-channel]');
    await page.locator('#sourceLiveSearch').fill('Channel 12');
    assert.equal(await page.locator('#sourceLiveChannels [data-source-search]:visible').count(),1);
    page.once('dialog',d=>d.accept());
    await page.getByRole('button',{name:'Hide matches',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.sourceSaveStatus')?.textContent==='Saved');
    assert.deepEqual(livePrefs.hiddenChannels.sort(),['c12','c8','outside-catalogue']);
    failSave=true;
    await page.locator('[data-personal-channel][value=c12]').check();
    await page.waitForFunction(()=>document.querySelector('.sourceSaveStatus')?.textContent.startsWith('Not saved'));
    assert.equal(await page.locator('[data-personal-channel][value=c12]').isChecked(),false);
    failSave=false;
    await page.locator('#sourceLiveSearch').fill('');
    await page.locator('[data-personal-group][value=News]').uncheck();
    await page.waitForFunction(()=>document.querySelector('#personalLiveSummary')?.textContent.includes('0 of 30 channels visible'));
    await page.locator('[data-personal-group][value=News]').check();
    await page.waitForFunction(()=>document.querySelector('.sourceSaveStatus')?.textContent==='Saved');
    // Bulk editing titles in Drama must preserve existing category and
    // unrelated title choices, even if a provider refresh doesn't return them.
    cataloguePrefsFixture.hiddenVodCategories=['another-category'];
    cataloguePrefsFixture.hiddenVodItems=['outside-category'];
    await page.locator('[data-source-tab=vod]').click();
    await page.locator('#sourceCatalogueCategory').selectOption('a');
    await page.waitForSelector('[data-iptv-item-check]');
    await page.locator('#sourceCatalogueSearch').fill('Ångström');
    page.once('dialog',d=>d.accept());
    await page.locator('#sourceCatalogueItems').getByRole('button',{name:'Uncheck matches',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.sourceSaveStatus')?.textContent==='Saved');
    assert.deepEqual(cataloguePrefsFixture.hiddenVodCategories,['another-category']);
    assert.deepEqual(cataloguePrefsFixture.hiddenVodItems.sort(),['1','outside-category']);
    assert.equal(await page.locator('[data-iptv-item-check][value="2"]').isChecked(),true);
    livePrefs={hiddenGroups:[],hiddenChannels:[],aliases:{}};
    cataloguePrefsFixture={hiddenVodCategories:[],hiddenVodItems:[],hiddenSeriesCategories:[],hiddenSeriesItems:[]};
    await page.evaluate(()=>show('live'));
    await page.evaluate(()=>playLive('c1','Channel 1'));
    const beforeZap=await page.evaluate(()=>activeLiveSession);
    await page.locator('#liveChannelPickerButton').click();
    await page.locator('#livePickerSearch').fill('Channel 12');
    assert.equal(await page.locator('.livePickerChannel').count(),1);
    await page.locator('.livePickerChannel').click();
    await page.waitForFunction(()=>liveCurrentChannel?.key==='c12'&&activeLiveSession!==null);
    assert.notEqual(await page.evaluate(()=>activeLiveSession),beforeZap);
    for(let i=0;i<40&&!releasedSessions.includes(beforeZap);i++)await new Promise(r=>setTimeout(r,25));
    assert.ok(releasedSessions.includes(beforeZap),'Channel change releases previous stream');
    await page.locator('#liveChannelPickerButton').click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#liveChannelPicker').count(),0);
    await page.locator('#liveStop').click();
    console.log('PASS scoped visibility, save rollback, searched channel switch and stream release');
    const adaptive=await page.evaluate(()=>{
      const fixture=document.createElement('video');document.body.append(fixture);
      const h={config:{maxBufferLength:8,maxMaxBufferLength:16,liveSyncDurationCount:1}};
      installLiveReliability(fixture,()=>h,()=>{throw new Error('Unexpected restart')});
      fixture.dispatchEvent(new Event('playing'));
      fixture.dispatchEvent(new Event('waiting'));
      fixture.dispatchEvent(new Event('playing'));
      fixture.dispatchEvent(new Event('waiting'));
      const result={target:h.config.maxBufferLength,max:h.config.maxMaxBufferLength,sync:h.config.liveSyncDurationCount};
      stopLiveReliability();fixture.remove();return result;
    });
    assert.deepEqual(adaptive,{target:24,max:36,sync:3},'Repeated live stalls increase a bounded buffer');
    console.log('PASS bounded adaptive live buffer');
    const vodAdaptive=await page.evaluate(()=>{
      const fixture=document.createElement('video');document.body.append(fixture);
      const oldHls=window.Hls;if(!oldHls)window.Hls={Events:{FRAG_LOADED:'frag'}};
      const h={config:{maxBufferLength:60,maxMaxBufferLength:120},on(){},off(){}};
      const state=installAdaptiveVodBuffer(fixture,h);
      fixture.dispatchEvent(new Event('waiting'));
      const startup=h.config.maxBufferLength;
      fixture.dispatchEvent(new Event('playing'));
      fixture.dispatchEvent(new Event('waiting'));
      fixture.dispatchEvent(new Event('stalled'));
      const duplicate=h.config.maxBufferLength;
      fixture.dispatchEvent(new Event('playing'));
      fixture.dispatchEvent(new Event('waiting'));
      const target=h.config.maxBufferLength,max=h.config.maxMaxBufferLength;
      state.dispose();const disposed=!adaptiveBufferSessions.has(fixture);fixture.remove();if(!oldHls)delete window.Hls;
      return {startup,duplicate,target,max,disposed}
    });
    assert.deepEqual(vodAdaptive,{startup:60,duplicate:60,target:90,max:120,disposed:true},'VOD starts promptly, counts distinct stalls and respects a phone-sized buffer');
    console.log('PASS device-aware VOD buffering and cleanup');

    await page.evaluate(()=>openMobileCollection('continue'));
    assert.match(await page.locator('#collectionItems').innerText(),/Ångström/);
    await page.getByRole('button',{name:'Remove Ångström'}).click();
    await page.waitForFunction(()=>document.querySelector('#collectionItems')?.textContent.includes('Start watching'));
    await page.evaluate(()=>{localStorage.setItem(mediaFavKey(),JSON.stringify([{type:'movie',id:'1',name:'Ångström',providerId:'p'}]));return openMobileCollection('favourites');});
    await page.getByRole('button',{name:'Remove Ångström'}).click();
    await page.waitForFunction(()=>getMediaFavs().length===0);
    console.log('PASS full collections and removal');

    // The responsive Home experience renders partial content while catalogue calls fail.
    // Verify the actual section state rather than obsolete error/retry copy.
    failCatalogue=true;
    await page.evaluate(()=>{
      sessionStorage.clear();
      localStorage.removeItem('home-unifiedMovies');
      localStorage.removeItem('home-unifiedSeries');
      return show('home');
    });
    await page.waitForFunction(()=>homeSectionState.movies==='error'&&homeSectionState.series==='error');
    assert.equal(await page.locator('#content').count(),1);
    failCatalogue=false;
    await page.evaluate(()=>show('home'));
    await page.waitForFunction(()=>homeSectionState.movies==='ready'&&homeSectionState.series==='ready');
    assert.equal(await page.locator('.mobileSkeleton').count(),0);
    for(const width of [320,390,430]){
      await page.setViewportSize({width,height:844});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'No horizontal page overflow at '+width);
    }
    console.log('PASS home error/retry/empty states and phone widths');
    for(const device of [
      {name:'desktop',width:1440,height:900,touch:false},
      {name:'phone',width:390,height:844,touch:true},
      {name:'tablet',width:768,height:1024,touch:true},
      {name:'tablet',width:1024,height:900,touch:true},
      {name:'tablet',width:1366,height:1024,touch:true},
      {name:'tv',width:1920,height:1080,touch:false,userAgent:'Mozilla/5.0 (Linux; Android TV) AppleWebKit/537.36 Chrome/120.0 Safari/537.36'}
    ]){
      continueItems=[{id:'iptv-movie:p:1',title:'Movie progress',positionSeconds:90},{id:'iptv-episode:p:2:mp4',title:'Episode progress',positionSeconds:80}];
      const devicePage=await browser.newPage({viewport:{width:device.width,height:device.height},screen:{width:device.width,height:device.height},hasTouch:device.touch,isMobile:device.name==='phone',...(device.userAgent?{userAgent:device.userAgent}:{})});
      devicePage.on('pageerror',e=>errors.push(device.name+': '+e.message));
      await devicePage.route('**/*',apiRoutes);
      await devicePage.goto('http://127.0.0.1:'+server.address().port);
      await devicePage.waitForFunction(()=>typeof openContinueActions==='function'&&typeof mobileRoute!=='undefined');
      await devicePage.evaluate(()=>{
        $('#auth').classList.add('hidden');$('#app').classList.remove('hidden');authState={user:'Test',role:'Admin'};
        providers=[{id:'p',name:'Test source',type:'xtream'},{id:'p2',name:'Second source',type:'xtream'}];currentProvider='p';return show('home');
      });
      await devicePage.waitForTimeout(250);
      const expectedMode=device.name==='phone'?'mobile':device.name;
      assert.equal(await devicePage.locator('body').getAttribute('data-client-mode'),expectedMode);
      assert.equal(await devicePage.locator('.homeExperience3').evaluate(el=>el.classList.contains('mtv-device-'+document.body.dataset.clientMode)),true,'Shared Home uses the detected device mode');
      assert.equal(await devicePage.locator('#app > aside nav button[data-view="home"]').getAttribute('aria-current'),'page');
      assert.ok(await devicePage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),'No page overflow on '+device.name);
      assert.ok(await devicePage.locator('.homeShortcuts button').count()>0,'Home exposes available destinations');
      assert.ok(await devicePage.evaluate(()=>{
        const bounds=el=>el.getBoundingClientRect();
        const host=bounds(document.querySelector('#content'));
        return [...document.querySelectorAll('.homeShortcuts button,.hx3HeroActions button,.hx3Search button,.hx3SectionHead')]
          .every(el=>{const r=bounds(el);return r.left>=host.left-2&&r.right<=host.right+2});
      }),'Home controls fit inside the content area on '+device.name);
      const name=device.name+'-'+device.width+'x'+device.height;
      if(screenshotDir)await devicePage.screenshot({path:path.join(screenshotDir,name+'-home.png')});
      // Direct playback Stop is visible on each device and preserves resume
      // before unloading. All requests are fixtures; no real media is loaded.
      await devicePage.evaluate(()=>{
        playMedia('data:video/mp4;base64,AAAA','Stop fixture','stop-test');
        const video=$('#video');
        Object.defineProperty(video,'currentTime',{configurable:true,get:()=>73});
      });
      const stop=devicePage.locator('#mediaStop');
      await stop.waitFor({state:'visible'});
      const rect=await stop.boundingBox();
      assert.ok(rect.width>=(device.touch?44:38)&&rect.height>=(device.touch?44:38),'Stop touch/remote target size on '+name);
      assert.ok(await stop.evaluate(el=>{const r=el.getBoundingClientRect(),c=el.closest('.mediaPlayerChrome').getBoundingClientRect();return r.left>=c.left-1&&r.right<=c.right+1}),'Stop fits inside player controls on '+name);
      const saved=devicePage.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname==='/api/continue'&&r.postDataJSON().id==='stop-test'&&r.postDataJSON().positionSeconds===73);
      if(device.name==='tv'){await stop.focus();await devicePage.keyboard.press('Enter')}
      else if(device.touch)await stop.tap();
      else await stop.click();
      await saved;
      assert.equal(await devicePage.locator('#video').count(),0);
      assert.equal(await devicePage.locator('html').evaluate(el=>el.classList.contains('mediaPlaybackActive')),false);
      await devicePage.evaluate(()=>show('live'));
      await devicePage.waitForSelector('#chan [data-live-index]');
      assert.equal(await devicePage.locator('#chan').isVisible(),true,'Live channel list remains visible on '+name);
      if(device.name==='tablet'&&device.width<device.height){
        assert.ok(await devicePage.locator('#chan [data-live-index]').first().evaluate(el=>el.getBoundingClientRect().top<innerHeight-76),'Portrait tablet shows a channel before scrolling');
      }
      if(screenshotDir)await devicePage.screenshot({path:path.join(screenshotDir,name+'-live.png')});
      if(device.name==='tv'){
        await devicePage.evaluate(()=>playLive('c1','Channel 1'));
        await devicePage.locator('#liveChannelPickerButton').focus();
        await devicePage.keyboard.press('Enter');
        await devicePage.waitForSelector('#liveChannelPicker[open]');
        assert.equal(await devicePage.evaluate(()=>document.activeElement?.getAttribute('aria-current')),'true');
        await devicePage.keyboard.press('ArrowDown');
        assert.match(await devicePage.evaluate(()=>document.activeElement.textContent),/Channel 2/);
        await devicePage.keyboard.press('Enter');
        await devicePage.waitForFunction(()=>liveCurrentChannel?.key==='c2');
        await devicePage.locator('#liveStop').click();
      }
      await devicePage.evaluate(()=>show('guide'));
      await devicePage.waitForSelector('.guideHeader');
      if(await devicePage.locator('.guide353').count()){
        assert.match(await devicePage.locator('.guide353 .timelineRow').first().innerText(),/Channel 0/);
        assert.ok(await devicePage.locator('.guide353').evaluate(el=>getComputedStyle(el).maxHeight==='none'&&el.scrollHeight<=el.clientHeight+2),'No nested Guide vertical scroll on '+name);
      }
      if(screenshotDir)await devicePage.screenshot({path:path.join(screenshotDir,name+'-guide.png')});
      await devicePage.evaluate(()=>openPersonalIptvEditor('p',{id:'p',name:'Test source',type:'xtream'}));
      await devicePage.locator('[data-source-tab=live]').click();
      await devicePage.waitForSelector('#sourceLiveChannels [data-personal-channel]');
      assert.ok(await devicePage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),'Source editor fits '+name);
      assert.ok(await devicePage.locator('#sourceLiveChannels [data-personal-channel]').first().isVisible(),'Channel selection reachable on '+name);
      if(screenshotDir)await devicePage.screenshot({path:path.join(screenshotDir,name+'-source-config.png')});
      await devicePage.evaluate(()=>show('home'));
      await devicePage.waitForSelector('[data-continue-id="iptv-movie:p:1"]');
      if(device.name==='phone'){
        assert.equal(await devicePage.locator('#compactSearchButton').isVisible(),true);
      }
      if(device.name==='tablet'){
        await devicePage.evaluate(()=>show('guide'));
        await devicePage.waitForSelector('.mobileGuideList');
        await devicePage.locator('#guideChannelSearch').fill('Channel 12');
        assert.equal(await devicePage.locator('.mobileGuideList .card').count(),1);
        await devicePage.evaluate(()=>show('home'));
        await devicePage.waitForSelector('[data-continue-id="iptv-movie:p:1"]');
      }
      if(device.name==='tv'){
        await devicePage.evaluate(()=>{navigationConfig={items:[{id:'movies',enabled:false}]};applyNavigationConfig()});
        await devicePage.keyboard.press('Home');
        await devicePage.waitForSelector('#tvProductLauncher button:focus');
        assert.equal(await devicePage.locator('#tvProductLauncher [data-tv-launch="movies"]').count(),0);
        await devicePage.keyboard.press('ArrowRight');
        assert.equal(await devicePage.evaluate(()=>!!document.activeElement?.closest('#tvProductLauncher')),true,'Remote focus stays inside menu');
        await devicePage.keyboard.press('Escape');
        assert.equal(await devicePage.locator('#tvProductLauncher').count(),0);
        await devicePage.locator('#displayModeButton').focus();
        await devicePage.keyboard.press('Enter');
        await devicePage.waitForSelector('#displayModeDialog[open]');
        await devicePage.getByRole('button',{name:'Cancel',exact:true}).click();
        await devicePage.waitForSelector('#displayModeDialog',{state:'detached'});
      }
      const menu=devicePage.locator('[data-continue-id="iptv-movie:p:1"] .continueMenuButton');
      await menu.focus();await devicePage.keyboard.press('Enter');
      await devicePage.getByRole('dialog').getByRole('button',{name:'Remove from Continue Watching',exact:true}).click();
      await devicePage.waitForFunction(()=>!document.querySelector('[data-continue-id="iptv-movie:p:1"]'));
      assert.equal(await devicePage.locator('[data-continue-id="iptv-episode:p:2:mp4"]').count(),1);
      await devicePage.getByRole('button',{name:'Clear Continue Watching',exact:true}).click();
      await devicePage.getByRole('dialog').getByRole('button',{name:'Cancel',exact:true}).click();
      assert.equal(continueItems.length,1);
      await devicePage.getByRole('button',{name:'Clear Continue Watching',exact:true}).click();
      await devicePage.getByRole('dialog').getByRole('button',{name:'Clear Continue Watching',exact:true}).click();
      await devicePage.waitForFunction(()=>document.querySelectorAll('[data-continue-id]').length===0);
      assert.equal(continueItems.length,0);
      await devicePage.close();console.log('PASS Continue Watching remove/clear/confirmation: '+device.name);
    }
    await page.setViewportSize({width:844,height:390});
    assert.notEqual(await page.locator('.homeExperience3, .mobile364Home, .tablet365Home, .desktop362Home').first().evaluate(el=>getComputedStyle(el).display),'none');
    await page.setViewportSize({width:390,height:844});
    assert.deepEqual(errors,[],'No browser JavaScript errors');
    if(process.env.MOBILE_SCREENSHOT)await page.screenshot({path:process.env.MOBILE_SCREENSHOT,fullPage:true});
    const isolation=await page.evaluate(()=>{
      const original=authState;
      authState={user:'Alice',userId:'account-a',role:'User'};currentProfile='default';
      const keysA=[homeCacheKey('private'),catalogueCacheKey('movies','same',''),historyKey(),mediaFavKey(),watchedKey(),searchHistoryKey(),UnifiedWatchlist.key(),MyOnlineChannelHistory.key,NotificationCenter.key];
      keysA.forEach(k=>localStorage.setItem(k,JSON.stringify(['Alice private data'])));
      setHomeCache('private',[{title:'Alice private data'}]);
      perfCache.set(privateScope()+':test',{at:Date.now(),value:['Alice private data']});
      authState={user:'Bob',userId:'account-b',role:'User'};
      const keysB=[homeCacheKey('private'),catalogueCacheKey('movies','same',''),historyKey(),mediaFavKey(),watchedKey(),searchHistoryKey(),UnifiedWatchlist.key(),MyOnlineChannelHistory.key,NotificationCenter.key];
      const result={different:keysA.every((k,i)=>k!==keysB[i]),empty:keysB.every(k=>localStorage.getItem(k)===null),memory:perfCacheGet('test',10000)};
      authState=original;return result;
    });
    assert.deepEqual(isolation,{different:true,empty:true,memory:null});
    console.log('PASS user-specific browser cache, favourites, history, watchlist and notifications');
    await page.evaluate(async()=>{
      currentProvider='p';
      content.innerHTML='<div id="lmRefreshStatus"></div><div id="libraryManagementBody"></div>';
      lmState={tab:'groups',channels:[],snapshot:{groups:[{name:'News',count:1,hidden:false},{name:'Adult 18+',count:1,hidden:true}]}};
      renderLmRefresh({mode:'manual',intervalHours:24,newChannelsActive:false});
      await renderLibraryManagementTab();
    });
    assert.equal(await page.getByRole('button',{name:'Preview provider changes',exact:true}).count(),1);
    assert.equal(await page.getByRole('button',{name:'Sync diagnostics',exact:true}).count(),1);
    assert.equal(await page.locator('#lmNewChannelsActive').isChecked(),false);
    await page.locator('#lmGroupState').selectOption('adult');
    assert.equal(await page.locator('.lmGroupCard:not([hidden])').count(),1);
    assert.match(await page.locator('.lmGroupCard:not([hidden])').innerText(),/Adult 18\+/);
    let adultConfirmation=false;
    page.once('dialog',async dialog=>{adultConfirmation=/Enable all detected Adult/.test(dialog.message());await dialog.dismiss()});
    await page.getByRole('button',{name:'Enable Adult (18+)',exact:true}).click();
    assert.equal(adultConfirmation,true);
    assert.deepEqual(errors,[]);
    console.log('PASS restored library controls, group filtering and adult enable confirmation');
    console.log('All mobile regression checks passed.');
  } catch(e) {
    const page=browser.contexts()[0]?.pages()[0];
    if(page){console.error('Visible content:',await page.locator('#content').innerText());if(process.env.MOBILE_SCREENSHOT)await page.screenshot({path:process.env.MOBILE_SCREENSHOT,fullPage:true});}
    throw e;
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>server.close());
