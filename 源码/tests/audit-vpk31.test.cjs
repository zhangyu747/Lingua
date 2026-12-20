"use strict";
const {test}=require("node:test"),a=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {setTimeout:sleep}=require("node:timers/promises");
const {createPluginManager}=require("../core/desktop/plugin_manager");
const {resource}=require("../core/desktop/plugin_inventory");
const {fileHash}=require("../core/desktop/plugin_files");
const payload=fs.readFileSync(process.env.LINGUA_TEST_VPK),prior=fs.readFileSync(process.env.LINGUA_PRIOR_VPK);
const fixtureDir=path.resolve(__dirname,"../../临时");
const fix=process.env.EXPECT_FIXED==="1";
function put(file,bytes){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,bytes);return file;}
function vpk(resourcePath,version=2){
 const noExt=resourcePath.slice(0,resourcePath.lastIndexOf(".")),ext=resourcePath.slice(resourcePath.lastIndexOf(".")+1);
 const dir=noExt.slice(0,noExt.lastIndexOf("/")),stem=noExt.slice(noExt.lastIndexOf("/")+1);
 const header=Buffer.alloc(version===1?12:28),entry=Buffer.alloc(18);
 header.writeUInt32LE(0x55aa1234,0);header.writeUInt32LE(version,4);entry.writeUInt16LE(0x7fff,6);entry.writeUInt16LE(0xffff,16);
 const tree=Buffer.concat([Buffer.from([ext,dir,stem,""].join("\0")),entry,Buffer.alloc(3)]);
 header.writeUInt32LE(tree.length,8);
 return Buffer.concat([header,tree]);
}
function setup(){
 const root=fs.mkdtempSync(path.join(fixtureDir,"audit31-case-")),steam=path.join(root,"steam"),game=path.join(steam,"steamapps/common/Deadlock");
 const citadel=path.join(game,"game/citadel"),dir=path.join(citadel,"addons"),profile=path.join(root,"profile");
 const cfg=put(path.join(citadel,"gameinfo.gi"),'"GameInfo"\n{\n SearchPaths\n {\n Game citadel/addons\n Mod citadel\n Write citadel\n Game citadel\n Game core\n }\n}\n');
 const option=put(path.join(steam,"userdata/555/config/localconfig.vdf"),'"UserLocalConfigStore" { "Software" { "Valve" { "Steam" { "apps" { "1422450" { "LaunchOptions" "-condebug -novid" } } } } } }');
 put(path.join(steam,"steam.exe"),"fixture");put(path.join(game,"game/bin/win64/deadlock.exe"),"fixture");
 put(path.join(citadel,"steam.inf"),"ClientVersion=6915\n");
 put(path.join(steam,"steamapps/appmanifest_1422450.acf"),'"AppState" { "appid" "1422450" "installdir" "Deadlock" "buildid" "27542049" }');
 const sandbox={root,steam,gameRunning:false,steamRunning:false,account:"555",resource:put(path.join(root,"resource.vpk"),payload)};
 const api=createPluginManager(profile,sandbox);
 return {root,cfg,option,sandbox,profile,citadel,dir,api,p:(name,data)=>put(path.join(dir,name),data),
  at:name=>path.join(dir,name),rescan:()=>api["plugin.rescan"]()};
}
const preview=(f,action="install")=>f.api["plugin.preview"]({action});
function blocked(f,code,action="install"){
 a.throws(()=>preview(f,action),e=>{console.log("Rejected:",e.code,e.message);return e.code===code;});
}
async function run(f,action="install"){
 const plan=preview(f,action);f.api["plugin."+action]({id:plan.id,confirmed:true});
 for(let i=0;i<300;i++){
  const state=f.api["plugin.progress"]();
  if(state.state!=="running")return {state,plan};
  await sleep(10);
 }
 throw Error("operation timeout");
}
async function ok(f,action="install"){
 const r=await run(f,action);a.equal(r.state.state,"done",JSON.stringify(r.state));return r.plan;
}
function foreign(f,name,res="sounds/items/unrelated.vsnd_c"){return f.p(name,vpk(res));}
const dig=files=>files.map(fileHash);
const assertUnchanged=(files,before)=>a.deepEqual(dig(files),before);
test("foreign valid pak01 is preserved and package goes to pak02",async()=>{
 const f=setup(),retain=[foreign(f,"pak01_dir.vpk"),foreign(f,"pak99_dir.vpk"),foreign(f,"pak02_dir.vpk.bak"),f.cfg,f.option];
 const before=dig(retain),plan=await ok(f),target=f.at("pak02_dir.vpk");
 a.deepEqual(plan.steps.map(s=>[s.kind,s.file]),[["write",target]]);
 a.match(plan.warnings.join(" "),/pak02_dir\.vpk/);a.equal(fileHash(target),resource.sha256);assertUnchanged(retain,before);
 a.equal((await ok(f,"repair")).steps.length,0);
 await ok(f,"uninstall");a.equal(fs.existsSync(target),false);assertUnchanged(retain,before);
});
test("active uppercase, split and DMM name reserve low numbers; near names do not",async()=>{
 const f=setup(),keep=[foreign(f,"PAK01_DIR.VPK"),f.p("pak02_000.vpk","split"),foreign(f,"987_pak03_dir.vpk"),
  foreign(f,"custom-pak04_dir.vpk"),foreign(f,"pak07_dir.vpk"),foreign(f,"pak98_dir.vpk"),f.cfg,f.option];
 const before=dig(keep);
 a.equal(path.basename((await ok(f)).steps[0].file),"pak04_dir.vpk");
 await ok(f,"uninstall");assertUnchanged(keep,before);
});
test("all 99 slots reserved: no changed bytes",()=>{
 const f=setup(),keep=Array.from({length:99},(_,i)=>foreign(f,"pak"+String(i+1).padStart(2,"0")+"_dir.vpk"));
 const before=dig(keep);blocked(f,"mod_conflict");assertUnchanged(keep,before);
});
test("existing HUD/chat collision blocks an otherwise free slot",()=>{
 for(const name of ["chat","hudchat"]){
  const f=setup(),file=foreign(f,"pak01_dir.vpk","Panorama/Layout/"+name+".vxml_c"),before=dig([file]);
  blocked(f,"chat_conflict");a.equal(fs.existsSync(f.at("pak02_dir.vpk")),false);assertUnchanged([file],before);
 }
});
test("unknown-resource collision in exact bundled script, same filename is not required",async()=>{
 const f=setup(),keep=[foreign(f,"pak01_dir.vpk","panorama/scripts/lingua_chat.vjs_c"),f.cfg,f.option],before=dig(keep);
 if(fix){blocked(f,"resource_conflict");a.equal(fs.existsSync(f.at("pak02_dir.vpk")),false);}
 else {const plan=await ok(f);a.equal(path.basename(plan.steps[0].file),"pak02_dir.vpk");console.log("FINDING: overlapping resource was accepted from a distinct archive number");}
 assertUnchanged(keep,before);
});
test("missing owned file migrates from later split and DMM reservations",async()=>{
 for(const reservation of ["pak02_000.vpk","1717_pak02_dir.vpk"]){
  const f=setup(),adjacent=foreign(f,"pak01_dir.vpk");
  await ok(f);const target=f.at("pak02_dir.vpk");fs.unlinkSync(target);
  const other=foreign(f,reservation),keep=[adjacent,other,f.cfg,f.option],before=dig(keep);
  const next=f.at("pak03_dir.vpk"),plan=preview(f,"repair");
  a.deepEqual(plan.steps.map(s=>[s.kind,s.file]),[["write",next]]);
  a.match(plan.warnings.join(" "),/pak02_dir\.vpk.*pak03_dir\.vpk/);
  a.throws(()=>f.api["plugin.repair"]({id:plan.id}),{code:"confirmation_required"});
  a.equal(fs.existsSync(next),false);
  await ok(f,"repair");a.equal(fileHash(next),resource.sha256);a.equal(fs.existsSync(target),false);
  a.equal(f.rescan().installedVpk,next);
  await ok(f,"uninstall");a.equal(fs.existsSync(next),false);assertUnchanged(keep,before);
 }
});
test("owned unchanged version repairs safely: uses exact tracked predecessor, rejects unrelated bytes",async()=>{
 const f=setup(),keep=[foreign(f,"pak01_dir.vpk"),foreign(f,"pak87_dir.vpk"),f.cfg,f.option],before=dig(keep);
 await ok(f);
 const target=f.at("pak02_dir.vpk"),record=path.join(f.profile,"plugin/installed.json");
 fs.writeFileSync(target,payload.subarray(0,512));
 await ok(f,"repair");a.equal(fileHash(target),resource.sha256);
 fs.unlinkSync(target);await ok(f,"repair");a.equal(fileHash(target),resource.sha256);
 const old=JSON.parse(fs.readFileSync(record,"utf8"));
 fs.writeFileSync(target,prior);old.sha256=fileHash(target);old.pluginVersion=process.env.LINGUA_PRIOR_VERSION;
 fs.writeFileSync(record,JSON.stringify(old));
 a.deepEqual((await ok(f,"repair")).steps.map(s=>[s.kind,s.file]),[["write",target]]);
 fs.writeFileSync(target,vpk("sounds/items/unrelated.vsnd_c"));
 const replacement=fileHash(target);
 blocked(f,"ownership_uncertain","uninstall");a.equal(fileHash(target),replacement);
 assertUnchanged(keep,before);
});
test("same slot with a known but untracked Lingua predecessor must not appear owned",async()=>{
 const f=setup();const target=f.at("pak01_dir.vpk");
 await ok(f);fs.writeFileSync(target,prior);const before=fileHash(target);
 if(fix) {
   const status=f.rescan();a.notEqual(status.ownership,"lingua");
   blocked(f,"ownership_uncertain","repair");blocked(f,"ownership_uncertain","uninstall");a.equal(fileHash(target),before);
 } else {
   a.equal(f.rescan().ownership,"lingua");
   const r=await ok(f,"uninstall");a.ok(r.steps.some(s=>s.kind==="delete"&&s.file===target));a.equal(fs.existsSync(target),false);
   console.log("FINDING: uninstall deletes a known VPK whose hash differs from the record");
 }
});
test("plain malformed tree fails closed; foreign files remain identical",()=>{
 const f=setup(),file=f.p("pak09_dir.vpk",vpk("sounds/items/unrelated.vsnd_c").subarray(0,32)),before=fileHash(file);
 blocked(f,"vpk_unreadable");a.equal(fileHash(file),before);
});
test("hard-linked foreign VPK rejected; no writes through link",()=>{
 const f=setup(),p=put(path.join(f.root,"intact.vpk"),vpk("sounds/items/unrelated.vsnd_c"));
 fs.mkdirSync(f.dir,{recursive:true});fs.linkSync(p,f.at("pak01_dir.vpk"));
 const before=dig([p,f.at("pak01_dir.vpk")]);blocked(f,"link_blocked");assertUnchanged([p,f.at("pak01_dir.vpk")],before);
});
test("simulated Windows permission denial rolls transaction back and leaves adjacent files",async()=>{
 const f=setup(),keep=[foreign(f,"pak01_dir.vpk"),foreign(f,"pak89_dir.vpk"),f.cfg,f.option],before=dig(keep);
 f.sandbox.hook=()=>{throw Object.assign(Error("permission denied fixture"),{code:"EACCES"});};
 const r=await run(f);a.equal(r.state.state,"failed");a.equal(r.state.code,"EACCES");a.match(r.state.message,/权限和占用/);
 a.equal(fs.existsSync(f.at("pak02_dir.vpk")),false);assertUnchanged(keep,before);
});

