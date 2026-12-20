"use strict";
const table=require("./model-prices.json");
const {day}=require("./history");
const disclaimer="参考价格，不代表实际账单。优惠、免费额度、活动、缓存、地区、套餐及实际计费规则可能影响费用。";
const finite=n=>Number.isFinite(n)&&n>=0;
function validate(input) {
  const {usdCny,fxDate,models={}}=input||{};
  if(usdCny!==undefined&&(!finite(usdCny)||!usdCny||!/^\d{4}-\d\d-\d\d$/.test(fxDate)||!Number.isFinite(Date.parse(fxDate))))throw Error("invalid_exchange_rate");
  const out={usdCny,fxDate:usdCny?fxDate:undefined,models:{}};
  for(const [name,row] of Object.entries(models)){
    if(!/^[\w-]+\/(voice|text)\/[\w./:+-]{1,120}$/.test(name)||!["CNY","USD"].includes(row.currency))throw Error("invalid_price");
    const {unit,currency,input,output,cached,price}=row;
    if(unit==="millionTokens"&&finite(input)&&finite(output)&&(cached===undefined||finite(cached)))
      out.models[name]={unit,currency,input,output,cached};
    else if(["second","hour"].includes(unit)&&finite(price)&&name.includes("/voice/"))
      out.models[name]={unit,currency,price};
    else throw Error("invalid_price");
  }
  return out;
}
function peak(now){
  const d=new Date(now+8*3600000),hour=d.getUTCHours();
  return d.getUTCDay()%6!==0 && !table.holidays.includes(day(now)) &&
    ((hour>=9&&hour<12)||(hour>=14&&hour<18));
}
function match(name,options={},now=Date.now()) {
  const provider=name.split("/")[0];
  let rate=table.models[name];
  if(rate?.alias)rate=table.models[rate.alias];
  const manual=options.models?.[name];
  if(manual)return {...manual,ceilSeconds:rate?.ceilSeconds,source:"manual"};
  if(rate){
    const high=rate.peak&&peak(now);
    return {...rate,...(high?rate.peak:{}),period:rate.peak?(high?"peak":"offPeak"):undefined,
      currency:table.currency,source:table.sources[provider],verified:table.verified};
  }
  
  
  return null;
}
function quote(name,usage,options={},now=Date.now()) {
  const rate=match(name,options,now);
  const result={name,rate,original:null,cny:null,status:"暂未收录参考价格"};
  if(rate?.period && !day(now).startsWith(table.calendarYear+"-"))result.calendarWarning="当年节假日待更新，暂按周一至周五估算";
  if(!rate)return result;
  const {input,output,cachedInput,durationMs,serviceDurationMs}=usage;
  result.status="缺少服务端用量";
  if(rate.unit==="millionTokens") {
    if(!finite(input)||!finite(output))return result;
    const hit=Math.min(finite(cachedInput)?cachedInput:0,input);
    result.original=((input-hit)*rate.input+hit*(rate.cached??rate.input)+output*rate.output)/1e6;
    if(rate.cached!=null&&cachedInput==null)result.assumption="无缓存拆分，按未命中估算";
  } else {
    const ms=serviceDurationMs>0?serviceDurationMs:durationMs;
    if(!finite(ms)||!ms)return result;
    result.seconds=rate.ceilSeconds?Math.ceil(ms/1000):ms/1000;
    if(!(serviceDurationMs>0))result.assumption="按录音时长估算";
    result.original=result.seconds*rate.price/(rate.unit==="hour"?3600:1);
  }
  if(rate.currency==="USD"&&!options.usdCny)return {...result,status:"缺少美元汇率"};
  result.cny=result.original*(rate.currency==="USD"?options.usdCny:1);
  if(rate.currency==="USD")result.fx={usdCny:options.usdCny,date:options.fxDate};
  result.status="参考估算";
  return result;
}
function record(bucket,kind,provider,model,usage,options,now) {
  const name=[provider,kind,model||"default"].join("/");
  const estimate=quote(name,usage,options,now);
  if(usage.unconfirmed){
    estimate.original=estimate.cny=null;
    estimate.status="未获得可核实的用量";
  }
  const rows=bucket.charges??=[];
  let row=rows.find(x=>x.name===name);
  if(!row)rows.push(row={name,provider,kind,model:model||"default",calls:0,priced:0,cny:0,
    input:0,output:0,cachedInput:0,durationMs:0,serviceDurationMs:0});
  row.calls++;
  if(estimate.cny!=null){row.priced++;row.cny+=estimate.cny;}
  for(const key of ["input","output","cachedInput","durationMs","serviceDurationMs"])
    if(finite(usage[key]))row[key]+=usage[key];
  const raw={};
  for (const key of ["input","output","cachedInput","durationMs","serviceDurationMs"])
    if(finite(usage[key]))raw[key]=usage[key];
  bucket.lastEstimate={...estimate,at:now,usage:raw};
}
function aggregate(days) {
  const rows=new Map(),providers=new Map();
  const totals={textCalls:0,voiceCalls:0,priced:0,calls:0,cny:0,input:0,output:0,cachedInput:0,durationMs:0,serviceDurationMs:0};
  let last=null,translations=0;
  for(const d of days){
    translations+=d?.requests||0;
    if(d?.lastEstimate&&(!last||last.at<=d.lastEstimate.at))last=d.lastEstimate;
    for(const row of d?.charges||[]){
      const {name,kind,model,provider}=row;
      if(!rows.has(name))rows.set(name,{name,kind,model,provider});
      if(!providers.has(provider))providers.set(provider,{provider});
      for(const target of [totals,rows.get(name),providers.get(provider)]){
        for(const k of ["calls","priced","cny","input","output","cachedInput","durationMs","serviceDurationMs"])
          target[k]=(target[k]||0)+row[k];
        const field=kind+"Calls";
        target[field]=(target[field]||0)+row.calls;
      }
    }
  }
  for(const row of [totals,...rows.values(),...providers.values()]){
    row.unpriced=row.calls-row.priced;
    if(!row.priced)row.cny=null;
  }
  return {...totals,translations,models:[...rows.values()],providers:[...providers.values()],last};
}
module.exports={table,validate,match,quote,record,aggregate,disclaimer};
