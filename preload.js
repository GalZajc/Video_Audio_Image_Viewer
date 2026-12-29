'use strict';
const {contextBridge,ipcRenderer,webUtils}=require('electron');
const call=(name,value)=>ipcRenderer.invoke(name,value);
contextBridge.exposeInMainWorld('player',{
  pictureWindow:request=>call('picture-window',request),picture:request=>call('picture',request),streamInfo:id=>call('stream-info',id),
  preparedKnown:id=>call('prepared-known',id),preparedBusy:()=>call('prepared-busy'),preparedFine:id=>call('prepared-fine',id),preparedDecline:id=>call('prepared-declined',id),preparedCreate:request=>call('prepared-create',request),preparedCancel:id=>call('prepared-cancel',id),longestJump:id=>call('longest-jump',id),
  onPreparedProgress:callback=>ipcRenderer.on('prepared-progress',(_event,value)=>callback(value)),
  drawingToolsSync:value=>ipcRenderer.send('drawing-tools-sync',value),onDrawingToolCommand:callback=>ipcRenderer.on('drawing-tool-command',(_event,value)=>callback(value)),
  onDrawingToolsRequest:callback=>ipcRenderer.on('drawing-tools-request',()=>callback()),onDrawingToolsOptions:callback=>ipcRenderer.on('drawing-tools-options',(_event,value)=>callback(value)),
  onTabDragReset:callback=>ipcRenderer.on('tab-drag-reset',()=>callback()),
  copyImage:request=>call('copy-image',request),copyText:text=>call('copy-text',text),ocr:request=>call('recognize-text',request),openLocations:id=>call('open-locations',id),openAt:folder=>call('open-at',folder),clipboardItems:()=>call('clipboard-items'),screenshots:request=>call('screenshots',request),screenshotThumb:file=>call('screenshot-thumb',file),init:()=>call('init'),onTabDragTarget:callback=>ipcRenderer.on('tab-drag-target',(_event,value)=>callback(value)),tabDragTargetPosition:value=>ipcRenderer.send('tab-drag-target-position',value),dragContentReady:()=>ipcRenderer.send('drag-content-ready'),onTabDragPresentation:callback=>ipcRenderer.on('tab-drag-presentation',(_event,value)=>callback(value)), tabDragPreview:value=>ipcRenderer.send('tab-drag-preview',value),moveTab:value=>call('move-tab',value),subtitles:id=>call('subtitles',id),thumbnail:value=>call('thumbnail',value),pickFiles:()=>call('pick-files'),authorizeFiles:files=>call('authorize-files',files),describe:file=>call('describe',file),
  frame:request=>call('frame',request),prepare:(id,reuseVideo)=>ipcRenderer.invoke('prepare',id,reuseVideo),prepareImage:id=>call('prepare-image',id),release:id=>call('release',id),
  reveal:id=>call('reveal',id),settings:value=>call('settings',value),saveSession:value=>call('save-session',value),
  exportFolders:id=>call('export-folders',id),folderFiles:value=>call('folder-files',value),warmFolderNeighbors:value=>ipcRenderer.send('warm-folder-neighbors',value),folderSnapshot:value=>call('folder-snapshot',value),describeExisting:file=>call('describe-existing',file),confirmLeave:()=>call('confirm-leave'),deleteFile:id=>call('delete-file',id),cancelExport:jobId=>call('cancel-export',jobId),export:request=>call('export',request),window:action=>ipcRenderer.send('window',action),
  fullscreen:()=>call('fullscreen'),fitWindow:value=>call('fit-video-window',value),
  filePath:file=>webUtils.getPathForFile(file),
  onTransferredTab:callback=>ipcRenderer.on('receive-tab',(_event,value)=>callback(value)),
  onSettings:callback=>ipcRenderer.on('settings-changed',(_event,value)=>callback(value)),
  onFileOpenDialog:callback=>ipcRenderer.on('file-open-dialog',(_event,request)=>callback(request)),fileOpenDialogResult:value=>ipcRenderer.send('file-open-dialog-result',value),
  onFiles:callback=>ipcRenderer.on('open-files',(_event,files)=>callback(files)),
  onOcrProgress:callback=>ipcRenderer.on('ocr-progress',(_event,event)=>callback(event)),onProgress:callback=>ipcRenderer.on('progress',(_event,event)=>callback(event)),
  onMaximized:callback=>ipcRenderer.on('maximized',(_event,value)=>callback(value)),
  onFullscreen:callback=>ipcRenderer.on('fullscreen',(_event,value)=>callback(value))
});
