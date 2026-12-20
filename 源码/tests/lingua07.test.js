"use strict";
const test=require("node:test"), assert=require("node:assert/strict");
const fs=require("node:fs"), vm=require("node:vm"), path=require("node:path"), os=require("node:os");
const {spawnSync}=require("node:child_process");
const {crc32}=require("node:zlib");
const outbound=require("../core/outbound");
const {resource}=require("../scripts/vpk-resource");
const {createStatistics}=require("../core/desktop/statistics");
const {parseTrqEnvelope,REQ_MAX_PAYLOAD}=require("../core/btipc/transport");
const {createHash}=require("node:crypto");
const root=path.resolve(__dirname,"../..");
const pack=fs.readFileSync(path.join(__dirname,"../release-assets/pak01_dir.vpk"));
const script=b=>resource(b,"panorama/scripts/lingua_chat.vjs_c");
const code=bytes=>bytes.subarray(bytes.indexOf(Buffer.from("// Babel"))).toString();
const src=code(script(pack).bytes);
const sample="不要中路和 Mina 打团，等大招冷却12秒再去左路防守。";
test("RC contains the verified outbound callback and valid CRC",()=>{
  assert.equal(pack.readUInt32LE(script(pack).crcOffset),crc32(script(pack).bytes));
  assert.equal(createHash("sha256").update(pack).digest("hex"),require("../core/desktop/plugin_inventory").resource.sha256);
  assert.doesNotMatch(src,/send\.slice\(0, MAX_SEND_CHARS/);
});
test("transport distinguishes incoming and both outgoing modes",()=>{
  assert.equal(REQ_MAX_PAYLOAD,680);
  assert.equal(parseTrqEnvelope("t=en;out=t;tm=16000\n"+sample).outgoing,"translation");
  assert.equal(parseTrqEnvelope("t=en;out=b;tm=16000\n"+sample).outgoing,"bilingual");
  assert.equal(parseTrqEnvelope("hello\nworld").outgoing,undefined);
  assert.match(src,/outgoing: job.kind/);
  assert.match(src,/&outgoing=/);
});
test("no short prompt tax, bilingual reserve, Chinese only, optional hints",()=>{
  const p=outbound.plan("撤退","en","translation");
  assert.equal(outbound.instruction(p),"");
  assert.equal(outbound.plan(sample,"zh-Hans"),null);
  assert.equal(outbound.plan(sample.repeat(5),"zh-Hans","translation").compact,false);
  const long=outbound.plan(sample.repeat(5),"en","translation");
  assert.match(outbound.instruction(long),/400 UTF-16/);
  assert.equal(outbound.plan(sample,"en","bilingual").budget,397-sample.length);
  const messages=require("../core/providers/openai").buildMessages(sample,{targetLanguage:"en",terminology:[["大招","ult"]],compactInstruction:outbound.instruction(long)});
  assert.match(messages[0].content,/大招→ult/);
  assert.ok(messages[1].content.endsWith(sample));
});
test("399, 400, 401 UTF-16 units, mixed Unicode, newlines and invalid input",()=>{
  const plan=outbound.plan(sample,"en","translation");
  const validate=translation=>outbound.validate({translation},plan).translation;
  for(const n of [399,400]) assert.equal(validate("😀"+"x".repeat(n-2)).length,n);
  assert.throws(()=>validate("😀"+"x".repeat(399)),/overflow/);
  assert.throws(()=>validate("x\ud800"),/unsafe/);
  assert.throws(()=>validate("\n/quit"),/unsafe/);
  assert.equal(validate("Mina\r\nCD 12"),"Mina CD 12");
  assert.equal(outbound.validate({translation:sample.repeat(50)},null).translation,sample.repeat(50));
});
function panel(source=src) {
  const sent=[],notes=[],pending=[],modes=[];
  const input={text:""};
  const env={OUTGOING_TIMEOUT_MS:20000,State:{cfg:{enabled:true,outgoing:"translation"}},nowMs:()=>Date.now()+sent.length*500,
    resolveOutgoingTarget:()=>"en",safeText:p=>p.text.trim(), clearInput:()=>input.text="",
    translateOutgoing:(_,cb,mode,end)=>{pending.push(cb);modes.push({mode,end})},triggerStockSubmit:i=>{sent.push(i.text);return true;},
    log:()=>{},setStatus:()=>{},showOutgoingFailTip:m=>notes.push(m)};
  const js=source.slice(source.indexOf("  function handleChatSubmit("),source.indexOf("  function translateOutgoing("));
  const begin=source.indexOf("  function voiceConfirm(");
  const end=source.indexOf("\n  }",begin);
  vm.runInNewContext("var voiceBox=null;"+source.slice(begin,end+4)+"\n"+js,env);
  return {sent,notes,pending,input,modes,env,submit(t){env.State.lastSubmitAt=0;input.text=t;env.handleChatSubmit(input);}};
}
test("actual embedded callback restores an oversized draft rather than dispatching a partial message",()=>{
  const p=panel();p.submit(sample);p.pending.shift()("x".repeat(430));
  assert.equal(p.input.text,sample);assert.equal(p.sent.length,0);assert.match(p.notes[0],/未发送/);
});
test("overlapping drafts are held for manual submit, order preserved, no split or re-send",()=>{
  const p=panel();p.submit(sample);p.submit("第二条");p.submit("第二条");
  assert.equal(p.pending.length,1);p.pending.shift()("one");
  assert.equal(p.input.text,"第二条");p.submit(p.input.text);p.pending.shift()("two");
  assert.deepEqual(p.sent,["one","two"]);
  p.submit("失败条");p.input.text="新草稿";p.pending.shift()(null);
  assert.equal(p.input.text,"新草稿");p.submit("/lctdraft");assert.equal(p.input.text,"失败条");
  p.submit("其他");p.pending.shift()("/quit");assert.equal(p.sent.length,2);
});
test("damaged configuration stops startup and remains intact",()=>{
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),"corrupt-"));
  const file=path.join(profile,"config.json");fs.writeFileSync(file,"{");
  const spawned=spawnSync(process.execPath,[path.join(__dirname,"../core/desktop/launcher.js")],{
    env:{...process.env,BABEL_TOWER_DESKTOP_TOKEN:"simulation",BABEL_TOWER_HTTP_PORT:"19979",BABEL_TOWER_CONFIG_DIR:profile},timeout:5000});
  assert.equal(spawned.status,78);assert.equal(fs.readFileSync(file,"utf8"),"{");
});
test("missing usage is not zero, invalid stats stay untouched, delayed updates survive flush",()=>{
  const file=path.join(fs.mkdtempSync(path.join(os.tmpdir(),"stats-")),"stats.json");
  const stats=createStatistics(file);
  stats.api("bing",null,{outcome:"success",duration:8});stats.result({provider:"bing",viaFallback:true},10);stats.flush();
  const saved=createStatistics(file).snapshot();
  assert.equal(saved.cost.estimate,null);assert.equal(saved.usage.length,0);assert.equal(saved.fallbacks,1);
  fs.writeFileSync(file,"{"); const corrupt=createStatistics(file);corrupt.result(null,1);corrupt.flush();
  assert.equal(corrupt.snapshot().storageError,"stats_unreadable");assert.equal(fs.readFileSync(file,"utf8"),"{");
});

