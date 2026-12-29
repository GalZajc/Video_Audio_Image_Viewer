'use strict';
const {app,clipboard,ClipboardItem,nativeImage}=require('electron'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFile}=require('node:child_process'),{promisify}=require('node:util');const exec=promisify(execFile);
module.exports=function({ipcMain,dialog,contextFor,metaFor,Media,defaults,getSettings,data,load}){
 app.on('before-quit',()=>require('./ocr-main').shutdown());
 const gallery=require('./clipboard-gallery')(data,defaults);const en=()=>getSettings()?.language==='en',message=(sl,eng)=>en()?eng:sl,thumbs=new Map();let screenshotFolder=null;
 async function pngInput(encoded,folder,name,maxBytes=defaults.extras.ocrMaxInputBytes){const bytes=Buffer.from(encoded,'base64');if(bytes.length>maxBytes||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error(message('Neveljavna slika.','Invalid image.'));const file=path.join(folder,name+'.png');await fs.promises.writeFile(file,bytes);return file;}
 async function pngDimensions(file){
  const header=Buffer.alloc(24),input=await fs.promises.open(file,'r');
  try{
   const {bytesRead}=await input.read(header);
   if(bytesRead!==header.length||header.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error('Invalid PNG');
   return {width:header.readUInt32BE(16),height:header.readUInt32BE(20)};
  }finally{await input.close();}
 }
 const windows=process.platform==='win32';
 let clipboardWriteQueue=Promise.resolve();
 function clipboardImage(png,history){
  const formats={'image/png':png};
  if(windows){
   formats['electron application/osclipboard;format=CanIncludeInClipboardHistory']=new Blob([Uint8Array.of(history?1:0,0,0,0)]);
   formats['electron application/osclipboard;format=CanUploadToCloudClipboard']=new Blob([Uint8Array.of(0,0,0,0)]);
  }
  return new ClipboardItem(formats);
 }
 ipcMain.handle('copy-image',async(event,{id,selection})=>{
  contextFor(event);
  const meta=metaFor(id);
  if(meta.isAudio)return false;
  if(!meta.isImage&&!selection?.sourceRaster)throw Error('Missing decoded video frame');
  let temporary;
  async function workspace(){
   if(!temporary){
    await fs.promises.mkdir(Media.cache,{recursive:true});
    temporary=await fs.promises.mkdtemp(path.join(Media.cache,'clipboard-'));
   }
   return temporary;
  }
  try{
   const request={...selection,in:null,out:null};
   for(const [key,out] of [['sourceRaster','sourceRasterPath'],['annotationRaster','annotationPath']]){
    if(request[key])request[out]=await pngInput(request[key],await workspace(),key,defaults.extras.clipboardMaxBytes);
    delete request[key];
   }
   const dimensions=request.sourceRasterPath?await pngDimensions(request.sourceRasterPath):null;
   if(!request.sourceRasterPath&&meta.image)request.sourceRasterPath=meta.image;
   const snapshotMeta={...meta,...dimensions,isImage:true,isAudio:false,kind:'image',duration:1};
   const plan=Media.exportPlan(snapshotMeta,request,{...getSettings(),imageFormat:'png',contentMode:'video'});
   const transformed=plan.crop||plan.rotation||request.flipX||request.flipY||request.annotationPath;
   let file;
   if(!transformed)file=request.sourceRasterPath||(meta.isImage&&meta.videoCodec==='png'?meta.path:null);
   if(!file){
    file=path.join(await workspace(),'copy.png');
    const args=[...plan.args];
    const progress=args.indexOf('-progress');
    if(progress!==-1)args.splice(progress,2);
    await Media.run('ffmpeg',[...args,'-compression_level','1',file]);
   }
   const size=await pngDimensions(file);
   const testMode=process.env.VAP_TEST_MODE==='1';
   if(testMode&&process.env.VAP_TEST_CLIPBOARD_DIR){
    await fs.promises.copyFile(file,path.join(process.env.VAP_TEST_CLIPBOARD_DIR,'clipboard.png'));
   }else{
    const maxPixels=defaults.extras.clipboardHistoryMaxPixels;
    const reduced=windows&&!testMode&&size.width*size.height>maxPixels;
    let preview;
    if(reduced){
     const bytes=selection?.historyPreview?Buffer.from(selection.historyPreview):null;
     if(!transformed&&bytes?.length<4*1024*1024&&bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'){
      preview=new Blob([bytes],{type:'image/png'});
     }else{
      const scale=Math.sqrt(maxPixels/(size.width*size.height)),width=Math.max(1,Math.floor(size.width*scale)),height=Math.max(1,Math.floor(size.height*scale));
      const small=path.join(await workspace(),'history.png');
      await Media.run('ffmpeg',['-v','error','-y','-i',file,'-vf',`scale=${width}:${height}`,'-frames:v','1','-c:v','png','-compression_level','1',small]);
      preview=await fs.openAsBlob(small,{type:'image/png'});
     }
    }
    const write=clipboardWriteQueue.then(async()=>{
     if(preview){
      await clipboard.write([clipboardImage(preview,true)]);
      // The Windows API explicitly excludes the full-resolution image from Win+V.
      const args=['-NoProfile','-STA','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'clipboard-write.ps1'),'-ImagePath',file,'-NoHistory'];
      await exec('powershell.exe',args,{windowsHide:true,timeout:15000});
     }else{
      const full=await fs.openAsBlob(file,{type:'image/png'});
      await clipboard.write([clipboardImage(full,!testMode)]);
     }
    });
    clipboardWriteQueue=write.catch(()=>{});
    await write;
   }
   return {...size,crop:plan.crop};
  }finally{if(temporary)await fs.promises.rm(temporary,{recursive:true,force:true});}
 });
 ipcMain.handle('copy-text',async(event,text)=>{contextFor(event);if(typeof text!=='string'||text.length>1000000)throw Error('Invalid text');await clipboard.writeText(text);return true;});
 ipcMain.handle('recognize-text',async(event,{raster,id,time,requestId})=>{contextFor(event);if(process.platform!=='win32')throw Error(message('OCR trenutno uporablja Windowsov vgrajeni pogon.','OCR currently uses the built-in Windows engine.'));await fs.promises.mkdir(Media.cache,{recursive:true});const temporary=await fs.promises.mkdtemp(path.join(Media.cache,'ocr-'));try{let original=null;if(id){const meta=metaFor(id);if(meta.isAudio||meta.isImage||!Number.isFinite(time)||time<0||time>meta.duration)throw Error('Invalid frame');original=await Media.run('ffmpeg',['-v','error','-ss',String(time),'-i',meta.path,'-frames:v','1','-f','image2pipe','-c:v','png','pipe:1'],{binary:true,stdoutLimit:defaults.extras.ocrMaxInputBytes});raster=original.toString('base64');}const input=await pngInput(raster,temporary,'source');const result=await require('./ocr-main').recognize(input,temporary,Media,defaults,value=>{if(!event.sender.isDestroyed())event.sender.send('ocr-progress',{...value,requestId});});if(original)result.raster='data:image/png;base64,'+raster;return result;}finally{await fs.promises.rm(temporary,{recursive:true,force:true});}});
 ipcMain.handle('open-locations',(event,id)=>{contextFor(event);const meta=id?metaFor(id):null,kind=meta?.kind||'image',keys={video:'videos',audio:'music',image:'pictures'};return {choices:[{key:'source',path:meta?path.dirname(meta.path):app.getPath('pictures')},{key:'downloads',path:app.getPath('downloads')},...[kind,...Object.keys(keys).filter(k=>k!==kind)].map(key=>({key,path:app.getPath(keys[key])}))],recent:load('recent-folders.json',[]).filter(p=>fs.existsSync(p))};});
 ipcMain.handle('open-at',async(event,folder)=>{const result=await dialog.showOpenDialog(contextFor(event).window,{title:message('Odpri video, zvok ali sliko','Open video, audio or image'),defaultPath:typeof folder==='string'?folder:undefined,properties:['openFile','multiSelections'],filters:[{name:message('Video / zvok / slike','Video / audio / images'),extensions:Object.values(defaults.mediaTypes).flat()},{name:message('Vse datoteke','All files'),extensions:['*']}]});return result.canceled?[]:result.filePaths;});
 async function folder(){if(process.env.VAP_TEST_MODE==='1'&&process.env.VAP_SCREENSHOTS_DIR)return path.resolve(process.env.VAP_SCREENSHOTS_DIR);if(screenshotFolder)return screenshotFolder;screenshotFolder=path.join(app.getPath('pictures'),'Screenshots');if(process.platform==='win32')try{const {stdout}=await exec('powershell.exe',['-NoProfile','-Command',"[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false); $p=(Get-ItemProperty -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders' -ErrorAction SilentlyContinue).'{B7BEDE81-DF94-4682-A7D8-57A52620B86F}'; if ($p) { [Environment]::ExpandEnvironmentVariables($p) }"],{encoding:'utf8',windowsHide:true});if(stdout.trim())screenshotFolder=stdout.trim();}catch{}return screenshotFolder;}
 let screenshotIndex=null,screenshotIndexTime=0;
 async function screenshotFiles(){if(screenshotIndex&&Date.now()-screenshotIndexTime<defaults.extras.screenshotIndexCacheMs)return screenshotIndex;screenshotIndexTime=Date.now();screenshotIndex=(async()=>{const directory=await folder(),entries=await fs.promises.readdir(directory,{withFileTypes:true}).catch(error=>{if(error.code==='ENOENT')return [];throw error;}),files=[];for(const item of entries)if(item.isFile()&&/\.(png|jpe?g|webp)$/i.test(item.name)){const file=path.join(directory,item.name),stat=await fs.promises.stat(file).catch(()=>null);if(stat)files.push({path:file,name:item.name,modified:stat.mtimeMs,stat});}files.sort((a,b)=>b.modified-a.modified||a.name.localeCompare(b.name));return {directory,files};})();return screenshotIndex;}
 app.whenReady().then(()=>folder().catch(()=>{}));
 ipcMain.handle('screenshots',async(event,{offset=0}={})=>{contextFor(event);const {directory,files}=await screenshotFiles(),slice=files.slice(offset,offset+defaults.extras.screenshotPageSize);return {folder:directory,total:files.length,nextOffset:offset+slice.length,items:slice.map(({stat,...p})=>p)};});
 ipcMain.handle('clipboard-items',async(event)=>{contextFor(event);const snapshot=await gallery.capture({includeRemoved:!!getSettings()?.showRemovedClipboardImages}),{files}=await screenshotFiles();let items=snapshot.items;for(const file of files){if(!items.length)break;if(!await gallery.duplicate(file.path,file.stat,items))continue;const matching=[];for(const item of items)if(await gallery.duplicate(file.path,file.stat,[item]))matching.push(item.hash);if(matching.length)items=items.filter(p=>!matching.includes(p.hash));}return {...snapshot,items:items.map(({hash,width,height,...p})=>p)};});

 ipcMain.handle('screenshot-thumb',async(event,file)=>{contextFor(event);if(path.dirname(path.resolve(file))!==path.resolve(await folder()))throw Error('Invalid screenshot path');const stat=await fs.promises.stat(file),key=file+'\0'+stat.mtimeMs;if(!thumbs.has(key)){const image=nativeImage.createFromPath(file);thumbs.set(key,image.isEmpty()?null:image.resize({width:defaults.extras.screenshotThumbWidth}).toDataURL());if(thumbs.size>defaults.extras.screenshotThumbCache)thumbs.delete(thumbs.keys().next().value);}return thumbs.get(key);});
};
