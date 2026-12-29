'use strict';
// Serves encoded pictures and sound straight from the original file. After a
// jump only the pictures the target depends on are sent, so the decoder can
// reach it quickly even when keyframes are many seconds apart.
const {Readable}=require('node:stream');
const {spawn}=require('node:child_process');
const writer=require('./fragment-writer');
const hevc=require('./hevc-chain');
const limits={
  readers:3,bytes:96*1024*1024,ahead:6,behind:14, // cached packets per file
  lead:.4,chunk:.5,window:24*1024*1024
};
const soundBlock=1536,tolerance=.0005;
const copied={aac:'mp4a.40.2',mp3:'mp4a.6b',opus:'opus',flac:'flac'};
const sources=new Map();
let library,dolbyReady=false;
const getLibrary=()=>library??=require('./vendor/mediabunny/mediabunny.node.cjs');
function enableDolby(){
  if(dolbyReady)return;
  // The distributed AC-3 bundle resolves its peer via this global.
  globalThis.Mediabunny=library;
  try{require('./vendor/mediabunny/mediabunny-ac3.min.js').registerAc3Decoder();dolbyReady=true;}
  finally{delete globalThis.Mediabunny;}
}

// Packets in decode order from one keyframe on. Reading continues on demand
// and nearby jumps reuse what is already in memory.
class Reader{
  constructor(source,first){
    this.source=source;this.packets=[];this.base=0;this.bytes=0;this.highest=-Infinity;
    this.ended=false;this.queue=Promise.resolve();this.cursors=new Set();
    this.iterator=source.pictures.packets(first)[Symbol.asyncIterator]();
  }
  get end(){return this.base+this.packets.length;}
  extend(until,signal){
    const run=this.queue.then(async()=>{
      while(!this.ended&&this.highest<=until&&!signal?.aborted&&!this.source.closed){
        const {value,done}=await this.iterator.next();
        if(done){this.ended=true;break;}
        const data=new Uint8Array(value.data);
        this.packets.push({data,key:value.type==='key',time:value.timestamp-this.source.origin});
        this.bytes+=data.length;
        this.highest=Math.max(this.highest,value.timestamp-this.source.origin);
      }
      this.trim();
    });
    this.queue=run.catch(()=>{this.ended=true;});
    return run;
  }
  trim(){
    while(this.bytes>limits.bytes/limits.readers){
      const next=this.packets.findIndex((packet,i)=>i&&packet.key);
      if(next<0||[...this.cursors].some(cursor=>cursor.index<this.base+next||cursor.time-limits.behind<this.packets[next].time))return;
      for(const packet of this.packets.splice(0,next))this.bytes-=packet.data.length;
      this.base+=next;
    }
  }
  keyBefore(time){
    const i=this.packets.findLastIndex(packet=>packet.key&&packet.time<=time+tolerance);
    return i<0?-1:this.base+i;
  }
  slice(from){return this.packets.slice(from-this.base);}
}

