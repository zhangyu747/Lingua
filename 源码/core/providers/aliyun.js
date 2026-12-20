"use strict";
const {requestJson,languageLabel,cleanTranslation}=require("./openai");
const {observeRequest}=require("../desktop/statistics");
const models=["qwen-mt-flash","qwen-mt-lite","qwen-mt-plus"];
const endpoint="https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions";
function language(tag) {
  if(tag==="auto")return tag;
  if(/^zh(-hant|-hk|-tw)$/i.test(tag))return "Traditional Chinese";
  if(/^zh\b/i.test(tag))return "Chinese";
  return languageLabel(tag);
}
function payload(text,{model,sourceLanguage="auto",targetLanguage="zh-Hans",protocol="qwen-mt",terminology=[]}) {
  if(protocol!=="qwen-mt")throw Error("unsupported_translation_protocol");
  if(!model||!/^[\w./:+-]{1,120}$/.test(model))throw Error("invalid_translation_model");
  return {model,messages:[{role:"user",content:text}],
    translation_options:{...(/^zh(?:-Hans|-CN)?$/i.test(targetLanguage)&&/[a-z]/i.test(text)?{domains:"Live Deadlock MOBA team chat. Use terse natural Chinese gamer slang. Colors after tactical verbs denote lanes. Read obvious typos in context, preserve tone and names. Low HP means 残血. Do not add explanations."}:{}),...(terminology.length?{terms:terminology.map(([source,target])=>({source,target}))}:{}),source_lang:language(sourceLanguage),target_lang:language(targetLanguage)}};
}
async function translate(text,options) {
  if(!options.apiKey)throw Error("aliyun_key_unavailable");
  const body=payload(text,options);
  const response=await observeRequest(()=>requestJson(new URL(endpoint),options.apiKey,body,options),options,true);
  if(response.status!==200) {
    const error=({400:"unsupported_model_or_parameters",401:"invalid_key",403:"access_denied",
      404:"unsupported_model",429:"quota_or_rate_limit"})[response.status]||"aliyun_http_"+response.status;
    throw Error(error);
  }
  let choice;
  try {choice=JSON.parse(response.body).choices[0];} catch {throw Error("invalid_aliyun_response");}
  if(choice?.finish_reason && choice.finish_reason!=="stop")throw Error("incomplete_output");
  const content=choice?.message?.content;
  if(typeof content!=="string"||!cleanTranslation(content))throw Error("empty_translation");
  return {translation:cleanTranslation(content),detectedLanguage:null};
}
module.exports={id:"aliyun",label:"阿里云百炼",requiresKey:true,models,translate,payload};
