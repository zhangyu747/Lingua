"use strict";
// Loaded only in the isolated child test. Never open a microphone or make a cloud request.
const assert=require("node:assert/strict");
const transport=require("../../core/providers/openai");
const {Settings}=require("../../core/voice/settings");
const voice=require("../../core/voice");
const chat=require("../../core/voice/chat");
const {Voice}=voice,{Chat}=chat;
const stub="fixture-voice-only";
transport.requestJson=async(url,key,body,opts)=>{
  assert.equal(url.host,"dashscope.aliyuncs.com");
  assert.equal(key,stub);
  assert.ok(body.translation_options);
  opts.signal?.throwIfAborted();
  if(body.model==="broken")return {status:400,body:"{}"};
  return {status:200,body:JSON.stringify({model:body.model,choices:[{message:{content:"translated "+body.model},finish_reason:"stop"}],
    usage:{prompt_tokens:40,completion_tokens:10,total_tokens:50}})};
};
const vault=require("../../core/desktop/secrets");
vault.encode=value=>{
  if(value.aliyun?.apiKey){
    assert.equal(value.aliyun.apiKey,stub);
    return {aliyun:{protectedKey:"fixture-blob"}};
  }
  return value;
};
vault.decode=value=>{
  if(value.aliyun?.protectedKey==="fixture-blob")return {aliyun:{apiKey:stub}};
  return value;
};
const save=Settings.prototype.save;
Settings.prototype.save=function(p){
  process.env.LINGUA_VAULT="fixture";
  try{return save.call(this,p);}finally{delete process.env.LINGUA_VAULT;}
};
let onKey,active;
const audio={
  async bind(k,cb){onKey=cb;return {dispose(){onKey=null;}};},
  record(opts,write,stop){write(Buffer.alloc(32000));return {stop(){stop(null);},dispose(){}};}
};
voice.Voice=class extends Voice{
  constructor(options){
    super(options,audio,(cfg,signal,events)=>{
      const expected=cfg.provider==="aliyun"?stub:"fixture-deepseek";
      return {write(){},end(){if(cfg.key!==expected)events.fail("wrong_key");
        else events.final("这是一条语音测试消息",{durationMs:1000});}};
    });
  }
};
chat.Chat=class extends Chat{
  constructor(...args){super(...args);active=this;}
};
process.on("message",async item=>{
  if(item.pulse)active.pulse(item.pulse);
  if(item.speak){onKey("down");onKey("up");}
  setImmediate(()=>process.send({armed:!!onKey}));
});