async function lockFile(t,file) {
 const {spawn}=require("node:child_process"),{once}=require("node:events");
 const command="$f=[IO.File]::Open($env:LINGUA_AUDIT_LOCK,'Open','ReadWrite','None');try{[Console]::WriteLine('ready');[void][Console]::ReadLine()}finally{$f.Dispose()}";
 const child=spawn("powershell.exe",["-NoProfile","-NonInteractive","-Command",command],{
  windowsHide:true,env:{...process.env,LINGUA_AUDIT_LOCK:file},stdio:["pipe","pipe","pipe"]
 });
 t.after(()=>child.kill());
 const onOutput=once(child.stdout,"data"),onExit=once(child,"exit");
 const observed=await Promise.race([onOutput,onExit,sleep(1500).then(()=>[])]);
 a.match(String(observed[0]),/ready/);
 return async()=>{child.stdin.end("\n");await onExit;};
}
test("Windows sharing lock on an adjacent VPK is treated as unverified", {skip:process.platform!=="win32"}, async t=>{
 const f=setup(),other=foreign(f,"pak14_dir.vpk"),before=fileHash(other);
 const unlock=await lockFile(t,other);
 blocked(f,"vpk_unreadable");
 a.equal(fs.existsSync(f.at("pak01_dir.vpk")),false);
 await unlock();a.equal(fileHash(other),before);
});
test("Windows sharing lock on the owned target blocks repair and uninstall", {skip:process.platform!=="win32"}, async t=>{
 const f=setup(),near=foreign(f,"pak02_dir.vpk"),target=f.at("pak01_dir.vpk");
 await ok(f);
 const before=dig([near,target]);
 const unlock=await lockFile(t,target);
 blocked(f,"vpk_unreadable","repair");blocked(f,"vpk_unreadable","uninstall");
 await unlock();assertUnchanged([near,target],before);
});

