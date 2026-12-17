"use strict";

const fs = require("node:fs");
const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");
const { setTimeout: sleep } = require("node:timers/promises");
const { createPluginManager } = require("../core/desktop/plugin_manager");
const { launchOptions, pathRows } = require("../core/desktop/plugin_formats");
const { guard, fileHash } = require("../core/desktop/plugin_files");
const { resource } = require("../core/desktop/plugin_inventory");
const version = path.resolve(__dirname, "../..");
const source = path.join(version, "本机资源", "07-final", resource.file);
function put(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}
const gi = '\ufeff"GameInfo"\r\n{\r\n\tSearchPaths\r\n\t{\r\n\t\t// Other MOD\r\n\t\tGame\t\tcitadel/extra\r\n\t\tGame\t\tcitadel\r\n\t\tGame\t\tcore\r\n\t}\r\n}\r\n';
const vdf = '"UserLocalConfigStore" { "Software" { "Valve" { "Steam" { "apps" {\n"999" { "LaunchOptions" "untouched" }\n"1422450" { "LaunchOptions" "-novid -language schinese" }\n} } } } }';
function fixture() {
  const root = fs.mkdtempSync(path.join(version, "临时", "灵语 安装-"));
  const steam = path.join(root, "模拟 Steam");
  const lib = path.join(root, "其他磁盘 库");
  const game = path.join(lib, "steamapps/common/死锁 Deadlock");
  const citadel = path.join(game, "game/citadel");
  const directory = path.join(citadel, "addons");
  const target = path.join(directory, resource.file);
  const config = path.join(citadel, "gameinfo.gi");
  const options = path.join(steam, "userdata/101/config/localconfig.vdf");
  const other = path.join(steam, "userdata/102/config/localconfig.vdf");
  const manifest = path.join(lib, "steamapps/appmanifest_1422450.acf");
  const profile = path.join(root, "profile");
  const mock = { root, steam, gameRunning: false, steamRunning: false, account: "101", resource: path.join(root, "resource.vpk") };
  put(mock.resource, fs.readFileSync(source));
  put(path.join(steam, "steam.exe"), "fixture");
  put(path.join(steam, "steamapps/libraryfolders.vdf"), '"libraryfolders" { "0" { "path" "' + steam.replaceAll("\\","\\\\") +
    '" } "1" { "path" "' + lib.replaceAll("\\","\\\\") + '" } }');
  put(path.join(game, "game/bin/win64/deadlock.exe"), "fixture");
  put(path.join(citadel, "steam.inf"), "ClientVersion=6909\n");
  put(manifest, '"AppState" { "appid" "1422450" "installdir" "死锁 Deadlock" "buildid" "27303976" }');
  put(config, gi);
  put(options, vdf);
  put(other, vdf);
  put(path.join(profile, "config.json"), '{"provider":"openai"}');
  return { mock, profile, game, root, target, config, options, other, manifest, directory, api: createPluginManager(profile, mock) };
}
async function run(api, action = "install", restore=false) {
  const preview = api["plugin.preview"]({ action, restore });
  api["plugin." + action]({ id: preview.id, confirmed: true });
  for (let i = 0; i < 300; i++) {
    const result = api["plugin.progress"]();
    if (result.state !== "running") return { ...result, steps: preview.steps };
    await sleep(10);
  }
  throw Error("安装操作超时");
}
async function success(api, action) {
  const result = await run(api, action);
  assert.equal(result.state, "done", result.message);
  return result;
}
function blocked(api, code, action = "install") {
  assert.throws(() => api["plugin.preview"]({ action }), { code });
}
test("新安装、多库、中文与空格、二次启动、精确卸载", async () => {
  const f = fixture();
  assert.equal(f.api["game.discover"]().gamePath, f.game);
  assert.equal(f.api["game.select"]({ path: f.game }).status, "not_installed");
  assert.throws(() => f.api["game.select"]({ path: f.root }), { code: "invalid_path" });
  assert.equal((await success(f.api)).steps.length, 4);
  assert.equal(fileHash(f.target), resource.sha256);
  assert.equal(fs.readFileSync(f.other, "utf8"), vdf);
  assert.equal(fs.readFileSync(f.options, "utf8"), vdf.replace("schinese", "schinese -condebug"));
  const api = createPluginManager(f.profile, f.mock);
  assert.equal(api["plugin.status"]().status, "ready");
  assert.equal((await success(api)).steps.length, 1);
  assert.equal((await success(api, "repair")).steps.length, 0);
  assert.equal(api["plugin.version"]().installed, resource.version);
  await success(api, "uninstall");
  assert.equal(fs.existsSync(f.directory), false);
  assert.equal(fs.readFileSync(f.config, "utf8"), gi);
  assert.equal(fs.readFileSync(f.options, "utf8"), vdf);
  assert.equal(fs.readFileSync(path.join(f.profile, "config.json"), "utf8"), '{"provider":"openai"}');
  assert.equal(api["plugin.rescan"]().status, "not_installed");
});
test("已有同版 BabelTower 确认接管、完全移除并保留其他参数", async () => {
  const f = fixture();
  put(f.target, fs.readFileSync(source));
  put(f.options, vdf.replace("-novid", "-condebug -novid"));
  assert.equal(f.api["plugin.rescan"]().ownership, "existing");
  assert.equal((await success(f.api)).steps.length, 2);
  await success(f.api, "uninstall");
  assert.equal(fileHash(f.target), null);
  assert.match(fs.readFileSync(f.options, "utf8"), /-condebug -novid/);
});
test("其他 MOD 共享目录，保留加载顺序、已有启动项和后续编辑", async () => {
  const f = fixture();
  const mod = path.join(f.directory, "pak02_dir.vpk");
  put(mod, "Other addon");
  await success(f.api);
  put(f.config, fs.readFileSync(f.config,"utf8").replace("citadel/extra","citadel/changed"));
  put(f.options, fs.readFileSync(f.options, "utf8").replace("-condebug", "-condebug -high"));
  await success(f.api, "uninstall");
  assert.equal(fs.readFileSync(mod, "utf8"), "Other addon");
  assert.match(fs.readFileSync(f.config,"utf8"), /citadel\/changed[\s\S]*citadel\/addons/);
  assert.match(fs.readFileSync(f.options,"utf8"), /schinese -high/);
});
test("编号耗尽、未知布局、缺失资源与旧版本阻断", () => {
  const f = fixture();
  for(let i=1;i<=99;i++) put(path.join(f.directory,"pak"+String(i).padStart(2,"0")+"_dir.vpk"),"foreign");
  blocked(f.api, "mod_conflict");
  const old = Buffer.from(fs.readFileSync(source));
  old.write("1.2.4", old.indexOf(resource.version));
  const legacy=fixture(); put(legacy.target, old);
  blocked(legacy.api, "plugin_version_mismatch");
  const h = fixture();
  put(h.mock.resource, "invalid");
  blocked(h.api, "resource_invalid");
  const x = fixture();
  put(x.config, "SearchPaths\n{");
  blocked(x.api, "mod_conflict");
});
test("针对缺失、损坏、Steam 还原、参数丢失分别单步修复", async () => {
  const f = fixture();
  await success(f.api);
  fs.unlinkSync(f.target);
  assert.equal(f.api["plugin.rescan"]().status, "vpk_missing");
  assert.equal((await success(f.api,"repair")).steps.length, 1);
  const bytes = fs.readFileSync(f.target);
  bytes[bytes.length - 1] ^= 1;
  put(f.target,bytes);
  assert.equal(f.api["plugin.rescan"]().status, "vpk_corrupt");
  blocked(f.api,"ownership_uncertain","uninstall");
  assert.equal((await success(f.api,"repair")).steps.length, 1);
  put(f.config,gi);
  assert.equal((await success(f.api,"repair")).steps.length, 1);
  put(f.options,vdf);
  assert.equal((await success(f.api,"repair")).steps.length, 1);
  assert.equal(fileHash(f.target),resource.sha256);
  put(f.manifest,fs.readFileSync(f.manifest,"utf8").replace("27303976","99999999"));
  blocked(f.api,"compatibility_unknown","repair");
  blocked(f.api,"compatibility_unknown","uninstall");
});
test("Steam 正在运行、游戏正在运行、账号不明及预览后输入变化", () => {
  const f = fixture();
  f.mock.steamRunning = true;
  blocked(f.api,"close_steam");
  f.mock.gameRunning = true;
  blocked(f.api,"game_running");
  f.mock.steamRunning = f.mock.gameRunning = false;
  const ticket = f.api["plugin.preview"]({action:"install"});
  assert.throws(() => f.api["plugin.install"]({id:ticket.id}),{code:"confirmation_required"});
  put(f.options,vdf.replace("-novid","-high"));
  assert.throws(() => f.api["plugin.install"]({id:ticket.id,confirmed:true}),{code:"stale_plan"});
  f.mock.account = null;
  blocked(f.api,"account_unconfirmed");
});
test("并发拒绝、异常回滚和可重试",async () => {
  const f=fixture();
  f.mock.hook = i => { if(i === 2) throw Object.assign(Error("simulated"),{code:"EACCES"}); };
  const running = run(f.api);
  blocked(f.api,"busy");
  assert.equal((await running).state,"failed");
  assert.equal(fs.existsSync(f.directory),false);
  assert.equal(fs.readFileSync(f.config,"utf8"),gi);
  f.mock.hook = null;
  await success(f.api,"repair");
});
test("子进程写入时意外退出，重启后检测并回滚",async () => {
  const f=fixture();
  const worker = [
    'const [profile,mock]=JSON.parse(process.argv[1]);',
    'mock.hook=i=>{if(i===2)process.exit(71)};',
    'const api=require("./core/desktop/plugin_manager").createPluginManager(profile,mock);',
    'const p=api["plugin.preview"]({action:"install"});api["plugin.install"]({id:p.id,confirmed:true});'
  ].join("\n");
  const child = spawnSync(process.execPath,["-e",worker,JSON.stringify([f.profile,f.mock])],{cwd:path.resolve(__dirname,".."),windowsHide:true});
  assert.equal(child.status,71, String(child.stderr));
  const api=createPluginManager(f.profile,f.mock);
  assert.equal(api["plugin.status"]().pending,true);
  blocked(api,"pending");
  api["plugin.recover"]({confirmed:true});
  assert.equal(fs.readFileSync(f.config,"utf8"),gi);
  assert.equal(fs.existsSync(f.directory),false);
  await success(api);
});
test("开发写入拒绝、模拟目录越界拒绝与多磁盘路径", () => {
  const f=fixture();
  assert.throws(()=>guard("Z:\\Steam\\steamapps\\common\\Deadlock",[f.root]),{code:"outside_scope"});
  assert.throws(()=>f.api["game.select"]({path:path.resolve(f.root,"../../..")}),{code:"outside_scope"});
  const readonly=createPluginManager(path.join(f.root,"readonly"));
  for (const method of ["plugin.install","plugin.repair","plugin.uninstall","plugin.recover"]) {
    assert.throws(()=>readonly[method]({confirmed:true}),{code:"read_only"});
  }
});
test("UTF-16LE、BOM、注释、引号、无 LaunchOptions 与缺失应用节", () => {
  const original=Buffer.from(gi,"utf16le");
  const patch=pathRows(original);
  assert.deepEqual(pathRows(patch.output,patch.added,false,true).output,original);
  for (const base of [vdf.replace('"LaunchOptions" "-novid -language schinese"',""),vdf.replace(/"1422450".+\n/,"")]) {
    const change=launchOptions(Buffer.from(base));
    assert.equal(launchOptions(change.output).present,true);
    assert.equal(launchOptions(change.output,true,change).output.toString(),base);
  }
  assert.equal(launchOptions(Buffer.from(vdf.replace("-novid",'-name \\"x -condebug y\\"'))).present,false);
});

