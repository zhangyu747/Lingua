"use strict";
// Only the console tail can renew focus. The image endpoint returns a readiness bit.
// No API in this module can submit a chat message or start a recording.
class Chat {
  constructor(voice,translate,clock=Date.now) {
    this.voice=voice;
    this.translate=translate;
    this.clock=clock;
    this.active=null;
    this.closing=Promise.resolve();
    voice.gameGate=()=>this.live() && this.active.empty && !this.active.accepted && !this.active.recognized;
    voice.on("voice",e=>this.event(e));
    voice.on("notice",e=>{
      if(this.live()&&e.code!=="usage_save_failed")this.active.error=true;
    });
  }
  live(id=this.active?.id){
    return !!this.active && this.active.id===id && this.voice.settings.options.enabled &&
      this.active.until>this.clock();
  }
  close() {
    const prev=this.active;
    if(!prev)return;
    this.active=null;
    clearTimeout(this.expiry);
    prev.work?.controller.abort();
    this.closing=this.voice.disarm();
  }
  // Monotonic revision within a short-lived chat. Timestamps discard delayed log batches.
  pulse(line) {
    const m=/\[LCT\] V3 ([a-z0-9]{8,36}) (\d{13}) (\d{1,7}) ([oxc]) (translation|bilingual) ([a-zA-Z-]{2,16}) (\d{1,3})\s*$/.exec(line);
    if(!m)return false;
    const [,id,ts,revision,flag,mode,target,cap]=m;
    if(flag==="c"){if(this.active?.id===id)this.close();return true;}
    if(!this.voice.settings.options.enabled||Math.abs(this.clock()-Number(ts))>850)return true;
    if(this.active&&Number(ts)<this.active.time)return true;
    if(!this.live(id)) {
      if(this.active)this.close();
      if(flag!=="o")return true;
      const state=this.active={id,mode,target,cap:Number(cap),revision:0};
      this.closing.then(async()=>{
        if(!this.live(id))return;
        try {await this.voice.arm();}
        catch {if(this.active===state)state.error=true;}
      });
    }
    const state=this.active;
    if(state.mode!==mode||state.target!==target||state.cap!==Number(cap)){this.close();return true;}
    if(+revision<state.revision)return true;
    state.time=Number(ts);
    state.until=state.time+1150;
    state.empty=flag==="o";
    if(+revision>state.revision) {
      state.revision=+revision;
      state.work?.controller.abort();
      state.work=null;
      if(state.recording)this.voice.cancel(state.recording);
      state.recognized=null;
    }
    clearTimeout(this.expiry);
    this.expiry=setTimeout(()=>this.close(),Math.max(1,state.until-this.clock())).unref();
    return true;
  }
  event(e) {
    const s=this.active;
    if(!this.live()||this.voice.current?.source==="probe"||this.voice.current?.source==="manual")return;
    if(e.type==="recording-start"&&s.empty){
      s.recording=e.id;
      s.error=false;
      s.recognized=null;
      s.work?.controller.abort();
      s.work=null;
      return;
    }
    if(s.recording!==e.id)return;
    if(e.type==="error"||e.type==="cancelled"){
      s.recording=null;s.error=e.type==="error";
    }
    if(e.type!=="final"||!s.empty)return;
    s.recording=null;
    const text=e.text.trim();
    if(!text||text.length>400||/^[\/\\]|[\x00-\x1f\x7f]/.test(text)){s.error=true;return;}
    // Release the binding before the player edits the draft.
    this.closing=this.voice.disarm();
    s.recognized=text;
    this.begin(s,text);
  }
  begin(s,text){
    s.work?.controller.abort();
    const controller=new AbortController();
    const work=s.work={text,revision:s.revision,controller};
    work.result=Promise.resolve().then(()=>{
      controller.signal.throwIfAborted();
      return this.translate({text,targetLanguage:s.target,
        outgoing:s.mode+(s.cap?":"+s.cap:"")},controller.signal);
    }).then(result=>result.translation||null,()=>null);
    return work;
  }
  recording(id) {
    const job=this.voice.current;
    return this.live(id) && job?.source==="hotkey" && !job.releasing &&
      this.active.recording===job.session.id && job.session.phase==="recording" && job.session.bytes>0;
  }
  ready(id) {return this.live(id)&&!!(this.active.recognized||this.active.error);}
  async read({s:id,r,action,text}) {
    const state=this.active;
    if(!this.live(id)||!Number.isSafeInteger(r)||r<0||r>9999999)return "!";
    // HTTPS may beat the 250 ms console tail after editing.
    if(action==="edit"&&state.accepted&&r>state.revision){
      state.work?.controller.abort();state.work=null;state.revision=r;
    }
    if(state.revision!==r)return "!";
    if(action==="draft"){
      if(state.error){state.error=false;return "E";}
      if(state.accepted&&state.empty&&state.work)return "+"+state.work.text;
      if(!state.recognized||!state.empty)return "!";
      state.accepted=true;
      const draft=state.recognized;
      state.recognized=null;
      return "+"+draft;
    }
    if(!state.accepted)return "!";
    let work=state.work;
    if(action==="edit"){
      if(typeof text!=="string"||!text.trim()||text.length>400||/^[\/\\]|[\x00-\x1f\x7f]/.test(text))return "!";
      if(!work)work=this.begin(state,text.trim());
      if(work.text!==text.trim())return "!";
    }
    if(!work||!["edit","result"].includes(action))return "!";
    const tr=await work.result;
    if(!this.live(id)||state.work!==work||work.controller.signal.aborted)return "!";
    if(!tr){state.work=null;return "E";}
    return "="+tr;
  }
}
module.exports={Chat};
