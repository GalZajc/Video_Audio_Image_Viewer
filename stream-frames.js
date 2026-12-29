'use strict';
// Consume only the fragmented MP4 layout produced by our playback command.
// Unsupported boxes or missing samples fall back to the normal frame lookup.
const stepLimits={encoded:32*1024*1024,decoded:96*1024*1024,frames:13,fragment:8*1024*1024};

class StreamFrames{
  constructor(offset,tab){
    this.offset=offset;
    this.meta=tab.meta;
    this.tail=new Uint8Array();
    this.samples=[];
    this.bytes=0;
    this.bitmaps=new Map();
    this.recent=new Map();
    this.capacity=Math.min(stepLimits.frames,Math.floor(stepLimits.decoded/(this.meta.width*this.meta.height*4)));
  }
  dispose(){
    if(this.decoder&&this.decoder.state!=='closed')this.decoder.close();
    this.decoder=null;
    for(const image of this.bitmaps.values())image.close();
    this.bitmaps.clear();
    for(const frame of this.recent.values())frame.close();
    this.recent.clear();
    this.samples=[];
    this.tail=null;
  }
  remember(player){
    if(!this.tail||this.capacity<3||typeof VideoFrame==='undefined'||player.readyState<2)return;
    try{
      const frame=new VideoFrame(player);
      this.recent.get(frame.timestamp)?.close();
      this.recent.set(frame.timestamp,frame);
      if(this.recent.size>3){
        const oldest=this.recent.keys().next().value;
        this.recent.get(oldest).close();
        this.recent.delete(oldest);
      }
    }catch{
      // A seek can invalidate the decoded surface before it is acquired.
    }
  }
  load({samples,data,description,codec,from}){
    if(!this.tail)return;
    let at=0;
    this.samples=samples.map(({key,time,size})=>({key,time,data:data.subarray(at,at+=size)}));
    // Earlier pictures are only the ones needed for decoding.
    this.times=samples.map(sample=>sample.time).filter(time=>time>=from-.00001).sort((a,b)=>a-b);
    this.description=description;this.codec=codec;
  }
  append(chunk,position){
    if(!this.tail)return;
    try{
      const data=new Uint8Array(this.tail.length+chunk.length);
      data.set(this.tail);
      data.set(chunk,this.tail.length);
      const view=new DataView(data.buffer);
      let i=0;
      while(i+8<=data.length){
        const size=view.getUint32(i);
        if(size<8||size>stepLimits.fragment)throw Error('Unsupported fragment size');
        if(i+size>data.length)break;
        const type=String.fromCharCode(...data.subarray(i+4,i+8));
        if(type==='moov')this.init(data.slice(i,i+size));
        if(type==='moof')this.fragment=data.slice(i,i+size);
        if(type==='mdat'&&this.fragment){
          this.addSamples(this.fragment,data.subarray(i,i+size),position);
          this.fragment=null;
        }
        i+=size;
      }
      this.tail=data.slice(i);
    }catch{this.dispose();}
  }
  init(data){
    const view=new DataView(data.buffer);
    const find=name=>{
      const tag=Array.from(name,c=>c.charCodeAt(0));
      const i=data.findIndex((byte,i)=>i>=4&&byte===tag[0]&&tag.every((v,k)=>data[i+k]===v));
      if(i<0)throw Error('Missing stream metadata');
      return i+4;
    };
    const mdhd=find('mdhd'),edit=find('elst'),config=find('hvcC');
    if(data[mdhd]||data[edit]||view.getUint32(edit+4)!==1)throw Error('Unsupported time base');
    this.scale=view.getUint32(mdhd+12);
    this.trim=view.getInt32(edit+12);
    this.description=data.slice(config,config+view.getUint32(config-8)-8);
  }
  addSamples(moof,mdat,position){
    const view=new DataView(moof.buffer);
    const field=(i)=>view.getUint32(i);
    // default-base-is-moof, track 1 is video. A fragment may be audio only.
    for(let i=8;i+8<=moof.length;){
      const size=field(i);
      if(size<8||i+size>moof.length)throw Error('Invalid MP4 box');
      if(field(i+4)===0x74726166){ // traf
        let duration,length,flags,dts;
        for(let j=i+8;j+8<=i+size;){
          const n=field(j),type=field(j+4),p=j+8;
          if(n<8||j+n>i+size)throw Error('Invalid track fragment');
          if(type===0x74666864){ // tfhd
            if(field(p+4)!==1)break;
            if(field(p)!==0x20038)throw Error('Unknown defaults');
            duration=field(p+8);length=field(p+12);flags=field(p+16);
          }else if(type===0x74666474){ // tfdt
            dts=moof[p]?Number(view.getBigUint64(p+4)):field(p+4);
          }else if(type===0x7472756e){ // trun
            const mask=field(p),count=field(p+4);
            if(!(mask&1)||count>10000||!Number.isFinite(dts))throw Error('Unsupported sample run');
            let at=field(p+8)-moof.length,cursor=p+12;
            const read=()=>{const value=field(cursor);cursor+=4;return value;};
            const first=mask&4?read():flags;
            for(let k=0;k<count;k++){
              const ticks=mask&256?read():duration;
              const bytes=mask&512?read():length;
              const attributes=mask&1024?read():(k?flags:first);
              const cts=mask&2048?read():0;
              if(!bytes||!ticks||at<8||at+bytes>mdat.length||cursor>j+n)throw Error('Invalid sample');
              const time=this.offset+(dts+cts-this.trim)/this.scale;
              if(time>=this.offset-.00001){
                this.samples.push({time,key:!(attributes&65536),data:mdat.slice(at,at+bytes)});
                this.bytes+=bytes;
              }
              dts+=ticks;
              at+=bytes;
            }
          }
          j+=n;
        }
      }
      i+=size;
    }
    while(this.samples.length&&(this.bytes>stepLimits.encoded||this.samples[0].time<position-25)){
      this.bytes-=this.samples.shift().data.length;
    }
    this.times=null;
  }
  adjacent(time,direction){
    if(!this.tail||this.samples.length<2)return null;
    this.times??=this.samples.map(sample=>sample.time).sort((a,b)=>a-b);
    const times=this.times;
    if(time<times[0]-.00001||time>=times[times.length-1]-.00001)return null;
    const here=C.frameAt(times,time,this.meta.duration);
    const index=here.index+direction;
    if(index<0||index>=times.length-1)return null;
    return {time:times[index],end:times[index+1]};
  }
  prepare(time){
    if(!this.tail||!this.description||this.capacity<3||typeof VideoDecoder==='undefined'||this.decoder)return;
    const frame=this.adjacent(time,0);
    if(!frame)return;
    const center=this.times.indexOf(frame.time);
    const radius=Math.floor((this.capacity-1)/2);
    // Refill well before the prepared pictures run out.
    const near=Math.max(1,Math.floor(radius*.6));
    const neighbours=this.times.slice(Math.max(0,center-near),center+near+1);
    if(neighbours.every(t=>this.bitmaps.has(Math.round(t*1e6))))return;
    const wanted=this.times.slice(Math.max(0,center-radius),center+radius+1);
    const keys=new Set(wanted.map(t=>Math.round(t*1e6)));
    for(const [key,image] of this.bitmaps){
      if(!keys.has(key)){
        image.close();
        this.bitmaps.delete(key);
      }
    }
    const first=this.samples.findIndex(sample=>keys.has(Math.round(sample.time*1e6)));
    let start=first;
    while(start>=0&&!this.samples[start].key)start--;
    if(start<0)return;
    const end=this.samples.findLastIndex(sample=>keys.has(Math.round(sample.time*1e6)));
    if(end-start>600)return;
    const {width,height}=this.meta;
    const canvas=new OffscreenCanvas(width,height);
    const ctx=canvas.getContext('2d',{alpha:false});
    const decoder=new VideoDecoder({
      output:decoded=>{
        try{
          const key=decoded.timestamp;
          if(!keys.has(key)||this.bitmaps.has(key))return;
          ctx.drawImage(decoded,0,0,width,height);
          this.bitmaps.set(key,canvas.transferToImageBitmap());
          if(playbackStream?.frames===this&&video.paused&&stepTarget!==null&&Math.round(stepTarget*1e6)===key)renderRaster();
        }finally{decoded.close();}
      },
      error:()=>{this.decodingFailed=true;}
    });
    this.decoder=decoder;
    try{
      const codec=this.codec||playbackStream.mime.split('"')[1].split(',')[0];
      decoder.configure({codec,description:this.description,hardwareAcceleration:'prefer-hardware'});
      for(let i=start;i<=end;i++){
        const sample=this.samples[i];
        decoder.decode(new EncodedVideoChunk({type:sample.key?'key':'delta',timestamp:Math.round(sample.time*1e6),data:sample.data}));
      }
      decoder.flush().catch(()=>{}).finally(()=>{
        if(decoder.state!=='closed')decoder.close();
        if(this.decoder===decoder)this.decoder=null;
      });
    }catch{
      if(decoder.state!=='closed')decoder.close();
      this.decoder=null;
      this.decodingFailed=true;
    }
  }
}

function stepBitmap(){
  if(!video.paused||stepTarget===null)return null;
  const frames=playbackStream?.frames,key=Math.round(stepTarget*1e6);
  return frames?.bitmaps.get(key)||frames?.recent.get(key);
}

function waitForNextPicture(player){
  return new Promise(resolve=>{
    const request=player.requestVideoFrameCallback(()=>{
      clearTimeout(timer);
      resolve();
    });
    const timer=setTimeout(()=>{
      player.cancelVideoFrameCallback(request);
      resolve();
    },65);
  });
}

async function prepareStepFrames(){
  const session=playbackStream;
  if(!session?.frames||!video.paused||session.starting||!loaded||session.frames.decodingFailed)return;
  const time=stepTarget??seekTarget??video.currentTime;
  if(session.direct)await loadPictureWindow(session,time);
  if(session===playbackStream&&video.paused)session.frames.prepare(time);
}
onVideo('pause',prepareStepFrames);
onVideo('seeked',prepareStepFrames);
