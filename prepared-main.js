'use strict';
// Helper copies of demanding videos. They have frequent keyframes, so every
// jump is short. Each copy is deleted after the number of days the user chose.
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const Packets=require('./packet-source');
const {execFile}=require('node:child_process');
const indexFile='prepared.json',loadTimeoutMs=8000,loadSampleMs=1000;

// Highest graphics load in percent caused by other programs. The class name is
// the same in every Windows language.
function graphicsLoad(own){
  if(process.platform!=='win32')return Promise.resolve(0);
  const query='Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -Property Name,UtilizationPercentage|Where-Object UtilizationPercentage -gt 0|ForEach-Object{$_.Name+" "+$_.UtilizationPercentage}';
  return new Promise(resolve=>execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',query],{windowsHide:true,timeout:loadTimeoutMs},(error,text)=>{
    // A computer too slow to answer in time is busy. Missing counters say nothing.
    if(error)return resolve(error.killed?100:0);
    const engines={};
    for(const [,pid,engine,value] of text.matchAll(/pid_(\d+)\S*?_eng_(\d+)\S* (\d+)/g))if(!own.has(Number(pid)))engines[engine]=(engines[engine]||0)+Number(value);
    resolve(Math.max(0,...Object.values(engines)));
  }));
}
// Processor load in percent caused by other programs.
async function processorLoad(app){
  const own=()=>app.getAppMetrics().reduce((sum,{cpu})=>sum+(cpu.cumulativeCPUUsage||0),0)*1000;
  const read=()=>os.cpus().reduce(([idle,all],{times})=>[idle+times.idle,all+Object.values(times).reduce((a,b)=>a+b)],[0,0]);
  const [idle,all]=read(),mine=own();
  await new Promise(resolve=>setTimeout(resolve,loadSampleMs));
  const after=read();
  const total=Math.max(1,after[1]-all);
  return (total-(after[0]-idle)-Math.max(0,own()-mine))/total*100;
}