async function openSource(meta){
  const {Input,FilePathSource,ALL_FORMATS,EncodedPacketSink}=getLibrary();
  const input=new Input({formats:ALL_FORMATS,source:new FilePathSource(meta.path,{maxCacheSize:8*1024*1024})});
  const source={input,meta,origin:meta.origin,readers:[],closed:false};
  try{
    const track=await input.getPrimaryVideoTrack();
    const codec=await track?.getCodec(),config=await track?.getDecoderConfig();
    // Streams without a stored decoder configuration use another container
    // layout. They keep the general playback path.
    if(!['hevc','avc'].includes(codec)||!config?.description)throw Error('Unsupported video track');
    source.codec=codec;
    source.config={codec:config.codec,description:Buffer.from(config.description)};
    source.pictures=new EncodedPacketSink(track);
    if(codec==='hevc')try{source.parser=hevc.openDescription(source.config.description);}catch{}
    if(meta.audioCodec)source.sound=await openSound(input,meta);
    source.video={
      format:codec==='hevc'?'hvc1':'avc1',configType:codec==='hevc'?'hvcC':'avcC',
      description:source.config.description,width:meta.rawWidth,height:meta.rawHeight
    };
    source.mime=`video/mp4; codecs="${config.codec.replace(/^hev1/,'hvc1').replace(/^avc3/,'avc1')}${source.sound?','+source.sound.mime:''}"`;
    if(source.sound?.kind==='decode')keepDecoderReady(source);
    return source;
  }catch(error){input.dispose();throw error;}
}
async function openSound(input,meta){
  const {EncodedPacketSink,AudioSampleSink}=library;
  const track=await input.getPrimaryAudioTrack().catch(()=>null);
  const codec=await track?.getCodec();
  const rate=meta.audioRate,channels=meta.channels;
  if(rate>65535||channels<1||channels>8)throw Error('Unsupported sound layout');
  const matches=track&&await track.getSampleRate()===rate&&await track.getNumberOfChannels()===channels;
  if(matches&&copied[codec]){
    const config=await track.getDecoderConfig();
    const frame={aac:1024,mp3:1152}[codec];
    if(codec==='mp3'||codec==='aac'&&config.description)return {
      kind:'copy',mime:config.codec,packets:new EncodedPacketSink(track),frame,rate,channels,codec,
      description:config.description&&Buffer.from(config.description)
    };
  }
  const base={mime:'flac',rate,channels,blockSize:soundBlock,codec:'flac'};
  if(matches&&['ac3','eac3'].includes(codec)){
    enableDolby();
    return {...base,kind:'decode',samples:new AudioSampleSink(track)};
  }
  return {...base,kind:'external'};
}
function getSource(meta){
  let entry=sources.get(meta.id);
  if(!entry){
    entry=openSource(meta);
    sources.set(meta.id,entry);
    entry.catch(()=>{});
  }
  return entry;
}
function release(id){
  const entry=sources.get(id);
  sources.delete(id);
  entry?.then(source=>{source.closed=true;source.idle?.return?.().catch(()=>{});source.readers=[];source.input.dispose();}).catch(()=>{});
}
function shutdown(){for(const id of [...sources.keys()])release(id);}

async function acquire(source,time,signal){
  let reader=source.readers.find(r=>r.keyBefore(time)>=0&&time<=r.highest+limits.ahead);
  if(!reader){
    const key=await source.pictures.getKeyPacket(time+source.origin+tolerance)||await source.pictures.getFirstPacket();
    if(!key||signal?.aborted)return null;
    reader=new Reader(source,key);
  }
  source.readers=[reader,...source.readers.filter(r=>r!==reader)].slice(0,limits.readers);
  return reader;
}
// Pictures no other picture refers to: even HEVC slice types below 16 and
// H.264 slices with a zero reference mark.
function isDisposable(codec,data){
  for(let i=0;i+5<data.length;){
    const head=data[i+4];
    if(codec==='hevc'){const type=head>>1&63;if(type<32)return type<16&&type%2===0;}
    else{const type=head&31;if(type>=1&&type<=5)return !(head&96);}
    i+=4+((data[i]<<24|data[i+1]<<16|data[i+2]<<8|data[i+3])>>>0);
  }
  return false;
}
// Keeps complete pictures from the target on and only what they need before.
function approach(source,packets,time,only=false){
  if(!packets.length)return packets;
  let target=packets[0].time;
  for(const packet of packets)if(packet.time<=time+tolerance&&packet.time>target)target=packet.time;
  const list=only?packets.slice(0,packets.findIndex(packet=>packet.time===target)+1):packets;
  return source.parser&&hevc.shorten(source.parser,list,target)||
    list.filter(packet=>packet.time>=target||!isDisposable(source.codec,packet.data));
}

