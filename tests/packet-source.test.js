'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'viewer-packets-č-'));
process.env.VAP_ROOT=root;
const Media=require('../media');
const Packets=require('../packet-source');
const writer=require('../fragment-writer');
const ffmpeg=(...args)=>{
  const result=spawnSync(Media.tool('ffmpeg'),['-v','error',...args],{maxBuffer:1e9,windowsHide:true});
  assert.equal(result.status,0,String(result.stderr));
  return result.stdout;
};
test.after(()=>{Packets.shutdown();fs.rmSync(root,{recursive:true,force:true,maxRetries:5});});

const source='testsrc2=s=320x180:r=24:d=12,noise=alls=6:allf=t';
function create(name,...options){
  const file=path.join(root,name);
  ffmpeg('-f','lavfi','-i',source,'-f','lavfi','-i','sine=f=440:r=48000:d=12,volume=0.5','-ac','2',...options,file);
  return file;
}
async function stream(meta,time,parts=6){
  const list=[];
  for await(const part of Packets.fragments(meta,time,new AbortController().signal)){
    list.push(part);
    if(list.length>=parts)break;
  }
  return Buffer.concat(list);
}
function pictures(file){
  return ffmpeg('-copyts','-i',file,'-map','0:v:0','-enc_time_base','1:90000','-fps_mode','passthrough','-f','framemd5','-')
    .toString().split('\n').filter(line=>/^0/.test(line)).map(line=>line.split(',').map(value=>value.trim())).map(line=>({time:Number(line[2])/90000,hash:line[5]}));
}
function boxes(data,begin=0,end=data.length){
  const list=[];
  for(let i=begin;i+8<=end;){
    const size=data.readUInt32BE(i);
    list.push({type:data.toString('latin1',i+4,i+8),begin:i+8,end:i+size});
    i+=size;
  }
  return list;
}
const inside=(data,box,type)=>boxes(data,box.begin,box.end).filter(child=>child.type===type);

const x265=['-c:v','libx265','-preset','fast','-g','400','-x265-params','log-level=error:scenecut=0'];
const x264=['-c:v','libx264','-preset','fast','-g','400','-sc_threshold','0','-pix_fmt','yuv420p'];
const kinds={
  'HEVC with AC-3':['a.mkv',...x265,'-c:a','ac3'],
  'H.264 with AAC':['b.mp4',...x264,'-c:a','aac']
};
for(const [name,[file,...options]] of Object.entries(kinds))test(name+': pictures after a jump equal the original',async()=>{
  const input=create(file,...options),meta=await Media.describe(input),all=pictures(input);
  assert.ok(meta.keyframeGap>=90||meta.audioCodec==='ac3');
  assert.ok(await Packets.keyframeGap(meta)>=90);
  for(const time of [0,3.21,9.5]){
    const target=path.join(root,'part.mp4');
    fs.writeFileSync(target,await stream(meta,time));
    const found=new Map(pictures(target).map(picture=>[Math.round((picture.time-writer.epoch)*1000),picture.hash]));
    const wanted=all.filter(picture=>picture.time>=time-.04).slice(0,8);
    for(const picture of wanted){
      const near=[-1,0,1].map(shift=>found.get(Math.round(picture.time*1000)+shift)).find(Boolean);
      assert.equal(near,picture.hash,`${name} at ${picture.time}`);
    }
  }
});
test('a jump needs only part of the pictures since the keyframe',async()=>{
  const meta=await Media.describe(path.join(root,'a.mkv'));
  const {samples}=await Packets.picture(meta,9.5);
  assert.ok(samples.length<9.5*24*.6,`${samples.length} pictures`);
});
test('pictures with uneven spacing leave no gaps in the stream',async()=>{
  const input=path.join(root,'vfr.mp4');
  ffmpeg('-f','lavfi','-i',source,'-vf',"select='not(mod(n,7))+not(mod(n,5))+lt(n,20)'",'-fps_mode','vfr',...x264,input);
  const meta=await Media.describe(input),data=await stream(meta,2,8);
  let next=null,count=0;
  for(const moof of boxes(data).filter(box=>box.type==='moof')){
    const [traf]=inside(data,moof,'traf'),[tfdt]=inside(data,traf,'tfdt'),[trun]=inside(data,traf,'trun');
    let decode=Number(data.readBigUInt64BE(tfdt.begin+4));
    if(next!==null)assert.equal(decode,next);
    const samples=data.readUInt32BE(trun.begin+4);
    for(let i=0;i<samples;i++){decode+=data.readUInt32BE(trun.begin+12+i*16);count++;}
    next=decode;
  }
  assert.ok(count>10);
});
test('the AAC description has valid lengths',()=>{
  const init=writer.initSegment({audio:{codec:'aac',rate:48000,channels:2,description:Buffer.from([0x11,0x90])}});
  let at=init.indexOf('esds')+8;
  const read=tag=>{
    assert.equal(init[at++],tag);
    let length=0,byte;
    do{byte=init[at++];length=length<<7|byte&127;}while(byte&128);
    return length;
  };
  assert.equal(read(3),init.indexOf('esds')-4+init.readUInt32BE(init.indexOf('esds')-4)-at);
  at+=3;
  assert.ok(read(4)>13);
  at+=13;
  assert.equal(read(5),2);
  assert.deepEqual([...init.subarray(at,at+2)],[0x11,0x90]);
});
test('decoded sound is stored without loss',()=>{
  const pcm=Int16Array.from({length:1536*2},(_,i)=>Math.round(Math.sin(i*.37)*32767));
  const frames=Array.from({length:4},(_,i)=>({data:writer.flacFrame(pcm,2,i),duration:1536,key:true}));
  const file=path.join(root,'sound.mp4');
  fs.writeFileSync(file,Buffer.concat([writer.initSegment({audio:{codec:'flac',rate:48000,channels:2,blockSize:1536}}),writer.fragment(2,0,frames)]));
  const out=ffmpeg('-i',file,'-f','s16le','-');
  assert.ok(out.equals(Buffer.concat([pcm,pcm,pcm,pcm].map(part=>Buffer.from(part.buffer)))));
});