test("记录账号归属，禁止切换账号后移除原账号参数", async () => {
  const f=fixture();
  await success(f.api);
  f.mock.account="102";
  blocked(f.api,"account_unconfirmed","uninstall");
  assert.equal(fs.readFileSync(f.other,"utf8"),vdf);
  assert.match(fs.readFileSync(f.options,"utf8"),/-condebug/);
});
test("路径恢复与游戏更新之间不回写过期备份", async () => {
  const f=fixture();
  f.mock.hook = i => {
    if (i === 2) {
      put(f.config,gi.replace("extra","steam-update"));
      throw Error("external change");
    }
  };
  const failure=await run(f.api);
  assert.equal(failure.code,"recovery_conflict");
  assert.equal(f.api["plugin.status"]().pending,true);
  assert.throws(()=>f.api["plugin.recover"]({confirmed:true}),{code:"recovery_conflict"});
  assert.match(fs.readFileSync(f.config,"utf8"),/steam-update/);
});
test("独立测试根目录拒绝真实游戏路径，安装和恢复均禁止写入", () => {
  const f=fixture();
  const { detectGame } = require("../core/desktop/game_status");
  const real=detectGame({running:()=>false,skipLaunch:true}).gamePath;
  if (real) assert.throws(()=>f.api["game.select"]({path:real}),{code:"outside_scope"});
  const redir=path.resolve(f.root,"不允许的联接");
  const localOnly=path.join(f.root,"模拟 Steam");
  fs.symlinkSync(localOnly,redir,"junction");
  assert.throws(()=>guard(path.join(redir,"new.vpk"),[f.root]),{code:"link_blocked"});
});
test("无参数的多账号只读推断不授权修改，明确登录后可恢复", async () => {
  const f=fixture();
  f.mock.account=null;
  put(path.join(f.mock.steam,"config/loginusers.vdf"),'"users" { "76561197960265829" { "timestamp" "88" } "76561197960265830" { "timestamp" "70" } }');
  assert.equal(f.api["plugin.rescan"]().accountConfirmed,false);
  blocked(f.api,"account_unconfirmed");
  f.mock.account="101";
  f.mock.steamRunning=true;
  blocked(f.api,"close_steam");
  f.mock.steamRunning=false;
  f.mock.account=null;
  await success(f.api);
  assert.equal(fs.readFileSync(f.other,"utf8"),vdf);
});