async function* fragments(meta,time,signal){
  const source=await getSource(meta);
  const reader=await acquire(source,time,signal);
  if(!reader)return;
  const cursor={index:reader.base,time};
  reader.cursors.add(cursor);
  let sound;
  try{
    // Enough look-ahead for reordering and for every reference list that may
    // still mention a picture left out before the target.
    const margin=Math.max(.4,20/meta.fps);
    await reader.extend(time+limits.lead+margin,signal);
    cursor.index=reader.keyBefore(time);
    if(cursor.index<0)cursor.index=reader.base;
    let queue=approach(source,reader.slice(cursor.index),time);
    cursor.index=reader.end;
    let lastDecode=0,sequence=1,until=time+limits.lead;
    const ticks=value=>Math.round((value+writer.epoch)*writer.videoScale);
    const pictures=()=>{
      const cut=reader.ended&&cursor.index===reader.end?queue.length:queue.findLastIndex(packet=>packet.time<=until)+1;
      if(!cut)return null;
      const group=queue.splice(0,cut);
      const decode=group.map(packet=>ticks(packet.time)).sort((a,b)=>a-b).map(value=>lastDecode=Math.max(lastDecode+1,value-writer.videoScale));
      // Each picture must last until the next one. The browser treats a longer
      // gap as a break and drops everything up to the next keyframe.
      const following=queue.reduce((n,packet)=>Math.min(n,packet.time),Infinity);
      decode.push(Math.max(lastDecode+1,following<Infinity?ticks(following)-writer.videoScale:lastDecode+Math.round(writer.videoScale/meta.fps)));
      return writer.fragment(1,decode[0],group.map((packet,i)=>({
        data:packet.data,key:packet.key,shift:ticks(packet.time)-decode[i],
        duration:decode[i+1]-decode[i]
      })),sequence++);
    };
    const first=pictures();
    yield Buffer.concat([writer.initSegment({video:source.video,audio:source.sound}),...(first?[first]:[])]);
    sound=source.sound&&soundReader(source,time,signal);
    while(!signal.aborted&&!source.closed){
      if(sound){
        const part=await sound.until(until,sequence++);
        if(signal.aborted)return;
        if(part)yield part;
      }
      if(reader.ended&&cursor.index===reader.end&&!queue.length)return;
      until+=limits.chunk;
      // Let a newer request go first.
      await new Promise(resolve=>setImmediate(resolve));
      await reader.extend(until+margin,signal);
      for(const packet of reader.slice(cursor.index))queue.push(packet);
      cursor.index=reader.end;cursor.time=until;
      const part=pictures();
      if(part)yield part;
    }
  }finally{reader.cursors.delete(cursor);sound?.close?.();}
}

