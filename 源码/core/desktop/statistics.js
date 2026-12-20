"use strict";

const { performance } = require("node:perf_hooks");

const fs = require("node:fs");
const { writeFileAtomic } = require("../config");
const WINDOW_SIZE = 200;
const round = n => Math.round(n * 100) / 100;
const average = values => values.length ? round(values.reduce((sum, n) => sum + n, 0) / values.length) : null;
const percentile95 = values => values.length
  ? round([...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]) : null;
const token = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

function usageFrom(data) {
  const { usage, model } = data || {};
  if (!usage || typeof usage !== "object") return null;
  return { model, input: token(usage.prompt_tokens), output: token(usage.completion_tokens), total: token(usage.total_tokens),
    cachedInput: token(usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens) };
}

async function observeRequest(operation, options, readUsage = false) {
  if (!options.onApiResult) return operation();
  const started = performance.now();
  try {
    const response = await operation();
    let data = null;
    if (response.status === 200) { try { data = JSON.parse(response.body); } catch {} }
    const translated = readUsage ? data?.choices?.[0]?.message?.content : data?.[0]?.translations?.[0]?.text;
    options.onApiResult({ duration: performance.now() - started, outcome: typeof translated === "string" && translated.trim() && (!readUsage || !data?.choices?.[0]?.finish_reason || data.choices[0].finish_reason === "stop") ? "success" : "failure",
      usage: readUsage ? usageFrom(data) : null });
    return response;
  } catch (error) {
    const canceled = options.signal?.aborted && options.signal.reason?.code === "parallel_winner";
    options.onApiResult({ duration: performance.now() - started, outcome: canceled ? "canceled" : "failure", usage: null });
    throw error;
  }
}

