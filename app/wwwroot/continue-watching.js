// All layouts use the same profile-scoped Continue Watching API.
let continueHomeSnapshot=null,continueHomeSnapshotScope=null;
function continueCardActions(markup,item){
  return `<div class="continueManagedCard" data-continue-id="${escAttr(item.id)}">${markup}<button class="btn continueMenuButton" aria-haspopup="dialog" aria-label="Actions for ${escAttr(item.title||item.name||'Continue Watching')}" onclick="openContinueActions(this.closest('[data-continue-id]').dataset.continueId,this)">•••</button></div>`;
}
// Home Experience 3 is the default layout and must expose the same actions.
const continueExperience3Card=homeExperience3Card;
homeExperience3Card=(item,kind)=>kind==='continue'
  ?continueCardActions(continueExperience3Card(item,kind),item)
  :continueExperience3Card(item,kind);
const continueMobileCard=mobile364ContinueCard;
mobile364ContinueCard=item=>continueCardActions(continueMobileCard(item),item);
const continueTabletCard=tablet365ContinueCard;
tablet365ContinueCard=item=>continueCardActions(continueTabletCard(item),item);
const continueDesktopCard=desktop362MediaCard;
desktop362MediaCard=(item,kind)=>kind==='continue'?continueCardActions(continueDesktopCard(item,kind),item):continueDesktopCard(item,kind);
const continueTvCard=tvHome361Poster;
tvHome361Poster=(item,kind)=>kind==='continue'?continueCardActions(continueTvCard(item,kind),item):continueTvCard(item,kind);
const continueRenderHome=renderHomeContent;
renderHomeContent=function(data){
  continueHomeSnapshot={...data,continueItems:[...(data.continueItems||[])]};
  continueHomeSnapshotScope=privateScope();
  continueRenderHome(data);
  const section=content.querySelector('[data-continue-id]')?.closest('section');
  if(section){
    const header=section.querySelector('header, .hx3SectionHead');
    if(header && !header.querySelector('.continueClearButton')){const button=document.createElement('button');button.className='btn continueClearButton';button.textContent='Clear Continue Watching';button.onclick=clearContinueWatching;header.append(button);}
  }
};
function continueDialog(title,actions,trigger){
  const dialog=document.createElement('dialog');dialog.className='continueActionsDialog';
  const heading=document.createElement('h2');heading.id='continueDialogTitle';heading.textContent=title;
  dialog.setAttribute('aria-labelledby',heading.id);dialog.append(heading);
  actions.forEach(([label,action])=>{
    const button=document.createElement('button');button.className='btn';button.textContent=label;
    button.onclick=async()=>{button.disabled=true;try{await action();dialog.close();}catch(e){button.disabled=false;let error=dialog.querySelector('[role=alert]');if(!error){error=document.createElement('p');error.setAttribute('role','alert');dialog.append(error);}error.textContent=friendlyError(e);}};
    dialog.append(button);
  });
  dialog.addEventListener('close',()=>{dialog.remove();if(trigger?.isConnected)trigger.focus();else content.querySelector('.continueMenuButton,button')?.focus({preventScroll:true});});
  document.body.append(dialog);dialog.showModal();
}
function continueItemById(id){
  const key=String(id);
  return continueHomeSnapshot?.continueItems?.find(x=>String(x.id)===key)||null;
}
async function restartContinueWatching(id){
  const item=continueItemById(id);
  if(!item)throw new Error('Continue Watching item is no longer available.');
  return resumeContinueItem({...item,positionSeconds:0});
}
async function markContinueWatchingWatched(id){
  // Completing an item removes resume progress but never removes the media,
  // favourite, provider or downloaded file.
  await removeContinueWatching(id);
}
function openContinueActions(id,trigger){
  const item=continueItemById(id);
  continueDialog('Continue Watching',[
    ['Continue',()=>item?resumeContinueItem(item):Promise.reject(new Error('Item is no longer available.'))],
    ['Start from beginning',()=>restartContinueWatching(id)],
    ['Mark as watched',()=>markContinueWatchingWatched(id)],
    ['Remove from Continue Watching',()=>removeContinueWatching(id)],
    ['Cancel',()=>{}]
  ],trigger);
}
function updateContinueAfterRemoval(id){
  homeRefreshGeneration++; // Discard stale catalogue/poster refreshes containing removed items.
  document.querySelectorAll('video').forEach(video=>{if(id===null||video.dataset.continueId===id)video.dataset.continueRemoved='true';});
  if(continueHomeSnapshot){
    continueHomeSnapshot.continueItems=id===null?[]:continueHomeSnapshot.continueItems.filter(x=>String(x.id)!==id);
    if(currentView==='home'&&!content.querySelector('video')){
      const scroll=window.scrollY;renderHomeContent(continueHomeSnapshot);window.scrollTo(0,scroll);
    }
  }
  content.querySelectorAll('[data-continue-id]').forEach(card=>{if(id===null||card.dataset.continueId===id)card.remove();});
}
removeContinueWatching=async function(id){
  await api('/api/continue/'+encodeURIComponent(id),{method:'DELETE'});
  updateContinueAfterRemoval(String(id));
};
clearContinueWatching=function(){
  continueDialog('Clear Continue Watching? This removes watch progress from this list only. Media and favourites are kept.',[
    ['Cancel',()=>{}],
    ['Clear Continue Watching',async()=>{await api('/api/continue',{method:'DELETE'});updateContinueAfterRemoval(null);if(currentView==='collection')await mobileCollectionView();}]
  ],document.activeElement);
};
