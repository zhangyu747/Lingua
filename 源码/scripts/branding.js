const fs=require("fs"),{createHash}=require("crypto"),{crc32}=require("zlib");
const {resource}=require('./patch_terminology_vpk');
const hints={
 panelTitle:['灵语设置','Lingua settings'],
 btnHint:['请在灵语桌面客户端设置','Use Lingua on your desktop.'],
 bridgeDmmHint:['请打开灵语，启动翻译服务。','Start the service in Lingua.'],
 errBridgeNotRunning:['请在灵语首页启动翻译服务。','Start translation in Lingua.'],
 errBridgeNav:['请检查灵语的本地加密通道。','Check local HTTPS in Lingua.'],
 updateAvailable:['灵语版本 ','Lingua version '],
 updateHint:['请核对版本','Check version']
};
function label(s){
 for(const [key,[zh,en]] of Object.entries(hints))s=s.replace(new RegExp('^  '+key+': [^\\r\\n]+','m'),'  '+key+': { zh: "'+zh+'", en: "'+en+'" },');
 return s.replace(/const DMM_HINT = "[^"]+";/,'const DMM_HINT = "请在灵语首页启动翻译服务";')
 .replace('请先启动 core/bridge_server.js(或 StartDeadlock.bat)','请在灵语首页启动翻译服务')
 .replace('every session, run ','every session, open ')
 .replace('scripts\\\\gen_bridge_cert.ps1 -Trust','Lingua setup')
 .replace(/ +\["bridge-abs", "F:\/BabelTower\/logs\/bridge.log"\]/,'')
 .replace(/ +\["file-abs", "file:.*win.ini"\],/,'')
 .replace('scripts\\gen_bridge_cert.ps1 生成','灵语向导配置').replace('已跑 gen_bridge_cert.ps1 -Trust','已在灵语向导授权')
 .replace('网页 /tr 显示桥配置','桌面端显示配置').replace('拦住网页修正','拦住桌面修正');
}
function branding(input){
 const b=Buffer.from(input);
 for(const name of ['lingua_chat','lingua_chat_i18n','lingua_chat_exp','lingua_chat_panel']){
  const r=resource(b,'panorama/scripts/'+name+'.vjs_c');
  const start=r.bytes.indexOf('// Babel');if(start<0)throw Error(name);
  const sub=r.bytes.subarray(start);
  const text=label(new TextDecoder('utf-8',{fatal:true}).decode(sub));
  new (require('vm').Script)(text);
  if(Buffer.byteLength(text)>sub.length)throw Error(name);
  sub.fill(32);Buffer.from(text).copy(sub);
  b.writeUInt32LE(crc32(r.bytes),r.crcOffset);
 }
 const end=28+b.readUInt32LE(8),pos=end+b.readUInt32LE(12);
 createHash('md5').update(b.subarray(28,end)).digest().copy(b,pos);
 createHash('md5').update(b.subarray(0,pos+32)).digest().copy(b,pos+32);
 return b;
}
module.exports={label,branding};