function soundReader(source,time,signal){
  const {sound,origin,meta}=source,{rate,channels}=sound;
  const fragment=(start,frames,sequence)=>frames.length?writer.fragment(2,start+writer.epoch*rate,frames,sequence):null;
  if(sound.kind==='copy'){
    let iterator,next,position;
    return {async until(end,sequence){
      if(!iterator){
        // Start before the picture so both tracks cover the target.
        const first=await sound.packets.getPacket(origin+time)||await sound.packets.getFirstPacket();
        if(!first)return null;
        iterator=sound.packets.packets(first)[Symbol.asyncIterator]();
        next=(await iterator.next()).value;
      }
      const frames=[];let start=null;
      while(next&&next.timestamp-origin<end&&!signal.aborted){
        // Containers may round timestamps. Whole frames follow each other.
        const stamp=Math.round((next.timestamp-origin)*rate);
        const at=position!==undefined&&Math.abs(stamp-position)<rate*.02?position:stamp;
        if(start!==null&&at!==position)break;
        start??=at;
        frames.push({data:next.data,duration:sound.frame,key:true});
        position=at+sound.frame;
        next=(await iterator.next()).value;
      }
      return start===null||start<-writer.epoch*rate?null:fragment(start,frames,sequence);
    }};
  }
  let block=Math.floor(time*rate/soundBlock);
  const last=Math.ceil(meta.duration*rate/soundBlock);
  const input=sound.kind==='external'?externalSound(meta,block*soundBlock/rate,channels,rate,signal):decodedSound(source,block,signal);
  return {
    async until(end,sequence){
      const count=Math.min(last,Math.ceil(end*rate/soundBlock))-block;
      if(count<=0)return null;
      const pcm=await input.read(count*soundBlock*channels);
      if(signal.aborted)return null;
      const size=soundBlock*channels,start=block;
      block+=count;
      return fragment(start*soundBlock,Array.from({length:count},(_,i)=>({
        data:writer.flacFrame(pcm.subarray(i*size,(i+1)*size),channels,start+i),duration:soundBlock,key:true
      })),sequence);
    },
    close:input.close
  };
}
// The decoder library stops its worker with the last open iterator. One idle
// iterator per file keeps the worker loaded, so a jump gets sound at once.
function keepDecoderReady(source){
  const idle=source.sound.samples.samples()[Symbol.asyncIterator]();
  source.idle=idle;
  return idle.next().then(({value})=>value?.close()).catch(()=>{});
}
// Same rounding as the library, without its conversion call per sample.
function toPcm(sample,channels){
  const count=sample.numberOfFrames,data=new Int16Array(count*channels);
  if(sample.format!=='f32-planar'&&sample.format!=='f32'){
    sample.copyTo(data,{planeIndex:0,format:'s16'});
    return data;
  }
  const planar=sample.format==='f32-planar',step=planar?channels:1;
  const values=new Float32Array(planar?count:count*channels);
  for(let c=0;c<(planar?channels:1);c++){
    sample.copyTo(values,{planeIndex:c,format:sample.format});
    for(let i=0,at=c;i<values.length;i++,at+=step){
      const value=values[i]*32768+32768.5;
      data[at]=value>=65535?32767:value<=0?-32768:(value|0)-32768;
    }
  }
  return data;
}
function decodedSound({sound,origin},first,signal){
  const {rate,channels}=sound;
  // Start two sync frames earlier to restore the codec's overlap samples.
  const iterator=sound.samples.samples(origin+Math.max(0,first*soundBlock/rate-.064))[Symbol.asyncIterator]();
  let position=first*soundBlock,rest=null;
  const close=()=>{iterator.return?.().catch(()=>{});};
  return {close,async read(size){
    const pcm=new Int16Array(size),begin=position,end=begin+size/channels;
    position=end;
    while(!signal.aborted){
      const part=rest||await iterator.next().then(({value})=>{
        if(!value)return null;
        try{
          if(value.numberOfChannels!==channels||value.sampleRate!==rate)throw Error('Sound layout changed');
          return {data:toPcm(value,channels),at:Math.round((value.timestamp-origin)*rate),count:value.numberOfFrames};
        }finally{value.close();}
      });
      rest=null;
      if(!part)break;
      if(part.at>=end){rest=part;break;}
      const from=Math.max(0,begin-part.at),to=Math.min(part.count,end-part.at);
      if(to>from)pcm.set(part.data.subarray(from*channels,to*channels),(part.at+from-begin)*channels);
      if(part.at+part.count>end){rest=part;break;}
    }
    return pcm;
  }};
}
// Codecs without a built-in decoder. The picture does not wait for this.
function externalSound(meta,start,channels,rate,signal){
  const child=spawn(require('./media').tool('ffmpeg'),['-hide_banner','-nostdin','-v','error','-ss',String(start),'-i',meta.path,
    '-map','0:a:0','-vn','-af','aresample=async=1:first_pts=0','-ac',String(channels),'-ar',String(rate),'-f','s16le','pipe:1'],{windowsHide:true,stdio:['ignore','pipe','ignore']});
  child.on('error',()=>{});
  const close=()=>{if(child.exitCode===null)child.kill();};
  signal.addEventListener('abort',close,{once:true});
  const chunks=child.stdout[Symbol.asyncIterator]();
  let rest=Buffer.alloc(0),ended=false;
  return {close,async read(samples){
    const size=samples*2,parts=[rest];
    let have=rest.length;
    while(have<size&&!ended){
      const {value,done}=await chunks.next().catch(()=>({done:true}));
      if(done){ended=true;break;}
      parts.push(value);have+=value.length;
    }
    const data=Buffer.concat(parts),out=new Int16Array(samples);
    data.copy(Buffer.from(out.buffer),0,0,Math.min(size,data.length));
    rest=data.subarray(Math.min(size,data.length));
    return out;
  }};
}

