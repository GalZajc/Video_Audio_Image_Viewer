'use strict';
Object.assign(actions,{copyImage:'Kopiraj sliko / trenutni kader',ocr:'Prepoznaj in označi besedilo'});Object.assign(englishActions,{copyImage:'Copy image / current video frame',ocr:'Recognize and select text'});
let ocrSession=null,ocrGeneration=0,copyTimer,copyBusy=false,screenshotObserver=null;
const openMenu=document.createElement('dialog');openMenu.id='openMenu';openMenu.className='smallDialog';openMenu.innerHTML='<div class="dialogTitle" data-sl="Odpri datoteko" data-en="Open file"></div><div class="openColumns"><div class="openLocations"><div id="openChoices"></div><div class="hint" data-sl="Zadnje uporabljene mape" data-en="Recent folders"></div><div id="openRecent"></div></div><div class="screenshotColumn"><div data-sl="Posnetki zaslona — najnovejši najprej" data-en="Screenshots — newest first"></div><div id="screenshotFolder" class="hint"></div><div id="screenshotGrid"></div></div><div class="clipboardColumn"><div data-sl="Odložišče" data-en="Clipboard"></div><div id="clipboardStatus" class="hint"></div><div id="clipboardGrid"></div></div></div>';document.body.append(openMenu);FolderUI.closeButton(openMenu);
openMenu.addEventListener('cancel',e=>{e.preventDefault();openMenu.close();});openMenu.addEventListener('click',e=>{if(e.target===openMenu){const b=openMenu.getBoundingClientRect();if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)openMenu.close();}});
const ocrOverlay=document.createElement('div');ocrOverlay.id='ocrOverlay';ocrOverlay.hidden=true;ocrOverlay.innerHTML='<canvas id="ocrCanvas"></canvas><div id="ocrWords"></div><progress id="ocrProgress" hidden></progress><div id="ocrStatus"></div>';stage.append(ocrOverlay);
for(const type of ['pointerdown','pointermove','pointerup','click','dblclick','wheel'])ocrOverlay.addEventListener(type,e=>e.stopPropagation());
const moveHandle=document.createElement('span');moveHandle.id='textMoveHandle';moveHandle.title='';$('inlineText').append(moveHandle);let textMove=null;
moveHandle.addEventListener('pointerdown',e=>{if(stroke?.kind!=='text'||e.button!==0)return;e.preventDefault();e.stopPropagation();textMove={pointer:e.pointerId,point:point(e),x:stroke.x,y:stroke.y};moveHandle.setPointerCapture(e.pointerId);});moveHandle.addEventListener('pointermove',e=>{if(!textMove||stroke?.kind!=='text')return;e.stopPropagation();const p=point(e);stroke.x=textMove.x+p.x-textMove.point.x;stroke.y=textMove.y+p.y-textMove.point.y;layoutInlineText();});for(const type of ['pointerup','pointercancel'])moveHandle.addEventListener(type,e=>{e.stopPropagation();textMove=null;if(moveHandle.hasPointerCapture(e.pointerId))moveHandle.releasePointerCapture(e.pointerId);});
function matchingTextCursor(kind,angle,color){const paths={move:'M2 12h20M2 12l4-4M2 12l4 4M22 12l-4-4M22 12l-4 4M12 2v20M12 2l-4 4M12 2l4 4M12 22l-4-4M12 22l4-4',text:'M12 3v18M8 3h8M8 21h8'};return 'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><g transform="rotate('+angle+' 12 12)" fill="none" stroke="'+color+'" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[kind]+'"/></g></svg>');}
let textBackdropFrame=0;function rotateTextCursor(angle,color){return 'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><g transform="rotate('+angle+' 12 12)" fill="none" stroke="'+color+'" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 16A8 8 0 1 1 20 8M20 8v-5M20 8h-5"/></g></svg>');}
const extrasTextLayout=layoutInlineText;layoutInlineText=function(){extrasTextLayout();if(stroke?.kind!=='text'||$('inlineText').hidden)return;const scale=rect().scale,box=$('inlineText');box.style.setProperty('--text-color',stroke.color);box.style.borderColor=stroke.color;$('inlineTextContent').style.borderColor=stroke.color;for(const id of ['textMoveHandle','textWidthHandle','textRotateHandle']){const h=$(id);h.style.background=stroke.color;h.style.width=h.style.height=10/scale+'px';}moveHandle.style.left=(stroke.boxWidth/2-5/scale)+'px';moveHandle.style.top=(stroke.boxHeight/2-5/scale)+'px';const transform=new DOMMatrix(getComputedStyle(box).transform),angle=Math.atan2(transform.b,transform.a)*180/Math.PI;$('textWidthHandle').style.cursor='url("'+resizeCursor(angle,stroke.color)+'") 12 12, ew-resize';$('textRotateHandle').style.cursor='url("'+rotateTextCursor(angle,stroke.color)+'") 12 12, crosshair';moveHandle.style.cursor='url("'+matchingTextCursor('move',angle,stroke.color)+'") 12 12, move';$('inlineTextContent').style.cursor='url("'+matchingTextCursor('text',angle,stroke.color)+'") 12 12, text';if(!textBackdropFrame)textBackdropFrame=requestAnimationFrame(()=>{textBackdropFrame=0;if(pixelRaster)pixelRaster.stamp=null;renderRaster();});};
function resizeCursor(angle,color){return 'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><g transform="rotate('+angle+' 12 12)" fill="none" stroke="'+color+'" stroke-width="2"><path d="M3 12h18M3 12l4-4M3 12l4 4M21 12l-4-4M21 12l-4 4"/></g></svg>');}
function imageSelection(tab){
 const s=tab.state,selection={crop:s.crop,cropSpace:s.cropSpace,rotation:s.rotation,flipX:s.flipX,flipY:s.flipY};
 if(s.drawings.length&&s.drawingsVisible!==false){
  selection.annotationRaster=drawingRaster(tab);
  const b=annotationBounds(tab);
  selection.annotationOffset={x:b.x,y:b.y};
 }
 return selection;
}
async function clipboardHistoryPreview(tab,selection){
 const {width,height}=tab.meta,maxPixels=config.extras.clipboardHistoryMaxPixels;
 if(!tab.meta.isImage||width*height<=maxPixels||selection.crop||selection.rotation||
    selection.flipX||selection.flipY||selection.annotationRaster)return;
 const scale=Math.sqrt(maxPixels/(width*height)),canvas=document.createElement('canvas');
 canvas.width=Math.max(1,Math.floor(width*scale));canvas.height=Math.max(1,Math.floor(height*scale));
 const ctx=canvas.getContext('2d');ctx.imageSmoothingQuality='high';
 ctx.drawImage($('image'),0,0,canvas.width,canvas.height);
 const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
 canvas.width=canvas.height=1;
 if(png)selection.historyPreview=await png.arrayBuffer();
}
async function clipboardSnapshot(tab,selection){
 const source=tab.meta.isImage?$('image'):stepBitmap()||video;
 const canvas=document.createElement('canvas');
 canvas.width=tab.meta.width;canvas.height=tab.meta.height;
 canvas.getContext('2d').drawImage(source,0,0,canvas.width,canvas.height);
 const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
 canvas.width=canvas.height=1;
 // Very large stills can be decoded from disk without sending a giant IPC message.
 if(tab.meta.isImage&&tab.meta.videoCodec!=='svg'&&(!png||png.size>config.extras.clipboardMaxBytes))return;
 if(!png)throw Error(tr('Slike ni mogoče zajeti.','Unable to capture the image.'));
 selection.sourceRaster=await png.arrayBuffer();
}
const copyFlashOverlay=document.createElement('canvas');
copyFlashOverlay.id='copyFlashOverlay';stage.append(copyFlashOverlay);
const copySpinner=document.createElement('span');
copySpinner.id='copySpinner';copySpinner.role='status';copySpinner.hidden=true;stage.append(copySpinner);
let copyFlash=null;
function paintCopyFlash(){
 const r=rect();
 copyFlashOverlay.width=stage.clientWidth;copyFlashOverlay.height=stage.clientHeight;
 const tab=current();
 if(!r||tab!==copyFlash?.tab||epoch!==copyFlash.epoch||
    tab.state.rotation!==copyFlash.selection.rotation||
    tab.state.flipX!==copyFlash.selection.flipX||tab.state.flipY!==copyFlash.selection.flipY)return;
 const ctx=copyFlashOverlay.getContext('2d'),crop=copyFlash.crop;
 ctx.fillStyle=config.extras.copyFlashColor;ctx.globalAlpha=config.extras.copyFlashOpacity;
 if(crop&&copyFlash.selection.cropSpace==='rotated'){
  ctx.fillRect(r.cx-r.bw*r.scale/2+crop.xmin*r.scale,r.cy-r.bh*r.scale/2+crop.ymin*r.scale,
    (crop.xmax-crop.xmin)*r.scale,(crop.ymax-crop.ymin)*r.scale);
  return;
 }
 const {xmin=0,ymin=0,xmax=r.w,ymax=r.h}=crop||{};
 const points=[[xmin,ymin],[xmax,ymin],[xmax,ymax],[xmin,ymax]].map(([x,y])=>Visual.toScreen(r,{x,y}));
 ctx.beginPath();points.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.closePath();ctx.fill();
}
async function copyCurrentImage(){
 const tab=current();
 if(!tab||tab.meta.isAudio||!loaded||copyBusy||!tab.meta.isImage&&video.readyState<2&&!stepBitmap())return;
 copyBusy=true;
 const stamp=epoch,s=tab.state,r=rect(),crop=s.crop&&C.clampCrop(s.crop,s.cropSpace==='rotated'?r.bw:r.w,s.cropSpace==='rotated'?r.bh:r.h);
 copyFlash={tab,epoch:stamp,selection:{rotation:s.rotation,flipX:s.flipX,flipY:s.flipY,cropSpace:s.cropSpace},crop};
 paintCopyFlash();document.body.classList.add('copyFlash');clearTimeout(copyTimer);
 copyTimer=setTimeout(()=>{
  document.body.classList.remove('copyFlash');copyFlash=null;
  if(copyBusy&&epoch===stamp){
   copySpinner.setAttribute('aria-label',tr('Kopiranje slike','Copying image'));copySpinner.hidden=false;
  }
 },config.extras.copyFlashMs);
 try{
  // Paint before encoding a still. Video capture starts immediately to preserve the frame on screen.
  if(tab.meta.isImage)await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  if(stamp!==epoch)return;
  if(stroke?.kind==='text')finishInlineText();else if(stroke)commitStroke();
  const selection=imageSelection(tab);
  await Promise.all([
   clipboardHistoryPreview(tab,selection),
   !tab.meta.isImage||tab.meta.videoCodec!=='png'||selection.annotationRaster?clipboardSnapshot(tab,selection):null
  ]);
  await window.player.copyImage({id:tab.meta.id,selection});
 }catch(e){showError(e);}finally{copyBusy=false;copySpinner.hidden=true;}
}