async function computerId(app){
  const processors=os.cpus();
  const info=await app.getGPUInfo('basic').catch(()=>null);
  const graphics=(info?.gpuDevice||[]).map(d=>`${d.vendorId}:${d.deviceId}`).sort();
  return [processors[0]?.model.trim(),processors.length,...graphics].join(' | ');
}
function registerPrepared({ipcMain,app,Media,metaFor,contextFor,load,persist,config}){
  const folder=path.join(Media.cache,'prepared');
  // Videos in fine were measured on this computer and need no copy.
  const index={files:{},declined:[],fine:[],computer:null,...load(indexFile,{})};
  const jobs=new Map();
  let encoder,computer;
  const save=()=>persist(indexFile,index);
  const copyOf=id=>path.join(folder,id+'.mp4');

  // Removes expired copies and remains of interrupted work.
  async function sweep(){
    const names=await fs.promises.readdir(folder).catch(()=>[]);
    let changed=false;
    for(const name of names){
      const id=name.split('.')[0],entry=index.files[id];
      if(jobs.has(id)||entry&&name===id+'.mp4'&&entry.expires>Date.now())continue;
      const removed=await fs.promises.rm(path.join(folder,name),{force:true}).then(()=>true,()=>false);
      if(removed&&entry&&name===id+'.mp4'){delete index.files[id];changed=true;}
    }
    if(changed)await save();
  }
  async function pickEncoder(){
    for(const [name,quality] of config.proxy.hardwareEncoders){
      const works=await Media.run('ffmpeg',['-v','error','-f','lavfi','-i','color=s=1280x720:d=0.2','-c:v',name,...quality,'-f','null','-']).then(()=>true,()=>false);
      if(works)return {name,quality,codec:'hevc'};
    }
    return {name:'libx264',quality:['-preset',config.proxy.preset,'-crf',String(config.proxy.crf)],codec:'h264'};
  }
  // Marks an opened video that already has a valid copy.
  function attach(meta){
    const entry=index.files[meta.id];
    if(!entry||entry.expires<=Date.now()||!fs.existsSync(copyOf(meta.id)))return meta;
    meta.prepared=copyOf(meta.id);
    meta.preparedUrl=`media://local/${meta.id}/prepared`;
    return meta;
  }
  // Results from another computer do not count.
  ipcMain.handle('prepared-known',async(_event,id)=>{
    metaFor(id);
    computer??=await computerId(app);
    if(index.computer!==computer)Object.assign(index,{computer,fine:[],declined:[]});
    return index.fine.includes(id)||index.declined.includes(id);
  });
  // Other programs slow the decoder down several times over.
  ipcMain.handle('prepared-busy',async()=>{
    const processor=await processorLoad(app);
    if(processor>config.playback.busyProcessor)return true;
    return await graphicsLoad(new Set(app.getAppMetrics().map(({pid})=>pid)))>config.playback.busyGraphics;
  });
  for(const list of ['fine','declined'])ipcMain.handle('prepared-'+list,async(_event,id)=>{
    metaFor(id);
    index[list]=[...new Set([...index[list],id])].slice(-config.storage.historyEntries);
    await save();
  });
  ipcMain.handle('longest-jump',(_event,id)=>Packets.longestJump(metaFor(id)));
  ipcMain.handle('prepared-cancel',(_event,id)=>jobs.get(id)?.abort());
  ipcMain.handle('prepared-create',async(event,{id,days,speed})=>{
    const meta=metaFor(id),sender=contextFor(event).window.webContents;
    if(jobs.has(id))throw Error('Already running');
    if(!Number.isInteger(days)||days<1||days>3650)throw Error('Invalid number of days');
    const controller=new AbortController(),target=copyOf(id),partial=path.join(folder,id+'.partial.mp4');
    jobs.set(id,controller);
    try{
      await fs.promises.mkdir(folder,{recursive:true});
      encoder??=await pickEncoder();
      const deep=/1[02]/.test(meta.pixelFormat||'')&&encoder.codec==='hevc';
      // Keyframes are close enough for a jump to decode within jumpMs.
      const pace=Math.min(Number(speed)||config.proxy.assumedSpeed,config.proxy.assumedSpeed);
      const distance=Math.max(4,Math.min(Math.round(meta.fps*config.proxy.keyframeSeconds),Math.round(pace*config.proxy.jumpMs/1000)));
      const args=['-hide_banner','-v','error','-y','-hwaccel','auto','-i',meta.path,'-map','0:V:0','-map','0:a:0?',
        '-c:v',encoder.name,...encoder.quality,'-g',String(distance),'-bf','0','-vf','pad=ceil(iw/2)*2:ceil(ih/2)*2',
        '-pix_fmt',deep?'p010le':encoder.codec==='hevc'?'nv12':'yuv420p','-fps_mode','passthrough',
        ...(encoder.codec==='hevc'?['-tag:v','hvc1']:['-threads',String(config.proxy.threads)]),
        ...(['aac','mp3'].includes(meta.audioCodec)?['-c:a','copy']:['-c:a','aac','-b:a','256k']),
        '-movflags','+faststart','-progress','pipe:1','-nostats',partial];
      await Media.run('ffmpeg',args,{duration:meta.duration,signal:controller.signal,
        progress:fraction=>{if(!sender.isDestroyed())sender.send('prepared-progress',{id,fraction});}});
      await fs.promises.rename(partial,target);
      index.files[id]={days,expires:Date.now()+days*86400000};
      await save();
      return attach(meta).preparedUrl;
    }catch(error){
      await fs.promises.rm(partial,{force:true}).catch(()=>{});
      if(controller.signal.aborted)return null;
      throw error;
    }finally{jobs.delete(id);}
  });
  sweep().catch(()=>{});
  setInterval(()=>sweep().catch(()=>{}),3600000).unref();
  return {attach};
}
module.exports={registerPrepared};
