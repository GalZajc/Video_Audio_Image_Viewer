'use strict';
// Finds which HEVC pictures a seek target really depends on. Slice headers
// list every picture kept in memory, but only the first few entries of the
// reference lists can be used for prediction. Everything else before the
// target may be skipped, which shortens decoding after a jump.
class Bits{
  constructor(data,at){this.data=data;this.at=at;this.bit=0;this.zeros=0;this.count=0;}
  one(){
    if(this.at>=this.data.length)throw Error('Truncated header');
    const value=this.data[this.at]>>7-this.bit&1;
    this.count++;
    if(++this.bit===8){
      this.bit=0;
      this.zeros=this.data[this.at++]?0:this.zeros+1;
      // Skip the emulation prevention byte.
      if(this.zeros>=2&&this.data[this.at]===3){this.at++;this.zeros=0;}
    }
    return value;
  }
  u(n){let value=0;while(n-->0)value=value*2+this.one();return value;}
  skip(n){while(n-->0)this.one();}
  ue(){let n=0;while(!this.one())if(++n>32)throw Error('Invalid header');return 2**n-1+this.u(n);}
  se(){const v=this.ue();return v&1?(v+1)/2:-v/2;}
}
const bitsFor=n=>Math.ceil(Math.log2(Math.max(1,n)));
function scalingLists(b){
  for(let size=0;size<4;size++)for(let k=0;k<6;k+=size===3?3:1){
    if(!b.one()){b.ue();continue;}
    const count=Math.min(64,1<<4+(size<<1));
    if(size>1)b.se();
    for(let i=0;i<count;i++)b.se();
  }
}
// Returns [{delta,used}], the closest negative deltas first.
function pictureSet(b,index,count,sets){
  if(index&&b.one()){
    const from=index===count?b.ue()+1:1;
    const base=sets[index-from];
    if(!base)throw Error('Invalid picture set');
    const sign=b.one(),step=(1-2*sign)*(b.ue()+1);
    const list=[];
    for(let j=0;j<=base.length;j++){
      const used=b.one(),keep=used||b.one();
      const delta=step+(j<base.length?base[j].delta:0);
      if(keep&&delta)list.push({delta,used});
    }
    return [...list.filter(p=>p.delta<0).sort((x,y)=>y.delta-x.delta),...list.filter(p=>p.delta>0).sort((x,y)=>x.delta-y.delta)];
  }
  const before=b.ue(),after=b.ue(),list=[];
  if(before+after>16)throw Error('Invalid picture set');
  for(const [n,sign] of [[before,-1],[after,1]]){
    let delta=0;
    for(let i=0;i<n;i++){
      delta+=sign*(b.ue()+1);
      list.push({delta,used:b.one()});
    }
  }
  return list;
}
function readSps(data){
  const b=new Bits(data,2),s={};
  b.skip(4);const layers=b.u(3);b.skip(1);b.skip(96);
  const present=Array.from({length:layers},()=>[b.one(),b.one()]);
  if(layers)b.skip((8-layers)*2);
  for(const [profile,level] of present)b.skip(profile*88+level*8);
  b.ue();
  s.chroma=b.ue();
  if(s.chroma===3)s.planes=b.one();
  const width=b.ue(),height=b.ue();
  if(b.one())for(let i=0;i<4;i++)b.ue();
  b.ue();b.ue();
  s.pocBits=b.ue()+4;
  for(let i=b.one()?0:layers;i<=layers;i++){b.ue();b.ue();b.ue();}
  const block=2**(b.ue()+3+b.ue());
  s.blocks=Math.ceil(width/block)*Math.ceil(height/block);
  for(let i=0;i<4;i++)b.ue();
  if(b.one()&&b.one())scalingLists(b);
  b.skip(1);s.sao=b.one();
  if(b.one()){b.skip(8);b.ue();b.ue();b.skip(1);}
  const count=b.ue();
  if(count>64)throw Error('Invalid picture sets');
  s.sets=[];
  for(let i=0;i<count;i++)s.sets.push(pictureSet(b,i,count,s.sets));
  s.longTerm=b.one();
  if(s.longTerm){s.longCount=b.ue();b.skip(s.longCount*(s.pocBits+1));}
  s.motion=b.one();
  return s;
}
function readPps(data){
  const b=new Bits(data,2),p={id:b.ue()};
  b.ue();
  p.dependent=b.one();p.output=b.one();p.extra=b.u(3);b.skip(1);p.cabac=b.one();
  p.refs=[b.ue()+1,b.ue()+1];
  b.se();b.skip(2);
  if(b.one())b.ue();
  b.se();b.se();p.chromaOffsets=b.one();p.weighted=[b.one(),b.one()];b.skip(1);
  const tiles=b.one();p.entries=b.one()||tiles;
  if(tiles){const c=b.ue(),r=b.ue();if(!b.one())for(let i=0;i<c+r;i++)b.ue();b.skip(1);}
  p.acrossSlices=b.one();p.override=0;p.unfiltered=0;
  if(b.one()){p.override=b.one();p.unfiltered=b.one();if(!p.unfiltered){b.se();b.se();}}
  if(b.one())scalingLists(b);
  p.reordered=b.one();
  b.ue();p.extension=b.one();
  return p;
}
function* units(data,size){
  for(let i=0;i+size<data.length;){
    let length=0;
    for(let k=0;k<size;k++)length=length*256+data[i+k];
    const begin=i+size;i=begin+length;
    if(length<3||i>data.length)return;
    yield {begin,end:i,type:data[begin]>>1&63,temporal:(data[begin+1]&7)-1};
  }
}
function openDescription(description){
  const d=new Uint8Array(description),parser={size:(d[21]&3)+1,sps:null,pps:new Map()};
  let at=23;
  for(let n=d[22];n>0;n--){
    const type=d[at]&63;
    let count=d[at+1]<<8|d[at+2];
    at+=3;
    while(count-->0){
      const length=d[at]<<8|d[at+1],unit=d.subarray(at+2,at+2+length);
      at+=2+length;
      if(type===33)parser.sps=readSps(unit);
      if(type===34){const pps=readPps(unit);parser.pps.set(pps.id,pps);}
    }
  }
  if(!parser.sps)throw Error('Missing parameter sets');
  return parser;
}
function readPicture(parser,data){
  const s=parser.sps,picture={slices:[],type:63};
  for(const unit of units(data,parser.size)){
    // Changed parameter sets inside the stream need the complete decoder.
    if(unit.type===33||unit.type===34){picture.changed=true;continue;}
    if(unit.type>31)continue;
    picture.type=unit.type;picture.temporal=unit.temporal;
    const b=new Bits(data.subarray(0,unit.end),unit.begin+2),slice={active:[],entries:[],unit};
    const first=b.one();
    if(unit.type>=16&&unit.type<=23)b.one();
    const p=parser.pps.get(b.ue());
    if(!p)throw Error('Missing parameter set');
    if(!first){
      const dependent=p.dependent&&b.one();
      b.skip(bitsFor(s.blocks));
      if(dependent)continue;
    }
    b.skip(p.extra);
    const kind=b.ue();
    if(p.output)b.skip(1);
    if(s.planes)b.skip(2);
    if(unit.type===19||unit.type===20){picture.poc=0;picture.slices.push(slice);continue;}
    picture.poc=b.u(s.pocBits);
    slice.setBegin=b.count;
    if(b.one()){
      const index=s.sets.length>1?b.u(bitsFor(s.sets.length)):0;
      slice.entries=s.sets[index].map(({delta,used})=>({delta,used}));
    }else slice.entries=pictureSet(b,s.sets.length,s.sets.length,s.sets);
    slice.setEnd=b.count;
    if(s.longTerm){
      const n=(s.longCount?b.ue():0)+b.ue();
      if(n)throw Error('Long-term references');
    }
    const motion=s.motion&&b.one(),chroma=s.chroma&&!s.planes;
    const smooth=s.sao?b.u(chroma?2:1):0;
    picture.slices.push(slice);
    if(kind===2){finishHeader(b,p,slice,smooth);continue;}
    const n=[...p.refs];
    if(b.one()){n[0]=b.ue()+1;if(kind===0)n[1]=b.ue()+1;}
    const used=slice.entries.filter(e=>e.used),before=used.filter(e=>e.delta<0),after=used.filter(e=>e.delta>0);
    slice.active=p.reordered?used:[...new Set([
      ...[...before,...after].slice(0,n[0]),...(kind===0?[...after,...before].slice(0,n[1]):[])
    ])];
    if(p.reordered)continue;
    if(kind===0)b.skip(1);
    if(p.cabac)b.skip(1);
    if(motion&&n[kind===0&&!b.one()?1:0]>1)b.ue();
    if(p.weighted[kind===0?1:0]){
      b.ue();if(chroma)b.se();
      for(const count of kind===0?n:[n[0]]){
        const luma=Array.from({length:count},()=>b.one());
        const color=luma.map(()=>chroma?b.one():0);
        for(let i=0;i<count;i++)for(let k=luma[i]*2+color[i]*4;k>0;k--)b.se();
      }
    }
    b.ue();
    finishHeader(b,p,slice,smooth);
  }
  if(!Number.isInteger(picture.poc))throw Error('Missing picture');
  return picture;
}
function finishHeader(b,p,slice,smooth){
  b.se();
  if(p.chromaOffsets){b.se();b.se();}
  let unfiltered=p.unfiltered;
  if(p.override&&b.one()){unfiltered=b.one();if(!unfiltered){b.se();b.se();}}
  if(p.acrossSlices&&(smooth||!unfiltered))b.skip(1);
  if(p.entries){const n=b.ue();if(n){const bits=b.ue()+1;for(let i=0;i<n;i++)b.skip(bits);}}
  if(p.extension)b.skip(b.ue()*8);
  const end=b.count;
  // The alignment pattern confirms that every field was understood.
  if(!b.one())return;
  while(b.bit)if(b.one())return;
  slice.end=end;slice.dataBegin=b.at;
}
function bitWriter(){
  const bits=[];
  const u=(value,n)=>{while(n-->0)bits.push(Math.floor(value/2**n)%2);};
  return {bits,u,ue(value){const n=Math.floor(Math.log2(value+1));u(0,n);u(value+1,n+1);}};
}
// Rewrites the slice headers without the pictures that were left out.
function keepReferences(parser,data,slices){
  const parts=[];
  let from=0;
  for(const {unit,setBegin,setEnd,end,dataBegin,kept} of slices){
    if(end===undefined)return null;
    const b=new Bits(data.subarray(0,unit.end),unit.begin+2),w=bitWriter();
    for(let i=0;i<setBegin;i++)w.u(b.one(),1);
    w.u(0,1);
    if(parser.sps.sets.length)w.u(0,1);
    const groups=[kept.filter(e=>e.delta<0),kept.filter(e=>e.delta>0)];
    for(const group of groups)w.ue(group.length);
    for(const group of groups){
      let last=0;
      for(const e of group){w.ue(Math.abs(e.delta-last)-1);w.u(e.used,1);last=e.delta;}
    }
    b.skip(setEnd-setBegin);
    for(let i=setEnd;i<end;i++)w.u(b.one(),1);
    w.u(1,1);
    while(w.bits.length%8)w.u(0,1);
    const header=[data[unit.begin],data[unit.begin+1]];
    let zeros=0;
    for(let i=0;i<w.bits.length;i+=8){
      const value=w.bits.slice(i,i+8).reduce((n,bit)=>n*2+bit,0);
      if(zeros>=2&&value<4){header.push(3);zeros=0;}
      header.push(value);zeros=value?0:zeros+1;
    }
    const size=header.length+unit.end-dataBegin,prefix=[];
    for(let i=parser.size-1;i>=0;i--)prefix.push(Math.floor(size/256**i)%256);
    parts.push(data.subarray(from,unit.begin-parser.size),Uint8Array.from([...prefix,...header]),data.subarray(dataBegin,unit.end));
    from=unit.end;
  }
  parts.push(data.subarray(from));
  const out=new Uint8Array(parts.reduce((n,part)=>n+part.length,0));
  let at=0;
  for(const part of parts){out.set(part,at);at+=part.length;}
  return out;
}
const isReference=type=>type>15||type%2===1;
// packets: decode order, first is a keyframe. Everything shown before target
// that is not needed gets removed. Returns null for unsupported streams.
function shorten(parser,packets,target){
  try{
    const pictures=packets.map(packet=>readPicture(parser,packet.data));
    if(pictures.some(p=>p.changed))return null;
    const range=2**parser.sps.pocBits,byOrder=new Map(),needed=new Set();
    let previous=0;
    pictures.forEach((p,i)=>{
      const lsb=p.poc,irap=p.type>=16&&p.type<=23;
      if(p.type===19||p.type===20||i===0&&irap)p.order=lsb;
      else{
        const last=previous%range,high=previous-last;
        p.order=high+lsb+(lsb<last&&last-lsb>=range/2?range:lsb>last&&lsb-last>range/2?-range:0);
      }
      if(!p.temporal&&isReference(p.type)&&!(p.type>=6&&p.type<=9))previous=p.order;
      // A later keyframe can restart the numbering.
      if(irap&&i)p.restart=true;
      p.index=i;
    });
    pictures.forEach((p,i)=>{
      if(p.restart&&(p.type===19||p.type===20))byOrder.clear();
      p.find=new Map();
      for(const slice of p.slices)for(const e of slice.entries)p.find.set(e,byOrder.get(p.order+e.delta));
      byOrder.set(p.order,i);
    });
    const stack=pictures.filter(p=>p.index===0||packets[p.index].time>=target).map(p=>p.index);
    while(stack.length){
      const i=stack.pop();
      if(needed.has(i))continue;
      needed.add(i);
      for(const slice of pictures[i].slices)for(const e of slice.active){
        const from=pictures[i].find.get(e);
        if(from!==undefined&&!needed.has(from))stack.push(from);
      }
    }
    const result=[];
    for(const i of [...needed].sort((a,b)=>a-b)){
      const p=pictures[i];
      const changed=[];
      for(const slice of p.slices){
        slice.kept=slice.entries.filter(e=>needed.has(p.find.get(e)));
        if(i&&slice.kept.length<slice.entries.length)changed.push(slice);
      }
      const data=changed.length?keepReferences(parser,packets[i].data,changed):packets[i].data;
      if(!data)return null;
      result.push({...packets[i],data});
    }
    return result;
  }catch{return null;}
}
module.exports={openDescription,readPicture,shorten};
