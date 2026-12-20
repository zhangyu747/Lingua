"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const path=require("node:path"),os=require("node:os"),fs=require("node:fs");
const {fork}=require("node:child_process"),{once}=require("node:events");
const {setTimeout:sleep}=require("node:timers/promises");
const net=require("node:net");
test("service restart checks enabled engines only and accounts for probe tokens separately from chats",async t=>{
  const root=path.join(__dirname,"..");
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),"stage03rpc-"));
  async function boot(){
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
  return {rpc,stop:async()=>{const end=once(child,"exit");child.kill();await end}}
  }
  const first=await boot()
  assert.equal((await first.rpc("config.get")).autoTest,false)
  assert.deepEqual((await first.rpc("system.overview")).connections,{})
  await first.rpc("config.save",{primary:"aliyun",fallbacks:["bing"],providerSettings:{id:"aliyun",apiKey:"fixture-voice-only",model:"qwen-mt-flash"}})
  await first.rpc("config.save",{autoTest:true})
  const before=(await first.rpc("stats.get")).estimates
  await first.stop()
  const second=await boot()
  let overview=await second.rpc("system.overview")
  for(let i=0;i<60 && (overview.connections.bing?.pending || overview.connections.aliyun?.pending);i++){
    await sleep(50)
    overview=await second.rpc("system.overview")
  }
  assert.equal(overview.connections.bing?.ok,true)
  assert.deepEqual(Object.keys(overview.connections).sort(),["aliyun","bing"])
  assert.equal(overview.connections.aliyun.ok,true)
  const after=(await second.rpc("stats.get")).estimates.total
  assert.equal(after.translations,before.total.translations)
  assert.equal(after.input,40)
  assert.equal(after.output,10)
  assert.ok(Math.abs(after.cny-0.0000475)<1e-9)
  assert.deepEqual((await second.rpc("system.overview")).connections,overview.connections)
  await second.rpc("config.save",{autoTest:false})
  await second.stop()
  const third=await boot()
  assert.deepEqual((await third.rpc("system.overview")).connections,{})
  assert.deepEqual((await third.rpc("config.get")).fallbacks,["bing"])
})
