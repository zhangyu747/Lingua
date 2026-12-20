"use strict";
const {randomUUID}=require("node:crypto");
const {adapter}=require("./adapters");
const {performance}=require("node:perf_hooks");

// One recognition session. Always invalidate before notifying subscribers.
class Session {
  constructor(cfg,notify,open=adapter) {
    this.cfg=cfg;
    this.notify=notify;
    this.open=open;
    this.id=randomUUID();
    this.abort=new AbortController();
    this.bytes=0;
    this.phase="idle";
  }
  get duration() { return Math.round(500*this.bytes/this.cfg.rate); }
  emit(type,data={}) { this.notify({type,id:this.id,durationMs:this.duration,...data}); }
  start() {
    if (this.phase!=="idle") return;
    this.phase="recording";
    this.timer=setTimeout(()=>this.stop(),this.cfg.maxSeconds*1000);
    try {
      this.stream=this.open(this.cfg,this.abort.signal,{
        partial:text=>{if(!this.abort.signal.aborted)this.emit("partial",{text});},
        fail:code=>this.fail(code),
        final:(text,usage={})=>{
          if (this.phase!=="recognizing") return;
          if (typeof text!=="string" || !text.trim()) return this.fail("no_speech");
          this.complete("final",{text:text.trim(),usage});
        }
      });
    } catch { return this.fail("adapter_start_failed"); }
    if (this.phase==="recording") this.emit("recording-start");
  }
  write(chunk) {
    if (this.phase!=="recording" || !chunk.length) return;
    const remaining=this.cfg.rate*2*this.cfg.maxSeconds-this.bytes;
    const pcm=chunk.subarray(0,remaining);
    this.bytes+=pcm.length;
    try { this.stream.write(pcm); } catch { return this.fail("audio_write_failed"); }
    if (chunk.length>=remaining) this.stop();
  }
  stop() {
    if (this.phase!=="recording") return;
    this.released??=performance.now();
    this.phase="recognizing";
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>this.fail("recognition_timeout"),this.cfg.timeoutMs);
    this.emit("recording-end");
    if (!this.bytes || this.bytes%2) return this.fail("empty_or_invalid_audio");
    if (this.phase==="recognizing") this.stream.end();
  }
  cancel() { this.complete("cancelled"); }
  fail(code) { this.complete("error",{code}); }
  complete(type,data={}) {
    if (this.phase==="done") return;
    this.phase="done";
    const latencyMs=this.released==null?null:Math.round(performance.now()-this.released);
    clearTimeout(this.timer);
    this.abort.abort();
    this.stream=null;
    this.emit(type,{latencyMs,...data});
  }
}
module.exports={Session};

