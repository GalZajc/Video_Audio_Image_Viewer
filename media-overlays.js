 'use strict';
Object.assign(actions,{subtitles:'Podnapisi: vključi / izključi',timelinePreview:'Predogled slike ob časovnici: vključi / izključi'});Object.assign(englishActions,{subtitles:'Subtitles: on / off',timelinePreview:'Timeline frame preview: on / off'});
let previewDesired=null,previewBusy=false,previewGeneration=0;
// A second Chromium decoder stays open. Prepared thumbnails are displayed in the
// pointer handler itself; seeking the exact frame never blocks the visible player.
const previewDecoder=document.createElement('video');previewDecoder.muted=true;previewDecoder.preload='auto';previewDecoder.crossOrigin='anonymous';
const previewCanvas=document.createElement('canvas');let previewFrames=new Map();const previewStores=new Map();let previewCancel;let previewSource='',previewWarm=[],previewTimer;
function nearestPreview(time){let best=null,distance=Infinity;for(const [t,image] of previewFrames){const d=Math.abs(t-time);if(d<distance){best=image;distance=d;}}return best;}
function preparePreview(){const tab=current();if(!tab||tab.meta.isAudio||tab.meta.isImage||settings.timelinePreviewEnabled===false||!video.videoWidth)return;const streamed=!!playbackStream,src=streamed?tab.meta.url:video.currentSrc||video.src;if(!src||src===previewSource)return;previewCancel?.();previewSource=src;previewGeneration++;previewFrames=previewStores.get(src)||new Map();previewStores.set(src,previewFrames);while(previewStores.size>config.preview.storedSources)previewStores.delete(previewStores.keys().next().value);previewDesired=null;if(streamed){previewDecoder.removeAttribute('src');previewDecoder.load();previewWarm=[];clearTimeout(previewTimer);return;}previewDecoder.src=src;previewWarm=Array.from({length:config.preview.storyboardFrames},(_,i)=>i*Math.max(0,current()?.meta.duration-.01)/Math.max(1,config.preview.storyboardFrames-1)).filter(t=>!previewFrames.has(t));clearTimeout(previewTimer);previewTimer=setTimeout(pumpPreview,config.preview.initialWarmDelayMs);}
onVideo('loadeddata',preparePreview);
function syncMediaOptions(){if($('tabDetachDistance'))$('tabDetachDistance').value=settings.tabDetachDistance??config.preferences.tabDetachDistance;if($('previewWidth')){$('previewWidth').value=settings.timelinePreviewWidth;$('previewHeight').value=settings.timelinePreviewHeight;$('previewEnabled').checked=settings.timelinePreviewEnabled!==false;$('previewFitAspect').checked=settings.timelinePreviewFitAspect!==false;}if(!settings.timelinePreviewEnabled)$('timelinePreview').hidden=true;}
const baseEditorSettings=renderEditorSettings;renderEditorSettings=function(){baseEditorSettings();syncMediaOptions();};
const baseViewerAction=runViewerAction;runViewerAction=function(action){if(action==='subtitles'){toggleCaptions().catch(showError);return true;}if(action==='timelinePreview'){saveSettings({...settings,timelinePreviewEnabled:!settings.timelinePreviewEnabled});return true;}return baseViewerAction(action);};
async function toggleCaptions(){const tab=current();if(!tab||tab.meta.isAudio||tab.meta.isImage)return;if(tab.state.subtitlesEnabled){tab.state.subtitlesEnabled=false;updateCaptions();persistSoon();return;}if(!tab.captions){const result=await window.player.subtitles({id:tab.meta.id,source:tab.state.subtitleSource});if(!result)return;tab.captions=result.cues;tab.state.subtitleSource=result.source;let end=0;tab.captionEnds=tab.captions.map(c=>end=Math.max(end,c.end));}tab.state.subtitlesEnabled=true;updateCaptions();persistSoon();}
function updateCaptions(){const tab=current(),box=$('captions');if(!tab?.state.subtitlesEnabled||!tab.captions?.length){box.hidden=true;return;}const t=video.currentTime;let lo=0,hi=tab.captionEnds.length;while(lo<hi){const m=(lo+hi)>>1;if(tab.captionEnds[m]<=t)lo=m+1;else hi=m;}const text=[];for(let i=lo;i<tab.captions.length&&tab.captions[i].start<=t;i++)if(tab.captions[i].end>t)text.push(tab.captions[i].text);box.textContent=text.join('\n');box.hidden=!text.length;}
const baseActivate=activate;activate=function(index){
  // Stop the old background decoder before starting the foreground source.
  previewGeneration++;previewDesired=null;previewCancel?.();clearTimeout(previewTimer);previewWarm=[];previewSource='';previewDecoder.removeAttribute('src');previewDecoder.load();
  baseActivate(index);$('timelinePreview').hidden=true;updateCaptions();const tab=current();if(tab?.state.subtitlesEnabled&&!tab.captions){tab.state.subtitlesEnabled=false;toggleCaptions().catch(showError);}
};
for(const event of ['timeupdate','seeked','loadeddata','play','pause'])onVideo(event,updateCaptions);
async function pumpPreview(){if(previewBusy||!previewSource)return;if(!previewDesired&&(navigating||video.seeking||(!video.paused&&(video.playbackRate>1.5||video.videoHeight>1080||current()?.meta.fps>30)))){previewTimer=setTimeout(pumpPreview,config.preview.backgroundWarmDelayMs);return;}const request=previewDesired||{time:previewWarm.shift(),generation:previewGeneration};previewDesired=null;if(!Number.isFinite(request.time))return;previewBusy=true;const generation=previewGeneration;
 try{
  if(scrub)return;
  if(playbackStream){
    const meta=current().meta;
    if(prepareTimelineSeek(request.time))return;
    const image=await window.player.thumbnail({id:meta.id,time:request.time,width:config.preview.storyboardWidth,height:config.preview.storyboardWidth*meta.height/meta.width,memoryOnly:true});
    if(generation!==previewGeneration||!image)return;
    previewFrames.set(request.time,image);while(previewFrames.size>config.preview.maxFrames)previewFrames.delete(previewFrames.keys().next().value);
    if(!$('timelinePreview').hidden)$('timelinePreviewImage').src=nearestPreview(previewDesired?.time??request.time);
    return;
  }
  await new Promise((resolve,reject)=>{let timer;const clean=()=>{clearTimeout(timer);previewDecoder.removeEventListener('seeked',done);previewDecoder.removeEventListener('error',fail);if(previewCancel===fail)previewCancel=null;};const done=()=>{clean();resolve();};const fail=()=>{clean();reject(Error('Preview decode'));};previewCancel=fail;previewDecoder.addEventListener('seeked',done,{once:true});previewDecoder.addEventListener('error',fail,{once:true});timer=setTimeout(fail,config.preview.seekTimeoutMs);if(previewDecoder.readyState>=2&&Math.abs(previewDecoder.currentTime-request.time)<.001)done();else previewDecoder.currentTime=request.time;});
  if(generation!==previewGeneration)return;previewCanvas.width=config.preview.storyboardWidth;previewCanvas.height=Math.max(1,Math.round(previewCanvas.width*previewDecoder.videoHeight/previewDecoder.videoWidth));previewCanvas.getContext('2d').drawImage(previewDecoder,0,0,previewCanvas.width,previewCanvas.height);const image=previewCanvas.toDataURL('image/jpeg',.75);previewFrames.set(request.time,image);while(previewFrames.size>config.preview.maxFrames)previewFrames.delete(previewFrames.keys().next().value);
  if(!$('timelinePreview').hidden&&settings.timelinePreviewEnabled){const target=previewDesired?.time??request.time;$('timelinePreviewImage').src=nearestPreview(target);}
 }catch{}finally{previewBusy=false;if(previewSource&&(previewDesired||previewWarm.length))previewTimer=setTimeout(pumpPreview,previewDesired?config.preview.warmDelayMs:config.preview.backgroundWarmDelayMs);}
}
timeline.addEventListener('pointermove',event=>{const tab=current();if(!tab||tab.meta.isAudio||tab.meta.isImage||settings.timelinePreviewEnabled===false)return;preparePreview();const time=timelineTime(event),maxWidth=settings.timelinePreviewWidth||256,maxHeight=settings.timelinePreviewHeight||144,fit=settings.timelinePreviewFitAspect!==false,scale=Math.min(maxWidth/tab.meta.width,maxHeight/tab.meta.height),width=fit?tab.meta.width*scale:maxWidth,height=fit?tab.meta.height*scale:maxHeight,b=stage.getBoundingClientRect();const box=$('timelinePreview');box.hidden=false;box.style.width=width+'px';$('timelinePreviewImage').style.width=width+'px';$('timelinePreviewImage').style.height=height+'px';box.style.left=C.clamp(event.clientX-b.left-width/2,4,Math.max(4,stage.clientWidth-width-4))+'px';const image=nearestPreview(time);if(image)$('timelinePreviewImage').src=image;previewDesired={time,generation:previewGeneration};pumpPreview();});
timeline.addEventListener('pointerleave',()=>{cancelTimelineSeek();previewDesired=null;$('timelinePreview').hidden=true;});
for(const id of ['previewWidth','previewHeight','previewEnabled','previewFitAspect'])$(id).addEventListener('change',()=>saveSettings({...settings,[id==='previewWidth'?'timelinePreviewWidth':id==='previewHeight'?'timelinePreviewHeight':id==='previewFitAspect'?'timelinePreviewFitAspect':'timelinePreviewEnabled']:$(id).type==='checkbox'?$(id).checked:Number($(id).value)}));

function displayPreparedPreview(picture,time){
  previewCanvas.width=config.preview.storyboardWidth;
  previewCanvas.height=Math.max(1,Math.round(previewCanvas.width*(picture.displayHeight||picture.height)/(picture.displayWidth||picture.width)));
  previewCanvas.getContext('2d').drawImage(picture,0,0,previewCanvas.width,previewCanvas.height);
  const image=previewCanvas.toDataURL('image/jpeg',.75);
  previewFrames.set(time,image);
  while(previewFrames.size>config.preview.maxFrames)previewFrames.delete(previewFrames.keys().next().value);
  if($('timelinePreview').hidden)return;
  $('timelinePreviewImage').src=image;
  controls();
}
$('tabDetachDistance').addEventListener('change',()=>saveSettings({...settings,tabDetachDistance:Number($('tabDetachDistance').value)}));
