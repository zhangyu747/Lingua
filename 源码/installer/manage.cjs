'use strict';
// NSIS passes only fixed flags, selected paths and the prior per-user registered path.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const {join,resolve,dirname}=path;
const [action,mode,selected,previous,removePlugin,removeSettings,removeHistory]=process.argv.slice(2);
const lab=mode==='lab', marker=lab?'lab-12':'deployed-12', exe='lingua-desktop-12.exe';
const source=dirname(__dirname), target=resolve(selected);
const registered=previous && action!=='release-copy'?resolve(previous):null;
const old=registered && fs.existsSync(registered) ? registered :
  fs.existsSync(join(target,'runtime',marker)) ? target : null;
const defaultHome=join(process.env.LOCALAPPDATA,lab?'local.lingua.desktop12-lab':'local.lingua.desktop12');
function dataRoot(){
 if(action!=='install' && action!=='uninstall')return defaultHome;
 const result=spawnSync(join(__dirname,'LinguaSupport.exe'),['data-root',mode],{windowsHide:true,encoding:'utf8',timeout:10000});
 if(result.status!==0||!path.isAbsolute(result.stdout))throw Error('profile_unavailable');
 return result.stdout;
}
const home=dataRoot();
const conf=join(home,'profile/config'), manifest='runtime/files.json';
const hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const fail=(code=10)=>{throw Object.assign(Error('setup'),{exit:code})};
const same=(a,b)=>resolve(a).toLowerCase()===resolve(b).toLowerCase();
function guard(p){
 for(let f=resolve(p);;f=dirname(f)){
  let s=fs.lstatSync(f,{throwIfNoEntry:false});
  if(s&&(s.isSymbolicLink()||s.isFile()&&s.nlink!==1))fail();
  if(f===dirname(f))break;
 }
}
function checkDir(p){
 guard(p);
 if(p.slice(3).split('\\').some(part=>/[. ]$|[<>"|?*\x00-\x1f]/.test(part) ||
   /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))fail();
 if(!/^[A-Za-z]:\\/.test(p)||p.length>168||p.length<4||p.includes(':',2)||p.includes('"')||
  [home,defaultHome,process.env.SystemRoot,process.env.USERPROFILE,process.env.LOCALAPPDATA].some(x=>same(p,x)||x.toLowerCase().startsWith(p.toLowerCase()+'\\'))||
  [home,defaultHome].some(x=>p.toLowerCase().startsWith(x.toLowerCase()+'\\'))||/\\(steamapps|windows)(\\|$)/i.test(p))fail();
}
const tagPrefix=lab?'lab-':'deployed-';
const legacy=old && [11,10].find(n=>fs.existsSync(join(old,'runtime',tagPrefix+n)));
const oldExe=legacy?'lingua-desktop-'+legacy+'.exe':exe;
function inventory(root,installed,prior11=false,repair=false){
 const main=prior11?oldExe:exe,tag=prior11?tagPrefix+legacy:marker;
 const file=join(root,manifest);
 guard(file);
 const files=JSON.parse(fs.readFileSync(file));
 if(!files[main]||!files['runtime/portable-node/node.exe']||!files['runtime/LinguaSupport.exe'])fail();
 for(const [name,h] of Object.entries(files)){
  if(!/^(lingua-desktop-1[012]\.exe|runtime\/[-a-z0-9_.\/]+)$/i.test(name)||name.split('/').includes('..'))fail();
  const f=join(root,name);guard(f);
  if(!fs.existsSync(f)||hash(f)!==h){
   if(!repair || !Object.hasOwn(incoming,name) || incoming[name]!==h)fail(13);
  }
 }
 const list=[...Object.keys(files),manifest];
 if(installed){
  for(const name of ['runtime/'+tag,'Uninstall.exe']){
   guard(join(root,name));if(!fs.statSync(join(root,name)).isFile())fail();list.push(name);
  }
 }
 return list;
}
function run(tool,args,code,timeout=35000){
 const c=spawnSync(tool,args,{windowsHide:true,timeout,stdio:'ignore'});
 if(c.status!==0)fail(code);
}
function stop(root){
 if(!lab && require('./core/desktop/game_status').processRunning()!==false)fail(11);
 run(join(__dirname,'LinguaSupport.exe'),['stop',join(root,oldExe)],12);
}
function erase(root,list,keepRoot=false){
 const dirs=new Set();
 for(const name of list){
  const file=join(root,name);guard(file);fs.unlinkSync(file);
  for(let p=dirname(file);p!==root;p=dirname(p))dirs.add(p);
 }
 for(const dir of [...dirs].sort((a,b)=>b.length-a.length).concat(keepRoot?[]:[root])){
  if(!fs.readdirSync(dir).length)fs.rmdirSync(dir);
 }
}
// Move only the installed inventory. Never enumerate unrelated files for deletion.
function verifyPair(other, list) {
 const mirror=inventory(other,true);
 if(mirror.length!==list.length || list.some(n=>!mirror.includes(n)||hash(join(source,n))!==hash(join(other,n))))fail(13);
}
function checkSeparate() {
 checkDir(source);checkDir(target);
 if([source,target].some((p,i)=>same(p,[source,target][1-i]) ||
   p.toLowerCase().startsWith([source,target][1-i].toLowerCase()+'\\')))fail();
}
function stage(){
 checkSeparate();
 if(!lab && require('./core/desktop/game_status').processRunning()!==false)fail(11);
 if(!fs.existsSync(target))fs.mkdirSync(target);
 guard(target);
 if(!fs.statSync(target).isDirectory()||fs.readdirSync(target).length)fail(10);
 const list=inventory(source,true);
 const size=list.reduce((v,n)=>v+fs.statSync(join(source,n)).size,0);
 const space=fs.statfsSync(target);
 if(space.bavail*space.bsize<size+1048576)fail(25);
 const copied=[],createdDirs=[];
 try{
  for(const n of list){
   const f=join(target,n);guard(f);
   for(let dir=dirname(f);dir!==target;dir=dirname(dir)){
    if(!fs.existsSync(dir))createdDirs.push(dir);
   }
   if(dirname(f)!==target)fs.mkdirSync(dirname(f),{recursive:true});
   guard(f);
   fs.copyFileSync(join(source,n),f,fs.constants.COPYFILE_EXCL);
   copied.push(n);
  }
  verifyPair(target,list);
 }catch(e){
  for(const n of copied){
   const f=join(target,n);
   try{guard(f);if(hash(f)===hash(join(source,n)))fs.unlinkSync(f);}catch{}
  }
  for(const dir of createdDirs.sort((a,b)=>b.length-a.length)){
   try{guard(dir);fs.rmdirSync(dir);}catch{}
  }
  throw e;
 }
}
async function releaseCopy(){
 checkSeparate();
 if(previous){
  const pid=Number(previous);
  if(!Number.isSafeInteger(pid)||pid<1)fail();
  for(let i=0;i<200;i++){
   try{process.kill(pid,0);}catch(e){if(e.code==='ESRCH')break;throw e;}
   await new Promise(r=>setTimeout(r,100));
   if(i===199)fail(12);
  }
 }
 const list=inventory(source,true);
 verifyPair(target,list);
 // Preserve the selected empty directory on rollback, and any unrelated additions.
 erase(target,list,!previous);
}
function migrate(){
 const src=join(process.env.LOCALAPPDATA,'local.lingua.desktop'+legacy+(lab?'-lab':''));
 guard(src);guard(home);
 if(!fs.existsSync(src))return;
 if(fs.existsSync(join(conf,'config.json')))return false;
 if(fs.existsSync(home)&&fs.readdirSync(home).length)fail(19);
 if(fs.existsSync(home))fs.rmdirSync(home);
 const stage=home+'.migrate-'+crypto.randomUUID();
 fs.mkdirSync(stage);
 function copyTree(from,to){
  guard(from);const st=fs.lstatSync(from);
  if(st.isDirectory()){
   fs.mkdirSync(to,{recursive:true});
   for(const leaf of fs.readdirSync(from))copyTree(join(from,leaf),join(to,leaf));
  }else if(st.isFile()){
   fs.mkdirSync(dirname(to),{recursive:true});
   fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL);
   if(hash(from)!==hash(to))fail(19);
  }else fail(19);
 }
 for(const rel of ['profile/config','profile/tls','EBWebView/Default/Local Storage']){
  if(fs.existsSync(join(src,rel)))copyTree(join(src,rel),join(stage,rel));
 }
 fs.renameSync(stage,home);
 return true;
}
// Windows may keep an executable open briefly after its process exits.
function renameProgram(from,to){
 for(let attempt=0;;attempt++){
  guard(from);guard(to);
  try{fs.renameSync(from,to);return;}
  catch(e){
   if(attempt>=16||!['EBUSY','EPERM','EACCES'].includes(e.code))throw e;
   Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,200);
  }
 }
}
let incoming;
async function updateOwnedPlugin(){
 if(lab || !fs.existsSync(join(conf,'plugin/installed.json')))return;
 guard(join(conf,'plugin/installed.json'));
 process.env.LINGUA_MODE='live';
 const api=require(join(target,'runtime/core/desktop/plugin_manager')).createPluginManager(conf);
 const s=api['plugin.status']();
 if(!s.legacy || s.ownership!=='lingua' || s.running!==false || !s.installedVpk)return;
 const plan=api['plugin.preview']({action:'repair'});
 if(!plan.writable || plan.steps.length!==1 || plan.steps[0].kind!=='write' || !same(plan.steps[0].file,s.installedVpk))return;
 api['plugin.repair']({id:plan.id,confirmed:true});
 let result;
 do{await new Promise(resolve=>setTimeout(resolve,90));result=api['plugin.progress']();}while(result.state==='running');
 if(result.state!=='done')fail(14);
}
async function install(){
 checkDir(target);
 const prior=old&&same(target,old);
 if(!prior&&fs.existsSync(target)&&fs.readdirSync(target).length)fail(10);
 if(old&& !prior && (target.toLowerCase().startsWith(old.toLowerCase()+'\\')||old.toLowerCase().startsWith(target.toLowerCase()+'\\')))fail();
 const list=inventory(source,false);
 incoming=JSON.parse(fs.readFileSync(join(source,manifest)));
 let existing;
 if(old){
  checkDir(old);
  existing=inventory(old,true,legacy,prior&&!legacy);
  existing=existing.filter(name=>fs.existsSync(join(old,name)));
  if(prior&&fs.readdirSync(old,{recursive:true,withFileTypes:true}).some(e=>!e.isDirectory()&&!existing.includes(path.relative(old,join(e.parentPath,e.name)).split(path.sep).join('/'))))fail(13);
 }
 const id=crypto.randomUUID(),temp=target+'.new-'+id,backup=target+'.old-'+id;
 guard(temp);
 fs.mkdirSync(temp,{recursive:true});
 const copiedFiles=[];
 let ready;
 try{
 for(const name of list.concat('Uninstall.exe')){
  const f=join(temp,name);
  fs.mkdirSync(dirname(f),{recursive:true});
  fs.copyFileSync(join(source,name),f,fs.constants.COPYFILE_EXCL);
  copiedFiles.push(name);
 }
 fs.writeFileSync(join(temp,'runtime',marker),'Lingua 12',{flag:'wx'});
 copiedFiles.push('runtime/'+marker);
 ready=inventory(temp,true);
 }catch(e){try{erase(temp,copiedFiles);}catch{}throw e;}
 let moved=false,copied=false;
 try{
  if(old)stop(old);
  if(prior){renameProgram(target,backup);moved=true;}
  else if(fs.existsSync(target))fs.rmdirSync(target);
  if(legacy)copied=migrate();
  renameProgram(temp,target);
  try{inventory(target,true);}catch(e){renameProgram(target,temp);throw e;}
 }catch(e){
  if(moved)renameProgram(backup,target);
  if(copied)fs.renameSync(home,home+'.retained-'+id);
  // Only remove the checked files in this operation's staging directory.
  try{erase(temp,ready);}catch{}
  throw e;
 }
 // Never remove a registered copy from an archive or a nonstandard directory.
 if(prior){
  try{erase(backup,existing);}
  catch{process.exitCode=18;}
 }
 try{await updateOwnedPlugin();}catch{process.exitCode=20;}
}
function removePrivate(p){
 guard(p);
 const s=fs.lstatSync(p,{throwIfNoEntry:false});if(!s)return;
 if(s.isDirectory()){
  for(const f of fs.readdirSync(p))removePrivate(join(p,f));
  fs.rmdirSync(p);
 }else if(s.isFile())fs.unlinkSync(p);else fail();
}
async function removeWebProfile(){
 // WebView2 browser children may finish writing after the host has exited.
 const path=join(home,'EBWebView');
 for(let attempt=0;;attempt++){
  await new Promise(resolve=>setTimeout(resolve,attempt?450:1100));
  try{removePrivate(path);return;}
  catch(e){
   if(attempt>=24||!['EBUSY','EPERM','EACCES','ENOTEMPTY','ENOENT'].includes(e.code))throw e;
  }
 }
}
async function uninstall(){
 checkDir(target);
 if(!same(source,target)||!registered||!same(registered,target))fail();
 inventory(target,true);
 guard(home);guard(conf);
 stop(target);
 if(removePlugin==='1'){
  if(lab)fail(14);
  process.env.LINGUA_MODE='live';
  try{
   const api=require('./core/desktop/plugin_manager').createPluginManager(conf);
   const plan=api['plugin.preview']({action:'uninstall'});
   api['plugin.uninstall']({id:plan.id,confirmed:true});
   let r;
   do{await new Promise(resolve=>setTimeout(resolve,90));r=api['plugin.progress']();}while(r.state==='running');
   if(r.state!=='done')fail(14);
  }catch{fail(14);}
 }
 if(removeSettings==='1')await removeWebProfile();
 if(!lab)run(join(__dirname,'LinguaSupport.exe'),['remove'],15,120000);
 if(removeHistory==='1'){removePrivate(join(conf,'stats07.json'));removePrivate(join(conf,'speech/voice-usage.json'));}
 if(removeSettings==='1'){
  for(const item of ['speech/voice.json','config.json','config.json.tmp','terminology.custom.json','gamenames.json','quickchat.json','dictionary.json','logs'])removePrivate(join(conf,item));
  removePrivate(join(home,'profile/temp'));
  const plug=join(conf,'plugin');guard(plug);
  if(!['installed.json','pending.json'].some(f=>fs.existsSync(join(plug,f))))removePrivate(plug);
 }
 for(const p of [join(conf,'speech'),conf,join(home,'profile'),home])if(fs.existsSync(p)&&!fs.readdirSync(p).length)fs.rmdirSync(p);
}
(async()=>{
 if(!['lab','live'].includes(mode))fail();
 if(action==='install')await install();
 else if(action==='stage')stage();
 else if(action==='release-copy')await releaseCopy();
 else if(action==='uninstall')await uninstall();
 else fail();
})().catch(e=>{process.exitCode=e.exit||({ENOSPC:25,EACCES:26,EPERM:26,EBUSY:27,EEXIST:10}[e.code]||16);});