test("live TextEntry budget and 68-unit Chinese input use compact mode without clipping incoming",()=>{
  const message="守".repeat(68);
  const first=outbound.plan(message,"en","translation:72");
  assert.equal(first.aim,72);assert.equal(first.compact,true);
  assert.match(outbound.instruction(first),/Fit 72 characters/);
  assert.equal(outbound.plan(message,"en","translation").compact,true);
  assert.equal(outbound.plan(message,"zh-Hans",null),null);
  assert.equal(outbound.plan("撤退","en","translation:72").compact,false);
  assert.equal(outbound.plan("等我","en","bilingual:72").aim,67);
  assert.equal(outbound.plan(message,"en","translation:72r").budget,72);
  assert.equal(outbound.plan(message,"en","translation:72r").refit,true);
  assert.ok(src.includes('"&target=" + target + "&outgoing="'));
  assert.match(src,/job\.left = job\.end/);
  const b=outbound.envelope("t=en;out=t:72r;tm=4200\n"+message,parseTrqEnvelope);
  assert.equal(b.outgoing,"translation:72r");assert.equal(b.text,message);assert.equal(b.timeoutMs,4200);
});
function limited(cap) {
  const p=panel();let value="";
  Object.defineProperty(p.input,"text",{get:()=>value,set:x=>{value=x.slice(0,cap)}});
  p.input.GetMaxCharCount=()=>cap;
  return p;
}
test("07 incident: 68 input, 296 output, 72 read back, single bounded refit, exactly one submission",()=>{
  const p=limited(72); p.submit("守".repeat(68));p.pending.shift()("x".repeat(296));
  assert.equal(p.sent.length,0);assert.equal(p.pending.length,1);
  assert.deepEqual(p.modes.map(m=>m.mode),["translation:72","translation:72r"]);
  assert.equal(p.modes[0].end,p.modes[1].end);
  p.pending.shift()("Don't fight. Def mid, wait 30s for ult.");
  assert.deepEqual(p.sent,["Don't fight. Def mid, wait 30s for ult."]);
});
test("no refit loop and no command, clipped prefix or late submission",()=>{
  const p=limited(72);p.submit(sample);p.pending.shift()("x".repeat(200));p.pending.shift()("z".repeat(80));
  assert.equal(p.pending.length,0);assert.equal(p.sent.length,0);
  assert.match(p.notes.at(-1),/72\/80/);assert.equal(p.input.text,sample);
  const q=limited(128);q.submit(sample);q.env.nowMs=()=>Date.now()+21000;q.pending.shift()("hello");
  assert.equal(q.sent.length,0);assert.equal(q.input.text,sample);
  const w=limited(128);w.env.triggerStockSubmit=()=>false;w.submit(sample);w.pending.shift()("OK");
  assert.equal(w.pending.length,0);assert.match(w.notes.at(-1),/事件失败/);
});
test("normalize harmless whitespace, reject unrelated mutations",()=>{
  const p=panel();let val="";
  Object.defineProperty(p.input,"text",{get:()=>val,set:x=>{val=x.replace(/ +/g," ")}});
  p.submit("守中");p.pending.shift()("Def   mid");
  assert.deepEqual(p.sent,["Def mid"]);
  const q=panel();let actual="";
  Object.defineProperty(q.input,"text",{get:()=>actual,set:x=>{actual=x.replace("Don't","Do")}});
  q.submit("不要");q.pending.shift()("Don't fight");
  assert.equal(q.sent.length,0);assert.equal(q.pending.length,0);
});

