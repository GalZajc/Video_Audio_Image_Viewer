'use strict';
let playbackStream=null;
const streamAheadSeconds=24,streamBehindSeconds=22;

function playbackStreamMime(tab){
  if(tab.meta.isImage||tab.meta.videoCodec!=='hevc'||!tab.meta.audioCodec||
     config.playback.nativeAudioCodecs.includes(tab.meta.audioCodec))return null;
  const codec=tab.meta.pixelFormat==='yuv420p10le'?'hvc1.2.4.L120.B0':'hvc1.1.6.L120.B0';
  const mime=`video/mp4; codecs="${codec},mp4a.40.2"`;
  return typeof MediaSource!=='undefined'&&MediaSource.isTypeSupported(mime)?mime:null;
}
function stopStreamingPlayback(){
  cancelTimelineSeek();
  if(!playbackStream)return;
  const old=playbackStream;
  playbackStream=null;
  old.abort.abort();
  URL.revokeObjectURL(old.url);
}
function streamHasTime(time,player=video){
  const ranges=player.buffered;
  for(let i=0;i<ranges.length;i++)if(time>=ranges.start(i)&&time<ranges.end(i))return true;
  return false;
}
function failStreamingPlayback(session,error){
  if(playbackStream!==session)return;
  stopStreamingPlayback();
  session.tab.streamFailed=true;
  showError(error||tr('Sprotnega predvajanja ni mogoče zagnati.','Could not start streaming playback.'));
}
function waitForStreamEvent(target,type,signal,operation){
  return new Promise((resolve,reject)=>{
    const cleanup=()=>{
      target.removeEventListener(type,ready);
      target.removeEventListener('error',failed);
      signal.removeEventListener('abort',cancel);
    };
    const ready=()=>{cleanup();resolve();};
    const failed=()=>{cleanup();reject(new Error('Invalid playback segment'));};
    const cancel=()=>{cleanup();reject(signal.reason);};
    if(signal.aborted){cancel();return;}
    target.addEventListener(type,ready,{once:true});
    target.addEventListener('error',failed,{once:true});
    signal.addEventListener('abort',cancel,{once:true});
    try{operation?.();}catch(error){cleanup();reject(error);}
  });
}
function skipStreamGap(session,ranges){
  if(playbackStream!==session||!ranges.length||video.readyState<1)return;
  const time=video.seeking?video.currentTime:Math.max(session.time,video.currentTime);
  for(let i=0;i<ranges.length;i++){
    const next=ranges.start(i);
    if(time>=next&&time<ranges.end(i))return;
    if(next-time<.15)continue;
    if(next>time){
      const target=next+.001;
      session.time=target;
      session.tab.state.time=target;
      seekTarget=target;
      video.currentTime=target;
      if(next-time>2)toast(tr('Preskok na naslednji berljivi del posnetka.','Skipped to the next readable part of the recording.'));
      return;
    }
  }
}
onVideo('waiting',()=>{
  if(playbackStream&&!playbackStream.direct&&!video.seeking)skipStreamGap(playbackStream,video.buffered);
});
async function feedPlaybackStream(session){
  const {tab,media,mime,player,abort:{signal}}=session;
  try{
    // Open the file in parallel with the media element. A short preroll
    // avoids jumping back a whole GOP just after a keyframe.
    const start=Math.max(0,session.time-.15);
    const [,response]=await Promise.all([
      waitForStreamEvent(media,'sourceopen',signal),
      fetch(`media://local/${tab.meta.id}/playback?start=${start}`,{signal,cache:'no-store'})
    ]);
    const buffer=media.addSourceBuffer(mime);
    media.duration=tab.meta.duration;
    if(!response.ok||!response.body)throw new Error('Could not open playback stream');
    buffer.timestampOffset=Number(response.headers.get('X-Playback-Offset'))||0;
    session.frames=new StreamFrames(buffer.timestampOffset,tab);
    signal.addEventListener('abort',()=>session.frames.dispose(),{once:true});
    const reader=response.body.getReader();
    let playbackRequested=false;
    try{
      while(!signal.aborted){
        const ranges=buffer.buffered;
        if(ranges.length&&session.time<ranges.start(0)-.15)skipStreamGap(session,ranges);
        if(ranges.length&&!player.seeking&&player.currentTime-ranges.start(0)>streamBehindSeconds+6){
          await waitForStreamEvent(buffer,'updateend',signal,()=>buffer.remove(0,player.currentTime-streamBehindSeconds));
        }
        if(ranges.length&&ranges.end(ranges.length-1)-Math.max(session.time,player.currentTime)>streamAheadSeconds){
          await new Promise(resolve=>setTimeout(resolve,125));continue;
        }
        if(playbackStream===session&&!playbackRequested&&tab.state.playing&&ranges.length){
          const readyThrough=Math.min(tab.meta.duration-.05,session.time+Math.max(1,player.playbackRate*1.25));
          if(ranges.end(ranges.length-1)>=readyThrough){
            playbackRequested=true;
            session.starting=false;
            player.play().catch(error=>{if(!signal.aborted&&error.name!=='AbortError')failStreamingPlayback(session,error);});
          }
        }
        const {value,done}=await reader.read();
        if(done){
          if(playbackStream===session&&!playbackRequested&&tab.state.playing&&buffer.buffered.length){
            player.play().catch(error=>{if(!signal.aborted&&error.name!=='AbortError')failStreamingPlayback(session,error);});
          }
          if(!buffer.buffered.length)throw new Error('Playback stream contains no frames');
          media.endOfStream();break;
        }
        session.frames.append(value,player.currentTime);
        await waitForStreamEvent(buffer,'updateend',signal,()=>buffer.appendBuffer(value));
        if(playbackStream===session&&player.seeking&&!streamHasTime(session.time))skipStreamGap(session,buffer.buffered);
      }
    }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  }catch(error){if(!signal.aborted)failStreamingPlayback(session,error);}
}
function startStreamingPlayback(tab,time){
  stopStreamingPlayback();
  loaded=false;
  still.style.display='none';
  const abort=new AbortController();
  const target=C.clamp(time||0,0,Math.max(0,tab.meta.duration-.05));
  tab.state.time=target;
  const session={tab,abort,player:video,time:target,mime:playbackStreamMime(tab),starting:tab.state.playing};
  playbackStream=session;
  session.media=new MediaSource();
  session.url=URL.createObjectURL(session.media);
  feedPlaybackStream(session);
  video.src=session.url;
}
function openPlayback(tab){
  if(!tab.preparedFailed)tab.proxyUrl??=tab.meta.preparedUrl||null;
  if(tab.proxyUrl){stopStreamingPlayback();video.src=tab.proxyUrl;}
  else if(canPlayDirectly(tab))startDirectPlayback(tab,tab.state.time);
  else if(playbackStreamMime(tab)&&!tab.streamFailed)startStreamingPlayback(tab,tab.state.time);
  else{
    stopStreamingPlayback();
    if(tab.meta.videoCodec==='gif'||tab.meta.audioCodec&&!config.playback.nativeAudioCodecs.includes(tab.meta.audioCodec))prepareProxy(tab);
    else video.src=tab.meta.url;
  }
}
onVideo('playing',()=>{if(playbackStream)playbackStream.starting=false;});
