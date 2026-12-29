'use strict';
// Minimal fragmented MP4 writer. It repackages encoded pictures without
// touching their data and stores decoded sound as uncompressed FLAC blocks.
const epoch=10; // Keeps decode timestamps positive. The player subtracts it.
const videoScale=90000;
const u8=(...v)=>Buffer.from(v);
const u16=v=>{const b=Buffer.alloc(2);b.writeUInt16BE(v);return b;};
const u32=v=>{const b=Buffer.alloc(4);b.writeUInt32BE(v>>>0);return b;};
const zeros=n=>Buffer.alloc(n);
function box(type,...parts){
  const size=parts.reduce((n,p)=>n+p.length,8);
  return Buffer.concat([u32(size),Buffer.from(type,'latin1'),...parts],size);
}
const matrix=Buffer.concat([0x10000,0,0,0,0x10000,0,0,0,0x40000000].map(u32));
function track(id,scale,handler,mediaHeader,entry,width=0,height=0){
  const empty=['stts','stsc','stco'].map(type=>box(type,zeros(8)));
  return box('trak',
    box('tkhd',u32(3),zeros(8),u32(id),zeros(8),zeros(12),u16(handler==='soun'?256:0),zeros(2),matrix,u16(width),u16(0),u16(height),u16(0)),
    box('mdia',
      box('mdhd',zeros(12),u32(scale),zeros(4),u16(0x55c4),zeros(2)),
      box('hdlr',zeros(8),Buffer.from(handler,'latin1'),zeros(13)),
      box('minf',mediaHeader,
        box('dinf',box('dref',zeros(4),u32(1),box('url ',u32(1)))),
        box('stbl',box('stsd',zeros(4),u32(1),entry),...empty,box('stsz',zeros(12))))));
}
function videoEntry({format,configType,description,width,height}){
  return box(format,zeros(6),u16(1),zeros(16),u16(width),u16(height),u32(0x480000),u32(0x480000),zeros(4),u16(1),zeros(32),u16(24),u16(0xffff),
    box(configType,description));
}
function flacEntry({rate,channels,blockSize}){
  const info=Buffer.alloc(34);
  info.writeUInt16BE(blockSize,0);info.writeUInt16BE(blockSize,2);
  // 20 bits rate, 3 bits channels-1, 5 bits depth-1, 36 bits total samples.
  info.writeUInt32BE(((rate<<12)|((channels-1)<<9)|(15<<4))>>>0,10);
  return box('fLaC',zeros(6),u16(1),zeros(8),u16(channels),u16(16),zeros(4),u16(rate),u16(0),
    box('dfLa',zeros(4),u8(0x80,0,0,34),info));
}
// MPEG-4 decoder configuration around the original AAC or MP3 settings.
function mpegEntry({rate,channels,codec,description}){
  const part=(tag,...data)=>{const body=Buffer.concat(data);return Buffer.concat([u8(tag,0x80,0x80,0x80|body.length>>7,body.length&127),body]);};
  const config=part(4,u8(codec==='mp3'?0x6b:0x40,0x15,0,0,0),u32(0),u32(0),...(description?[part(5,description)]:[]));
  return box('mp4a',zeros(6),u16(1),zeros(8),u16(channels),u16(16),zeros(4),u16(rate),u16(0),
    box('esds',zeros(4),part(3,u16(2),u8(0),config,part(6,u8(2)))));
}
function initSegment({video,audio}){
  const tracks=[],defaults=[];
  if(video){
    tracks.push(track(1,videoScale,'vide',box('vmhd',u32(1),zeros(8)),videoEntry(video),video.width,video.height));
    defaults.push(box('trex',zeros(4),u32(1),u32(1),zeros(12)));
  }
  if(audio){
    tracks.push(track(2,audio.rate,'soun',box('smhd',zeros(8)),audio.codec==='flac'?flacEntry(audio):mpegEntry(audio)));
    defaults.push(box('trex',zeros(4),u32(2),u32(1),zeros(12)));
  }
  return Buffer.concat([
    box('ftyp',Buffer.from('iso5','latin1'),u32(512),Buffer.from('iso5iso6mp41','latin1')),
    box('moov',box('mvhd',zeros(12),u32(1000),zeros(4),u32(0x10000),u16(256),zeros(10),matrix,zeros(24),u32(3)),
      ...tracks,box('mvex',...defaults))
  ]);
}
// Samples: {data,duration,key,shift}, integer ticks in the track time scale.
function fragment(id,start,samples,sequence=1){
  const table=Buffer.alloc(samples.length*16);
  samples.forEach((sample,i)=>{
    table.writeUInt32BE(sample.duration,i*16);
    table.writeUInt32BE(sample.data.length,i*16+4);
    table.writeUInt32BE(sample.key?0x2000000:0x1010000,i*16+8);
    table.writeInt32BE(sample.shift||0,i*16+12);
  });
  const time=Buffer.alloc(8);time.writeBigUInt64BE(BigInt(start));
  const make=offset=>box('moof',box('mfhd',zeros(4),u32(sequence)),
    box('traf',box('tfhd',u32(0x20000),u32(id)),box('tfdt',u32(0x1000000),time),
      box('trun',u32(0x1000f01),u32(samples.length),u32(offset),table)));
  const header=make(make(0).length+8);
  const size=samples.reduce((n,sample)=>n+sample.data.length,8);
  return Buffer.concat([header,u32(size),Buffer.from('mdat','latin1'),...samples.map(sample=>sample.data)],header.length+size);
}
const crc8=new Uint8Array(256),crc16=new Uint16Array(256);
for(let i=0;i<256;i++){
  let a=i,b=i<<8;
  for(let k=0;k<8;k++){a=a&128?a<<1^7:a<<1;b=b&32768?b<<1^0x8005:b<<1;}
  crc8[i]=a;crc16[i]=b;
}
// One verbatim FLAC frame. samples is interleaved signed 16-bit PCM.
function flacFrame(samples,channels,index){
  const count=samples.length/channels;
  const number=[];
  if(index<128)number.push(index);
  else{
    let rest=index,limit=32;
    while(rest>=limit||!number.length){number.unshift(128|rest&63);rest=Math.floor(rest/64);if(rest<limit)break;limit>>=1;}
    number.unshift((0xff00>>number.length+1)&255|rest);
  }
  const head=5+number.length+2;
  const out=Buffer.allocUnsafe(head+channels*(1+count*2)+2);
  out[0]=0xff;out[1]=0xf8;out[2]=0x70;out[3]=(channels-1)<<4|8;
  number.forEach((value,i)=>{out[4+i]=value;});
  out.writeUInt16BE(count-1,4+number.length);
  let sum=0,p=head-1;
  for(let i=0;i<p;i++)sum=crc8[sum^out[i]];
  out[p++]=sum;
  for(let c=0;c<channels;c++){
    out[p++]=2;
    for(let i=c;i<samples.length;i+=channels){const v=samples[i];out[p++]=v>>8&255;out[p++]=v&255;}
  }
  let crc=0;
  for(let i=0;i<p;i++)crc=(crc<<8^crc16[crc>>8^out[i]])&65535;
  out.writeUInt16BE(crc,p);
  return out;
}
module.exports={epoch,videoScale,initSegment,fragment,flacFrame};