// Run the packed submission hook and stock dispatcher, with virtual time and a closing chat box.
const first = "Don't fight Mina mid. Wait 12s for our ults before going in.";
const second = "Defend left, finish your items, then rotate back together.";
const both = first + " " + second;
function arena(label="对（队伍）：") {
  const p=limited(80), rows=[], queue=[], times=[], commands=[];
  let now=1000, open=true, lobby=false;
  const target={text:label};
  const own=(text,channel="[队伍]",isOwn=true)=>rows.push({text,channel,isOwn});
  const e=p.env;
  Object.assign(e,{UNKNOWN_NAME:"<unknown>",CHAT_TARGET_LABEL_ID:"target",CHAT_INPUT_ID:"input",CHAT_LINES_PANEL_ID:"lobby",LOCAL_CLIENT_ID:"self",
    nowMs:()=>now,getRoot:()=>e,findChild:(_,id)=>id==="target"?target:id==="input"?p.input:lobby,
    resolveChatMessages:()=>rows,childCount:x=>x.length,childAt:(x,i)=>x[i],readMessageRow:x=>x,
    hasClass:x=>x.isOwn,findClass:()=>null,
    $:{Schedule:(delay,fn)=>queue.push({due:now+delay*1000,fn}),
      DispatchEvent:(name,arg)=>{
        if(name==="CitadelConCommand"){commands.push(arg);open=true;return;}
        if(name!=="CitadelChatInputSubmitted"||!open)return;
        p.sent.push(arg.text);times.push(now);open=false;
      }}
  });
  vm.runInNewContext(src.slice(src.indexOf("  function submitEventName("),src.indexOf("  function clearInput(")),e);
  function run(ms=15000){
    const end=now+ms;
    while(queue.length && queue[0].due<=end){const item=queue.shift();now=item.due;item.fn();}
    now=end;
  }
  return {...p,rows,own,run,times,commands,target,submit(text){open=true;p.submit(text);},lobby:()=>lobby=true};
}
test("BTIPC d envelope has its own cache budget, verifies both halves for either engine",()=>{
  const env=outbound.envelope("t=en;out=t:80d;tm=8000\n"+sample,parseTrqEnvelope);
  assert.equal(env.outgoing,"translation:80d");assert.equal(env.timeoutMs,8000);
  const plan=outbound.plan(sample,"en",env.outgoing);
  assert.match(outbound.instruction(plan),/two short sentences/);
  assert.equal(plan.budget,161);
  assert.equal(outbound.validate({translation:both},plan).translation,both);
  assert.throws(()=>outbound.validate({translation:both},outbound.plan(sample,"en","translation:80r")),/overflow/);
  for (const text of ["x".repeat(81),"x".repeat(80)+" /command","x".repeat(162),"a".repeat(80)+" \\cmd"])
    assert.throws(()=>outbound.validate({translation:text},plan),/overflow/);
  assert.deepEqual(outbound.teamParts("😀".repeat(40)+" "+"z".repeat(80),80),["😀".repeat(40),"z".repeat(80)]);
  assert.equal(outbound.plan("abc","en","translation:80d").pair,false);
});
test("single Enter: 176 read back as 80, bounded refit, team reopened once and two exact echoes",()=>{
  const p=arena();p.submit("守".repeat(68));p.pending.shift()("x".repeat(176));
  assert.deepEqual(p.modes.map(m=>m.mode),["translation:80","translation:80d"]);
  assert.equal(p.modes[0].end,p.modes[1].end);
  p.pending.shift()(both);assert.deepEqual(p.sent,[first]);
  p.own(first);p.run(1999);assert.deepEqual(p.sent,[first]);p.run(501);
  assert.deepEqual(p.sent,[first,second]);assert.ok(p.times[1]-p.times[0]>=2000);
  p.own(second);p.run();assert.deepEqual(p.commands,["say_chat_team"]);
  assert.equal(p.env.State.outgoingPending,null);assert.deepEqual(p.notes,[]);assert.equal(p.sent.length,2);
});
test("80 sends once, 81 with a safe boundary splits locally without another API call",()=>{
  const p=arena("Team");p.submit(sample);p.pending.shift()("a".repeat(80));p.run();assert.equal(p.sent.length,1);
  const q=arena("#citadel_chat_team");q.submit(sample);q.pending.shift()("a".repeat(40)+" "+"b".repeat(40));
  q.own(q.sent[0],"[TEAM]");q.run(2400);q.own(q.sent[1]);q.run();
  assert.deepEqual(q.sent,["a".repeat(40),"b".repeat(40)]);assert.equal(q.modes.length,1);
});
test("stale self, foreign, wrong channel and quick chat do not acknowledge first",()=>{
  const p=arena();p.own(first);p.submit(sample);p.pending.shift()(both);p.own(first,"[队伍]",false);p.own(first,"[Party]");
  p.run();assert.deepEqual(p.sent,[first]);assert.deepEqual(p.commands,[]);
  assert.match(p.notes.at(-1),/首条未回显/);p.submit("/lctrest");assert.equal(p.input.text,second);
});
test("new draft, changed channel, disabled, lobby all cancel queued send",()=>{
  for(const alter of [p=>p.input.text="草稿",p=>p.target.text="全体",p=>p.env.State.cfg.enabled=false,p=>p.lobby()]){
    const p=arena();p.submit(sample);p.pending.shift()(both);p.own(first);alter(p);p.run();
    assert.deepEqual(p.sent,[first]);assert.deepEqual(p.commands,[]);assert.equal(p.env.State.teamRemainder,second);
  }
});
test("no automatic third send if second is not echoed or user presses Enter again",()=>{
  const p=arena();p.submit(sample);p.pending.shift()(both);p.own(first);p.run(2300);
  p.submit("下一条");p.run();assert.equal(p.modes.length,1);assert.equal(p.input.text,"下一条");
  assert.deepEqual(p.sent,[first,second]);assert.match(p.notes.at(-1),/第二条未回显/);
  p.submit("/lctskip");assert.equal(p.env.State.teamRemainder,"");
});
test("unconfirmed channel never reopens team, no truncation, no third translation",()=>{
  for (const label of ["[All]","组队","Party","敌方队伍",""]) {
    const p=arena(label);p.submit(sample);p.pending.shift()(both);
    assert.equal(p.modes[1].mode,"translation:80r");p.pending.shift()(both);p.run();
    assert.equal(p.sent.length,0);assert.equal(p.input.text,sample);assert.equal(p.commands.length,0);
  }
  const p=arena();p.submit(sample);p.pending.shift()("x".repeat(176));p.pending.shift()(null);
  assert.equal(p.input.text,sample);assert.equal(p.sent.length,0);assert.equal(p.modes.length,2);
});