function setVersion(f, build, client) {
  const manifest = fs.readFileSync(f.manifest, "utf8");
  put(f.manifest, manifest.replace(/"buildid" "\d+"/, '"buildid" "' + build + '"'));
  put(path.join(f.game, "game/citadel/steam.inf"), "ClientVersion=" + client + "\n");
}

test("6913 已有安装和原版配置正确识别，升级不触发游戏写入", async () => {
  const f = fixture();
  await success(f.api);
  const before = [f.target, f.options, f.config].map(fileHash);
  setVersion(f, "27334807", "6913");
  const api = createPluginManager(f.profile, f.mock);
  const status = api["plugin.rescan"]();
  assert.equal(status.status, "ready");
  assert.equal(status.knownBuild, "27334807");
  assert.equal(status.versionChanged, false);
  assert.equal(status.verifiedInGame, false);
  assert.equal(api["plugin.compatibility"]().verifiedInGame, false);
  assert.equal((await success(api, "repair")).steps.length, 0);
  assert.deepEqual([f.target, f.options, f.config].map(fileHash), before);
});

test("6913 新装、丢失和重建、卸载时均应用精确版本检查", async () => {
  const f = fixture();
  setVersion(f, "27334807", "6913");
  assert.equal(f.api["plugin.rescan"]().verifiedInGame, false);
  await success(f.api);
  fs.unlinkSync(f.target);
  assert.equal(f.api["plugin.rescan"]().verifiedInGame, false);
  await success(f.api, "repair");
  assert.equal(f.api["plugin.rescan"]().verifiedInGame, false);
  await success(f.api, "uninstall");
  assert.equal(f.api["plugin.rescan"]().verifiedInGame, false);
});