test("ordinary foreign pak01 replacement is preserved and verified owned plugin moves to pak02",async()=>{
 const f=setup(),old=f.at("pak01_dir.vpk"),next=f.at("pak02_dir.vpk");
 await ok(f);foreign(f,"pak01_dir.vpk");
 const keep=[old,f.cfg,f.option],before=dig(keep);
 blocked(f,"slot_occupied","install");blocked(f,"ownership_uncertain","uninstall");
 const p=await ok(f,"repair");
 a.deepEqual(p.steps.map(s=>[s.kind,s.file]),[["write",next]]);
 a.equal(f.rescan().installedVpk,next);
 a.equal((await ok(f,"repair")).steps.length,0);
 await ok(f,"uninstall");assertUnchanged(keep,before);a.equal(fs.existsSync(next),false);
});
test("foreign chat/script conflict in old slot remains a blocker",async()=>{
 for(const [entry,code] of [["panorama/scripts/lingua_chat.vjs_c","resource_conflict"],["panorama/layout/hudchat.vxml_c","chat_conflict"]]){
  const f=setup();await ok(f);const replacement=foreign(f,"pak01_dir.vpk",entry),keep=[replacement,f.cfg,f.option],before=dig(keep);
  blocked(f,code,"repair");assertUnchanged(keep,before);a.equal(fs.existsSync(f.at("pak02_dir.vpk")),false);
 }
});
test("owned file plus reservation removes only exact recorded bytes; next placement stays owned",async()=>{
 const f=setup(),old=f.at("pak01_dir.vpk"),next=f.at("pak02_dir.vpk");await ok(f);
 const keep=[f.p("pak01_000.vpk","foreign split bytes"),foreign(f,"100_pak01_dir.vpk"),f.cfg,f.option],before=dig(keep);
 const p=await ok(f,"repair");
 a.deepEqual(p.steps.map(s=>[s.kind,s.file]),[["delete",old],["write",next]]);
 a.equal(fs.existsSync(old),false);a.equal(fileHash(next),resource.sha256);assertUnchanged(keep,before);
 a.equal(f.rescan().ownership,"lingua");
 await ok(f,"uninstall");a.equal(fs.existsSync(next),false);assertUnchanged(keep,before);
});
test("unidentified old bytes, a second active copy, and no spare refuse relocation",async()=>{
 const f=setup();await ok(f);const old=f.p("pak01_dir.vpk","unidentified bytes");
 const fid=f.p("pak01_000.vpk","foreign split");const before=dig([old,fid]);
 blocked(f,"ownership_uncertain","repair");assertUnchanged([old,fid],before);
 const g=setup();await ok(g);
 const other=g.p("pak08_dir.vpk",payload);const s=g.p("800_pak01_dir.vpk","off");const keep=[g.at("pak01_dir.vpk"),other,s],hashes=dig(keep);
 blocked(g,"mod_conflict","repair");assertUnchanged(keep,hashes);
 const h=setup();await ok(h);
 const all=Array.from({length:99},(_,i)=>foreign(h,"pak"+String(i+1).padStart(2,"0")+"_dir.vpk"));
 const original=dig(all);blocked(h,"no_free_slot","repair");assertUnchanged(all,original);
});
test("changed foreign bytes and new DMM sidecar invalidate confirmed preview",async()=>{
 for(const change of [f=>foreign(f,"pak01_dir.vpk","sounds/items/different.vsnd_c"),f=>f.p("pak02_000.vpk","new split")]){
  const f=setup();await ok(f);foreign(f,"pak01_dir.vpk");
  const plan=preview(f,"repair");await sleep(12);change(f);
  a.throws(()=>f.api["plugin.repair"]({id:plan.id,confirmed:true}),{code:"stale_plan"});
  a.equal(fs.existsSync(f.at("pak02_dir.vpk")),false);
 }
});
test("permission failure or file race after verified deletion rolls back original and preserves foreign writes",async()=>{
 for(const race of [false,true]){
  const f=setup();await ok(f);
  const old=f.at("pak01_dir.vpk"),next=f.at("pak02_dir.vpk"),split=f.p("pak01_000.vpk","existing");
  const before=dig([old,split]);
  f.sandbox.hook=(i,step)=>{
   if(i!==0)return;
   a.equal(step.file,old);
   if(race)foreign(f,"pak02_dir.vpk");
   else throw Object.assign(Error("EACCES safe fixture"),{code:"EACCES"});
  };
  const result=(await run(f,"repair")).state;
  a.equal(result.state,"failed");a.equal(result.code,race?"stale_plan":"EACCES");
  assertUnchanged([old,split],before);
  if(race)a.deepEqual(fs.readFileSync(next),vpk("sounds/items/unrelated.vsnd_c"));
  else a.equal(fs.existsSync(next),false);
  a.equal(fs.existsSync(path.join(f.profile,"plugin/pending.json")),false);
 }
});
test("interruptions after deleting old and after placing new recover exact prior state",async()=>{
 for(const stopAt of [0,1]){
  const f=setup();await ok(f);
  const old=f.at("pak01_dir.vpk"),next=f.at("pak02_dir.vpk"),split=f.p("pak01_000.vpk","existing");
  const keep=[old,split,f.cfg,f.option],before=dig(keep),initial=fs.readFileSync(path.join(f.profile,"plugin/installed.json"));
  const worker=[
   'const [profile,mock,at]=JSON.parse(process.argv[1]);',
   'mock.hook=i=>{if(i===at)process.exit(71)};',
   'const api=require("./core/desktop/plugin_manager").createPluginManager(profile,mock);',
   'const p=api["plugin.preview"]({action:"repair"});api["plugin.repair"]({id:p.id,confirmed:true});'
  ].join("\n");
  const child=require("node:child_process").spawnSync(process.execPath,["-e",worker,JSON.stringify([f.profile,f.sandbox,stopAt])],
   {cwd:path.resolve(__dirname,".."),windowsHide:true});
  a.equal(child.status,71,String(child.stderr));
  a.equal(fs.existsSync(old),false);
  a.equal(fs.existsSync(next),stopAt===1);
  f.api=createPluginManager(f.profile,f.sandbox);
  a.equal(f.api["plugin.status"]().pending,true);
  f.api["plugin.recover"]({confirmed:true});
  assertUnchanged(keep,before);
  a.equal(fs.existsSync(next),false);
  a.deepEqual(fs.readFileSync(path.join(f.profile,"plugin/installed.json")),initial);
  await ok(f,"repair");a.equal(fileHash(next),resource.sha256);
 }
});
test("older owned VPK at a newly reserved slot can move and upgrade in one confirmed transaction",async()=>{
 const f=setup(),old=f.at("pak01_dir.vpk"),next=f.at("pak02_dir.vpk"),rec=path.join(f.profile,"plugin/installed.json");
 await ok(f);fs.writeFileSync(old,prior);
 const previous=JSON.parse(fs.readFileSync(rec));previous.sha256=fileHash(old);previous.pluginVersion=process.env.LINGUA_PRIOR_VERSION;
 fs.writeFileSync(rec,JSON.stringify(previous));const split=f.p("pak01_000.vpk","prior split"),before=fileHash(split);
 await ok(f,"repair");
 a.equal(fs.existsSync(old),false);a.equal(fileHash(split),before);a.equal(fileHash(next),resource.sha256);a.equal(f.rescan().ownership,"lingua");
});

