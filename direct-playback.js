'use strict';
// Plays pictures from the original file through one media buffer. Each jump
// replaces the buffer with a stream that reaches the target quickly.
const directBuffer={start:1.5,ahead:24,behind:22,bytes:60e6,overlapMs:140,stallMs:4000,hoverMs:20,pictureMs:400,restMs:200};
let seekStill=null;

function canPlayDirectly(tab){
  const m=tab.meta;
  if(tab.directFailed||m.isImage||m.isAudio||!['hevc','h264'].includes(m.videoCodec)||m.rotation||typeof MediaSource==='undefined')return false;
  if(m.sampleAspectRatio&&!['1:1','0:1'].includes(m.sampleAspectRatio))return false;
  // Ordinary files with frequent keyframes already seek quickly.
  return !!m.audioCodec&&!config.playback.nativeAudioCodecs.includes(m.audioCodec)||!!m.sparseKeyframes;
}
function startDirectPlayback(tab,time){
  stopStreamingPlayback();
  loaded=false;
  still.style.display='none';
  const abort=new AbortController(),media=new MediaSource();
  const target=C.clamp(time||0,0,Math.max(0,tab.meta.duration-.05));
  tab.state.time=target;
  const session={tab,abort,media,direct:true,time:target,next:null,seeking:false,url:URL.createObjectURL(media),frames:new StreamFrames(0,tab)};
  playbackStream=session;
  abort.signal.addEventListener('abort',()=>{
    session.feed?.abort();
    clearTimeout(session.later);clearTimeout(session.stall);
    session.frames.dispose();session.picker?.dispose();
    dropSeekStill();
  },{once:true});
  video.src=session.url;
  openDirect(session).catch(error=>{if(!abort.signal.aborted)fallbackDirect(session,error);});
}
async function openDirect(session){
  const {tab,media,abort:{signal}}=session;
  const [info]=await Promise.all([window.player.streamInfo(tab.meta.id),waitForStreamEvent(media,'sourceopen',signal)]);
  if(signal.aborted)return;
  if(!info||!MediaSource.isTypeSupported(info.mime))throw Error('Unsupported stream');
  session.buffer=media.addSourceBuffer(info.mime);
  session.buffer.timestampOffset=-info.epoch;
  media.duration=tab.meta.duration;
  session.picker=new PicturePicker(tab);
  seekDirect(session,session.time);
}
function fallbackDirect(session){
  if(playbackStream!==session)return;
  const {tab}=session;
  tab.directFailed=true;
  tab.state.time=session.next??session.time;
  if(loaded&&!video.seeking&&video.readyState>=2)tab.state.time=video.currentTime;
  openPlayback(tab);
}
// Rapid jumps would keep restarting the decoder and show nothing. A new one
// waits briefly for the picture already on its way, then the latest wins.
function seekDirect(session,time){
  clearTimeout(session.later);
  session.following=false;
  if(!session.buffer){session.time=time;return;}
  const wait=session.seeking?directBuffer.overlapMs-(performance.now()-session.began):0;
  if(wait>0){
    session.next=time;
    session.later=setTimeout(()=>seekDirect(session,session.next),wait);
    return;
  }
  session.next=null;session.time=time;
  session.seeking=true;session.began=performance.now();
  watchDirectStall(session);
  feedDirect(session,time);
}
// While dragging or stepping, single decoded pictures follow the pointer or
// the keys. The player itself jumps once the movement rests.
function followDirect(session,time,pictures){
  if(!session.buffer||session.picker.failed){seekDirect(session,time);return;}
  clearTimeout(session.later);clearTimeout(session.stall);
  session.time=session.next=time;
  if(!session.following){
    session.following=true;
    session.feed?.abort();
    if(pictures)silenceDirect(session,time);
  }
  if(pictures&&seekStill?.time!==time)session.picker.want(time,(_image,shown)=>{if(session.following&&session===playbackStream)showPreparedPicture(shown);});
  session.later=setTimeout(()=>settleDirect(session),directBuffer.restMs);
}
function settleDirect(session=playbackStream){
  if(!session?.direct||!session.following)return;
  session.following=false;
  session.seeking=false;
  seekDirect(session,session.next);
}
// An empty buffer stops the old sound at once.
async function silenceDirect(session,time){
  const {buffer}=session;
  try{
    if(buffer.updating||session.media.readyState!=='open')return;
    session.seeking=true;session.began=performance.now();
    video.currentTime=time;
    buffer.remove(0,Infinity);
  }catch{}
}
// Returns true while a newer jump is still pending.
function finishDirectSeek(){
  const session=playbackStream;
  if(!session?.direct)return false;
  if(session.following)return true;
  session.seeking=false;
  if(session.next===null)return false;
  seekDirect(session,session.next);
  return true;
}
async function feedDirect(session,time){
  session.feed?.abort();
  const feed=session.feed=new AbortController(),{signal}=feed,{buffer,media,tab}=session;
  const change=operation=>waitForStreamEvent(buffer,'updateend',signal,operation);
  const settle=async()=>{while(buffer.updating)await change();};
  try{
    await settle();
    if(media.readyState==='open')buffer.abort();
    if(buffer.buffered.length)await change(()=>buffer.remove(0,Infinity));
    video.currentTime=time;
    // One decoder at a time: first the exact target picture, then playback.
    // The stream is prepared as soon as that picture has been read.
    let request;
    const open=()=>{
      if(request||signal.aborted)return;
      request=fetch(`media://local/${tab.meta.id}/fragments?start=${time}`,{signal,cache:'no-store'});
      request.catch(()=>{});
    };
    await showTarget(session,time,signal,open);
    signal.throwIfAborted();
    if(session.next!==null){session.seeking=false;seekDirect(session,session.next);return;}
    open();
    const response=await request;
    if(!response.ok||!response.body)throw Error('Could not open the stream');
    const reader=response.body.getReader();
    try{
      // The first part holds everything needed for the target picture.
      let need=Number(response.headers.get('X-First-Part')),parts=[],size=0;
      const limit=C.clamp(directBuffer.bytes*tab.meta.duration/tab.meta.size,3,directBuffer.ahead);
      for(;;){
        const {value,done}=await reader.read();
        if(value){parts.push(value);size+=value.length;}
        if(!done&&size<need)continue;
        need=128*1024;
        if(size){
          const block=new Uint8Array(size);
          let at=0;
          for(const part of parts){block.set(part,at);at+=part.length;}
          parts=[];size=0;
          await change(()=>buffer.appendBuffer(block));
        }
        if(done)break;
        const ranges=buffer.buffered;
        if(ranges.length&&!video.seeking&&video.currentTime-ranges.start(0)>directBuffer.behind+6){
          await change(()=>buffer.remove(0,video.currentTime-directBuffer.behind));
        }
        // Fill gradually, so another jump right after this one finds the
        // reader and the decoder idle.
        const ahead=()=>Math.min(limit,video.playbackRate*(directBuffer.start+(performance.now()-session.began)/1000));
        while(buffer.buffered.length&&buffer.buffered.end(buffer.buffered.length-1)-Math.max(time,video.currentTime)>ahead()){
          await new Promise(resolve=>setTimeout(resolve,50));
          signal.throwIfAborted();
        }
      }
      if(!buffer.buffered.length)throw Error('The stream contains no frames');
      media.endOfStream();
    }finally{reader.cancel().catch(()=>{});}
  }catch(error){if(!signal.aborted)fallbackDirect(session,error);}
}
async function showTarget(session,time,signal,read){
  if(seekStill?.time===time||!loaded||session.picker.failed||typeof VideoDecoder==='undefined')return;
  let timer;
  const limit=new Promise(resolve=>{timer=setTimeout(resolve,directBuffer.pictureMs);});
  const picture=new Promise(resolve=>{
    signal.addEventListener('abort',resolve,{once:true});
    session.picker.want(time,()=>{
      if(!signal.aborted&&session.time===time&&session.seeking)showPreparedPicture(time);
      resolve();
    },resolve,read);
  });
  await Promise.race([picture,limit]);
  clearTimeout(timer);
}
function watchDirectStall(session){
  clearTimeout(session.stall);
  session.stall=setTimeout(()=>{
    if(playbackStream!==session||video.ended)return;
    if(session.seeking||video.readyState<2||(!video.paused&&video.readyState<3))fallbackDirect(session);
  },directBuffer.stallMs);
}
// Opening at the start needs no jump, so no seeked event follows.
onVideo('loadeddata',()=>{
  const session=playbackStream;
  if(!session?.direct)return;
  if(!video.seeking)finishDirectSeek();
  // Loads the decoder and the drawing surface before the first jump.
  prepareRaster();
  if(!session.picker.decoder)session.picker.want(video.currentTime,()=>{});
});
onVideo('play',()=>settleDirect());
onVideo('waiting',()=>{if(playbackStream?.direct)watchDirectStall(playbackStream);});