test("保留 6909，拒绝交叉组合和未来版本，不把损坏包判为已验证", async () => {
  const f = fixture();
  await success(f.api);
  const baseline = f.api["plugin.rescan"]();
  assert.equal(baseline.compatibility, "known");
  assert.equal(baseline.knownBuild, "27303976");
  assert.equal(baseline.verifiedInGame, false);
  for (const [build, client] of [["27303976","6913"],["27334807","6909"],["27334808","6913"],["27334807","6914"]]) {
    setVersion(f,build,client);
    assert.equal(f.api["plugin.rescan"]().compatibility, "unknown");
    for (const action of ["install","repair","uninstall"]) blocked(f.api, "compatibility_unknown", action);
  }
  setVersion(f, "27334807", "6913");
  const data = fs.readFileSync(f.target);
  data[data.length-1] ^= 1;
  put(f.target,data);
  const state = f.api["plugin.rescan"]();
  assert.equal(state.status, "vpk_corrupt");
  assert.equal(state.verifiedInGame, false);
});

test("两个已知版本之间切换也需重新预览", () => {
  const f = fixture();
  const ticket = f.api["plugin.preview"]({action:"install"});
  setVersion(f, "27334807", "6913");
  assert.throws(() => f.api["plugin.install"]({id:ticket.id,confirmed:true}), {code:"stale_plan"});
  assert.equal(fs.existsSync(f.target),false);
});

