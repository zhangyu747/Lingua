"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { crc32 } = require("node:zlib");
const { resource } = require("../scripts/vpk-resource");
const root = path.join(__dirname, "..");
const vpk = fs.readFileSync(path.join(root, "release-assets/pak01_dir.vpk"));
const read = f => fs.readFileSync(path.join(root, f), "utf8").replace(/\r\n/g,"\n");

test("发布插件与清理后的聊天脚本、传输层和兼容占位文件一致", () => {
  for (const suffix of ["", "_btipc", "_exp", "_panel", "_i18n"]) {
    const stem = "panorama/scripts/lingua_chat" + suffix;
    const {bytes, crcOffset} = resource(vpk, stem + ".vjs_c");
    assert.equal(crc32(bytes), vpk.readUInt32LE(crcOffset));
    const js = bytes.subarray(bytes.indexOf(suffix === "_btipc" ? "// lingua_chat_btipc.js" : "// Babel")).toString().trimEnd();
    new vm.Script(js);
    assert.equal(js, read("mod/" + stem + ".js").trimEnd());
  }
  for (const marker of ["runExp6734", "expCall(", "watchTypingIndicator", "ctprobe2:", "injectHudTestMessage", "/probe_bit", "function runBtipcEcho"]) {
    assert.equal(vpk.includes(marker), false, marker);
  }
  const bridge = read("core/bridge_server.js");
  for (const route of ["/probe_img", "/probe_bit", "/probe_e", "/redir302", "/rdata", "/probe", "/dim.png"]) {
    assert(!bridge.includes(JSON.stringify(route)),route);
  }
  assert(bridge.includes('"/btipc/dl"') && bridge.includes('"/bridge"'));
});
test("游戏布局依赖顺序及桌面设置入口", () => {
  const core = read("mod/panorama/scripts/lingua_chat.js");
  assert(core.includes("globalThis.LCTOpenWebSettings"));
  for (const layout of ["chat","hudchat"]) {
    const xml = read("mod/panorama/layout/" + layout + ".xml");
    const scripts = Array.from(xml.matchAll(/<include src="s2r:\/\/panorama\/scripts\/(\w+)\.vjs_c"/g), m=>m[1]);
    assert.deepEqual(scripts.slice(-4), ["lingua_chat_btipc","lingua_chat_i18n","lingua_chat","lingua_chat_exp"]);
    assert(!scripts.includes("lingua_chat_panel"));
  }
});
test("旧词典只读取用户短语，保留原文件并跳过自动学习记录", t => {
  const folder = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "lingua-phrases-"));
  t.after(() => fs.rmSync(folder,{recursive:true,force:true}));
  const file = path.join(folder,"dictionary.json");
  const old = JSON.stringify({user:{zh:{"push left":"走左路"},en:{"等我":"wait"}},learned:{zh:{test:"obsolete"}}});
  fs.writeFileSync(file,old);
  const result = require("node:child_process").spawnSync(process.execPath,["-e",`
    const d=require("./core/dictionary"), assert=require("node:assert/strict");
    assert.equal(d.lookup("Push  LEFT!", "zh-CN").translation, "走左路");
    assert.equal(d.lookup("等我","en").translation,"wait");
    for(const key of ["test","good game well played","constructor"]) assert.equal(d.lookup(key,"zh"),null);
    assert.deepEqual(Object.keys(d),["lookup"]);
  `],{cwd:root,env:{...process.env,BABEL_TOWER_CONFIG_DIR:folder,BABEL_TOWER_DESKTOP_TOKEN:"fixture"}});
  assert.equal(result.status,0,result.stderr.toString());
  assert.equal(fs.readFileSync(file,"utf8"),old);
});
