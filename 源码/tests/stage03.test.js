"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const path=require("node:path"),fs=require("node:fs"),os=require("node:os");
const {setImmediate:turn}=require("node:timers/promises");
const {createSim}=require("./sim/panorama_mock");
const {Voice}=require("../core/voice");
const {Chat}=require("../core/voice/chat");
const {parseTrqEnvelope}=require("../core/btipc/transport");
const fees=require("../core/desktop/billing");
const {createStatistics}=require("../core/desktop/statistics");
const {Settings}=require("../core/voice/settings");
const folder=()=>fs.mkdtempSync(path.join(os.tmpdir(),"lingua03-"));
const base=path.resolve(__dirname,"../mod/panorama/scripts");
async function game(t,silent=false,hotkey="Ctrl+F9"){
  const jobs=[],sent=[],recognizers=[];
  let key,tick,signal,focus=true;
  const audio={async bind(k,cb,lost,gameOnly){
      assert.ok(gameOnly);key=cb;return {dispose(){key=null;}};
    },record(cfg,write,done){
      if(!silent)write(Buffer.alloc(3200));return {stop(){done(null);},dispose(){}};
    }};
  const v=new Voice({dir:folder()},audio,(cfg,s,cb)=>{
    recognizers.push(cb);
    return {write(){},end(){}};
  });
  await v.configure({enabled:true,hotkey,provider:"custom",baseUrl:"http://127.0.0.1",customModel:"test"});
  const chat=new Chat(v,(payload,signal)=>new Promise((resolve,reject)=>{
    jobs.push({...payload,signal,ok:translation=>resolve({translation}),fail:()=>reject(Error("failed"))});
  }));
  t.after(async()=>{chat.close();await v.close();});
  const sim=createSim({transform:(file,code)=>file.endsWith("lingua_chat.js")?
    code.replace('exportGlobal("LCTOnChatBlur"', 'globalThis.hooks={State,applyBridgeConfig,watchVoice};exportGlobal("LCTOnChatBlur"'):code});
  const g=sim.sandbox,$=g.$,root=$.GetContextPanel().GetParent();
  const box=$.CreatePanel("TextEntry",root,"ChatInput");
  box.BHasKeyFocus=()=>focus;box.visible=true;
  const target=$.CreatePanel("Label",root,"ChatTargetLabel");
  target.text="Team";
  $.Msg=line=>chat.pulse(line);
  $.Schedule=(delay,fn)=>{if(delay===0.08)tick=fn;};
  $.DispatchEvent=(name,input)=>{if(name.endsWith("Submitted"))sent.push(input.text);};
  const create=$.CreatePanel;
  $.CreatePanel=(type,parent,id)=>{
    const p=create(type,parent,id);
    if(/^Lingua(Mic|Proof)/.test(id)){
      p.DeleteAsync=()=>{};
      p.SetImage=url=>{
        const q=new URL(url).searchParams;
        if(chat.recording(q.get("s"))===(q.get("rec")==="1"))sim.fireUnhandled("ImageLoaded",p);
      };
    }
    if(id==="LinguaVoiceSignal")p.SetImage=url=>{signal=()=>{if(chat.ready(new URL(url).searchParams.get("s")))sim.fireUnhandled("ImageLoaded",p);};};
    return p;
  };
  sim.runScripts(["lingua_chat_btipc.js","lingua_chat_i18n.js","lingua_chat.js"].map(f=>path.join(base,f)));
  const {State,applyBridgeConfig,watchVoice}=g.hooks;
  const transport=g.LCTBTIPC.BTIPC;
  transport.busy=()=>false;
  let id=100;
  transport.newWindowId=()=>(++id).toString(16).padStart(6,"0");
  transport.request=({text})=>{
    const env=parseTrqEnvelope(text);
    assert.equal(env.op,"config");
    return chat.read(JSON.parse(env.text));
  };
  State.cfg={};
  applyBridgeConfig({voiceEnabled:true,ui:{enabled:true,outgoing:"translation",outgoingTarget:"en"}},"test");
  watchVoice();await turn();
  assert.ok(key,"focus should arm game hotkey");
  async function speak(text){
    key("down");key("up");recognizers.at(-1).final(text);
    await turn();signal();await turn();
  }
  return {g,v,chat,jobs,sent,box,target,speak,State,key:action=>key(action),recognizers,
    blur:()=>{focus=false;g.LCTOnChatBlur();},tick:()=>tick(),enter:()=>g.LCTOnChatSubmit()};
}
test("short taps still use native text and never start capture",async t=>{
  for(const [hotkey,text] of [["Y","y"],["7","7"],["Space"," "],["Shift+Y","Y"]]){
    const a=await game(t,false,hotkey);
    // Native shortcut state emits no recording edge for taps. The game or
    // IME receives one replayed tap and remains the owner of its text.
    a.box.text=text;a.tick();
    assert.equal(a.box.text,text);
    assert.equal(a.recognizers.length,0);assert.deepEqual(a.sent,[]);
  }
});
test("classified long press never inserts or erases a key, starts once and releases",async t=>{
  for(const k of ["Y","7","Space","Ctrl+F9","Shift+Y","Mouse4","Mouse5"]){
    const a=await game(t,false,k);
    const input=[];
    Object.defineProperty(a.box,"text",{get:()=>input.at(-1)||"",set:value=>input.push(value)});
    a.key("down");a.key("down");a.tick();a.tick();
    assert.equal(a.recognizers.length,1);
    assert.deepEqual(input,[]); // no initial Y, autorepeat, or cleanup
    a.key("up");a.tick();
    assert.deepEqual(input,[]);
    a.recognizers[0].final("孤猎没大招");await turn();
    assert.ok(a.chat.ready(a.chat.active.id));assert.deepEqual(a.sent,[]);
    assert.equal(a.jobs.length,1);
  }
});
test("IME text, blur, rebind and cancellation preserve input and recover",async t=>{
  const a=await game(t,false,"Y");
  a.key("down");a.box.text="有";a.tick();
  assert.equal(a.box.text,"有");
  assert.equal(a.chat.live(),false);
  assert.equal(a.v.current,null);
  const b=await game(t,false,"Y");
  b.key("down");b.blur();assert.equal(b.v.current,null);
  const c=await game(t,false,"Y");
  c.key("down");await c.v.configure({hotkey:"F9"});
  assert.equal(c.v.current,null);
  c.key("down");assert.equal(c.recognizers.length,2);
  c.key("cancel");assert.equal(c.v.current,null);
  c.key("down");assert.equal(c.recognizers.length,3);
});
test("no PCM never replays a held shortcut or clears incidental text",async t=>{
  const a=await game(t,true,"Y");
  a.key("down");a.tick();assert.equal(a.box.text,"");
  a.box.text="有";a.tick();
  assert.equal(a.box.text,"有");
  assert.deepEqual(a.sent,[]);
});
test("mic label requires PCM and never becomes input",async t=>{
  const silent=await game(t,true);
  silent.key("down");silent.tick();assert.equal(silent.target.text,"Team");silent.key("cancel");
  for(const action of ["up","cancel","blur","failure"]){
    const a=await game(t);
    a.target.style.color="#eee";
    a.key("down");a.tick();
    const hint=a.box.GetParent().FindChildTraverse("LinguaRecordingHint");
    assert.match(hint.text,/正在录音/);assert.equal(hint.visible,true);
    assert.equal(a.target.text,"Team");assert.equal(a.target.style.color,"#eee");
    if(action==="blur")a.blur();
    else if(action==="failure")a.v.current.session.fail("audio_error");
    else a.key(action);
    a.tick();assert.equal(hint.visible,false);assert.equal(a.target.style.color,"#eee");assert.equal(a.target.text,"Team");assert.ok(!a.box.text);assert.deepEqual(a.sent,[]);
  }
});
test("localized target is read-only during recording and release",async t=>{
  const a=await game(t);
  a.target.text="#citadel_chat_placeholder";
  a.tick();await turn();
  Object.defineProperty(a.target,"text",{writable:false});
  Object.freeze(a.target.style);
  a.key("down");a.tick();
  const hint=a.box.GetParent().FindChildTraverse("LinguaRecordingHint");
  assert.ok(hint.visible);
  a.key("up");a.tick();
  assert.equal(hint.visible,false);assert.equal(a.target.text,"#citadel_chat_placeholder");
  assert.ok(!a.box.text);assert.deepEqual(a.sent,[]);
});
test("native TextEntry mock fills Chinese, pretranslates, reuses only on Enter",async t=>{
  const a=await game(t);
  await a.speak("我没有大招");
  assert.equal(a.box.text,"我没有大招");assert.equal(a.jobs.length,1);
  a.jobs[0].ok("no ult");await turn();
  assert.deepEqual(a.sent,[]);
  a.enter();a.enter();
  assert.deepEqual(a.sent,["no ult"]);assert.equal(a.jobs.length,1);
});
test("Enter before result, repeated Enter only sends once",async t=>{
  const a=await game(t);await a.speak("撤退");
  a.enter();a.enter();assert.deepEqual(a.sent,[]);
  a.jobs[0].ok("back");await turn();
  assert.deepEqual(a.sent,["back"]);
});
test("edit while pending invalidates confirmation and re-translates latest version",async t=>{
  const a=await game(t);await a.speak("旧消息");a.enter();
  a.box.text="新消息";a.tick();a.enter();await turn();
  assert.equal(a.jobs.length,2);assert.equal(a.jobs[1].text,"新消息");
  assert.ok(a.jobs[0].signal.aborted);
  a.jobs[0].ok("stale");await turn();assert.deepEqual(a.sent,[]);
  a.jobs[1].ok("new");await turn();assert.deepEqual(a.sent,["new"]);
});
test("Esc/blur cancels confirmed pending work, no late submit",async t=>{
  const a=await game(t);await a.speak("消息");a.enter();a.blur();
  assert.ok(a.jobs[0].signal.aborted);
  a.jobs[0].ok("old");await turn();assert.deepEqual(a.sent,[]);
});
test("channel change and lost focus invalidate drafts",async t=>{
  const a=await game(t);await a.speak("队伍");a.enter();
  a.target.text="All";a.tick();a.jobs[0].ok("old");await turn();
  assert.deepEqual(a.sent,[]);
});
test("draft typed while recognizing is preserved, no automatic keyboard submit",async t=>{
  const a=await game(t);a.key("down");a.key("up");a.box.text="玩家输入";a.tick();
  a.recognizers[0].final("迟到识别");await turn();
  assert.equal(a.box.text,"玩家输入");assert.deepEqual(a.sent,[]);assert.equal(a.jobs.length,0);
});
test("failure keeps original text and requires fresh Enter to retry",async t=>{
  const a=await game(t);await a.speak("原文");a.enter();
  a.jobs[0].fail();await turn();
  assert.equal(a.box.text,"原文");assert.deepEqual(a.sent,[]);
  a.enter();await turn();a.jobs[1].ok("retry");await turn();assert.deepEqual(a.sent,["retry"]);
});
test("manual stock submission survives voice disabled",async t=>{
  const a=await game(t);a.g.LCTOnChatBlur();a.State.voiceEnabled=false;
  a.State.cfg.outgoing="off";a.box.text="manual";a.enter();
  assert.deepEqual(a.sent,["manual"]);
});