test('moved game, stale path and missing Steam do not block overview',()=>{
 const f=fixture(),scan=f.api['plugin.rescan'];
 const pref=path.join(f.profile,'plugin','selection.json');
 put(pref,JSON.stringify({game:'broken'}));
 assert.equal(scan().gamePath,f.game);
 assert.throws(()=>f.api['game.select']({path:f.root}),{code:'invalid_path'});
 put(pref,JSON.stringify({game:path.join(f.root,'旧库','steamapps/common/Deadlock')}));
 assert.equal(scan().gamePath,f.game);
 assert.equal(f.api['game.select']({path:f.game}).gamePath,f.game);
 put(f.manifest,'');assert.equal(scan().gamePath,null);
 fs.renameSync(f.mock.steam,path.join(f.root,'Steam offline'));
 assert.equal(scan().steamPath,null);
});

test("外部插件接管须确认，重启可恢复原插件或完全卸载",async()=>{
  const f=fixture();
  put(f.target,fs.readFileSync(source));
  const ticket=f.api["plugin.preview"]({action:"repair"});
  assert.match(ticket.warnings.join(" "),/接管/);
  assert.throws(()=>f.api["plugin.repair"]({id:ticket.id}),{code:"confirmation_required"});
  await success(f.api,"repair");
  const api=createPluginManager(f.profile,f.mock);
  assert.equal(api["plugin.rescan"]().canRestore,true);
  await success(api,"install");
  assert.equal((await run(api,"uninstall",true)).state,"done");
  assert.equal(fileHash(f.target),resource.sha256);
  assert.equal(api["plugin.rescan"]().ownership,"existing");
  await success(api,"uninstall");
  assert.equal(fileHash(f.target),null);
  await success(api);
  assert.equal(api["plugin.rescan"]().ownership,"lingua");
});
test("可识别的非默认槽位不覆盖其他 MOD",async()=>{
  const f=fixture();
  const slot=path.join(f.directory,"pak09_dir.vpk");
  put(f.target,"unrelated");
  put(slot,fs.readFileSync(source));
  await success(f.api);
  assert.equal(f.api["plugin.rescan"]().installedVpk,slot);
  await success(f.api,"uninstall");
  assert.equal(fs.existsSync(slot),false);
  assert.equal(fs.readFileSync(f.target,"utf8"),"unrelated");
});
test("修复可验证的截断，不覆盖同名替换文件",async()=>{
  const f=fixture();
  await success(f.api);
  put(f.target,fs.readFileSync(source).subarray(0,512));
  await success(f.api,"repair");
  assert.equal(fileHash(f.target),resource.sha256);
  put(f.target,"foreign");
  blocked(f.api,"ownership_uncertain","repair");
  blocked(f.api,"ownership_uncertain","uninstall");
});
test("接管和卸载写入异常时回滚，包括卸载清单",async()=>{
  const f=fixture();
  put(f.target,fs.readFileSync(source));
  f.mock.hook=()=>{throw Error("fault")};
  assert.equal((await run(f.api,"repair")).state,"failed");
  assert.equal(f.api["plugin.rescan"]().ownership,"existing");
  f.mock.hook=null;
  await success(f.api);
  f.mock.hook=()=>{throw Error("fault")};
  assert.equal((await run(f.api,"uninstall")).state,"failed");
  assert.equal(f.api["plugin.rescan"]().ownership,"lingua");
  assert.equal(fileHash(f.target),resource.sha256);
});
for(const asset of [process.env.LINGUA_LEGACY_VPK,process.env.LINGUA_BABEL_VPK].filter(Boolean)){
  test("真实归档 VPK 模拟旧记录升级、恢复与完全移除 "+fileHash(asset).slice(0,8),async()=>{
    const f=fixture();
    put(f.target,fs.readFileSync(asset));
    put(f.options,vdf.replace("-novid","-condebug -novid"));
    put(f.config,pathRows(Buffer.from(gi)).output);
    const record=path.join(f.profile,"plugin/installed.json");
    put(record,JSON.stringify({createdVpk:false,game:f.game,target:f.target,sha256:"old",preexisting:{plugin:f.target},addedPaths:[],history:[]}));
    const before=[f.target,f.config,f.options].map(fileHash);
    assert.equal(f.api["plugin.rescan"]().legacy,true);
    await success(f.api,"repair");
    assert.equal(fileHash(f.target),resource.sha256);
    const api=createPluginManager(f.profile,f.mock);
    assert.equal(api["plugin.rescan"]().ownership,"lingua");
    assert.equal((await run(api,"uninstall",true)).state,"done");
    assert.deepEqual([f.target,f.config,f.options].map(fileHash),before);
    await success(api,"uninstall");
    assert.equal(fs.existsSync(record),false);
    await success(api,"install");
    assert.equal(api["plugin.rescan"]().status,"ready");
    await success(api,"uninstall");
    assert.equal(fs.existsSync(f.target),false);
    assert.deepEqual([f.config,f.options].map(fileHash),before.slice(1));
  });
}

