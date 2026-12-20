"use strict";
// Independent desktop child. Private stdin/stdout only. No bridge token, listening port or game access.
const {Voice}=require("../voice");
const readline=require("node:readline");
const path=require("node:path");


function safe(message) {
  return typeof message==="string" && /^[a-z][a-z0-9_]{1,60}$/.test(message)?message:"voice_request_failed";
}
async function dispatch(voice,{method,params={}}) {
  switch(method) {
    case "status":return voice.status();
    case "devices":return voice.devices();
    case "usage":return voice.usage();
    case "configure":return voice.configure(params);
    case "hotkey.arm":await voice.arm();return voice.status();
    case "hotkey.disarm":await voice.disarm();return voice.status();
    case "record.start":
    case "api.test":
      if(params.confirmUpload!==true)throw Error("confirm_audio_upload");
      return {taskId:voice.start(method==="api.test"?"probe":"manual")};
    case "record.stop":
    case "record.cancel":
      if(typeof params.taskId!=="string")throw Error("task_id_required");
      return {accepted:method==="record.stop"?voice.release(params.taskId):voice.cancel(params.taskId)};
    default:throw Error("unknown_method");
  }
}
async function run() {
  const dir=process.env.LINGUA_VOICE_DIR;
  if(!dir||!path.isAbsolute(dir))throw Error("voice_directory_required");
  const voice=new Voice({dir,translationFile:process.env.BABEL_TOWER_CONFIG_DIR &&
    path.join(process.env.BABEL_TOWER_CONFIG_DIR,"config.json"),
    development:process.env.LINGUA_VOICE_DEV_HOTKEY==="1"});
  const send=data=>process.stdout.write(JSON.stringify(data)+"\n");
  voice.on("voice",event=>send({event}));
  voice.on("notice",notice=>send({notice:{code:safe(notice.code)}}));
  const input=readline.createInterface({input:process.stdin,terminal:false});
  process.stdout.on("error",()=>{input.close();process.stdin.destroy();voice.close();});
  input.on("close",()=>voice.close());
  try {
    for await(const line of input) {
      let id=null;
      try {
        const request=JSON.parse(line);
        if (!Number.isSafeInteger(request?.id))throw Error("request_id_required");
        id=request.id;
        const result=await dispatch(voice,request);
        send({id,result});
      } catch(e) {send({id,error:safe(e.message)});}
    }
  } finally {await voice.close();}
}
if(require.main===module)run().catch(()=>{process.exitCode=1;});
module.exports={dispatch};
