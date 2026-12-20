"use strict";
const {EventEmitter}=require("node:events");
const {Settings}=require("./settings");
const {Stats}=require("./stats");
const {Session}=require("./session");
const windows=require("./windows");
const path=require("node:path");

class Voice extends EventEmitter {
  constructor({dir,translationFile,development=false,onUsage},audio=windows,open) {
    super();
    if(!dir || !path.isAbsolute(dir))throw Error("voice_directory_required");
    this.settings=new Settings(dir,translationFile);
    this.stats=new Stats(dir);
    this.development=development;
    this.onUsage=onUsage;
    this.audio=audio;
    this.open=open;
    this.current=null;
    this.binding=null;
    this.closed=false;
    this.revision=0;
  }
  status() {
    const job=this.current;
    return {settings:this.settings.view(),hotkeyActive:!!this.binding,
      phase:job?.session.phase??"idle",taskId:job?.session.id??null,
      durationMs:job?.session.duration??0,closed:this.closed};
  }
  devices(){return this.audio.devices();}
  usage(){return this.stats.view();}
  async configure(patch) {
    if(this.closed)throw Error("closed");
    if(Object.hasOwn(patch,"hotkey")) {
      if(typeof patch.hotkey!=="string")throw Error("invalid_shortcut");
      windows.parseShortcut(patch.hotkey);
      if(this.audio===windows && !this.gameGate && patch.hotkey!==this.settings.options.hotkey){
        // Only standalone development mode reserves a Windows hotkey.
        const check=await windows.bind(patch.hotkey,()=>{},()=>{},false);
        await check.dispose();
      }
    }
    this.settings.save(patch);
    const active=!!this.binding;
    const closing=this.disarm();
    this.cancel();
    const version=this.revision;
    await closing;
    if(active&&version===this.revision&&this.settings.options.enabled)await this.arm();
    return this.status();
  }
  async disarm() {
    this.revision++;
    const old=this.binding;
    this.binding=null;
    if(this.current?.source==="hotkey")this.cancel();
    await old?.dispose();
  }
  async arm() {
    if(!this.development&&!this.gameGate)throw Error("development_only");
    if(this.closed||!this.settings.options.enabled)throw Error("voice_disabled");
    if(this.binding)return;
    const version=++this.revision;
    let held=null;
    const binding=await this.audio.bind(this.settings.options.hotkey,action=>{
      if(this.closed||version!==this.revision)return;
      if(action==="tap-failed") {this.emit("notice",{code:"shortcut_tap_failed"});return;}
      if(action==="down") {
        if(held||this.gameGate&&!this.gameGate()||
            this.current?.session.phase==="recording"&&!this.current.releasing)return;
        try {held=this.start("hotkey");}
        catch(e){this.emit("notice",{code:e.message});}
        return;
      }
      if(held){
        if(action==="cancel")this.cancel(held);
        else if(action==="up")this.release(held);
      }
      held=null;
    },code=>{
      if(version!==this.revision)return;
      this.binding=null;
      if(this.current?.source==="hotkey")this.cancel();
      this.emit("notice",{code});
    },!!this.gameGate);
    if(this.closed||version!==this.revision)return binding.dispose();
    this.binding=binding;
  }
  start(source="manual") {
    if(this.closed||!this.settings.options.enabled)throw Error("voice_disabled");
    if(this.current?.session.phase==="recording"&&!this.current.releasing)throw Error("already_recording");
    const cfg=this.settings.recognition();
    if(source==="probe")cfg.maxSeconds=Math.min(5,cfg.maxSeconds);
    this.cancel();
    const job={source};
    job.session=new Session(cfg,e=>this.receive(job,e),this.open);
    this.current=job;
    job.session.start();
    if(this.current===job) {
      try {
        job.capture=this.audio.record({rate:cfg.rate,maxSeconds:cfg.maxSeconds,device:this.settings.options.device},
          data=>{if(this.current===job)job.session.write(data);},code=>{
            if(this.current!==job)return;
            if(code)job.session.fail(code);
            else job.session.stop();
          });
      } catch {job.session.fail("capture_start_failed");}
    }
    return job.session.id;
  }
  receive(job,event) {
    if(this.current!==job)return;
    if(event.type==="recording-end"){clearTimeout(job.flushTimer);job.capture?.dispose();}
    if(["final","error","cancelled"].includes(event.type)) {
      this.current=null;
      clearTimeout(job.flushTimer);
      job.capture?.dispose();
      try {this.onUsage?.(job.session.cfg,event);this.stats.add(job.session.cfg,event);}
      catch {this.emit("notice",{code:"usage_save_failed"});}
    }
    this.emit("voice",event);
  }
  release(id) {
    const job=this.current;
    if(!job||job.session.id!==id||job.releasing||job.session.phase!=="recording")return false;
    job.releasing=true;
    job.session.released=performance.now();
    job.flushTimer=setTimeout(()=>job.session.fail("capture_stop_timeout"),1200);
    if(job.capture)job.capture.stop();
    else queueMicrotask(()=>{if(this.current===job)job.capture?.stop();});
    return true;
  }
  cancel(id=this.current?.session.id) {
    if(!this.current||this.current.session.id!==id)return false;
    this.current.session.cancel();
    return true;
  }
  async close() {
    this.closed=true;
    const pending=this.disarm();
    this.cancel();
    await pending;
  }
}
module.exports={Voice};