let openMenuGeneration=0,clipboardMenuGeneration=0;
function galleryCard(item){const b=document.createElement('button');b.className='screenshotChoice';b.dataset.path=item.path;b.title=item.path;const img=document.createElement('img'),label=document.createElement('span');img.alt=item.source==='clipboard'?item.removed?tr('Prej kopirano','Previously copied'):tr('Odložišče','Clipboard'):item.name;label.textContent=img.alt;b.append(img,label);b.onclick=()=>{openMenu.close();openFiles([item.path]).then(()=>{if(item.source==='clipboard'){current().state.displayName=img.alt;renderTabs();persistSoon();}}).catch(showError);};if(item.thumbnail)img.src=item.thumbnail;else screenshotObserver.observe(b);return b;}
async function showOpenMenu(){if(ocrSession)closeOcr();const generation=++openMenuGeneration,locations=await window.player.openLocations(current()?.meta.id);if(generation!==openMenuGeneration)return;const labels={source:tr('Mapa izvirne datoteke','Source folder'),downloads:tr('Prenosi','Downloads'),video:tr('Videoposnetki','Videos'),audio:tr('Glasba','Music'),image:tr('Slike','Pictures')};$('openChoices').replaceChildren();$('openRecent').replaceChildren();const row=(parent,item,label)=>{const b=document.createElement('button');b.className='folderChoice';b.title=item.path;FolderUI.decorate(b,item.key,label,item.path);b.onclick=async()=>{openMenu.close();try{const files=await window.player.openAt(item.path);if(files.length)await openFiles(files);}catch(e){showError(e);}};parent.append(b);};for(const item of locations.choices)row($('openChoices'),item,labels[item.key]);for(const path of locations.recent)row($('openRecent'),{path},path.split(/[\\/]/).at(-1));localize();$('screenshotGrid').replaceChildren();$('screenshotFolder').textContent='';openMenu.showModal();document.activeElement?.blur();loadClipboard(generation).catch(showError);await loadScreenshots(0,generation);}
async function loadScreenshots(offset,generation=openMenuGeneration){const data=await window.player.screenshots({offset});if(!openMenu.open||generation!==openMenuGeneration)return;$('screenshotFolder').textContent=data.folder;const grid=$('screenshotGrid');screenshotObserver||=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){const item=entry.target;screenshotObserver.unobserve(item);window.player.screenshotThumb(item.dataset.path).then(src=>{if(src&&item.isConnected)item.querySelector('img').src=src;}).catch(showError);}},{root:grid,rootMargin:'100px'});for(const item of data.items)grid.append(galleryCard(item));if(!data.total){const e=document.createElement('p');e.textContent=tr('Ni shranjenih posnetkov zaslona.','No saved screenshots.');grid.append(e);}if(data.nextOffset<data.total){const more=document.createElement('div');more.className='screenshotMore';more.textContent=tr('Nalaganje …','Loading …');grid.append(more);const watcher=new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting)){watcher.disconnect();more.remove();if(generation===openMenuGeneration)loadScreenshots(data.nextOffset,generation).catch(showError);}},{root:grid});watcher.observe(more);}}
async function loadClipboard(generation=openMenuGeneration){const request=++clipboardMenuGeneration,grid=$('clipboardGrid');grid.replaceChildren();$('clipboardStatus').textContent=tr('Nalaganje …','Loading …');const data=await window.player.clipboardItems();if(!openMenu.open||generation!==openMenuGeneration||request!==clipboardMenuGeneration)return;grid.replaceChildren();for(const item of data.items)grid.append(galleryCard(item));$('clipboardStatus').textContent=data.historyStatus==='ClipboardHistoryDisabled'?tr('Zgodovina Windows je izklopljena.','Windows history is disabled.'):data.historyStatus==='AccessDenied'?tr('Windows je zavrnil dostop do zgodovine.','Windows denied history access.'):data.items.length?'':tr('Ni slik zunaj mape posnetkov zaslona.','No images outside the screenshots folder.');}
openMenu.addEventListener('close',()=>{if(openMenu.open)return;openMenuGeneration++;clipboardMenuGeneration++;screenshotObserver?.disconnect();screenshotObserver=null;});window.addEventListener('focus',()=>{if(openMenu.open)loadClipboard().catch(showError);});