test("late DMM loading-path modification is preserved and verified VPKs roll back",async()=>{
 const f=setup();await ok(f);
 const old=f.at("pak01_dir.vpk"),next=f.at("pak02_dir.vpk"),split=f.p("pak01_000.vpk","existing");
 const keep=[old,split,f.option],before=dig(keep),changed=fs.readFileSync(f.cfg,"utf8")+"// Manager changed config\n";
 f.sandbox.hook=i=>{if(i===1)fs.writeFileSync(f.cfg,changed)};
 const result=(await run(f,"repair")).state;
 a.equal(result.state,"failed");a.equal(result.code,"stale_plan");
 assertUnchanged(keep,before);a.equal(fs.existsSync(next),false);
 a.equal(fs.readFileSync(f.cfg,"utf8"),changed);
 a.equal(fs.existsSync(path.join(f.profile,"plugin/pending.json")),false);
});
test("a concurrent external ownership-record change is not overwritten even during automatic rollback",async()=>{
 const f=setup();await ok(f);
 const old=f.at("pak01_dir.vpk"),next=f.at("pak02_dir.vpk"),split=f.p("pak01_000.vpk","existing");
 const rec=path.join(f.profile,"plugin/installed.json"),before=fileHash(split);
 const external={...JSON.parse(fs.readFileSync(rec,"utf8")),externalNote:"changed"};
 f.sandbox.hook=i=>{if(i===0)fs.writeFileSync(rec,JSON.stringify(external))};
 const state=(await run(f,"repair")).state;
 a.equal(state.state,"failed");a.equal(state.code,"recovery_conflict");
 a.deepEqual(JSON.parse(fs.readFileSync(rec,"utf8")),external);a.equal(fileHash(split),before);
 a.equal(fs.existsSync(next),false);a.equal(fs.existsSync(old),false);
 a.equal(fs.existsSync(path.join(f.profile,"plugin/pending.json")),true);
});
