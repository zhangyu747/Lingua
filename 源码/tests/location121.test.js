'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {join}=require('node:path');
const fs=require('node:fs'),os=require('node:os');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const manager=join(__dirname,'../installer/manage.cjs');

function fixture(t) {
 const base=fs.mkdtempSync(join(os.tmpdir(),'lingua-location-'));
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const from=join(base,'Source'),to=join(base,'目标 路径');
 fs.mkdirSync(join(from,'runtime/portable-node'),{recursive:true});
 fs.mkdirSync(to);
 const files={};
 fs.copyFileSync(manager,join(from,'runtime/manage.cjs'));
 for(const n of ['lingua-desktop-12.exe','runtime/LinguaSupport.exe','runtime/portable-node/node.exe','runtime/manage.cjs']){
  const f=join(from,n);
  if(!fs.existsSync(f))fs.writeFileSync(f,n);
  files[n]=createHash('sha256').update(fs.readFileSync(f)).digest('hex');
 }
 fs.writeFileSync(join(from,'runtime/files.json'),JSON.stringify(files));
 fs.writeFileSync(join(from,'runtime/lab-12'),'Lingua 12');
 fs.writeFileSync(join(from,'Uninstall.exe'),'test');
 function run(action='stage',target=to,setup=''){
   const opts=[];
   if(setup){
     const mock=join(base,'simulation.cjs');
     fs.writeFileSync(mock,setup);
     opts.push('--require',mock);
   }
   const r=spawnSync(process.execPath,[...opts,join(from,'runtime/manage.cjs'),action,'lab',target],{windowsHide:true});
   return r.status;
 }
 return {base,from,to,run};
}
if(process.platform==='win32'){
 test('move respects independent empty folder, UTF-16 paths and foreign files during rollback',t=>{
   const {from,to,run}=fixture(t);
   assert.equal(run(),0);
   const unrelated=join(to,'other.txt');
   fs.writeFileSync(unrelated,'unchanged');
   assert.equal(run('release-copy'),0);
   assert.deepEqual(fs.readdirSync(to),['other.txt']);
   assert.ok(fs.existsSync(join(from,'Uninstall.exe')));
 });
 test('move rejects source, descendants, occupied folders and directory junctions',t=>{
   const {base,from,to,run}=fixture(t);
   assert.equal(run('stage',from),10);
   const child=join(from,'child');fs.mkdirSync(child);
   assert.equal(run('stage',child),10);
   const link=join(base,'link');fs.symlinkSync(to,link,'junction');
   assert.equal(run('stage',link),10);
   fs.writeFileSync(join(to,'user.txt'),'mine');
   assert.equal(run(),10);
   assert.equal(fs.readFileSync(join(to,'user.txt'),'utf8'),'mine');
 });
 test('move handles low space before copy and interrupted disk writes without losing original',t=>{
   const {from,to,run}=fixture(t);
   assert.equal(run('stage',to,'require("fs").statfsSync=()=>({bavail:0,bsize:4096})'),25);
   assert.deepEqual(fs.readdirSync(to),[]);
   assert.equal(run('stage',to,'const fs=require("fs"),copy=fs.copyFileSync;let n=0;fs.copyFileSync=(...args)=>{if(++n===3)throw Object.assign(Error(),{code:"ENOSPC"});copy(...args)}'),25);
   assert.deepEqual(fs.readdirSync(to),[]);
   assert.ok(fs.existsSync(join(from,'lingua-desktop-12.exe')));
 });
 test('retirement refuses altered copy and mismatched uninstaller',t=>{
   const {to,run}=fixture(t);assert.equal(run(),0);
   fs.writeFileSync(join(to,'Uninstall.exe'),'foreign');
   assert.equal(run('release-copy'),13);
   assert.ok(fs.existsSync(join(to,'lingua-desktop-12.exe')));
 });
}
test('the directory page is present and upgrade never resets to the default directory',()=>{
 const nsis=fs.readFileSync(join(__dirname,'../installer/Lingua.nsi'),'utf8');
 assert.match(nsis,/!insertmacro MUI_PAGE_DIRECTORY/);
 assert.match(nsis,/StrCpy \$INSTDIR \$Old/);
 assert.doesNotMatch(nsis.split('Section "灵语" Main')[1],/StrCpy \$INSTDIR "\$LOCALAPPDATA/);
});

test('manual setup exposes browse even for repairs, only an explicit move can change a verified path',()=>{
 const n=fs.readFileSync(join(__dirname,'../installer/Lingua.nsi'),'utf8');
 const page=n.split('Function DirectoryPage')[1].split('FunctionEnd')[0];
 assert.doesNotMatch(page,/\$Old/);
 assert.match(page,/\$Updating == 1/);
 assert.match(n,/IfSilent invalidRegistration/);
 assert.match(n,/StrCpy \$MoveConfirmed \$INSTDIR/);
 assert.match(n,/StrCpy \$Base \$INSTDIR/);
 assert.match(n,/relocate "\$MoveConfirmed" auto/);
 assert.doesNotMatch(n.split('Section "灵语" Main')[1],/StrCpy \$INSTDIR/);
});
test('moves carry durable data only after shutdown, never on repair or update',()=>{
 const get=f=>fs.readFileSync(join(__dirname,'../installer',f),'utf8');
 const move=get('Relocation.cs'),data=get('UserData.cs');
 assert.match(move,/Within\(to,home\)\|\|Within\(home,to\)/);
 assert.match(move,/if\(!Equal\(home,DataFor\(to\)\)\)data=new UserDataMove/);
 assert.match(move,/Stop\(origin\)[^]*data\.Copy\(prefs,undo\)[^]*StartProgram\(next[^]*signal.WaitOne[^]*ChangeValue\(reg,"InstallLocation"[^]*data.Clean\(true\)/);
 assert.match(move,/undo.Pop\(\)\(\)[^]*data.Clean\(false\)[^]*StartProgram\(Path.Combine\(from/);
 assert.match(data,/EBWebView\\EBWebView\\Default\\Local Storage\\leveldb/);
 for(const name of ['voice.json','voice-usage.json','stats07.json','localhost.sealed','dictionary.json','config.json','terminology.custom.json','installed.json'])assert.ok(data.includes(name));
 assert.doesNotMatch(data,/Scan\("EBWebView"\)|EnumerateFiles\([^)]*AllDirectories/);
 assert.match(get("Lingua.nsi"),/If\} \$MoveConfirmed != ""\s+SetOutPath "\$TEMP"[^]*relocate "\$MoveConfirmed"/);
});
