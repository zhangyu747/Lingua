"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const path=require("node:path"),os=require("node:os"),fs=require("node:fs");
const {fork}=require("node:child_process"),{once}=require("node:events");
const {setTimeout:sleep}=require("node:timers/promises");
const net=require("node:net");
test("isolated live bridge: speech and text combinations, HTTPS panel payload shape, pricing and cache",async t=>{
  const root=path.join(__dirname,"..");
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),"stage03rpc-"));
  const reserve=net.createServer().listen(0,"127.0.0.1");await once(reserve,"listening");
  const port=reserve.address().port;reserve.close();
  const token="mock-desktop-authorization";
  const child=fork(path.join(root,"core/desktop/launcher.js"),[],{silent:true,
    execArgv:["-r",path.join(__dirname,"helpers/desktop_provider_stub.cjs"),"-r",path.join(__dirname,"helpers/stage03.cjs")],
    env:{...process.env,BABEL_TOWER_DESKTOP_TOKEN:token,BABEL_TOWER_HTTP_PORT:String(port),BABEL_TOWER_CONFIG_DIR:profile}});
  t.after(()=>child.kill());
  child.stderr.resume();child.stdout.resume();
  const origin="http://127.0.0.1:"+port;
  async function post(route,body){
    const res=await fetch(origin+route,{method:"POST",headers:{"content-type":"application/json","x-babel-desktop-token":token},body:JSON.stringify(body)});
    const data=await res.json();
    assert.doesNotMatch(JSON.stringify(data),/fixture-(voice-only|deepseek|blob)/);
    assert.equal(res.status,200,route+" "+body.method+" "+data.error?.code);
    return data;
  }
  const rpc=async(method,params={})=>(await post("/desktop/v1/rpc",{method,params})).data;
  for(let i=0;i<80;i++){
    try{if((await rpc("system.ping")).protocol===1)break;}catch{}
    await sleep(50);
  }
  assert.equal((await rpc("voice.status")).settings.enabled,false);
  const view=await rpc("config.save",{primary:"aliyun",outgoingMode:"translation",outgoingLanguage:"en",
    providerSettings:{id:"aliyun",apiKey:"fixture-voice-only",model:"qwen-mt-flash"}});
  assert.equal(view.providers.find(p=>p.id==="aliyun").hasApiKey,true);
  assert.equal((await rpc("voice.status")).settings.hasAliyunKey,true);
  assert.equal((await rpc("config.test",{provider:"aliyun",text:"你好"})).translation,"translated qwen-mt-flash");
  for(const model of ["qwen-mt-plus","future-qwen-mt"]){
    await rpc("config.save",{providerSettings:{id:"aliyun",model,protocol:"qwen-mt"}});
    assert.equal((await rpc("config.test",{provider:"aliyun",text:"你好"})).translation,"translated "+model);
  }
  assert.equal((await rpc("prices.quote",{kind:"text",provider:"aliyun",model:"future-qwen-mt"})).rate,null);
  await rpc("config.save",{providerSettings:{id:"aliyun",model:"qwen-mt-lite"}});
  await rpc("config.save",{providerSettings:{id:"openai",model:"deepseek-flash",baseUrl:"https://api.deepseek.com/v1",apiKey:"fixture-deepseek"}});
  await rpc("config.save",{reference:{usdCny:7,fxDate:"2026-12-18",models:{
    "custom/voice/new-id":{unit:"second",currency:"USD",price:0.01}}}});
  const manual=await rpc("prices.quote",{provider:"custom",kind:"voice",model:"new-id",usage:{durationMs:2000}});
  assert.equal(manual.cny,0.14);
  assert.equal(manual.fx.date,"2026-12-18");
  const ipc=async msg=>{const result=once(child,"message");child.send(msg);return (await result)[0];};
  for(const [asr,primary] of [["deepseek","aliyun"],["aliyun","openai"],["aliyun","bing"],["aliyun","aliyun"]]){
    await rpc("config.save",{primary});
    await rpc("voice.configure",{enabled:true,provider:asr,aliyunModel:"paraformer-realtime-v2"});
    const sid="session"+primary+asr;
    const pulse=flag=>ipc({pulse:"[LCT] V3 "+sid+" "+Date.now()+" 0 "+flag+" translation en 0"});
    assert.ok((await pulse("o")).armed);
    await ipc({speak:true});
    const request=action=>post("/api/v1/config",{get:"voice",action,s:sid,r:0,panel:true});
    const ready=await fetch(origin+"/voice/ready?s="+sid);
    assert.equal(ready.status,200);await ready.arrayBuffer();
    assert.equal((await request("draft")).voice,"+这是一条语音测试消息");
    await pulse("x");
    const response=(await request("result")).voice;
    assert.match(response,/^=./);
    if(primary==="aliyun")assert.equal(response,"=translated qwen-mt-lite");
    await pulse("c");
    assert.equal((await request("result")).voice,"!");
  }
  const before=await rpc("stats.get");
  assert.equal(before.cost.currency,"CNY");
  assert.equal(before.cost.estimate,before.estimates.total.cny);
  assert.equal(before.estimates.today.voiceCalls,4);
  assert.equal(before.estimates.total.voiceCalls,4);
  assert.ok(before.estimates.total.cny>0);
  assert.ok(before.estimates.today.models.some(row=>row.kind==="voice"&&row.provider==="deepseek"));
  assert.ok(before.estimates.total.models.some(row=>row.kind==="text"&&row.model==="qwen-mt-lite"));
  await rpc("cache.clear",{confirmed:true});
  assert.deepEqual((await rpc("stats.get")).estimates,before.estimates);
  assert.equal((await rpc("voice.usage")).today.count,4);

  // Run the actual Panorama script, queue, HTML bridge page and local HTTP router together.
  // The game controls, window focus, log delivery, ASR, provider and CEF APIs are doubles.
  const {createSim}=require("./sim/panorama_mock");
  const sim=createSim({bridgeBase:origin});
  const g=sim.sandbox,$=sim.$,sent=[];
  let armed=false,focus=false,ok=0;
  const input=sim.makePanel("ChatInput","TextEntry",sim.panels.root);
  input.visible=true;input.BHasKeyFocus=()=>focus;
  sim.makePanel("ChatTargetLabel","Label",sim.panels.root).text="Team";
  const make=$.CreatePanel,log=$.Msg;
  $.Msg=line=>{
    log(line);
    if(line.includes("[LCT] V3 "))child.send({pulse:line});
  };
  child.on("message",result=>{armed=result.armed;});
  $.CreatePanel=(kind,parent,id)=>{
    const p=make(kind,parent,id);
    if(id==="LinguaVoiceSignal")p.SetImage=url=>{
      fetch(origin+"/voice/ready"+new URL(url).search).then(async r=>{
        await r.arrayBuffer();if(r.ok)ok++;if(r.ok)sim.fireUnhandled("ImageLoaded",p);
      }).catch(()=>{});
    };
    return p;
  };
  $.DispatchEvent=(type,box)=>{if(type.endsWith("Submitted"))sent.push(box.text);};
  const wait=async(fn,name)=>{
    try{await sim.waitFor(fn,8000,name);}catch(e){const a=g.LCTNS.State;
      throw Error(name+JSON.stringify({ok,pageErrors:sim.pageErrors,nav:sim.navigations.map(n=>n.kind),pendingId:a.pending?.id,docs:[...sim.cef.docs.values()].map(e=>e.doc.title.slice(0,80)),box:input.text,requests:a.activeRequests,busy:!!a.btipcActive,pending:!!a.pending,navs:sim.navigations.length,usage:(await rpc("voice.usage")).today.count})+" "+sim.logs.filter(l=>/THREW|voice|error|hash|pending|timeout|event|alive|title /i.test(l)).slice(-8).join(" / "));}
  };
  try{
    sim.runScripts(["lingua_chat_btipc.js","lingua_chat_i18n.js","lingua_chat.js"].map(f=>path.join(root,"mod/panorama/scripts",f)));
    await wait(()=>g.LCTNS?.State.voiceEnabled && g.LCTNS.State.httpsPanelOk,"config sync");
    focus=true;
    await wait(()=>armed,"arm");
    child.send({speak:true});
    await wait(()=>input.text==="这是一条语音测试消息","draft");
    assert.deepEqual(sent,[]);
    g.LCTOnChatSubmit();g.LCTOnChatSubmit();
    await wait(()=>sent.length===1,"voice send");
    assert.equal(sent[0],"translated qwen-mt-lite");
    focus=false;g.LCTOnChatBlur();await sleep(240);
    input.text="键盘普通句子";g.LCTOnChatSubmit();
    await wait(()=>sent.length===2,"keyboard");
    assert.equal(sent[1],"translated qwen-mt-lite");
    assert.equal((await rpc("stats.get")).estimates.total.voiceCalls,5);
  }finally{sim.dispose();}
  await rpc("voice.configure",{enabled:false});
  assert.equal((await rpc("config.test",{provider:"aliyun",text:"语音已关闭"})).translation,"translated qwen-mt-lite");
  assert.ok(!fs.readFileSync(path.join(profile,"config.json"),"utf8").includes("fixture-voice-only"));
  assert.ok(!fs.readFileSync(path.join(profile,"speech/voice.json"),"utf8").includes("fixture-voice-only"));
});
