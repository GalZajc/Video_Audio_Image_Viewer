'use strict';
// Offers a helper copy when this computer needs too long for a jump in the
// opened video, or cannot play it smoothly at all.
const jumpOverheadMs=45,measureMs=700,measurePictures=60,settleMs=300,attempts=3,hopeless=4;

// Decodes the longest jump of the file on this computer and returns its
// duration. After measureMs the rest is estimated from the speed so far.
async function measureLongestJump(tab,part){
  const config={codec:part.codec,...(part.description.length?{description:part.description}:{})};
  const hardware={...config,hardwareAcceleration:'prefer-hardware'};
  const chosen=(await VideoDecoder.isConfigSupported(hardware)).supported?hardware:config;
  let failure=null,done=0;
  const decoder=new VideoDecoder({output:frame=>{done++;frame.close();},error:error=>{failure=error;}});
  try{
    decoder.configure(chosen);
    // Decode the first picture alone, so loading the decoder does not count.
    const first=part.samples[0],count=part.samples.length;
    decoder.decode(new EncodedVideoChunk({type:'key',timestamp:0,data:part.data.subarray(0,first.size)}));
    await decoder.flush();
    done=0;
    const began=performance.now();
    let timer;
    // A short jump is repeated, because a few pictures do not show the speed.
    for(let queued=0;queued<measurePictures;queued+=count)decodeSamples(decoder,part);
    const flushed=decoder.flush();
    flushed.catch(()=>{});
    await Promise.race([flushed,new Promise(resolve=>{timer=setTimeout(resolve,measureMs);})]);
    clearTimeout(timer);
    if(failure||!done||current()!==tab)return null;
    const speed=done/(performance.now()-began)*1000;
    return {ms:jumpOverheadMs+count/speed*1000,speed};
  }catch{return null;}
  finally{if(decoder.state!=='closed')decoder.close();}
}
// While other programs load the computer, a slow result proves nothing.
function computerBusy(){return window.player.preparedBusy();}
async function checkDemand(tab){
  const {meta}=tab,active=()=>current()===tab;
  if(tab.demandChecked||tab.proxyUrl||meta.isImage||meta.kind!=='video'||typeof VideoDecoder==='undefined')return;
  tab.demandChecked=true;
  if(await window.player.preparedKnown(meta.id))return;
  const rest=async()=>{do await new Promise(resolve=>setTimeout(resolve,settleMs));while(active()&&video.seeking);};
  await rest();
  if(!active()){tab.demandChecked=false;return;}
  const demand=({ms,speed})=>({slow:ms>config.playback.preprocessAboveMs,stutter:meta.fps*config.playback.smoothReserve>speed});
  const fine=result=>!demand(result).slow&&!demand(result).stutter;
  const part=await window.player.longestJump(meta.id);
  if(!part)return;
  // Playback and other programs share the decoder, so a result can only be too
  // slow. One good result is final, and the video was never interrupted.
  // The best result is therefore the closest one.
  let measured=null,playing=false;
  const measure=async()=>{
    const result=await measureLongestJump(tab,part);
    if(result&&!(measured?.ms<=result.ms))measured=result;
  };
  for(let i=0;i<attempts&&active()&&!(measured&&fine(measured));i++){
    if(i)await rest();
    if(active())await measure();
    if(measured?.ms>config.playback.preprocessAboveMs*hopeless)break;
  }
  // The question waits for a later opening of the video on a quiet computer.
  if(measured&&!fine(measured)&&active()&&await computerBusy())return;
  // Only a video that looks demanding is paused for an undisturbed result.
  if(measured&&!fine(measured)&&active()&&!video.paused){
    playing=true;
    video.pause();
    await measure();
  }
  if(!active()){tab.demandChecked=false;return;}
  if(measured&&!fine(measured)){offerPreparation(tab,demand(measured),measured,playing);return;}
  if(playing)video.play().catch(()=>{});
  if(measured)await window.player.preparedFine(meta.id);
}
function offerPreparation(tab,{stutter},{ms,speed},playing){
  const dialog=$('prepareVideo'),bar=$('prepareProgress'),days=$('prepareDays'),create=$('prepareCreate'),skip=$('prepareSkip');
  const {id}=tab.meta,resume=()=>{if(playing&&current()===tab)video.play().catch(()=>{});};
  if(document.querySelector('dialog[open]'))return resume();
  const seconds=(ms/1000).toLocaleString(settings.language==='en'?'en':'sl',{maximumFractionDigits:1});
  $('prepareDetail').textContent=[
    stutter?tr('Ta računalnik ne more tekoče predvajati tega videa.','This computer cannot play this video smoothly.'):
      tr(`Skoki po časovnici se bodo pri tem videu zatikali, tudi do ${seconds} s.`,`Jumps on the timeline will stutter in this video, for up to ${seconds} s.`),
    tr('Lahko pripravim pomožno datoteko, s katero bo vse tekoče. Izvirnik ostane nespremenjen.','A helper file can make everything smooth. The original stays unchanged.')
  ].join(' ');
  let running=false;
  const state=value=>{
    running=value;bar.hidden=!value;bar.value=0;create.disabled=days.disabled=value;
    skip.textContent=value?tr('Prekliči','Cancel'):tr('Predvajaj brez priprave','Play without preparing');
  };
  state(false);
  skip.onclick=()=>{
    if(running){window.player.preparedCancel(id);return;}
    dialog.close();resume();
    window.player.preparedDecline(id).catch(showError);
  };
  create.onclick=async()=>{
    if(!days.reportValidity())return;
    state(true);
    try{
      const url=await window.player.preparedCreate({id,days:Number(days.value),speed});
      if(!url){state(false);return;}
      dialog.close();
      capture();tab.meta.preparedUrl=url;
      if(current()===tab){tab.state.playing=playing;openPlayback(tab);}
    }catch(error){dialog.close();showError(error);resume();}
  };
  dialog.showModal();create.focus();
}
window.player.onPreparedProgress(({fraction})=>{$('prepareProgress').value=fraction;});
onVideo('loadeddata',()=>{const tab=current();if(tab)checkDemand(tab).catch(()=>{});});
