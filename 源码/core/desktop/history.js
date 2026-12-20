"use strict";

// 北京时间按固定 UTC+8 切日，不受系统时区与夏令时影响。
const day = ms => new Date(ms + 8 * 3600000).toISOString().slice(0,10);
const DAY = 86400000;
function empty() {
  return { requests:0, failures:0, cacheHits:0, cacheMisses:0, coalesced:0, bingFallbacks:0,
    fallbacks:0, latestResult:null, longText:{compressions:0,overflowFailures:0,latest:null},
    latencies:[], engines:[], usage:[] };
}
function validate(row) {
  if (!Number.isSafeInteger(row.requests) || !Array.isArray(row.latencies) || !row.longText ||
      !Array.isArray(row.engines) || !Array.isArray(row.usage) || row.engines.some(([,e])=>!Array.isArray(e.recent))) throw Error();
}
function fresh(now) {
  return {version:2,since:new Date(now).toISOString(),start:day(now),days:{},legacy:null,legacyDaily:null};
}
function restore(doc, now) {
  if (doc.version===1) {
    validate(doc);
    const h=fresh(now);
    h.legacy=doc;
    h.since=doc.since;
    // 08 仅记录系统本地日期和数量。只在本地时区与北京时间一致时接受。
    const at=new Date(doc.daily?.date);
    if (at.getTimezoneOffset()===-480 && at.toDateString()===doc.daily?.date &&
        Number.isSafeInteger(doc.daily.count) && doc.daily.count>=0 && doc.daily.count<=doc.requests)
      h.legacyDaily={date:day(at.getTime()),count:doc.daily.count};
    return h;
  }
  if (doc.version!==2 || !doc.start || !doc.days || Array.isArray(doc.days)) throw Error();
  if (doc.legacy) validate(doc.legacy);
  for (const d of Object.values(doc.days)) validate(d);
  return doc;
}
function engine(){
  return {requests:0,success:0,failure:0,canceled:0,selected:0,parallelWins:0,recent:[],lastMs:null};
}
function usage(model) {
  return {model,samples:0,input:null,output:null,total:null,billableSamples:0,billableInput:0,billableOutput:0,cachedInput:0};
}
function entry(rows,id,create) {
  let pair=rows.find(([key])=>key===id);
  if (!pair) {pair=[id,create(id)];rows.push(pair);}
  return pair[1];
}
function add(target,row,keys) {
  for(const key of keys) if(row[key]!=null) target[key]=(target[key]??0)+row[key];
}
function merge(rows) {
  const out=empty();
  for(const r of rows) {
    if (!r) continue;
    add(out,r,["requests","failures","cacheHits","cacheMisses","coalesced","bingFallbacks","fallbacks"]);
    add(out.longText,r.longText,["compressions","overflowFailures"]);
    if(r.longText.latest)out.longText.latest=r.longText.latest;
    if(r.latestResult)out.latestResult=r.latestResult;
    for(const ms of r.latencies)out.latencies.push(ms);
    for(const [id,e] of r.engines) {
      const dest=entry(out.engines,id,engine);
      add(dest,e,["requests","success","failure","canceled","selected","parallelWins"]);
      if(e.lastMs!=null)dest.lastMs=e.lastMs;
      dest.recent=dest.recent.concat(e.recent).slice(-200);
    }
    for(const [id,u] of r.usage) add(entry(out.usage,id,usage),u,
      ["samples","input","output","total","billableSamples","billableInput","billableOutput","cachedInput"]);
  }
  return out;
}
function dates(h,now,range) {
  const recent=range==="yesterday"?now-DAY:now;
  const first=range==="all"?[h.start,h.legacyDaily?.date,...Object.keys(h.days)].filter(Boolean).sort()[0]:
    day(recent-({"7d":6,"30d":29}[range]||0)*DAY);
  const list=[];
  for(let ms=Date.parse(first+"T00:00:00+08:00");ms<=recent;ms+=DAY)list.push(day(ms));
  return list;
}
module.exports={day,empty,fresh,restore,engine,usage,entry,merge,dates};