const shownA = "Don't teamfight yet, enemy economy lead too big. Fall back and defend";
const shownB = "left/right lanes. Wait for my ult cooldown, then group mid. Focus Mina first.";
const displayed = shownA + " " + shownB;
function afterFirst() {
  const p=arena();
  p.submit(sample);p.pending.shift()(displayed);
  p.own(shownA);p.run(2400);
  assert.deepEqual(p.sent,[shownA,shownB]);
  return p;
}
test("6913: second bubble below the same header, no extra Enter or stale block",()=>{
  const p=afterFirst();
  p.rows.push({text:shownB,isOwn:false,channel:"",sender:"<unknown>"});
  p.run();
  assert.deepEqual(p.notes,[]);assert.equal(p.env.State.outgoingPending,null);
  p.submit("另一条中文");p.pending.shift()(both);p.own(first);p.run(2400);p.own(second);p.run();
  assert.deepEqual(p.sent,[shownA,shownB,first,second]);assert.deepEqual(p.notes,[]);
});
test("same-row text append and self without a channel are valid second echoes",()=>{
  for(const mode of ["append","self","empty"]){
    const p=afterFirst();
    if(mode==="append") p.rows[0].text=displayed;
    if(mode==="self") p.own(shownB,"");
    if(mode==="empty") {p.rows.push({text:"",channel:"",isOwn:false});p.run(200);p.rows[1].text=shownB;}
    p.run();assert.deepEqual(p.notes,[],mode);assert.equal(p.sent.length,2);
  }
});
test("unknown sender never unlocks the first send; stale follow-up is not fresh",()=>{
  const p=arena();p.submit(sample);p.pending.shift()(displayed);p.own(shownA,"",false);p.run();
  assert.deepEqual(p.sent,[shownA]);assert.equal(p.commands.length,0);
  const q=arena();q.submit(sample);q.pending.shift()(displayed);q.own(shownA);q.own(shownB,"",false);q.run();
  assert.match(q.notes.at(-1),/第二条未回显/);
});
test("ignore foreign, intervening, quick, delayed foreign metadata, wrong team, wrong text",()=>{
  for(const mode of ["foreign","intervene","quick","late","party","different","id","hero","nonlocal"]){
    const p=afterFirst(),rec={text:shownB,isOwn:false,channel:""};
    if(mode==="foreign")rec.sender="Other";
    if(mode==="intervene")p.own("unrelated","[Team]",false);
    if(mode==="quick")rec.quick=true;
    if(mode==="party")rec.channel="[Party]";
    if(mode==="different")rec.text=shownB+"!";
    if(mode==="id")rec.steamid="someone-else";
    if(mode==="hero"){p.rows[0].heroId="1";rec.heroId="2";}
    if(mode==="nonlocal")rec.channel="[队伍]";
    p.rows.push(rec);
    if(mode==="late"){p.run(200);rec.sender="Other";}
    p.run();assert.match(p.notes.at(-1)||"",/第二条未回显/,mode);assert.equal(p.sent.length,2);
  }
});
test("a genuinely unconfirmed second does not block the next pair or get resent",()=>{
  const p=afterFirst();p.run();assert.match(p.notes.at(-1),/第二条未回显/);
  p.submit("下一句");p.pending.shift()(both);p.own(first);p.run(2400);p.own(second);p.run();
  assert.deepEqual(p.sent,[shownA,shownB,first,second]);
  p.submit("/lctrest");assert.equal(p.input.text,shownB);
});