async function streamResponse(meta,request,time){
  if(request.method!=='GET'||!Number.isFinite(time)||time<0||time>=meta.duration)return new Response(null,{status:400});
  const parts=fragments(meta,time,request.signal);
  const first=await parts.next();
  if(first.done)return new Response(null,{status:404});
  const stream=Readable.from((async function*(){
    try{yield first.value;yield* parts;}finally{await parts.return();}
  })(),{objectMode:false,highWaterMark:256*1024});
  request.signal.addEventListener('abort',()=>stream.destroy(),{once:true});
  return new Response(Readable.toWeb(stream,{strategy:{highWaterMark:1024*1024,size:chunk=>chunk.byteLength}}),{headers:{
    'Content-Type':'video/mp4','Access-Control-Allow-Origin':'*','Cache-Control':'no-store',
    'X-First-Part':String(first.value.length),'Access-Control-Expose-Headers':'X-First-Part'
  }});
}
async function streamInfo(meta){
  try{const source=await getSource(meta);return {mime:source.mime,epoch:writer.epoch};}
  catch{return null;}
}
// Electron copies the whole buffer behind every view it sends, so pictures
// travel in one block with their lengths.
function pack(source,samples,extra){
  return {codec:source.config.codec,description:new Uint8Array(source.config.description),
    samples:samples.map(({key,time,data})=>({key,time,size:data.length})),
    data:new Uint8Array(Buffer.concat(samples.map(sample=>sample.data))),...extra};
}
// One picture for the timeline preview.
async function picture(meta,time){
  if(!Number.isFinite(time))return null;
  const source=await getSource(meta),reader=await acquire(source,time);
  if(!reader)return null;
  await reader.extend(time+Math.max(.2,5/meta.fps));
  const from=reader.keyBefore(time);
  if(from<0)return null;
  const samples=approach(source,reader.slice(from),time,true);
  return pack(source,samples,{time:samples.at(-1).time});
}
// Neighbouring pictures for stepping. Every picture from "from" on is present.
async function pictureWindow(meta,time){
  if(!Number.isFinite(time))return null;
  const start=Math.max(0,time-.35);
  const source=await getSource(meta),reader=await acquire(source,start);
  if(!reader)return null;
  await reader.extend(time+1.5);
  const key=reader.keyBefore(start);
  const window=reader.slice(key<0?reader.base:key);
  const cut=reader.ended?window.length:window.findLastIndex(packet=>packet.time<=time+1.1)+1;
  const samples=approach(source,window.slice(0,cut),start);
  if(!samples.length||samples.length>720||samples.reduce((n,s)=>n+s.data.length,0)>limits.window)return null;
  let from=samples[0].time;
  for(const sample of samples)if(sample.time<=start+tolerance&&sample.time>from)from=sample.time;
  return pack(source,samples,{from});
}
// Finds the widest distance between keyframes at a few places through the
// file index. Distances are doubled from the first one worth knowing about.
async function widestGap(pictures,meta){
  const options={metadataOnly:true},first=require('./media').config.playback.directSeekFrames;
  let widest={count:0,key:null};
  for(const part of [.1,.3,.5,.7,.9]){
    const key=await pictures.getKeyPacket(meta.origin+meta.duration*part,options);
    if(!key)continue;
    for(let count=Math.max(first,widest.count*2);count<=first*8;count*=2){
      const time=key.timestamp+count/meta.fps;
      if(time>meta.origin+meta.duration)break;
      const later=await pictures.getKeyPacket(time,options);
      if(later?.timestamp!==key.timestamp)break;
      widest={count,key};
    }
  }
  return widest;
}
async function withPictures(meta,work){
  const {Input,FilePathSource,ALL_FORMATS,EncodedPacketSink}=getLibrary();
  const input=new Input({formats:ALL_FORMATS,source:new FilePathSource(meta.path)});
  try{
    const track=await input.getPrimaryVideoTrack();
    return await work(new EncodedPacketSink(track),track);
  }finally{input.dispose();}
}
// 0 when keyframes are close together or the file has no usable index.
async function keyframeGap(meta){
  try{return meta.keyframeGap??=await withPictures(meta,async pictures=>(await widestGap(pictures,meta)).count);}
  catch{return 0;}
}
// Everything the decoder needs for the longest jump, for measuring it.
async function longestJump(meta){
  try{
    return await withPictures(meta,async(pictures,track)=>{
      const settings=await track.getDecoderConfig();
      const {key}=await widestGap(pictures,meta),start=key?.timestamp??meta.origin+meta.duration*.3;
      const from=await pictures.getKeyPacket(start);
      let packets=[],bytes=0;
      for await(const packet of pictures.packets(from)){
        if(packets.length&&packet.type==='key'||packets.length>=720||bytes>limits.window*2)break;
        packets.push({key:packet.type==='key',time:packet.timestamp-meta.origin,data:packet.data});
        bytes+=packet.data.length;
      }
      const source={codec:await track.getCodec(),config:{codec:settings.codec,description:settings.description||new Uint8Array(0)}};
      if(['hevc','avc'].includes(source.codec)&&settings.description){
        if(source.codec==='hevc')try{source.parser=hevc.openDescription(Buffer.from(settings.description));}catch{}
        packets=approach(source,packets,packets.reduce((last,packet)=>Math.max(last,packet.time),0),true);
      }
      return pack(source,packets);
    });
  }catch{return null;}
}
module.exports={streamResponse,streamInfo,picture,pictureWindow,keyframeGap,longestJump,fragments,release,shutdown};