async function startOcr(){const tab=current();if(!tab||!loaded||tab.meta.isAudio)return;if(ocrSession){closeOcr();return;}if(!tab.meta.isImage&&!video.paused){toast(tr('Za OCR ustavi predvajanje.','Pause playback for OCR.'));return;}const generation=++ocrGeneration;ocrSession={tab,loading:true,focus:document.activeElement};$('ocrProgress').hidden=false;$('ocrProgress').max=1;$('ocrProgress').value=0;ocrOverlay.hidden=false;document.body.classList.add('ocrMode');$('ocrWords').replaceChildren();$('ocrStatus').textContent=tr('Prepoznavanje besedila …','Recognizing text …');const source=tab.meta.isImage?$('image'):video,canvas=document.createElement('canvas');canvas.width=tab.meta.width;canvas.height=tab.meta.height;canvas.getContext('2d').drawImage(source,0,0,canvas.width,canvas.height);ocrSession.image=canvas;paintOcr();syncFloatingTools();try{const request=tab.meta.isImage?{raster:imageRaster()}:{id:tab.meta.id,time:await ocrFrameTime(tab)};if(generation!==ocrGeneration)return;request.requestId=generation;const result=await window.player.ocr(request);if(generation!==ocrGeneration)return;ocrSession.result=result;ocrSession.loading=false;$('ocrProgress').hidden=true;if(result.raster){const img=new Image();img.src=result.raster;await img.decode();if(generation!==ocrGeneration)return;ocrSession.image=img;}paintOcr();$('ocrStatus').textContent=result.lines.length?tr('Označi besedilo · Ctrl+C kopira · Esc zapre','Select text · Ctrl+C copies · Esc closes'):tr('Besedilo ni zaznano · Esc zapre','No text detected · Esc closes');}catch(e){if(generation!==ocrGeneration)return;closeOcr();showError(e);}}
async function ocrFrameTime(tab){const time=seekTarget??video.currentTime;if(seekTarget===null&&Math.abs(tab.state.frameTime-time)<=1/(tab.meta.fps||30)+1e-6)return tab.state.frameTime;return (await window.player.frame({id:tab.meta.id,time})).time;}
function closeOcr(){++ocrGeneration;const previousFocus=ocrSession?.focus;ocrSession=null;ocrOverlay.hidden=true;$('ocrProgress').hidden=true;document.body.classList.remove('ocrMode');$('ocrWords').replaceChildren();getSelection()?.removeAllRanges();if(previousFocus?.isConnected)previousFocus.focus({preventScroll:true});syncFloatingTools(true);}
function paintOcr(){
 const session=ocrSession;if(!session?.image)return;
 const sw=stage.clientWidth,sh=stage.clientHeight,stamp=session.paintStamp;
 if(stamp&&stamp.image===session.image&&stamp.result===session.result&&stamp.sw===sw&&stamp.sh===sh)return;
 session.paintStamp={image:session.image,result:session.result,sw,sh};
 const width=session.result?.width||session.tab.meta.width,height=session.result?.height||session.tab.meta.height,scale=Math.min(sw/width,sh/height),x=(sw-width*scale)/2,y=(sh-height*scale)/2,canvas=$('ocrCanvas');canvas.width=sw;canvas.height=sh;
 const ctx=canvas.getContext('2d');ctx.fillStyle=config.extras.ocrBackground;ctx.fillRect(0,0,sw,sh);ctx.drawImage(session.image,x,y,width*scale,height*scale);ctx.fillStyle='rgba(0,0,0,'+config.extras.ocrDimOpacity+')';ctx.fillRect(x,y,width*scale,height*scale);
 const fragment=document.createDocumentFragment();ctx.save();ctx.beginPath();ctx.font='100px Arial';let count=0;
 for(const line of session.result?.lines||[]){
  const lineNode=document.createElement('div');
  for(const word of line.words){
   const polygon=word.polygon||[{x:word.x,y:word.y},{x:word.x+word.width,y:word.y},{x:word.x+word.width,y:word.y+word.height},{x:word.x,y:word.y+word.height}];
   polygon.forEach((p,i)=>i?ctx.lineTo(x+p.x*scale,y+p.y*scale):ctx.moveTo(x+p.x*scale,y+p.y*scale));ctx.closePath();count++;
   const p=polygon[0],w=Math.hypot(polygon[1].x-p.x,polygon[1].y-p.y)*scale,h=Math.hypot(polygon[3].x-p.x,polygon[3].y-p.y)*scale,a=Math.atan2(polygon[1].y-p.y,polygon[1].x-p.x)*180/Math.PI,node=document.createElement('span');
   node.textContent=word.text+' ';node.style.left=x+p.x*scale+'px';node.style.top=y+p.y*scale+'px';node.style.fontSize=h+'px';node.style.cursor='url("'+matchingTextCursor('text',a,config.extras.ocrCursorColor)+'") 12 12, text';node.style.transform='rotate('+a+'deg) scaleX('+(w/Math.max(1,ctx.measureText(word.text).width*h/100))+')';lineNode.append(node);
  }
  fragment.append(lineNode);
 }
 // Restore all native word polygons with ONE clipped image draw, rather than
 // redrawing the full screenshot separately for every word.
 if(count){ctx.clip();ctx.drawImage(session.image,x,y,width*scale,height*scale);}ctx.restore();$('ocrWords').replaceChildren(fragment);
}

