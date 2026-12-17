"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {chatLayout, freeSlot} = require("../core/desktop/mod_compat");
const tmp = path.resolve(__dirname, "../../临时");
fs.mkdirSync(tmp, {recursive:true});
const root = fs.mkdtempSync(path.join(tmp, "mod-"));
function fixture(name, dir, stem, version=2) {
  const header = Buffer.alloc(version === 1 ? 12 : 28);
  header.writeUInt32LE(0x55aa1234);
  header.writeUInt32LE(version,4);
  const entry = Buffer.alloc(18);
  entry.writeUInt16LE(0xffff,16);
  const tree = Buffer.concat([Buffer.from("vxml_c\0panorama/layout\0other\0"),entry,
    Buffer.from("\0"+dir+"\0"+stem+"\0"),entry,Buffer.alloc(3)]);
  header.writeUInt32LE(tree.length,8);
  const file=path.join(root,name);
  fs.writeFileSync(file,Buffer.concat([header,tree]));
  return file;
}
test("聊天布局按完整资源路径判断",()=>{
  assert.equal(chatLayout(fixture("foreign","panorama/other","chat")),false);
  assert.equal(chatLayout(fixture("hud","panorama/layout","hudchat",1)),true);
  assert.equal(chatLayout(fixture("chat","Panorama/Layout","Chat")),true);
  assert.equal(chatLayout(path.resolve(__dirname,"../../本机资源/07-final/pak01_dir.vpk")),true);
});
test("损坏的目录树不能判断为安全",()=>{
  const file=path.join(root,"bad");
  fs.writeFileSync(file,fs.readFileSync(fixture("ok","panorama/layout","chat")).subarray(0,32));
  assert.equal(chatLayout(file),null);
});
test("避开已占用、分卷及管理器保留的编号，无空位时停止",()=>{
  assert.equal(freeSlot(root,["pak01_dir.vpk","pak02_000.vpk","650634_pak03_dir.vpk"]),path.join(root,"pak04_dir.vpk"));
  assert.equal(freeSlot(root,Array.from({length:99},(_,i)=>"pak"+(i+1)+"_dir.vpk")),null);
});
