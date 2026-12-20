"use strict";
const WebSocket = require("ws");
const {randomUUID} = require("node:crypto");
const presets = ["paraformer-realtime-v2", "fun-asr-realtime", "qwen-audio-3.1-asr-flash-streaming"];
const dashscope = "wss://dashscope.aliyuncs.com/api-ws/v1/inference";
const deepseek = "https://api.deepseek.com/v1/tools/asr";

function wav(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write("RIFF"); h.writeUInt32LE(pcm.length+36,4); h.write("WAVEfmt ",8);
  h.writeUInt32LE(16,16); h.writeUInt16LE(1,20); h.writeUInt16LE(1,22);
  h.writeUInt32LE(rate,24); h.writeUInt32LE(rate*2,28);
  h.writeUInt16LE(2,32); h.writeUInt16LE(16,34);
  h.write("data",36); h.writeUInt32LE(pcm.length,40);
  return new Blob([h,pcm], {type:"audio/wav"});
}

function statusCode(status) {
  if (status===401 || status===403) return "auth_denied";
  if (status===429) return "quota_or_rate_limit";
  return "http_"+status;
}

// A session is single-use. No automatic retry, fallback model or redirect.
function upload(cfg, signal, {fail, final}, request=fetch) {
  const chunks = [];
  const custom = cfg.provider==="custom";
  signal.addEventListener("abort",()=>{chunks.length=0;},{once:true});
  return {
    write(chunk) { if (!signal.aborted) chunks.push(chunk); },
    async end() {
      if (signal.aborted) return;
      const form = new FormData();
      form.append("file", wav(Buffer.concat(chunks),cfg.rate),"speech.wav");
      chunks.length=0;
      const url = custom ? cfg.baseUrl+"/audio/transcriptions" : deepseek;
      if (custom) {
        form.append("model",cfg.model);
        if (cfg.language) form.append("language",cfg.language);
        if (cfg.prompt) form.append("prompt",cfg.prompt);
        form.append("response_format","json");
      }
      try {
        const headers = cfg.key ? {Authorization:"Bearer "+cfg.key} : {};
        const res = await request(url,{method:"POST",redirect:"error",signal,headers,body:form});
        if (!res.ok) {
          await res.body?.cancel();
          return fail(statusCode(res.status));
        }
        const data = await res.json();
        if (!signal.aborted) final(data.text, {durationMs:data.duration_ms});
      } catch {
        if (!signal.aborted) fail("upload_failed");
      }
    }
  };
}

function streaming(cfg, signal, {fail, partial, final}, connect=opts=>new WebSocket(dashscope,opts)) {
  const id = randomUUID().replaceAll("-","");
  const ws = connect({headers:{Authorization:"Bearer "+cfg.key}, handshakeTimeout:6000,
    perMessageDeflate:false, maxPayload:1024*1024, followRedirects:false});
  let ready=false, ended=false, finished=false, durationMs=0;
  let inputTokens,outputTokens;
  const queue=[], sentences=new Map();
  const timer=setTimeout(()=>fail("stream_start_timeout"),8000);
  signal.addEventListener("abort",()=>{
    clearTimeout(timer);
    queue.length=0;
    sentences.clear();
    ws.terminate();
  },{once:true});
  function send(data) {
    if (signal.aborted) return;
    if (ws.readyState!==WebSocket.OPEN || ws.bufferedAmount>512*1024) return fail("stream_unavailable");
    ws.send(data,err=>{if(err&&!signal.aborted)fail("stream_write_failed");});
  }
  function command(action,payload) {
    send(JSON.stringify({header:{action,task_id:id,streaming:"duplex"},payload}));
  }
  function finish() { command("finish-task",{input:{}}); }
  ws.on("open",()=>{
    const parameters={format:"pcm",sample_rate:cfg.rate};
    if (cfg.vocabularyId) parameters.vocabulary_id=cfg.vocabularyId;
    if (cfg.vocabulary) parameters.vocabulary=cfg.vocabulary;
    command("run-task",{task_group:"audio", task:"asr", function:"recognition",
      model:cfg.model,parameters,input:{}});
  });
  ws.on("error",error=>{
    if (signal.aborted) return;
    const status=/Unexpected server response: (\d{3})/.exec(error.message);
    fail(status ? statusCode(Number(status[1])) : "stream_connection_failed");
  });
  ws.on("close",()=>{ if (!finished && !signal.aborted) fail("stream_closed"); });
  ws.on("message",raw=>{
    if (signal.aborted || finished) return;
    let msg;
    try { msg=JSON.parse(raw); } catch { return fail("invalid_stream_response"); }
    const {header,payload}=msg||{};
    if (header?.task_id!==id) return fail("unexpected_task");
    const usage=payload?.usage;
    if (Number.isFinite(usage?.duration)) durationMs=Math.max(durationMs,usage.duration*1000);
    if(Number.isSafeInteger(usage?.input_tokens))inputTokens=usage.input_tokens;
    if(Number.isSafeInteger(usage?.output_tokens))outputTokens=usage.output_tokens;
    switch (header.event) {
      case "task-started":
        if (ready) return;
        ready=true;
        clearTimeout(timer);
        for (const chunk of queue) send(chunk);
        queue.length=0;
        if (ended) finish();
        break;
      case "result-generated": {
        const s=payload?.output?.sentence;
        if (!s || s.heartbeat || !s.text || typeof s.text!=="string") return;
        if (s.sentence_end) sentences.set(s.begin_time??sentences.size,s.text);
        else partial([...sentences.values()].join("")+s.text);
        break;
      }
      case "task-finished":
        if (!ended || !ready) return fail("premature_finish");
        finished=true;
        final([...sentences.values()].join(""),{durationMs,
          inputTokens,outputTokens});
        break;
      case "task-failed": {
        const code=String(header.error_code);
        fail(/Auth|AccessDenied/i.test(code)?"auth_denied":
          /Rate|Quota|Throttl/i.test(code)?"quota_or_rate_limit":
          /InvalidParameter|Model/i.test(code)?"model_or_parameters_invalid":"stream_task_failed");
        break;
      }
    }
  });
  return {
    write(chunk) {
      if (ended || signal.aborted) return;
      if (ready) send(chunk);
      else queue.push(chunk);
    },
    end() {
      if (!ended && !signal.aborted) { ended=true; if (ready) finish(); }
    }
  };
}

function adapter(cfg, signal, events) {
  return cfg.provider==="aliyun" ? streaming(cfg,signal,events) : upload(cfg,signal,events);
}
module.exports={adapter,streaming,upload,presets};