const extrasLayout=layout;layout=function(){extrasLayout();if(ocrSession)paintOcr();if(document.body.classList.contains('copyFlash'))paintCopyFlash();};
const extrasFloating=syncFloatingTools;syncFloatingTools=function(claim=false,commit=false){if(ocrSession){window.player.drawingToolsSync({visible:false,options:drawingOptions,language:settings.language,scale:rect()?.scale||1,shortcuts:settings.shortcuts,tabId:current()?.state.instanceId,claim,commit});return;}extrasFloating(claim,commit);};
const extrasRun=runAction;runAction=function(action){if(action==='copyImage')return copyCurrentImage();if(action==='ocr')return startOcr();if(action==='open')return showOpenMenu().catch(showError);return extrasRun(action);};const extrasClose=closeTopPanel;closeTopPanel=function(){if(ocrSession){closeOcr();return true;}if(openMenu.open){openMenu.close();return true;}return extrasClose();};
document.addEventListener('keydown',e=>{if(!config)return;if(ocrSession){if(e.code==='Escape'){e.preventDefault();e.stopImmediatePropagation();closeOcr();return;}if(e.ctrlKey&&!e.shiftKey&&e.code==='KeyC'){e.preventDefault();e.stopImmediatePropagation();const selection=getSelection();if(selection?.rangeCount&&$('ocrWords').contains(selection.anchorNode)&&$('ocrWords').contains(selection.focusNode))window.player.copyText(selection.toString()).catch(showError);return;}if(e.ctrlKey&&e.code==='KeyA'){e.preventDefault();e.stopImmediatePropagation();const range=document.createRange();range.selectNodeContents($('ocrWords'));getSelection().removeAllRanges();getSelection().addRange(range);return;}if(C.shortcut(e)===settings.shortcuts.ocr){e.preventDefault();if(!e.repeat)closeOcr();}e.stopImmediatePropagation();if(e.ctrlKey||e.metaKey)e.preventDefault();return;}if(openMenu.open){if(e.code==='Escape'){e.preventDefault();e.stopImmediatePropagation();openMenu.close();}else e.stopImmediatePropagation();return;}},true);
const extrasActivate=activate;activate=function(index){if(ocrSession)closeOcr();copySpinner.hidden=true;return extrasActivate(index);};
const extrasLocalize=localize;localize=function(){extrasLocalize();$('textMoveHandle').title=tr('Premakni besedilo','Move text');$('textRotateHandle').title=tr('Vrti besedilo','Rotate text');$('textWidthHandle').title=tr('Spremeni širino besedila','Resize text width');for(const e of document.querySelectorAll('[data-label-sl]')){const label=e.querySelector('.parameterHeader span');if(label)label.textContent=e.dataset[settings.language==='en'?'labelEn':'labelSl'];}for(const el of document.querySelectorAll('.tab .x')){el.title=tr('Zapri zavihek','Close tab');el.ariaLabel=tr('Zapri ','Close ')+el.closest('.tab')?._tab?.meta.name;}};

