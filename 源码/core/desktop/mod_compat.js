"use strict";
const fs = require("node:fs");
const path = require("node:path");

// Inspect only the VPK directory tree. Do not load scripts or unpack contents.
function resourcePaths(file) {
  let fd;
  try {
    fd=fs.openSync(file,"r");
    const header=Buffer.alloc(12), count=fs.readSync(fd,header,0,12,0);
    if(count<4||header.readUInt32LE(0)!==0x55aa1234)return false;
    if(count!==12)return null;
    const version=header.readUInt32LE(4), size=header.readUInt32LE(8);
    if(![1,2].includes(version)||!size||size>8*1024*1024)return null;
    const tree=Buffer.alloc(size);
    if(fs.readSync(fd,tree,0,size,version===1?12:28)!==size)return null;
    let pos=0;
    function field() {
      const end=tree.indexOf(0,pos);
      if(end<0)throw Error("Incomplete VPK tree");
      const value=tree.toString("utf8",pos,end).toLowerCase();
      pos=end+1;
      return value;
    }
    const entries=new Set();
    for(let ext;(ext=field());)for(let dir;(dir=field());)for(let name;(name=field());){
      if(pos+18>size||tree.readUInt16LE(pos+16)!==65535)return null;
      const prefix=dir===" "?"":dir.replaceAll("\\","/")+"/";
      entries.add(prefix+name+(ext===" "?"":"."+ext));
      pos+=18+tree.readUInt16LE(pos+4);
      if(pos>size)return null;
    }
    return entries;
  } catch{return null;}
  finally{if(fd!==undefined)fs.closeSync(fd);}
}
function hasChatLayout(entries) {
  return entries.has("panorama/layout/chat.vxml_c")||entries.has("panorama/layout/hudchat.vxml_c");
}
function chatLayout(file) {
  const entries=resourcePaths(file);
  return entries ? hasChatLayout(entries) : entries;
}
function slotNumber(name) {
  const match=/^(?:\d+_)?pak(\d+)_(?:dir|\d+)\.vpk$/i.exec(name);
  return match ? Number(match[1]) : null;
}
function freeSlot(directory,entries) {
  const occupied=new Set(entries.map(slotNumber));
  for(let n=1;n<=99;n++) {
    if(!occupied.has(n))return path.join(directory,"pak"+String(n).padStart(2,"0")+"_dir.vpk");
  }
  return null;
}

module.exports={chatLayout,resourcePaths,hasChatLayout,freeSlot,slotNumber};
