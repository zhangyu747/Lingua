"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {createStatistics}=require("../core/desktop/statistics");
const {createTranslationFlow}=require("../core/translation_flow");
const H=require("../core/desktop/history");
const temp=()=>path.join(fs.mkdtempSync(path.join(os.tmpdir(),"daily09-")),"stats07.json");
test("UTC+8 boundary, weighted ranges, usage and restart",()=>{
 const file=temp(),start=Date.parse("2026-12-01T15:59:59.999Z");
 let now=start,s=createStatistics(file,()=>now);
 const price={currency:"CNY",models:{flash:{inputPerMillion:2,outputPerMillion:5}}};
 const query=r=>s.snapshot(price,r,true);
 s.result({provider:"bing"},800);
 s.api("bing",null,{duration:800,outcome:"success"});
 s.cacheMiss();s.joined();
 now++;
 assert.equal(query("today").translations,0);
 assert.equal(query("yesterday").series[0].date,"2026-12-01");
 for(let i=1;i<=20;i++){
  s.result({provider:"openai",engine:"deepseek"},i);
  s.api("deepseek","flash",{duration:i,outcome:"success",usage:{input:12,output:8,total:20}});
 }
 s.api("bing",null,{duration:30,outcome:"failure"});s.cacheHit();s.result(null,90);
 s.compressed();s.outbound({budget:1,compact:false},8,8,"outbound_overflow");
 const today=query("today"),week=query("7d");
 assert.equal(today.translations,21);assert.equal(today.successRate,20/21);
 assert.equal(today.engines.bing.successRate,0);assert.equal(week.engines.bing.successRate,0.5);
 assert.equal(today.engines.deepseek.successRate,1);
 assert.equal(today.latency.averageMs,10.5);assert.equal(today.latency.p95Ms,19);
 assert.equal(week.latency.p95Ms,20);assert.equal(week.latency.averageMs,48.1);
 assert.equal(today.cost.estimate,0.00128);assert.equal(today.series[0].tokens,400);
 assert.equal(today.usage[0].inputTokens,240);assert.equal(today.usage[0].outputTokens,160);
 assert.equal(week.coalesced,1);assert.equal(week.cache.hitRate,.5);assert.equal(today.longText.compressions,1);
 assert.equal(today.longText.overflowFailures,1);assert.equal(week.series.length,7);
 s.flush();s=createStatistics(file,()=>now);assert.deepEqual(query("today"),today);
 now+=6*86400000;
 assert.equal(query("7d").translations,21);assert.equal(query("30d").translations,22);
 now+=24*86400000;
 assert.equal(query("30d").translations,0);assert.equal(query("all").translations,22);
 assert.equal(query("30d").series.length,30);
});
test("08 aggregate and known day count never become fabricated history",()=>{
 const file=temp(),now=Date.parse("2026-12-14T01:00:00Z");
 const old={...H.empty(),requests:92,failures:2,version:1,since:"2026-12-01T00:00:00Z",daily:{date:"Mon Dec 14 2026",count:10}};
 fs.writeFileSync(file,JSON.stringify(old));
 let s=createStatistics(file,()=>now);
 assert.equal(s.snapshot().translations,92);
 assert.equal(s.snapshot({},"yesterday",true).series[0].translations,null);
 const local=new Date(old.daily.date).getTimezoneOffset()===-480;
 assert.equal(s.snapshot().today,local?10:0);assert.equal(s.snapshot({},"today").successRate,null);
 s.result({provider:"bing"},4);s.flush();
 s=createStatistics(file,()=>now);
 assert.equal(s.snapshot().translations,93);assert.equal(s.snapshot().today,local?11:1);
 assert.equal(s.snapshot({},"7d").measured,1);
});
test("clear is independent of reset, late translation cannot refill cache",async()=>{
 const flow=createTranslationFlow(),file=temp(),s=createStatistics(file);
 const pending=flow.share("old",500,async()=>({provider:"bing"}));
 s.result(await flow.share("a",500,async()=>({provider:"bing"})),1);
 const late=flow.share("b",500,async()=>({provider:"bing"}));
 flow.clear();await Promise.all([pending,late]);
 assert.equal(flow.cached("a"),null);assert.equal(flow.cached("b"),null);
 assert.equal(s.snapshot().translations,1);
 await flow.share("fresh",500,async()=>({provider:"bing"}));
 assert.ok(s.reset());assert.ok(flow.cached("fresh"));
 assert.equal(createStatistics(file).snapshot().translations,0);
});
test("storage failures retain original data",()=>{
 const file=temp();fs.writeFileSync(file,"{");
 const s=createStatistics(file);assert.equal(s.reset(),false);
 assert.equal(fs.readFileSync(file,"utf8"),"{");
})