const extrasLabels=localize;localize=function(){extrasLabels();for(const [id,sl,en] of [['settingsButton','Nastavitve','Settings'],['minimize','Pomanjšaj','Minimize'],['maximize','Povečaj','Maximize'],['closeWindow','Zapri','Close'],['timeline','Časovnica','Timeline'],['rotationSlider','Rotacija','Rotation'],['inlineTextContent','Besedilo na sliki','Text on image'],['textBold','Krepko','Bold'],['textItalic','Ležeče','Italic'],['eraserPreview','Predogled radiranja','Eraser preview'],['backgroundColor','Barva ozadja','Background color'],['fontFamily','Pisava','Font'],['colorMode','Barvni prostor','Color space'],['colorUnits','Enote','Units']]){const e=$(id);if(e)e.title=e.ariaLabel=tr(sl,en);}};

const clipboardSettings=renderEditorSettings;renderEditorSettings=function(){clipboardSettings();$('showRemovedClipboardImages').checked=!!settings.showRemovedClipboardImages;};$('showRemovedClipboardImages').onchange=()=>saveSettings({...settings,showRemovedClipboardImages:$('showRemovedClipboardImages').checked});

window.player.onOcrProgress(value=>{if(value.requestId!==ocrGeneration||!ocrSession?.loading)return;const p=$('ocrProgress');if(value.phase==='recognition'){p.removeAttribute('value');$('ocrStatus').textContent=tr('Prepoznavanje besedila …','Recognizing text …');}else{p.value=value.completed/Math.max(1,value.total);$('ocrStatus').textContent=tr('Priprava območij','Preparing regions')+' '+value.completed+'/'+value.total;}});