function withPaths(rows) {
  return gi.replace("Game\t\tcitadel/extra",rows.join("\r\n\t\t"));
}
test("DMM 重复挂载、非默认 Mod 和 Write、禁用件、占位及修复",async()=>{
  const f=fixture();
  const original=withPaths(["// Deadlock Mod Manager - Start (SearchPaths v2)",
    "Game citadel/addons","Game \"CITADEL\\addons/\"","Mod citadel/custom","Write citadel/custom",
    "// Deadlock Mod Manager (SearchPaths v2) - End"]);
  put(f.config,original);
  const disabled=path.join(f.directory,"650634_pak03_dir.vpk");
  const manifest=path.join(f.directory,".dmm.json");
  put(manifest,'{"mods":{}}');
  put(disabled,fs.readFileSync(source));
  put(f.target,"unrelated");
  put(path.join(f.directory,"pak02_dir.vpk"),"other");
  await success(f.api);
  const slot=path.join(f.directory,"pak04_dir.vpk");
  assert.equal(fileHash(slot),resource.sha256);
  assert.equal(fs.readFileSync(f.config,"utf8"),original);
  fs.unlinkSync(slot);
  const api=createPluginManager(f.profile,f.mock);
  await success(api,"repair");
  assert.equal(fileHash(slot),resource.sha256);
  assert.equal((await success(api,"repair")).steps.length,0);
  await success(api,"uninstall");
  assert.equal(fileHash(slot),null);
  assert.equal(fileHash(disabled),resource.sha256);
  assert.equal(fs.readFileSync(manifest,"utf8"),'{"mods":{}}');
  assert.equal(fs.readFileSync(f.target,"utf8"),"unrelated");
  assert.equal(fs.readFileSync(f.config,"utf8"),original);
});
test("迟挂载只补一次，卸载精确恢复原行",async()=>{
  const f=fixture();
  const original=gi.replace("Game\t\tcore","Game citadel/addons // DMM\r\n\t\tGame core");
  put(f.config,original);
  await success(f.api);
  assert.equal((await success(f.api,"repair")).steps.length,0);
  await success(f.api,"uninstall");
  assert.equal(fs.readFileSync(f.config,"utf8"),original);
});
test("DMM 独立配置、分片、复合角色及切换防误操作",async()=>{
  const f=fixture();
  const original=withPaths(["Game citadel/deadworks_mods","Game citadel/addons/profile_test","Game citadel/addons2/profile_test","Mod+Write citadel"]);
  put(f.config,original);
  const slot=path.join(f.directory,"profile_test",resource.file);
  put(path.join(f.directory,"profile_test",".dmm.json"),"{}");
  put(f.target,"inactive profile");
  await success(f.api);
  assert.equal(fileHash(slot),resource.sha256);
  assert.equal(fs.readFileSync(f.config,"utf8"),original);
  put(f.config,gi);
  blocked(f.api,"record_path_changed","uninstall");
  put(f.config,original);
  const foreign=path.join(path.dirname(f.directory),"addons2/profile_test/pak02_dir.vpk");
  put(foreign,fs.readFileSync(source));
  blocked(f.api,"chat_conflict","repair");
  await success(f.api,"uninstall");
  assert.equal(fileHash(foreign),resource.sha256);
  assert.equal(fs.readFileSync(f.target,"utf8"),"inactive profile");
  assert.equal(fileHash(slot),null);
});
test("DMM 多个配置同时激活时不猜测目标",()=>{
  const f=fixture();
  put(f.config,withPaths(["Game citadel/addons/profile_x","Game citadel/addons/profile_y"]));
  blocked(f.api,"mod_path_conflict");
});
test("DMM 重新排序后凭唯一哈希确认新编号，不改原槽位和清单",async()=>{
  const f=fixture();
  await success(f.api);
  const moved=path.join(f.directory,"pak09_dir.vpk");
  fs.renameSync(f.target,moved);
  put(f.target,"another mod");
  const res=await success(f.api,"repair");
  assert.equal(res.steps[0].kind,"record");
  const api=createPluginManager(f.profile,f.mock);
  assert.equal(api["plugin.rescan"]().status,"ready");
  assert.equal(api["plugin.rescan"]().installedVpk,moved);
  await success(api,"uninstall");
  assert.equal(fs.existsSync(moved),false);
  assert.equal(fs.readFileSync(f.target,"utf8"),"another mod");
});
test("同一插件出现两份时禁止自动重定位",async()=>{
  const f=fixture();
  await success(f.api);
  put(path.join(f.directory,"pak08_dir.vpk"),fs.readFileSync(source));
  blocked(f.api,"mod_conflict","repair");
  blocked(f.api,"mod_conflict","uninstall");
});
