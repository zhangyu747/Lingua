"use strict";
const {test}=require('node:test');
const assert=require('node:assert/strict'), http=require('node:http');
const {once}=require('node:events');
const {setTimeout:wait}=require('node:timers/promises');
const openai=require('../core/providers/openai');
const {createStatistics}=require('../core/desktop/statistics');
const {createTranslationFlow,translateWithBudget}=require('../core/translation_flow');
test('partial UTF-8 packets, mid-response disconnect and recovery',async()=>{
 let drop=false;
 const value="不要打团，等 12 秒再帮 Mina！😀";
 const server=http.createServer((req,res)=>{
   req.resume();
   const b=Buffer.from(JSON.stringify({choices:[{message:{content:value}}]}));
   const at=b.indexOf('不')+1;
   res.write(b.subarray(0,at));setTimeout(()=>drop?res.destroy():res.end(b.subarray(at)),15);
 }).listen(0,'127.0.0.1');
 await once(server,'listening');
 const ask=()=>openai.translate('defend!',{baseUrl:'http://127.0.0.1:'+server.address().port,model:'local',targetLanguage:'zh-Hans',timeoutMs:500});
 try{
  assert.equal((await ask()).translation,value);
  drop=true;
  await assert.rejects(Promise.race([ask(),wait(600,'hung')]));
  drop=false;assert.equal((await ask()).translation,value);
 }finally{server.closeAllConnections();server.close()}
});
test('reset while API is in progress must not restore stale requests',async()=>{
 const s=createStatistics(),old=s.session();
 old.cacheMiss();old.compressed();s.reset();
 old.api('bing',null,{outcome:'success',duration:2});old.result({provider:'bing'},2);
 assert.equal(s.snapshot().translations,0);assert.deepEqual(s.snapshot().engines,{});
});
test('statistics: cross-day requests, failures, missing usage and canceled engine',()=>{
 let now=Date.parse("2026-12-14T15:59:59.995Z");
 const s=createStatistics(null,()=>now);
 s.api('deepseek','x',{outcome:'success',duration:10,usage:{input:1,output:null,total:null}});
 now+=10;
 s.api('bing',null,{outcome:'canceled',duration:10});s.result({provider:'openai',engine:'deepseek',viaParallel:true},15);
 const yesterday=s.snapshot({},'yesterday'),day=s.snapshot({},'today');
 assert.equal(yesterday.translations,0);assert.equal(day.translations,1);
 assert.equal(yesterday.usage[0].outputTokens,null);assert.equal(yesterday.cost.estimate,null);
 assert.equal(day.engines.bing.canceled,1);assert.equal(s.snapshot().translations,1);
});
test('shared deadline: 401/429, never-returning primary, late competitor, two failures',async()=>{
 const a={id:'openai'},b={id:'bing'};
 for(const status of [401,429,504]){
  const at=performance.now();
  const r=await translateWithBudget(240,a,[b],async p=>{
   if(p===b)return {translation:'B'};
   if(status===504)return new Promise(()=>{});
   throw Error(String(status));
  },()=>{},false);
  assert.equal(r.translation,'B');assert.ok(performance.now()-at<240);
 }
 const failed=()=>translateWithBudget(220,a,[b],async()=>{throw Error('network_down')},()=>{},true);
 await assert.rejects(failed(),{status:502});
 const flow=createTranslationFlow();let launches=0;
 const go=()=>flow.share('one',500,async()=>{launches++;return translateWithBudget(500,a,[b],async p=>{await wait(5);return {translation:p.id}},()=>{},true)});
 const all=await Promise.all([go(),go(),go()]);
 assert.equal(launches,1);assert.equal(new Set(all.map(r=>r.translation)).size,1)
});

test('desktop commit denied: retain previous config and history, report failure and recover',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const dir=fs.mkdtempSync(path.resolve(__dirname,'../../临时/write-'));
 const file=path.join(dir,'stats.json'),cfg=path.join(dir,'config.json');
 const s=createStatistics(file);s.result({provider:'bing'},20);s.flush();
 const before=fs.readFileSync(file);fs.writeFileSync(cfg,'original');
 const token=process.env.BABEL_TOWER_DESKTOP_TOKEN,rename=fs.renameSync;
 try{
   process.env.BABEL_TOWER_DESKTOP_TOKEN='temporary';
   fs.renameSync=()=>{throw Object.assign(Error('denied'),{code:'EPERM'})};
   assert.throws(()=>require('../core/config').writeFileAtomic(cfg,'new'));
   assert.equal(fs.readFileSync(cfg,'utf8'),'original');
   s.result({provider:'bing'},40);s.flush();assert.equal(s.snapshot().storageError,'stats_write_failed');
   assert.equal(s.reset(),false);assert.deepEqual(fs.readFileSync(file),before);
 }finally{
   fs.renameSync=rename;
   if(token===undefined)delete process.env.BABEL_TOWER_DESKTOP_TOKEN;else process.env.BABEL_TOWER_DESKTOP_TOKEN=token;
 }
 s.flush();assert.equal(createStatistics(file).snapshot().translations,2);
});
