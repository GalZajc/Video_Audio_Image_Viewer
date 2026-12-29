'use strict';
Object.assign(actions,{escapeExpand:'Shift+Esc: povečaj okno do razmerja posnetka'});
englishActions.escapeExpand='Shift+Esc: expand window to the media aspect ratio';
let activeColor=null,colorChanged=null;
let pixelRaster=null;
function prepareRaster(){
  if(pixelRaster)return;
  const canvas=$('raster');
  try{pixelRaster=new PixelRaster(canvas);}
  catch{const replacement=canvas.cloneNode();canvas.replaceWith(replacement);pixelRaster=new CpuPixelRaster(replacement);}
}
function renderRaster(){
  const tab=current(),r=rect();let canvas=$('raster');
  const state=tab?.state;
  const direct=!!(loaded&&r&&!seekStill&&!tab.meta.isImage&&!video.paused&&!state.rotation&&!state.flipX&&!state.flipY&&
    !state.drawActive&&(!state.drawings.length||state.drawingsVisible===false)&&state.view.zoom===1);
  video.classList.toggle('directVideo',direct);
  if(direct){
    video.style.left=r.x+'px';video.style.top=r.y+'px';
    video.style.setProperty('--video-width',r.width+'px');video.style.setProperty('--video-height',r.height+'px');
    canvas.style.display='none';return;
  }
  if(!tab||!r||!loaded){canvas.style.display='none';return;}
  const source=tab.meta.isImage?$('image'):seekStill?.image||stepBitmap()||video;
  if(tab.meta.isImage?!source.complete||!source.naturalWidth:source===video&&video.readyState<2)return;
  prepareRaster();canvas=$('raster');
  if(pixelRaster.gl&&(r.bw>pixelRaster.gl.getParameter(pixelRaster.gl.MAX_TEXTURE_SIZE)||r.bh>pixelRaster.gl.getParameter(pixelRaster.gl.MAX_TEXTURE_SIZE))){const replacement=canvas.cloneNode();canvas.replaceWith(replacement);pixelRaster.gl.getExtension('WEBGL_lose_context')?.loseContext();canvas=replacement;pixelRaster=new CpuPixelRaster(canvas);}
  pixelRaster.draw(source,$('drawingLayer'),r,tab.state,settings.backgroundColor||'#000000ff',tab.state.drawingsVisible!==false);canvas.style.display='block';
}
let choiceQueue=Promise.resolve();
function choose(title,detail,labels,defaultIndex=0){
  const task=choiceQueue.then(()=>new Promise(resolve=>{
    const dialog=$('choiceDialog');$('choiceTitle').textContent=title;$('choiceDetail').textContent=detail;$('choiceButtons').replaceChildren();
    labels.forEach((label,i)=>{const button=document.createElement('button');button.value=String(i);button.textContent=label;$('choiceButtons').append(button);});
    dialog.returnValue='cancel';dialog.addEventListener('close',()=>resolve(dialog.returnValue),{once:true});dialog.showModal();$('choiceButtons').children[defaultIndex]?.focus();
  }));choiceQueue=task.catch(()=>{});return task;
}
window.player.onFileOpenDialog(async({id,options})=>{
  const selected=await choose(options.message,options.detail||'',options.buttons,options.defaultId);
  window.player.fileOpenDialogResult({id,response:selected==='cancel'?options.cancelId:Number(selected)});
});
function effectiveExportKind(tab){return tab.meta.isImage||!tab.meta.isAudio&&tab.state.in&&tab.state.out&&tab.state.in.index===tab.state.out.index?'image':tab.meta.kind;}
function initExportExtras(tab){
  if(!$('exportOpen')){const parent=document.querySelector('.exportSettings'),open=document.createElement('label');open.innerHTML='<input id="exportOpen" type="checkbox"><span data-sl="Po izvozu odpri izrezek" data-en="Open exported file"></span>';parent.append(open);const content=document.createElement('div');content.id='contentChoices';content.innerHTML='<select id="exportContent" hidden><option value="video">video</option><option value="videoOnly">videoOnly</option><option value="audio">audio</option><option value="audioBlack">audioBlack</option></select><label><input name="content" type="radio" value="video" checked><span data-sl="Video" data-en="Video"></span></label><label><input name="content" type="radio" value="audio"><span data-sl="Zvok brez videa" data-en="Audio without video"></span></label><label><input name="content" type="radio" value="videoOnly"><span data-sl="Video brez zvoka" data-en="Video without audio"></span></label>';parent.append(content);
    for(const input of content.querySelectorAll('input'))input.addEventListener('change',async()=>{let mode=input.value;if(mode==='audio'){const choice=await choose(tr('Kako izvozim zvok?','How should audio be exported?'),'', [tr('Zvočna datoteka','Audio file'),tr('Video s črno sliko','Video with black picture')]);if(choice==='cancel'){content.querySelector('[value="video"][type="radio"]').checked=true;mode='video';}else mode=choice==='1'?'audioBlack':'audio';}$('exportContent').value=mode;syncExportFormats();});
  }
  $('exportOpen').checked=settings.openAfterExport!==false;$('exportContent').value='video';document.querySelector('#contentChoices input[value="video"]').checked=true;$('contentChoices').hidden=effectiveExportKind(tab)!=='video';localize();syncExportFormats();
}
function syncExportFormats(){const kind=effectiveExportKind(exportTab),mode=$('exportContent').value;for(const [id,show] of [['exportVideo',kind==='video'&&mode!=='audio'],['exportAudio',kind==='audio'||kind==='video'&&mode==='audio'],['exportImage',kind==='image']])$(id).closest('label').hidden=!show;}
function colorFor(tool=drawingOptions.tool||'line'){if(tool==='line')return drawingOptions;drawingOptions.colors||={};return drawingOptions.colors[tool]||=(Object.fromEntries(['hue','saturation','brightness','alpha','mode','normalized'].map(key=>[key,drawingOptions[key]])));}
function colorString(options){return `rgba(${Visual.hsv(options.hue,options.saturation,options.brightness).map(Math.round).join(',')},${options.alpha})`;}
function penColor(){return colorString(colorFor());}
function renderDrawingMenu(){
  if(!drawingOptions)return;localize();drawingOptions.tool=drawingOptions.tool==='text'?'text':drawingOptions.tool==='eraser'?'eraser':drawingOptions.arrow?(drawingOptions.tool==='arrowOpen'?'arrowOpen':'arrow'):'line';
  for(const [id,key,fallback] of [['penWidth','width',4],['arrowLineWidth','arrowLineWidth',drawingOptions.width],['arrowWidth','arrowWidth',18],['arrowHeight','arrowHeight',24],['eraserWidth','eraserWidth',20],['fontSize','fontSize',24]])$(id).value=drawingOptions[key]||fallback;
  $('fontFamily').value=drawingOptions.font;$('drawTool').value=drawingOptions.tool;$('textOptions').hidden=false;$('arrowOptions').hidden=false;
  for(const row of document.querySelectorAll('.toolRow'))row.classList.toggle('selected',row.dataset.tool===drawingOptions.tool);
  for(const button of document.querySelectorAll('[data-color]'))button.style.background=colorString(colorFor(button.dataset.color));
  $('textBold').classList.toggle('selected',!!drawingOptions.bold);$('textItalic').classList.toggle('selected',!!drawingOptions.italic);$('eraserPreview').classList.toggle('selected',!!drawingOptions.eraserPreview);
}
function openColor(options,changed){activeColor=options;colorChanged=changed;renderColorMenu();$('colorPanel').showModal();}
function changedColor(){if(colorChanged)colorChanged(activeColor);renderDrawingMenu();updateColorPreview();paintWheel();}
function updateColorPreview(){$('colorPreview').style.background=colorString(activeColor||drawingOptions);}
function renderColorMenu(){
  const o=activeColor||drawingOptions;$('colorMode').value=o.mode;$('colorUnits').value=o.normalized?'normalized':'byte';const rgb=Visual.hsv(o.hue,o.saturation,o.brightness),values=o.mode==='rgb'?[...rgb.map(v=>v/255),o.alpha]:[o.hue/360,o.saturation,o.brightness,o.alpha],names=o.mode==='rgb'?['R','G','B','A']:['H','S','V','A'],max=o.normalized?1:255;$('colorSliders').replaceChildren();
  values.forEach((value,i)=>{const row=document.createElement('label'),title=document.createElement('span'),slider=document.createElement('input'),number=document.createElement('input');row.className='colorRow';title.textContent=names[i];slider.type='range';slider.min=0;slider.max=1;slider.step=.001;slider.value=value;number.type='number';number.min=0;number.max=max;number.step=max===1?.001:1;number.value=Math.round(value*max*1000)/1000;const change=v=>{values[i]=C.clamp(v,0,1);if(o.mode==='rgb')[o.hue,o.saturation,o.brightness]=Visual.rgb(...values.slice(0,3).map(v=>v*255));else[o.hue,o.saturation,o.brightness]=[values[0]*360,values[1],values[2]];o.alpha=values[3];slider.value=values[i];number.value=Math.round(values[i]*max*1000)/1000;if(colorChanged)colorChanged(o);updateColorPreview();paintWheel();for(const b of document.querySelectorAll('[data-color]'))b.style.background=colorString(colorFor(b.dataset.color));};slider.oninput=()=>change(Number(slider.value));number.oninput=()=>change(Number(number.value)/max);row.append(title,slider,number);$('colorSliders').append(row);});paintWheel();updateColorPreview();
}
function paintWheel(){
  const o=activeColor||drawingOptions,canvas=$('colorWheel'),ctx=canvas.getContext('2d'),w=canvas.width,r=w/2,data=ctx.createImageData(w,w),rgb=Visual.hsv(o.hue,o.saturation,o.brightness);for(let y=0;y<w;y++)for(let x=0;x<w;x++){const i=(y*w+x)*4;if(o.mode==='rgb')data.data.set([x/(w-1)*255,(1-y/(w-1))*255,rgb[2],255],i);else{const dx=(x-r)/r,dy=(r-y)/r,s=Math.hypot(dx,dy);if(s>1)continue;data.data.set([...Visual.hsv((Math.atan2(dy,dx)*180/Math.PI+360)%360,s,o.brightness),255],i);}}ctx.putImageData(data,0,0);let x,y;if(o.mode==='rgb'){x=rgb[0]/255*(w-1);y=(1-rgb[1]/255)*(w-1);}else{const a=o.hue*Math.PI/180;x=r+Math.cos(a)*r*o.saturation;y=r-Math.sin(a)*r*o.saturation;}ctx.strokeStyle='#111';ctx.lineWidth=3;ctx.beginPath();ctx.arc(x,y,4,0,Math.PI*2);ctx.stroke();ctx.strokeStyle='#fff';ctx.lineWidth=1;ctx.stroke();
}
function pickWheel(event){const o=activeColor||drawingOptions,r=$('colorWheel').getBoundingClientRect();if(o.mode==='rgb'){const rgb=Visual.hsv(o.hue,o.saturation,o.brightness);[o.hue,o.saturation,o.brightness]=Visual.rgb(C.clamp((event.clientX-r.left)/r.width,0,1)*255,C.clamp(1-(event.clientY-r.top)/r.height,0,1)*255,rgb[2]);}else{const dx=(event.clientX-r.left-r.width/2)/(r.width/2),dy=(r.height/2-event.clientY+r.top)/(r.height/2);o.hue=(Math.atan2(dy,dx)*180/Math.PI+360)%360;o.saturation=Math.min(1,Math.hypot(dx,dy));}if(colorChanged)colorChanged(o);renderColorMenu();for(const b of document.querySelectorAll('[data-color]'))b.style.background=colorString(colorFor(b.dataset.color));}
for(const row of document.querySelectorAll('.toolRow'))row.querySelector('.toolIcon').onclick=()=>{if(stroke)commitStroke();drawingOptions.tool=row.dataset.tool;drawingOptions.arrow=['arrow','arrowOpen'].includes(drawingOptions.tool);renderDrawingMenu();};
for(const button of document.querySelectorAll('[data-color]'))button.onclick=()=>openColor(colorFor(button.dataset.color),()=>{renderDrawingMenu();if(button.dataset.color==='text'&&stroke?.kind==='text'){stroke.color=colorString(colorFor('text'));layoutInlineText();}});
for(const [id,key] of [['eraserWidth','eraserWidth'],['arrowLineWidth','arrowLineWidth']])$(id).oninput=()=>drawingOptions[key]=C.clamp(Number($(id).value)||1,.1,10000);
for(const [id,key] of [['colorMode','mode'],['colorUnits','normalized']])$(id).addEventListener('change',event=>{event.stopImmediatePropagation();const o=activeColor||drawingOptions;o[key]=key==='normalized'?$(id).value==='normalized':$(id).value;renderColorMenu();if(colorChanged)colorChanged(o);},true);
$('closeColor').onclick=()=>$('colorPanel').close();$('colorPanel').addEventListener('close',()=>{activeColor=null;colorChanged=null;});
$('backgroundColor').onclick=()=>{const hex=settings.backgroundColor||'#000000ff',rgb=[0,2,4].map(i=>parseInt(hex.slice(i+1,i+3),16)),[hue,saturation,brightness]=Visual.rgb(...rgb);openColor({hue,saturation,brightness,alpha:parseInt(hex.slice(7,9),16)/255,mode:'hsv',normalized:false},o=>{const values=[...Visual.hsv(o.hue,o.saturation,o.brightness),o.alpha*255];const backgroundColor='#'+values.map(v=>Math.round(v).toString(16).padStart(2,'0')).join('');settings.backgroundColor=backgroundColor;$('backgroundColor').style.background=backgroundColor;stage.style.background='#000';renderRaster();window.player.settings({...settings,backgroundColor}).catch(showError);});};
$('maxOpenFiles').onchange=()=>{const value=Number($('maxOpenFiles').value);saveSettings({...settings,maxOpenFiles:Number.isSafeInteger(value)&&value>=1?value:config.preferences.maxOpenFiles});};
function renderEditorSettings(){$('maxOpenFiles').value=settings.maxOpenFiles;for(const id of ['openAfterExport','escapeMaxFit'])$(id).checked=!!settings[id];$('backgroundColor').style.background=settings.backgroundColor;stage.style.background='#000';}
const baseRenderSettings=renderSettings;renderSettings=function(){baseRenderSettings();renderEditorSettings();};
for(const id of ['openAfterExport','escapeMaxFit'])$(id).onchange=()=>saveSettings({...settings,[id]:$(id).checked});
$('rotationValue').onclick=()=>{$('angleInput').value=current().state.rotation;$('rotationInput').returnValue='';$('rotationInput').showModal();$('angleInput').focus();$('angleInput').select();};
$('rotationInput').addEventListener('close',()=>$('rotationSlider').blur());
for(const id of ['colorPanel','choiceDialog'])$(id).addEventListener('click',event=>{if(event.target!==$(id))return;const r=$(id).getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)$(id).close('cancel');});

$('cancelAngle').onclick=()=>$('rotationInput').close('cancel');
for(const [id,key] of [['textBold','bold'],['textItalic','italic'],['eraserPreview','eraserPreview']])$(id).onclick=()=>{drawingOptions[key]=!drawingOptions[key];renderDrawingMenu();if(stroke?.kind==='text'){stroke[key]=drawingOptions[key];layoutInlineText();}};
