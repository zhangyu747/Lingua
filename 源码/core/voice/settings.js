"use strict";
const fs=require("node:fs"), path=require("node:path");
const secrets=require("../desktop/secrets");
const {writeFileAtomic}=require("../config");
const {presets}=require("./adapters");

const defaults={
  enabled:false, independentAliyun:false, provider:"aliyun", device:"", hotkey:"Ctrl+F9",
  maxSeconds:30, timeoutMs:12000,
  aliyunModel:presets[0], aliyunProtocol:"dashscope-duplex", vocabularyId:"", useHeroVocabulary:false,
  translationModel:"qwen-mt-flash", customModel:"", baseUrl:"", language:"zh", prompt:"", customRate:16000
};
function read(file) {
  if (!fs.existsSync(file)) return {};
  try { return JSON.parse(fs.readFileSync(file,"utf8")); }
  catch { throw Error("invalid_settings_file"); }
}
function deepKey(file) {
  try {
    const {openai}=read(file);
    if (new URL(openai.baseUrl).origin==="https://api.deepseek.com") {
      const key=secrets.decode({openai}).openai.apiKey;
      if(key)return key;
    }
  } catch {}
  throw Error("deepseek_key_unavailable");
}
function validateUrl(raw) {
  if (!raw) return "";
  try {
    const u=new URL(raw);
    const local=u.protocol==="http:"&&["localhost","127.0.0.1","[::1]"].includes(u.hostname);
    if ((u.protocol==="https:"||local) && !u.username&&!u.password&&!u.search&&!u.hash)
      return u.href.replace(/\/+$/,"");
  } catch {}
  throw Error("invalid_base_url");
}
function apply(previous,patch) {
  const next={};
  for(const [key,def] of Object.entries(defaults)) {
    const value=Object.hasOwn(patch,key)?patch[key]:previous[key]??def;
    if (typeof value!==typeof def || (typeof value==="string" && (value.length>1024 || value.includes("\0"))))
      throw Error("invalid_setting");
    next[key]=typeof value==="string"?value.trim():value;
  }
  if (!["aliyun","deepseek","custom"].includes(next.provider)) throw Error("unsupported_provider");
  if (!Number.isInteger(next.maxSeconds)||next.maxSeconds<1||next.maxSeconds>60 ||
      !Number.isInteger(next.timeoutMs)||next.timeoutMs<1000||next.timeoutMs>30000 ||
      ![8000,16000,24000,44100,48000].includes(next.customRate)) throw Error("invalid_audio_limits");
  if(!next.aliyunModel || next.aliyunProtocol!=="dashscope-duplex") throw Error("unsupported_protocol");
  if(next.aliyunModel!==previous.aliyunModel && !presets.includes(next.aliyunModel) &&
      !Object.hasOwn(patch,"aliyunProtocol"))throw Error("select_protocol");
  if(next.aliyunModel!==previous.aliyunModel && !Object.hasOwn(patch,"vocabularyId"))next.vocabularyId="";
  next.baseUrl=validateUrl(next.baseUrl);
  return next;
}

class Settings {
  constructor(dir,translationFile) {
    fs.mkdirSync(dir,{recursive:true});
    this.file=path.join(dir,"voice.json");
    this.translationFile=translationFile;
    const saved=read(this.file);
    this.options=apply(defaults,saved);
    this.keys={};
    for(const id of ["aliyun","speechCustom","speechAliyun"]) {
      if (saved[id]?.protectedKey) this.keys[id]={protectedKey:saved[id].protectedKey};
    }
  }
  view() {
    return {...this.options,hasVoiceKey:!!this.keys.speechAliyun,hasAliyunKey:!!this.keys.aliyun,hasCustomKey:!!this.keys.speechCustom,
      presets:[...presets],protocols:["dashscope-duplex"],deepseekModel:"tools/asr",
      deepseekModelEditable:false,translationProtocol:"qwen-mt",
      translationPresets:[...require("../providers/aliyun").models],cloudAudioNotice:"主动开始识别即会把麦克风音频上传至所选服务商。"};
  }
  save(patch) {
    if(!patch || typeof patch!=="object")throw Error("invalid_setting");
    if(Object.hasOwn(patch,"deepseekModel"))throw Error("deepseek_model_fixed");
    const options=apply(this.options,patch);
    if(options.translationModel&&!/^[\w./:+-]{1,120}$/.test(options.translationModel))throw Error("invalid_translation_model");
    if (options.translationModel!==this.options.translationModel &&
        options.translationModel && !require("../providers/aliyun").models.includes(options.translationModel) &&
        patch.translationProtocol!=="qwen-mt")throw Error("select_translation_protocol");
    if(Object.hasOwn(patch,"translationProtocol") && patch.translationProtocol!=="qwen-mt")throw Error("unsupported_translation_protocol");
    const keys={...this.keys};
    if(options.baseUrl!==this.options.baseUrl)delete keys.speechCustom;
    for(const [field,id] of [["aliyunKey","aliyun"],["customKey","speechCustom"],["voiceAliyunKey","speechAliyun"]]){
      if(!Object.hasOwn(patch,field))continue;
      if (patch[field]===null){delete keys[id];continue;}
      if(typeof patch[field]!=="string" || !/^[!-~]{1,4096}$/.test(patch[field])) throw Error("invalid_key");
      if(!process.env.LINGUA_VAULT)throw Error("vault_required");
      const sealed=secrets.encode({[id]:{apiKey:patch[field]}});
      if(!sealed[id].protectedKey)throw Error("vault_required");
      keys[id]={protectedKey:sealed[id].protectedKey};
    }
    writeFileAtomic(this.file,JSON.stringify({...options,...keys}));
    this.keys=keys;
    this.options=options;
    return this.view();
  }
  key(id) {
    if (!this.keys[id]) return "";
    return secrets.decode({[id]:{...this.keys[id]}})[id].apiKey;
  }
  // Internal capability for the next stage. Never return through public IPC.
  translation() {
    return {key:this.key("aliyun"),model:this.options.translationModel};
  }
  recognition() {
    const o=this.options;
    if (!o.enabled) throw Error("voice_disabled");
    const common={provider:o.provider,rate:16000,maxSeconds:o.maxSeconds,timeoutMs:o.timeoutMs};
    if(o.provider==="deepseek")return {...common,key:deepKey(this.translationFile),model:"tools/asr"};
    if(o.provider==="custom") {
      if(!o.baseUrl||!o.customModel)throw Error("custom_not_configured");
      return {...common,rate:o.customRate,model:o.customModel,key:this.key("speechCustom"),
        baseUrl:o.baseUrl,prompt:o.prompt,language:o.language};
    }
    const key=this.key(o.independentAliyun?"speechAliyun":"aliyun");
    if(!key)throw Error("aliyun_key_unavailable");
    let vocabulary;
    if(o.useHeroVocabulary && o.aliyunModel==="qwen-audio-3.1-asr-flash-streaming") {
      const {entries}=require("../../config/terminology.local.json");
      vocabulary=Object.fromEntries(entries.filter(e=>e.category==="hero"&&e.zh).map(e=>[e.zh,2]));
    }
    return {...common,key,model:o.aliyunModel,vocabularyId:o.vocabularyId,vocabulary};
  }
}
module.exports={Settings,deepKey,read};
