"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const path=require("node:path"),fs=require("node:fs"),os=require("node:os");
const {once}=require("node:events");
const {setTimeout:sleep}=require("node:timers/promises");
const {Voice}=require("../core/voice");
const {Settings,deepKey}=require("../core/voice/settings");
const {Stats}=require("../core/voice/stats");
const {Session}=require("../core/voice/session");
const {dispatch}=require("../core/desktop/voice");
const {streaming,upload}=require("../core/voice/adapters");
const {parseShortcut}=require("../core/voice/windows");
const root=fs.mkdtempSync(path.join(process.env.VOICE_TEST_DIR||os.tmpdir(),"voice-"));
const dir=()=>fs.mkdtempSync(path.join(root,"case-"));
const custom={provider:"custom",customModel:"voice-x",baseUrl:"http://127.0.0.1:3210/v1",enabled:true};
function setup(development=true){
  const audio={registrations:[],captures:[],
    async devices(){return ["default","other"];},
    async bind(key,callback,lost){
      const row={key,callback,lost,dispose(){this.closed=true;}};
      this.registrations.push(row);return row;
    },
    record(cfg,write,exit){
      const cap={cfg,write,exit,stop(){exit(null);},dispose(){this.closed=true;}};
      this.captures.push(cap);return cap;
    }
  };
  const tasks=[],events=[];
  const voice=new Voice({dir:dir(),development},audio,(cfg,signal,cb)=>{
    const task={cfg,signal,cb,write(){},end(){this.ended=true;}};
    tasks.push(task);return task;
  });
  voice.on("voice",e=>events.push(e));
  return {voice,audio,tasks,events};
}
test("off by default and persisted, no captures or API attempts",async()=>{
  const {voice,audio,tasks}=setup();
  assert.equal(voice.status().settings.enabled,false);
  assert.throws(()=>voice.start(),/disabled/);
  await assert.rejects(voice.arm(),/disabled/);
  assert.equal(audio.captures.length+tasks.length,0);
  await voice.configure(custom);
  const restored=new Settings(path.dirname(voice.settings.file));
  assert.equal(restored.view().enabled,true);
  assert.equal(restored.view().provider,"custom");
  await voice.configure({enabled:false});
  assert.throws(()=>voice.settings.recognition(),/disabled/);
});
test("hotkey development opt-in, API test confirmation and duration limit",async()=>{
  const {voice,tasks}=setup(false);
  await voice.configure(custom);
  await assert.rejects(voice.arm(),/development_only/);
  await assert.rejects(dispatch(voice,{method:"api.test"}),/confirm_audio/);
  const {taskId}=await dispatch(voice,{method:"api.test",params:{confirmUpload:true}});
  assert.equal(tasks[0].cfg.maxSeconds,5);
  await assert.rejects(dispatch(voice,{method:"record.cancel"}),/task_id/);
  assert.ok(voice.cancel(taskId));
  assert.throws(()=>parseShortcut("Ctrl+Ctrl+F2"));
  assert.throws(()=>parseShortcut("F12"));
});
test("press hold release, repeat guard, switch device and hotkey, disable releases everything",async()=>{
  const {voice,audio,tasks,events}=setup();
  await voice.configure(custom);await voice.arm();
  const first=audio.registrations[0];
  first.callback("down");first.callback("down");
  assert.equal(tasks.length,1);
  audio.captures[0].write(Buffer.alloc(3200));
  assert.equal(voice.status().durationMs,100);
  first.callback("up");
  assert.ok(audio.captures[0].closed&&tasks[0].ended);
  tasks[0].cb.final("只在内存中");
  assert.deepEqual(events.map(e=>e.type),["recording-start","recording-end","final"]);
  await voice.configure({device:"other",hotkey:"Shift+F7",customRate:24000});
  assert.ok(first.closed);
  first.callback("down");assert.equal(tasks.length,1);
  const second=audio.registrations[1];
  assert.equal(second.key,"Shift+F7");
  second.callback("down");assert.equal(audio.captures[1].cfg.device,"other");
  assert.equal(audio.captures[1].cfg.rate,24000);
  await voice.configure({enabled:false});
  assert.ok(audio.captures[1].closed&&second.closed&&tasks[1].signal.aborted);
  second.callback("down");
  assert.equal(tasks.length,2);
  assert.ok(!fs.readFileSync(voice.stats.file,"utf8").includes("只在内存中"));
});
test("cancel, rapid sessions, delayed partial/final and stale releases",async()=>{
  const {voice,audio,tasks,events}=setup();
  await voice.configure(custom);
  const a=voice.start();
  assert.throws(()=>voice.start(),/already_recording/);
  voice.cancel(a);
  const b=voice.start();
  audio.captures[1].write(Buffer.alloc(200));voice.release(b);
  const c=voice.start();
  assert.equal(voice.release(b),false);
  assert.equal(voice.cancel(a),false);
  for(const task of tasks.slice(0,2)){
    task.cb.partial("stale");task.cb.final("stale");task.cb.fail("stale");
    assert.ok(task.signal.aborted);
  }
  audio.captures[2].write(Buffer.alloc(200));voice.release(c);
  tasks[2].cb.final("new");tasks[2].cb.final("again");
  assert.deepEqual(events.filter(e=>e.text).map(e=>e.text),["new"]);
  assert.equal(voice.usage().total.cancelled,2);
  assert.equal(voice.usage().total.success,1);
});
test("disconnect, permission, empty input, timeout and recovery",async()=>{
  const {voice,audio,tasks,events}=setup();
  await voice.configure({...custom,timeoutMs:1000});
  for(const code of ["device_unavailable","microphone_access_denied"]){
    voice.start();audio.captures.at(-1).exit(code);
    assert.equal(events.at(-1).code,code);
  }
  voice.release(voice.start());
  assert.equal(events.at(-1).code,"empty_or_invalid_audio");
  const id=voice.start();audio.captures.at(-1).write(Buffer.alloc(20));voice.release(id);
  await sleep(1050);
  assert.equal(events.at(-1).code,"recognition_timeout");
  assert.ok(tasks.at(-1).signal.aborted);
  assert.equal(voice.usage().total.failed,4);
  voice.start();await voice.close();
  assert.equal(voice.status().phase,"idle");
});
test("hard PCM limit and last frame drain",async()=>{
  const {voice,audio,tasks}=setup();
  await voice.configure({...custom,maxSeconds:1});
  voice.start();audio.captures[0].write(Buffer.alloc(36000));
  assert.equal(voice.status().durationMs,1000);
  assert.equal(tasks[0].ended,true);
  tasks[0].cb.final("done");
  voice.start();
  const cap=audio.captures[1];
  cap.stop=()=>{cap.write(Buffer.alloc(1600));cap.exit(null);};
  voice.release(voice.status().taskId);
  assert.equal(voice.status().durationMs,50);
  await voice.close();
});
test("explicit protocol for unlisted ID, fixed DeepSeek, no implicit provider switch",()=>{
  const s=new Settings(dir());
  assert.throws(()=>s.save({aliyunModel:"future-id"}),/select_protocol/);
  assert.throws(()=>s.save({aliyunProtocol:"other"}),/unsupported_protocol/);
  s.save({aliyunModel:"future-id",aliyunProtocol:"dashscope-duplex",translationModel:"text-new",translationProtocol:"qwen-mt"});
  assert.equal(new Settings(path.dirname(s.file)).view().aliyunModel,"future-id");
  assert.equal(s.view().translationModel,"text-new");
  assert.throws(()=>s.save({deepseekModel:"unused"}),/fixed/);
  assert.throws(()=>s.save({baseUrl:"http://example.org/v1"}),/invalid_base_url/);
  assert.throws(()=>s.save({baseUrl:"https://name:pass@example.org/"}),/invalid_base_url/);
  const other=path.join(dir(),"other.json");
  fs.writeFileSync(other,JSON.stringify({openai:{baseUrl:"https://api.deepseek.com.example.org/",apiKey:"dummy"}}));
  assert.throws(()=>deepKey(other),/unavailable/);
  if(!process.env.LINGUA_VAULT)assert.throws(()=>s.save({aliyunKey:"dummy"}),/vault_required/);
});
test("usage Beijing midnight, by model, totals restored without transcript",()=>{
  const location=dir(),stats=new Stats(location);
  const t=Date.parse("2026-01-01T15:59:59.999Z");
  for(const i of [0,1])stats.add({provider:"aliyun",model:"model"+i},
    {type:"final",durationMs:2000,text:"discard transcript",latencyMs:300+2*i,usage:{durationMs:2000,inputTokens:50}},t+i);
  const {today,total}=new Stats(location).view(t+1);
  assert.equal(today.count,1);assert.equal(total.count,2);assert.equal(total.durationMs,4000);
  assert.equal(total.averageLatencyMs,301);assert.equal(total.models.length,2);
  assert.equal(total.inputTokens,100);
  assert.ok(!fs.readFileSync(stats.file,"utf8").includes("discard transcript"));
});

