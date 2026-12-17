'use strict';
// Extract the editable JavaScript actually embedded in the RC VPK. Write new files only.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {resource}=require('./vpk-resource');
const {createHash}=require('node:crypto'),{crc32}=require('node:zlib');
const [mode,dir,out]=process.argv.slice(2);
if(!dir||!['extract','pack'].includes(mode)||(mode==='pack'&&!out))throw Error('extract <dir> | pack <dir> <output.vpk>');
const b=fs.readFileSync(path.join(__dirname,'../../本机资源/07-final/pak01_dir.vpk'));
if(mode==='extract')fs.mkdirSync(dir,{recursive:true});
for(const suffix of ['','_i18n','_exp','_panel','_btipc']){
 const stem='lingua_chat'+suffix,r=resource(b,'panorama/scripts/'+stem+'.vjs_c');
 if(crc32(r.bytes)!==b.readUInt32LE(r.crcOffset))throw Error('CRC '+stem);
 const at=r.bytes.indexOf(suffix==='_btipc'?'// lingua_chat_btipc.js':'// Babel');
 if(at<0)throw Error('script boundary');
 const data=r.bytes.subarray(at),file=path.join(dir,stem+'.js');
 if(mode==='extract'){fs.writeFileSync(file,data,{flag:'wx'});continue}
 const code=fs.readFileSync(file);
 new vm.Script(new TextDecoder('utf-8',{fatal:true}).decode(code));
 if(code.length>data.length)throw Error('Compiled resource capacity exceeded: '+stem);
 data.fill(32);code.copy(data);b.writeUInt32LE(crc32(r.bytes),r.crcOffset);
}
if(mode==='pack'){
 const end=28+b.readUInt32LE(8),pos=end+b.readUInt32LE(12);
 createHash('md5').update(b.subarray(28,end)).digest().copy(b,pos);
 createHash('md5').update(b.subarray(0,pos+32)).digest().copy(b,pos+32);
 fs.writeFileSync(out,b,{flag:'wx'});
}
