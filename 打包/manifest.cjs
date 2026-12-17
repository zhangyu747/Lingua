const fs=require('node:fs'),path=require('node:path'),hash=f=>require('node:crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const base=path.join(__dirname,'payload');
const root=path.join(base,'runtime'),read=f=>fs.readFileSync(f,'utf8'),write=(p,s)=>fs.writeFileSync(p,s);
const src=path.resolve(__dirname,'../源码/desktop');
const cargo=path.resolve(__dirname,'../构建/cargo/registry/src');
let licenses=read(path.join(src,'src/notices.txt'))+'\n\n',seen=new Set();
function add(folder,label){
 for(const f of fs.readdirSync(folder).filter(f=>/^(LICENSE|COPYING|NOTICE|COPYRIGHT|LICENCE)([._-].*)?$/i.test(f))){
  const file=path.join(folder,f);
  if(!fs.statSync(file).isFile())continue;
  const key=hash(file);if(seen.has(key))continue;
  seen.add(key);licenses+='\n'+label+' / '+f+'\n'+read(file)+'\n';
 }
}
for(const lib of ['@tauri-apps/api','react','react-dom','scheduler'])add(path.join(src,'node_modules',lib),lib);
const beforeRust=seen.size;
const lock=read(path.join(src,'src-tauri/Cargo.lock')).replace(/\r\n/g,'\n');
for(const dir of fs.readdirSync(cargo))for(const file of fs.readdirSync(path.join(cargo,dir))){
 const p=path.join(cargo,dir,file);
 if(!fs.statSync(p).isDirectory())continue;
 const parsed=/^(.+)-(\d+\.\d+\.\d+.*)$/.exec(file);
 if(parsed&&lock.includes('name = "'+parsed[1]+'"\nversion = "'+parsed[2]+'"'))add(p,file);
}
if(seen.size===beforeRust)throw Error('Rust dependency notices missing');
write(path.join(root,'Third-Party.txt'),licenses+'\nNSIS\n'+read(path.join(__dirname,'../工具/nsis/nsis-3.13/COPYING')));
const list={},dirs=new Set();let size=0;
const walk=(r,prefix='')=>{
 for(const f of fs.readdirSync(r)){
  const file=path.join(r,f),n=prefix+f,s=fs.lstatSync(file);
  if(s.isSymbolicLink()||/\.bak|node_modules|\.pfx|\.pem|\.cer|\.key|\.log|\.pdb|\.env|\/tests?\/|\/target\/|stats07.json|\/config.json|\.map$/i.test(n))throw Error(n);
  if(s.isDirectory()){dirs.add(n);walk(file,n+'/');continue;}
  const data=fs.readFileSync(file);
  const secret=[process.env.USERPROFILE,process.env.USERPROFILE?.replaceAll('\\','/')].filter(Boolean);
  for(const pattern of secret)if(data.includes(pattern)||data.includes(Buffer.from(pattern,'utf16le')))throw Error('machine path '+n);
  if(!/\.exe$|\.vpk$/.test(f)&&/(?:sk-[a-zA-Z0-9_-]{28,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?!76561197960265728n)7656119[0-9]{10})/.test(data.toString('utf8')))throw Error('sensitive pattern '+n);
  if(n.endsWith('.json')&&/"apiKey"\s*:\s*"[^"]+"/.test(data.toString()))throw Error('nonempty credential '+n);
  if(n!=='runtime/files.json')list[n]=hash(file);
  size+=s.size;
 }
};
walk(base);
for(const key of ['runtime/core/steam_paths.js','runtime/core/tls_guard.js','runtime/core/sync_data.js','runtime/mod/panorama/scripts/lingua_chat_gamenames_pairs_fallback.js','runtime/mod/panorama/scripts/lingua_chat_quickchat_fallback.js'])if(!list[key])throw Error(key);
if(Object.keys(list).some(k=>k.includes('/web/')||k.endsWith('.html')))throw Error('Unexpected web UI');
write(path.join(root,'files.json'),JSON.stringify(list,null,2));
const line=(cmd,n)=>cmd+' "$INSTDIR\\'+n.replaceAll('/','\\')+'"';
write(path.join(__dirname,'files.nsh'),[...Object.keys(list),'runtime/files.json'].map(f=>line('Delete',f)).concat(
 ['\u0024{If} $Mode == lab',line('Delete','runtime/lab-12'),'\u0024{Else}',line('Delete','runtime/deployed-12'),'\u0024{EndIf}'],
 [...dirs].sort((a,b)=>b.length-a.length).map(n=>line('RMDir',n))).join('\n'));
console.log('files',Object.keys(list).length,'licenses',seen.size,'bytes',size);
