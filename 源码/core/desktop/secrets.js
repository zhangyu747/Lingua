"use strict";
const {spawnSync}=require("node:child_process");
const fields=["openai","microsoft","google","deepl","aliyun","speechCustom","speechAliyun"];
const memo=new Map();
function convert(id,value,seal){
  const prior=memo.get(id);
  if(prior && value===(seal?prior.plain:prior.blob))return seal?prior.blob:prior.plain;
  const r=spawnSync(process.env.LINGUA_VAULT,[seal?"--seal":"--unseal"],{
    input:Buffer.from(value,seal?"utf8":"base64"),windowsHide:true,timeout:6000
  });
  if(r.status!==0||!r.stdout?.length)throw Error("credential_protection_failed");
  const output=r.stdout.toString(seal?"base64":"utf8");
  memo.set(id,seal?{plain:value,blob:output}:{plain:output,blob:value});
  return output;
}
function decode(value){
  for(const id of fields){
    const p=value[id];
    if(!p?.protectedKey)continue;
    p.apiKey=convert(id,p.protectedKey,false);
    delete p.protectedKey;
  }
  return value;
}
function encode(value){
  if(!process.env.LINGUA_VAULT)return value;
  const copy={...value};
  for(const id of fields){
    const p=value[id];
    if(p?.apiKey)copy[id]={...p,apiKey:"",protectedKey:convert(id,p.apiKey,true)};
    else memo.delete(id);
  }
  return copy;
}
module.exports={encode,decode};