const WebSocket=require("../core/voice/node_modules/ws");
const http=require("node:http");
const {spawn}=require("node:child_process");
const {createInterface}=require("node:readline");
const common={rate:16000,maxSeconds:3,timeoutMs:1200};
test("loopback duplex handshake, PCM queue, live partial, sentence assembly and usage", {timeout:5000},async t=>{
  const server=new WebSocket.Server({host:"127.0.0.1",port:0});
  t.after(()=>{for(const c of server.clients)c.terminate();server.close();});
  await once(server,"listening");
  const events=[];
  let resolve;
  const result=new Promise(r=>resolve=r);
  const cfg={...common,provider:"aliyun",model:"future-id",key:"dummy",vocabularyId:"hotwords"};
  const session=new Session(cfg,e=>{
    events.push(e);
    if(e.type==="partial")session.stop();
    if(["error","final"].includes(e.type))resolve(e);
  },(c,s,e)=>streaming(c,s,e,opts=>new WebSocket("ws://127.0.0.1:"+server.address().port,opts)));
  server.on("connection",(ws,req)=>{
    assert.equal(req.headers.authorization,"Bearer dummy");
    let task_id;
    const reply=(event,payload={})=>ws.send(JSON.stringify({header:{event,task_id},payload}));
    ws.on("message",(raw,binary)=>{
      if(binary) {
        assert.equal(raw.length,3200);
        reply("result-generated",{output:{sentence:{text:"临时",sentence_end:false}}});
        return;
      }
      const m=JSON.parse(raw);
      if(m.header.action==="run-task"){
        task_id=m.header.task_id;
        assert.equal(m.payload.model,cfg.model);
        assert.equal(m.payload.parameters.vocabulary_id,"hotwords");
        reply("task-started");return;
      }
      assert.equal(m.header.action,"finish-task");
      for(const [begin_time,text] of [[0,"第一句"],[0,"第一句"],[50,"第二句"]]){
        reply("result-generated",{output:{sentence:{begin_time,text,sentence_end:true}}});
      }
      reply("task-finished",{usage:{duration:1,input_tokens:8}});
    });
  });
  session.start();session.write(Buffer.alloc(3200));
  const e=await result;
  assert.equal(e.text,"第一句第二句");assert.equal(e.usage.durationMs,1000);
  assert.deepEqual(events.map(x=>x.type),["recording-start","partial","recording-end","final"]);
});
test("custom OpenAI loopback transcription: only upload after release, exact WAV, redirect blocked",async t=>{
  const requests=[];
  const server=http.createServer(async(req,res)=>{
    const data=[];for await(const b of req)data.push(b);
    requests.push({url:req.url,auth:req.headers.authorization,body:Buffer.concat(data)});
    if(requests.length===2)res.writeHead(307,{Location:"/leak"});
    res.end(JSON.stringify({text:"自定义接口"}));
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(()=>{server.close();server.closeAllConnections();});
  const cfg={...common,rate:24000,provider:"custom",model:"editable",key:"dummy",language:"zh",
    prompt:"米娜",baseUrl:"http://127.0.0.1:"+server.address().port+"/v1"};
  for(let i=0;i<2;i++){
    let resolve;
    const done=new Promise(r=>resolve=r);
    const session=new Session(cfg,e=>{if(e.type==="final"||e.type==="error")resolve(e);});
    session.start();session.write(Buffer.alloc(4800));assert.equal(requests.length,i);
    session.stop();
    const event=await done;
    if(i===0)assert.equal(event.text,"自定义接口");
    else assert.equal(event.code,"upload_failed");
  }
  assert.equal(requests.length,2);
  const {body,url,auth}=requests[0];
  assert.equal(url,"/v1/audio/transcriptions");
  assert.equal(auth,"Bearer dummy");
  assert.ok(body.includes("editable")&&body.includes("米娜"));
  assert.equal(body.readUInt32LE(body.indexOf("RIFF")+24),24000);
  assert.equal(body.readUInt32LE(body.indexOf("RIFF")+40),4800);
});
test("DeepSeek sends file only, cancellation aborts in-flight request, late return ignored",async()=>{
  let requests=0,resolve;
  const response=new Promise(r=>resolve=r);
  const events=[];
  const session=new Session({...common,provider:"deepseek",key:"dummy"},e=>events.push(e),
    (c,s,e)=>upload(c,s,e,async(url,opts)=>{
      assert.equal(url,"https://api.deepseek.com/v1/tools/asr");
      assert.deepEqual(Array.from(opts.body.keys()),["file"]);
      requests++;return response;
    }));
  session.start();session.write(Buffer.alloc(100));
  assert.equal(requests,0);session.stop();assert.equal(requests,1);
  session.cancel();assert.ok(session.abort.signal.aborted);
  resolve(Response.json({text:"late"}));await sleep(5);
  assert.equal(events.at(-1).type,"cancelled");
  assert.equal(events.length,3);
});
test("standalone IPC requires no bridge, rejects unapproved hotkeys and private methods",async t=>{
  const child=spawn(process.execPath,[path.resolve(__dirname,"../core/desktop/voice.js")],
    {windowsHide:true,env:{LINGUA_VOICE_DIR:dir(),SystemRoot:process.env.SystemRoot}});
  t.after(()=>{if(child.exitCode===null)child.kill();});
  const lines=createInterface({input:child.stdout});
  async function rpc(method,params){
    child.stdin.write(JSON.stringify({id:1,method,params})+"\n");
    return JSON.parse((await once(lines,"line"))[0]);
  }
  assert.equal((await rpc("status")).result.settings.enabled,false);
  assert.equal((await rpc("configure",custom)).result.settings.enabled,true);
  assert.equal((await rpc("hotkey.arm")).error,"development_only");
  assert.equal((await rpc("translation")).error,"unknown_method");
  assert.equal((await rpc("configure",{enabled:false})).result.settings.enabled,false);
  child.stdin.end();
  assert.equal((await once(child,"close"))[0],0);
});


test("optional Qwen hotwords use built-in hero terms only and model-specific vocabulary resets",()=>{
  const settings=new Settings(dir());
  settings.key=()=>"dummy";
  settings.save({enabled:true,aliyunModel:"qwen-audio-3.1-asr-flash-streaming",vocabularyId:"test-vocab"});
  assert.equal(settings.recognition().vocabulary,undefined);
  settings.save({useHeroVocabulary:true});
  assert.equal(settings.recognition().vocabulary["米娜"],2);
  settings.save({aliyunModel:"fun-asr-realtime"});
  assert.equal(settings.recognition().vocabulary,undefined);
  assert.equal(settings.recognition().vocabularyId,"");
});
test("rapid press while previous microphone is flushing invalidates old callbacks",async()=>{
  const {voice,audio,events}=setup();
  await voice.configure(custom);await voice.arm();
  const key=audio.registrations[0].callback;
  key("down");audio.captures[0].stop=()=>{};
  key("up");key("down");
  assert.equal(audio.captures.length,2);
  assert.equal(events[1].type,"cancelled");
  audio.captures[0].exit("device_unavailable");
  assert.equal(voice.status().phase,"recording");
  await voice.close();
});
test("native missing endpoint never falls back to a different device",{
  skip:process.platform!=="win32"||!fs.existsSync(path.resolve(__dirname,"../core/voice/lingua-audio.exe"))
},async()=>{
  const audio=require("../core/voice/windows");
  const code=await new Promise(resolve=>audio.record({device:"{invalid-test-device}",rate:16000,maxSeconds:1},
    ()=>assert.fail("unexpected audio"),resolve));
  assert.equal(code,"device_unavailable");
});