test("rapid press while recognizing retires old task and ignores its callbacks",async t=>{
  const a=await game(t);
  a.key("down");a.key("up");
  await a.speak("第二条");
  a.recognizers[0].final("第一条");
  assert.equal(a.box.text,"第二条");assert.equal(a.jobs.length,1);
  a.enter();a.jobs[0].ok("second");await turn();
  assert.deepEqual(a.sent,["second"]);
});
test("recognition failure leaves typed content intact, disabled switch releases hotkey",async t=>{
  const a=await game(t);a.key("down");a.key("up");
  a.box.text="草稿";a.recognizers[0].fail("device_unavailable");a.tick();
  assert.equal(a.box.text,"草稿");assert.deepEqual(a.sent,[]);
  await a.v.configure({enabled:false});
  assert.equal(a.v.status().hotkeyActive,false);
});
test("unknown prices stay unknown, manual USD requires dated currency conversion",()=>{
  const name="custom/voice/future";
  const usage={input:200,output:100,cachedInput:100};
  assert.equal(fees.quote(name,usage).cny,null);
  const models={[name]:{currency:"USD",unit:"millionTokens",input:2,output:5,cached:1}};
  assert.equal(fees.quote(name,usage,fees.validate({models})).cny,null);
  assert.throws(()=>fees.validate({models,usdCny:7}));
  const value=fees.quote(name,usage,fees.validate({models,usdCny:7,fxDate:"2026-12-18"}));
  assert.equal(value.original,0.0008);assert.equal(value.cny,0.0056);
  assert.equal(value.fx.date,"2026-12-18");
  assert.equal(fees.match("openai/text/deepseek-flash"),null);
});
test("official model matching, cache, peak periods, voice duration vs tokens",()=>{
  const usage={input:100,output:50,cachedInput:20};
  const cost=(name,u)=>fees.quote(name,u).cny;
  const before=Date.parse("2026-12-18T00:59:59Z");
  const key="deepseek/text/deepseek-flash";
  assert.equal(fees.quote(key,usage,{},before).cny,280.4/1e6);
  assert.equal(fees.quote(key,usage,{},before+1000).cny,560.8/1e6);
  assert.equal(fees.quote(key,usage,{},before+86401000).rate.period,"offPeak");
  assert.equal(fees.quote(key,usage,{},Date.parse("2026-10-01T02:00:00Z")).rate.period,"offPeak");
  assert.ok(Math.abs(cost("aliyun/text/qwen-mt-flash",{input:36,output:12})-48.6/1e6)<1e-15);
  assert.equal(cost("aliyun/voice/paraformer-realtime-v2",{durationMs:3890,serviceDurationMs:3000}),3*0.00024);
  assert.equal(cost("aliyun/voice/fun-asr-realtime",{durationMs:5000}),5*0.00033);
  assert.equal(cost("deepseek/voice/tools/asr",{durationMs:3001}),0.78*4/3600);
  assert.equal(cost("aliyun/voice/qwen-audio-3.1-asr-flash-streaming",{durationMs:5000}),null);
  assert.equal(cost("aliyun/voice/qwen-audio-3.1-asr-flash-streaming",usage),825/1e6);
});
test("Beijing daily, provider and model costs survive restart",()=>{
  const file=path.join(folder(),"stats.json");
  let now=Date.parse("2026-12-18T15:59:59.999Z");
  const stats=createStatistics(file,()=>now);
  stats.api("aliyun","qwen-mt-lite",{duration:200,outcome:"success",usage:{input:10,output:10}});
  stats.voice({provider:"aliyun",model:"fun-asr-realtime"},{durationMs:5000,type:"final",usage:{}});
  now++;
  stats.voice({provider:"deepseek",model:"tools/asr"},{durationMs:4000,type:"final",usage:{}});
  stats.api("openai","unknown",{duration:30,outcome:"failure"});
  stats.flush();
  const {estimates,series}=createStatistics(file,()=>now).snapshot({},"7d",true);
  assert.equal(series.at(-2).estimates.textCalls,1);
  assert.equal(estimates.today.calls,2);assert.equal(estimates.total.calls,4);
  assert.equal(estimates.total.textCalls,2);assert.equal(estimates.total.voiceCalls,2);
  assert.equal(estimates.total.unpriced,1);assert.equal(estimates.total.durationMs,9000);
  assert.equal(estimates.total.providers.length,3);
  assert.ok(Math.abs(estimates.total.cny-(22/1e6+5*.00033+4*.78/3600))<1e-10);
});
test("shared credentials across independent recognition and translation models; compatible IDs are open",()=>{
  const settings=new Settings(folder());
  settings.key=id=>id==="aliyun"?"mock-shared":"";
  settings.save({enabled:true,translationModel:"qwen-mt-lite"});
  assert.equal(settings.recognition().key,settings.translation().key);
  settings.save({translationModel:"future-mt",translationProtocol:"qwen-mt"});
  assert.equal(settings.recognition().model,"paraformer-realtime-v2");
  assert.equal(settings.translation().model,"future-mt");
  assert.throws(()=>settings.save({translationModel:"future-2",translationProtocol:"chat"}));
  settings.save({enabled:false});
  assert.equal(settings.translation().key,"mock-shared");
  const {payload}=require("../core/providers/aliyun");
  const body=payload("chat",{model:"future-mt",targetLanguage:"en"});
  assert.deepEqual(body.translation_options,{target_lang:"English",source_lang:"auto"});
  assert.equal(body.model,"future-mt");
  assert.equal(body.messages.length,1);assert.equal(body.messages[0].role,"user");
  assert.throws(()=>payload("x",{model:"future-mt",protocol:"unknown"}));
});
test("Esc abort reaches pending parallel and sequential providers without starting extra fallback",async()=>{
  const {translateWithBudget}=require("../core/translation_flow");
  for(const parallel of [true,false]){
    const c=new AbortController(),stopped=[];
    const result=translateWithBudget(2000,{id:"one"},[{id:"two"},{id:"three"}],(entry,{signal})=>
      new Promise((_,reject)=>signal.addEventListener("abort",()=>{stopped.push(entry.id);reject(signal.reason);})),
      ()=>{},parallel,c.signal);
    await turn();c.abort();await assert.rejects(result);
    assert.deepEqual(stopped,parallel?["one","two"]:["one"]);
  }
});
