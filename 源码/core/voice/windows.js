"use strict";
const {spawn,execFile}=require("node:child_process");
const {promisify}=require("node:util");
const {createInterface}=require("node:readline");
const exe=require("node:path").join(__dirname,"lingua-audio.exe");
const failures={3:"microphone_access_denied",4:"device_unavailable",5:"unsupported_format",
  6:"microphone_busy",7:"audio_service_error",9:"shortcut_in_use",10:"shortcut_unavailable"};
const options={windowsHide:true,env:{SystemRoot:process.env.SystemRoot}};
async function devices() {
  try {
    const {stdout}=await promisify(execFile)(exe,["devices"],{...options,timeout:4000});
    return stdout.split(/\r?\n/).filter(Boolean).map(line=>{
      const [flag,id,name]=line.split("\t");
      return {id,name,default:flag==="1"};
    });
  } catch(e) { throw Error(failures[e.code]||"device_list_failed"); }
}
function parseShortcut(value) {
  const keys=value.toLowerCase().split("+");
  const key=keys.pop();
  let mods=0;
  for(const mod of keys) {
    const flag={ctrl:2,shift:4,alt:1,win:8}[mod];
    if (typeof flag!=="number" || mods&flag) throw Error("invalid_shortcut");
    mods|=flag;
  }
  let vk;
  if(/^[a-z0-9]$/.test(key))vk=key.toUpperCase().charCodeAt(0);
  else if(/^f([1-9]|1\d|2[0-4])$/.test(key)&&key!=="f12")vk=111+Number(key.slice(1));
  else vk=new Map([["space",32],["mouse4",5],["mouse5",6]]).get(key);
  if(!vk || ((mods&8)&&["l","d","e","r","tab","space"].includes(key)) ||
      ((mods&1)&&key==="f4") || (mods===2&&key==="space"))throw Error("invalid_shortcut");
  return [String(mods),String(vk)];
}
function run(args,onExit) {
  const p=spawn(exe,args,options);
  p.stdin.on("error",()=>{});
  p.on("error",()=>{});
  let disposed=false;
  const closed=new Promise(resolve=>p.once("close",code=>{
    resolve();
    if (!disposed) onExit(code===0?null:failures[code]||"audio_helper_failed");
  }));
  return {out:p.stdout,closed,stop(){p.stdin.end("stop");},
    dispose(graceful=false){disposed=true;if(p.exitCode===null&&!p.killed){if(graceful)p.stdin.end("stop");else p.kill();}return closed;}};
}
function record({device,rate,maxSeconds},onPcm,onExit) {
  const child=run(["record",device,String(rate),String(maxSeconds)],onExit);
  child.out.on("data",onPcm);
  return child;
}
function bind(shortcut,onKey,onFailure,gameOnly=false) {
  let ready=false,resolveReady,rejectReady;
  const registered=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
  const child=run([gameOnly?"gamekey":"hotkey",...parseShortcut(shortcut)],error=>{
    const code=error||"shortcut_lost";
    if (ready) onFailure(code);
    else rejectReady(Error(code));
  });
  const lines=createInterface({input:child.out});
  lines.on("line",line=>{
    if (line==="ready") {ready=true;resolveReady();}
    if (line==="down"||line==="up"||line==="cancel"||line==="tap-failed")onKey(line);
  });
  const timer=setTimeout(()=>rejectReady(Error("shortcut_timeout")),3000);
  return registered.then(()=>gameOnly?{...child,dispose:()=>child.dispose(true)}:child,error=>{child.dispose();throw error;}).finally(()=>clearTimeout(timer));
}
module.exports={devices,parseShortcut,record,bind};