test("known player identifier permits a missing owner mark, stale relabel does not",()=>{
  const p=afterFirst();p.rows[0].steamid="same";p.rows[0].sender="captain";
  p.rows.push({text:shownB,channel:"[队伍]",sender:"captain",isOwn:false,steamid:"same"});
  p.run();assert.deepEqual(p.notes,[]);
  const q=arena();q.submit(sample);q.pending.shift()(displayed);q.own(shownA);q.own(shownB,"",false);
  q.run(2400);q.rows[1].channel="[队伍]";q.rows[1].isOwn=true;q.run();
  assert.match(q.notes.at(-1),/第二条未回显/);
});

test("游戏发送短语覆盖单词、状态和问句，独立于触发拆分的字数",()=>{
  const style = text => outbound.gameStyle(text,[],new Set());
  for(const [from,to] of [
    ["大招","ult"],["大招？","ult?"],["我的大招快好了","ult almost up"],
    ["我没大","no ult"],["有大","ult up"],["别开大","don't ult"],
    ["大招还有12秒","ult in 12s"],["冷却","cd"],["中立 Boss","midboss"]
  ]) assert.equal(style(from).direct,to);
  assert.equal(style("别开大门").direct,null);
  assert.equal(style("这是最终目标").shorten("Ultimate goal"),"Ultimate goal");
  assert.equal(style("大招和装备").shorten("Ultimate Burst and my ultimate"),"Ultimate Burst and my ult");
  const custom=["大招","Ultimate"];
  const customStyle=outbound.gameStyle("大招",[custom],new Set([custom]));
  assert.equal(customStyle.direct,null);
  assert.equal(customStyle.shorten("Ultimate"),"Ultimate");
  assert.deepEqual(customStyle.terms,[custom]);
  assert(!customStyle.prompt.includes("never ultimate"));
});

test("保留长句中的否定、时间及顺序，缩写后再计算发送上限",()=>{
  const text="先别开团，等我推完左边兵线，拖住他们，等我大招冷却好了再打中立 Boss";
  const raw="Don't start the fight yet. Wait for me to push the left wave, stall them, then we hit the neutral boss together once my ultimate is off cooldown.";
  const style=outbound.gameStyle(text,[],new Set());
  const short=style.shorten(raw);
  assert(short.length<raw.length);
  assert.match(short,/don't engage yet.*push left.*stall them.*midboss.*ult's up/i);
  const p=outbound.plan(text,"en","translation:72d");
  const result=outbound.validate({translation:short},p);
  assert.equal(outbound.teamParts(result.translation,72).join(" "),short);
  assert.equal(style.shorten("Don't use your ultimate on Mina."),"Don't use your ult on Mina.");
});
