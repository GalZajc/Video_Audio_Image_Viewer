'use strict';
// Closing the last window must end the process, also when nothing is left to
// save. A hidden leftover process would swallow every later start.
const {app}=require('electron'),path=require('node:path'),fs=require('node:fs');
const root=path.resolve(__dirname,'..','OUTPUT','quit_validation_'+new Date().toISOString().replace(/[:.]/g,'-'));
fs.mkdirSync(root,{recursive:true});process.env.VAP_ROOT=root;process.env.VAP_TEST_MODE='1';
const {getWindow}=require('../main');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
app.whenReady().then(async()=>{
  while(!getWindow())await pause(30);
  const window=getWindow();
  while(!await window.webContents.executeJavaScript('typeof config!=="undefined"&&!!config'))await pause(30);
  await pause(1500);
  setTimeout(()=>{console.error('The process stayed alive after its last window closed');app.exit(1);},5000);
  // Every write is finished before the hidden spare window has closed.
  fs.promises.writeFile=fs.promises.rename=async()=>{};
  app.on('quit',()=>console.log(JSON.stringify({success:true,root})));
  window.close();
});