const H = require("./history");
const billing=require("./billing");
function createStatistics(file, clock=Date.now, prices=()=>({})) {
  let history=H.fresh(clock()), timer, dirty=false, storageError=null, memo, current;
  if (file && fs.existsSync(file)) {
    try {
      const doc=JSON.parse(fs.readFileSync(file,"utf8"));
      history=H.restore(doc,clock());
      if(doc.version===1) changed();
    } catch { storageError="stats_unreadable"; }
  } else if(file) changed();
  function flush(){
    clearTimeout(timer);timer=null;
    if(!file||!dirty||storageError==="stats_unreadable")return;
    try { writeFileAtomic(file,JSON.stringify(history)); dirty=false;storageError=null; }
    catch { storageError="stats_write_failed"; }
  }
  function changed(){
    dirty=true;memo=null;
    if(file&&!timer)timer=setTimeout(flush,1000).unref();
  }
  function reset(){
    if(storageError==="stats_unreadable")return false;
    const next=H.fresh(clock());
    try { if(file)writeFileAtomic(file,JSON.stringify(next)); } catch {return false;}
    history=next;current=null;clearTimeout(timer);timer=null;dirty=false;storageError=null;memo=null;
    return true;
  }
  function record(){
    changed();
    const date=H.day(clock());
    return history.days[date]??=H.empty();
  }
  function outbound(plan,input,output,stage){
    const {longText}=record();
    if(stage==="outbound_overflow")longText.overflowFailures++;
    longText.latest={stage,input,output:output??null,budget:plan.budget,compact:!!plan.compact};
  }
  function api(id, model, event) {
    const d=record(), row=H.entry(d.engines,id,H.engine);
    billing.record(d,"text",id,model,event.usage||{},prices(),clock());
    row.requests++;
    row[event.outcome]++;
    row.lastMs=round(event.duration);
    row.recent.push(row.lastMs);
    if(row.recent.length>WINDOW_SIZE)row.recent.shift();
    if (!event.usage || Object.keys(event.usage).every(key => key === "model" || event.usage[key] == null)) return;
    const aggregate=H.entry(d.usage,model||event.usage.model||"unknown",H.usage);
    aggregate.samples++;
    const {input,output,total,cachedInput}=event.usage;
    for(const [field,value] of Object.entries({input,output,total:total??(input!=null&&output!=null?input+output:null)})){
      if(value!=null) aggregate[field]=(aggregate[field]??0)+value;
    }
    if (input!=null && output!=null) {
      aggregate.billableSamples++;
      aggregate.billableInput+=input;
      aggregate.billableOutput+=output;
      aggregate.cachedInput+=Math.min(cachedInput??0,input);
    }
  }
  function result(out,duration){
    const d=record();
    d.requests++;
    if(!out){d.failures++;return;}
    d.latencies.push(round(duration));
    const route=out.viaCache?"cache":out.shared?"shared":out.viaParallel?"parallel":out.viaFallback?"fallback":out.viaDictionary?"dictionary":"primary";
    d.latestResult={engine:out.engine||out.provider||null,route,elapsedMs:round(duration)};
    if(!out.viaCache&&!out.shared&&out.provider){
      const row=H.entry(d.engines,out.engine||out.provider,H.engine);
      row.selected++;
      if(out.viaParallel)row.parallelWins++;
      if(out.viaFallback&&!out.viaParallel){d.fallbacks++;if(out.provider==="bing")d.bingFallbacks++;}
    }
  }
  function point(date){
    const d=history.days[date],known=date>=history.start || !!d;
    const legacy=history.legacyDaily?.date===date?history.legacyDaily.count:null;
    const count=known||legacy!=null?(d?.requests||0)+(legacy||0):null;
    const totals=d?.usage.map(([,u])=>u.total).filter(n=>n!=null)||[];
    return {date,estimates:billing.aggregate([d]),translations:count,legacy:legacy||0,known,
      successRate:d?.requests?(d.requests-d.failures)/d.requests:null,
      averageMs:average(d?.latencies||[]),tokens:totals.length?totals.reduce((a,b)=>a+b,0):null};
  }
  function snapshot(pricing={}, range="all", series=false){
    const now=clock(),today=H.day(now),key=JSON.stringify([today,range,series,pricing,storageError]);
    if(memo?.key===key)return memo.value;
    const dates=H.dates(history,now,range);
    const rows=dates.map(date=>history.days[date]);
    const all=range==="all";
    if(all)rows.unshift(history.legacy);
    const {requests,failures,cacheHits,cacheMisses,coalesced,bingFallbacks,fallbacks,longText,
      latestResult,latencies,engines,usage}=H.merge(rows);
    const points=series||!all?dates.map(point):[];
    const countOnly=all?0:points.reduce((n,p)=>n+p.legacy,0);
    const unknownDays=points.filter(p=>!p.known).length;
    const since=all?history.since:dates[0]+"T00:00:00+08:00";
    let cost = 0;
    let pricedResponses = 0;
    const costRows = usage.map(([,row])=>row).map(row => {
      const price = Object.hasOwn(pricing.models || {}, row.model) ? pricing.models[row.model] : null;
      let estimated = null;
      if (row.billableSamples && price) {
        const cached = price.cachedInputPerMillion ?? price.inputPerMillion;
        estimated = ((row.billableInput - row.cachedInput) * price.inputPerMillion + row.cachedInput * cached +
          row.billableOutput * price.outputPerMillion) / 1_000_000;
        cost += estimated;
        pricedResponses += row.billableSamples;
      }
      return { model: row.model, samples: row.samples, inputTokens: row.input, outputTokens: row.output,
        totalTokens: row.total, estimated, pricedResponses: estimated === null ? 0 : row.billableSamples };
    });
    const estimates={disclaimer:billing.disclaimer,range:billing.aggregate(rows),
      today:billing.aggregate([history.days[today]]),total:billing.aggregate(Object.values(history.days))};
    // Existing manually priced profiles keep their original legacy display.
    // The classified estimates above always contain the CNY reference values.
    const automatic=!Object.keys(pricing.models||{}).length;
    if(automatic){
      for(const row of costRows){
        const charges=estimates.range.models.filter(x=>x.kind==="text"&&x.model===row.model&&x.priced);
        if(charges.length){
          row.estimated=charges.reduce((sum,r)=>sum+r.cny,0);
          row.pricedResponses=charges.reduce((sum,r)=>sum+r.priced,0);
        }
      }
    }
    const value={estimates,today:point(today).translations,range,series:series?points:undefined,countOnly,unknownDays,legacyRequests:all?history.legacy?.requests||0:0, measured:requests, since, storageError, successes: requests - failures, successRate: requests ? (requests - failures) / requests : null,
      longText, fallbacks, translations: requests + countOnly, failures, coalesced, bingFallbacks, latestResult,
      latency: { averageMs:average(latencies), lastMs: latencies.length ? round(latencies.at(-1)) : null,
        last20AverageMs: average(latencies.slice(-20)), p95Ms: percentile95(latencies), samples: latencies.length },
      cache: { hits: cacheHits, misses: cacheMisses, hitRate: cacheHits + cacheMisses ? cacheHits / (cacheHits + cacheMisses) : null },
      engines: Object.fromEntries(engines.map(([id, { recent, ...row }]) => [id, { ...row,successRate:row.requests?row.success/row.requests:null,
        last20AverageMs: average(recent.slice(-20)), p95Ms: percentile95(recent) }])),
      usage:costRows,cost:automatic?{currency:"CNY",estimate:estimates.range.cny,pricedResponses:estimates.range.priced,
        estimated:true,disclaimer:billing.disclaimer}:{currency:pricing.currency||"USD",estimate:pricedResponses?cost:null,pricedResponses,
        estimated: true } };
  
    memo={key,value};return value;
  }
  // Connectivity probes may consume paid tokens, but never count as chat messages.
  function probe(id,model,event){
    if(event.usage)billing.record(record(),"text",id,model,event.usage,prices(),clock());
  }
  const events={probe,outbound,compressed(){record().longText.compressions++;},api,result,
    cacheHit(){record().cacheHits++;},cacheMiss(){record().cacheMisses++;},joined(){record().coalesced++;}};
  // A reset retires the recorder for work already in flight, without canceling it.
  function session(){
    if(!current){
      const bound={};
      for(const [name,fn] of Object.entries(events))bound[name]=(...args)=>{if(current===bound)fn(...args);};
      current=bound;
    }
    return current;
  }
  function voice(cfg,event) {
    const u=event.usage||{};
    billing.record(record(),"voice",cfg.provider,cfg.model,{
      input:u.inputTokens,output:u.outputTokens,durationMs:event.durationMs,
      serviceDurationMs:u.durationMs,unconfirmed:event.type!=="final"
    },prices(),clock());
  }
  return {flush,reset,session,snapshot,voice,...events};
}
module.exports = { createStatistics, observeRequest };