// Decodes single pictures under the pointer. A click can then show the exact
// picture at once while the player catches up behind it.
class PicturePicker{
  constructor(tab){this.tab=tab;this.wanted=null;this.ready=null;}
  dispose(){
    this.closed=true;this.cancel();this.ready?.image.close();this.ready=null;
    if(this.decoder&&this.decoder.state!=='closed')this.decoder.close();
  }
  want(time,done,failed,read){
    this.wanted?.failed?.();
    this.wanted={time,done,failed,read};
    if(!this.busy)this.run();
  }
  cancel(){this.wanted?.failed?.();this.wanted=null;}
  async run(){
    this.busy=true;
    while(this.wanted&&!this.closed){
      const {time,done,failed,read}=this.wanted;
      this.wanted=null;
      try{
        if(this.ready?.time!==time){
          const image=await this.decode(time,read);
          if(this.closed){image?.close();break;}
          if(!image){failed?.();continue;}
          this.ready?.image.close();
          this.ready={time,image};
        }
        done(this.ready.image,time);
      }catch{this.failed=true;failed?.();break;}
    }
    this.busy=false;
  }
  // The pointer may already have moved on. While dragging, every picture that
  // was started is still shown, or a steady movement would show none.
  outdated(time){return !!this.wanted&&this.wanted.time!==time&&!scrub;}
  async decode(time,read){
    const part=await window.player.picture({id:this.tab.meta.id,time});
    if(!part||this.closed||this.outdated(time))return null;
    // The previous jump may still be emptying the decoder.
    await this.emptied;
    if(this.closed||this.outdated(time))return null;
    let show;
    const goal=Math.round(part.time*1e6),found=new Promise(resolve=>{show=resolve;});
    let shown=false;
    this.output=frame=>{if(frame.timestamp===goal&&!shown){shown=true;show(frame);}else frame.close();};
    if(!this.decoder||this.decoder.state==='closed'){
      this.decoder=new VideoDecoder({output:frame=>this.output(frame),error:()=>{}});
      this.decoder.configure({codec:part.codec,description:part.description,hardwareAcceleration:'prefer-hardware'});
    }
    decodeSamples(this.decoder,part);
    read?.();
    // Show the picture as soon as it is out, without waiting for the flush.
    const flushed=this.decoder.flush();
    this.emptied=flushed.catch(()=>{});
    return Promise.race([found,flushed.then(()=>shown?found:null)]);
  }
}
function decodeSamples(decoder,{samples,data}){
  let at=0;
  for(const {key,time,size} of samples){
    decoder.decode(new EncodedVideoChunk({type:key?'key':'delta',timestamp:Math.round(time*1e6),data:data.subarray(at,at+size)}));
    at+=size;
  }
}
let hoverTimer;
function prepareTimelineSeek(time){
  const picker=playbackStream?.direct&&playbackStream.picker;
  if(!picker||picker.failed||typeof VideoDecoder==='undefined')return false;
  clearTimeout(hoverTimer);
  if(picker.ready?.time===time)displayPreparedPreview(picker.ready.image,time);
  else hoverTimer=setTimeout(()=>{if(!scrub)picker.want(time,displayPreparedPreview);},directBuffer.hoverMs);
  return true;
}
function cancelTimelineSeek(){
  clearTimeout(hoverTimer);
  if(playbackStream?.direct)playbackStream.picker?.cancel();
}
function showPreparedPicture(time){
  const picker=playbackStream?.picker;
  if(picker?.ready?.time!==time)return;
  dropSeekStill();
  seekStill=picker.ready;
  picker.ready=null;
  renderRaster();
}
function dropSeekStill(){
  if(!seekStill)return;
  const old=seekStill;
  seekStill=null;
  old.image.close();
}

async function loadPictureWindow(session,time){
  if(!session.direct||session.frames.adjacent(time,0))return;
  if(session.windowTask)await session.windowTask;
  if(session!==playbackStream||session.frames.adjacent(time,0))return;
  const task=window.player.pictureWindow({id:session.tab.meta.id,time}).then(result=>{
    if(result&&session===playbackStream)session.frames.load(result);
  }).catch(()=>{});
  session.windowTask=task;
  await task;
  if(session.windowTask===task)session.windowTask=null;
}
