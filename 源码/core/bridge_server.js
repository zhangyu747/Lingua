// Contributor: Thirt927 (https://github.com/Thirt927/BabelTower), merged 2026-08-13 under GPL-3.0
// Lingua - 本地翻译桥服务器
//
// 职责(只做翻译相关的事,不做通用代理):
//   1. 为游戏内隐藏 HTML 面板提供桥页面(/bridge)
//      - 页面在同源下调用 /api/v1/* ,再把结果写回 document.title 供 Panorama 轮询读取
//   2. 提供受限 API:
//      - POST /api/v1/translate  翻译一段文本
//      - POST /api/v1/test       用当前配置测试连通性
//      - GET  /api/v1/config     读取配置(apiKey 打码)
//      - POST /api/v1/config     保存配置(支持打码回传)
//      - GET  /api/v1/health     健康检查
//
// 安全原则:
//   - 只监听 127.0.0.1,不对外暴露
//   - 没有任意 URL 代理能力(与通用 /proxy 方案不同)
//   - Provider 请求目标由配置/代码限定(allowlist 思路)
//   - 请求体大小限制 64KB
//   - 日志不输出 apiKey
//
// 用法: node bridge_server.js   (默认端口 8791,可用 config.json 修改)
"use strict";

// ---------- 启动期崩溃兜底(必须最先注册) ----------
// 2026-09-20 教训: require 阶段崩溃(发布包漏 loc_parser.js/quickchat.js)发生在本文件
// 剩余部分执行之前,console 输出随窗口关闭消失,用户侧表现为"窗口开几秒就挂"且无日志。
// 兜底必须落盘到 logs/bridge.log,让用户能拿到可反馈的错误现场。
const _crashFs = require("fs");
const _crashPath = require("path");
function _crashLogFilePath() {
  // The desktop launcher sets these before loading any profile modules.
  const dir = process.env.BABEL_TOWER_CONFIG_DIR;
  if (process.env.BABEL_TOWER_DESKTOP_TOKEN && dir && _crashPath.isAbsolute(dir)) {
    return _crashPath.join(dir, "logs", "bridge.log");
  }
  return _crashPath.join(__dirname, "..", "logs", "bridge.log");
}
function writeCrashLog(kind, err) {
  try {
    const logPath = _crashLogFilePath();
    _crashFs.mkdirSync(_crashPath.dirname(logPath), { recursive: true });
    const stamp = new Date().toString();
    _crashFs.appendFileSync(
      logPath,
      "[" + stamp + "] [crash] " + kind + ": " + (err && err.stack ? err.stack : String(err)) + "\n",
      "utf8"
    );
  } catch (e) {
    // 日志都写不进去时(磁盘/权限)只能放弃,不能因此再抛
  }
}
process.on("uncaughtException", function (err) {
  writeCrashLog("uncaughtException", err);
  console.error("[LCT] 发生未捕获错误,日志已写入 logs\\bridge.log,请将该文件反馈给开发者。");
  console.error(err && err.stack ? err.stack : String(err));
  process.exit(1);
});
process.on("unhandledRejection", function (err) {
  writeCrashLog("unhandledRejection", err);
});

const http = require("http");
const https = require("https");
const path = require("path");
const fs = require("fs");
const { execFile } = require("child_process");
// 打包/安装完整性自检: 缺任一必需内部模块立即给出可读错误并退出,
// 避免 "Cannot find module" 原始堆栈吓用户(且现在的 uncaughtException 会把堆栈落盘)。
for (const _m of ["./config", "./providers/registry", "./dictionary", "./name_protect", "./quickchat", "./loc_parser.js", "./steam_paths.js", "./sync_data.js", "./tls_guard.js"]) {
  try { require(_m); } catch (e) {
    console.error("[LCT] 安装不完整: 加载 " + _m + " 失败。请重新解压完整安装包,不要手动删除 core 内任何文件。");
    writeCrashLog("module-load-failed", e);
    process.exit(1);
  }
}

const configStore = require("./config");
const providerRegistry = require("./providers/registry");
const dictionary = require("./dictionary");
const nameProtect = require("./name_protect");
const terminology = require("./terminology");
const { createTranslationFlow, translateWithBudget } = require("./translation_flow");
const { createStatistics } = require("./desktop/statistics");
const { createLexicon } = require("./desktop/lexicon");
const { createAdmin } = require("./desktop/admin");
const desktopToken = process.env.BABEL_TOWER_DESKTOP_TOKEN;
const outbound = require("./outbound");
const statistics = desktopToken ? createStatistics(path.join(path.dirname(configStore.configPath()), "stats07.json"),Date.now,
  ()=>{try{return configStore.load().desktop?.reference||{};}catch{return {};}}) : null;
let speech=null,voiceChat=null;
if(desktopToken){
  try {
    const {Voice}=require("./voice");
    const {Chat}=require("./voice/chat");
    speech=new Voice({dir:path.join(path.dirname(configStore.configPath()),"speech"),
      translationFile:configStore.configPath(),onUsage:statistics.voice});
    voiceChat=new Chat(speech,(payload,signal)=>runTranslate(configStore.load(),payload,false,signal));
    configStore.voiceEnabled=()=>speech.settings.options.enabled;
    configStore.speech=speech;
    configStore.closeDraft=()=>voiceChat.close();
  }catch{console.warn("[voice] voice_backend_unavailable");}
}
const quickchat = require("./quickchat");
// Steam 库发现(2026-10-03 修「桥漏查 D 盘游戏日志」:不再写死两个盘符)
const steamPaths = require("./steam_paths.js");
// btipc07:health / gamenames / quickchat 的载荷编码(指纹协商 + gzip 分片 + delta)
const syncData = require("./sync_data.js");
const tlsGuard = require("./tls_guard.js");
// 排外扫描(2026-10-28):检测 addons 里多份 BabelTower/同类翻译 mod 并存(§14"两份同装"教训),
// 结果进 health 端点与启动日志,游戏内状态条/UI 同步显示。
const pakScan = require("./pak_scan.js");
// ---------- BTIPC v1(规格 docs/btipc-v1.md)----------
// 窗口表(§6 状态机/§14.2 隔离)+ console.log tail 的 REQ/TRQ/CAN 解析(§14.1 校验,非法静默 drop 只记 WARN)。
// 两条传输路径完全分离,共用同一套帧/窗口/重试核心:
//   REQ(③/⑤)回声 conformance —— 同步 setFrames(原文),/bt6736 走这条,不碰翻译 API。
//   TRQ(⑥)翻译            —— 先建窗(frames=null → BUSY),翻译完成后异步 setFrames。
// 翻译层只见 BTIPC 的 window/frames,不见 Image panel、200/404、round、CRC、STORM。
// P1(2026-10-11):耦合面收口 —— 桥业务只经 GameChannel 壳触达 BTIPC(壳零逻辑转发,
// 四个冻结模块与线上帧格式不变;契约钉 tests/btipc/index_surface_guard.test.js)。
// 壳内只许转发;发现 btipc 内部缺陷 → 记独立问题 + 申请解冻,禁止在壳里绕改。
const { GameChannel } = require("./transport/game_channel.js");
const btipcCh = new GameChannel();

// 翻译失败时的信号:空 END 帧(len=0)。协议零改动(§3 无新位段),客户端 translate 模式下
// 收到空串即判定 translate_error。回声模式不做此判定 —— "" 是合法回声。
const btipcTrqInflight = new Set();

function onBtipcGameLine(line) {
  if(line.includes("[LCT] V3 ")){
    if(/\[PanoramaScript\]\s+\[LCT\] V3 /.test(line))voiceChat?.pulse(line);
    return;
  }
  const parsed = btipcCh.parseGameLine(line);
  if (!parsed.ok) {
    if (parsed.skip) return; // 普通 [LCT] 行,与 BTIPC 无关
    log("warn", "BTIPC drop (" + parsed.reason + ")"); // §14.1:静默 drop + 一行 WARN
    return;
  }
  if (parsed.cmd === "REQ") {
    const tr = btipcCh.acceptReq(parsed.win, parsed.id, parsed.payload);
    try {
      tr.frames = btipcCh.encode(parsed.id, parsed.payload);
      log("info", "BTIPC REQ w=" + parsed.win + " id=" + parsed.id + " len=" + parsed.len + " echo frames=" + tr.frames.length);
    } catch (e) {
      log("warn", "BTIPC encode failed: " + e.message);
    }
  } else if (parsed.cmd === "TRQ") {
    onBtipcTranslateReq(parsed);
  } else if (parsed.cmd === "CAN") {
    btipcTrqInflight.delete(parsed.win);
    btipcCh.cancel(parsed.win);
    log("info", "BTIPC CAN w=" + parsed.win);
  }
}

// ---------- btipc07:health / gamenames / quickchat(op=config 的 JSON body "get" 字段)----------
// 为什么复用 op=config:TRQ 信封白名单冻结(core/btipc/transport.js 只认 config|test),
// 动信封 = 动协议;body 语义由桥端解释,信封层/帧格式/状态机零改动。
// 下行只有 ~12.6 B/s → 先握手(指纹),相同 1 帧级秒回;不同才分片,能走 delta 就不走全量。
// 编码/指纹/delta/切片全在 core/sync_data.js(纯函数,tests/btipc07_sync.test.js 对拍)。
const SYNC_KINDS = {
  gamenames: { cfg: "gamenames.json", fallback: "lingua_chat_gamenames_pairs_fallback.js", name: "LCT_GAMENAMES_PAIRS" },
  quickchat: { cfg: "quickchat.json", fallback: "lingua_chat_quickchat_fallback.js", name: "LCT_QUICKCHAT_FALLBACK_TEMPLATES" },
};

function readSyncConfig(kind) {
  try {
    const dataDir = desktopToken ? path.dirname(configStore.configPath()) : path.join(__dirname, "..", "config");
    return JSON.parse(fs.readFileSync(path.join(dataDir, SYNC_KINDS[kind].cfg), "utf8"));
  } catch (e) {
    return null;
  }
}

// 读客户端那一版兜底:发布包里单独带了一份 mod\panorama\scripts\*_fallback.js
// (package_release.ps1 补的),桥据此知道客户端手上是什么 → 把「全量」降级成「增删改」。
// 读不到(老包 / 手工部署)→ 退全量,慢但正确。
function readSyncBaseline(kind) {
  try {
    const p = path.join(__dirname, "..", "mod", "panorama", "scripts", SYNC_KINDS[kind].fallback);
    const src = fs.readFileSync(p, "utf8");
    const data = syncData.extractAssignment(src, SYNC_KINDS[kind].name);
    if (!data) return null;
    const fingerprint = kind === "gamenames"
      ? syncData.namesFingerprint(data)
      : syncData.extractAssignment(src, "LCT_QUICKCHAT_FALLBACK_FINGERPRINT");
    if (typeof fingerprint !== "string" || !fingerprint) return null;
    return { fingerprint: fingerprint, data: data };
  } catch (e) {
    return null;
  }
}

// btipc11:配置版本历史 —— 给"配置差分同步"当基线。
// 客户端上报自己的指纹 → 桥按指纹查"它手上那一版"的可见配置 → 只算差分(增删改)。
// 为什么不像 gamenames/quickchat 那样读客户端的 *_fallback.js:配置是**运行时**被网页改的,
// 客户端手上那一版的内容桥侧只能靠自己的历史反推(每存一版记一版)。
// 桥重启后历史清空 → 客户端指纹查不到 → 退全量(慢但正确),下一次保存后历史重新长起来。
const CONFIG_HISTORY_MAX = 16;
const configHistory = [];

function configHistoryPush(visible, fp) {
  const last = configHistory[configHistory.length - 1];
  if (last && last.fingerprint === fp) return; // 同指纹不重复记
  configHistory.push({ fingerprint: fp, visible: visible });
  while (configHistory.length > CONFIG_HISTORY_MAX) configHistory.shift();
}

function configHistoryBaseline(fp) {
  if (!fp) return null;
  for (let i = configHistory.length - 1; i >= 0; i--) {
    if (configHistory[i].fingerprint === fp) return { fingerprint: fp, visible: configHistory[i].visible };
  }
  return null;
}

// 把当前配置记进历史(幂等);顺带覆盖"有人直接改了 config.json"的情况。
function configHistoryNote() {
  try {
    const cfg = configStore.load();
    configHistoryPush(configStore.maskCompact(cfg), configStore.configRev(cfg));
  } catch (e) {}
}

// 排外扫描(2026-10-28):addons 里多份 BabelTower/同类翻译 mod 并存检测。
// 定位:与游戏日志同源(steamPaths.gameFileCandidates)。惰性执行 + 5 分钟 TTL。
// 消费点:/api/v1/health(UI 页面)、runBtipcGet("health")(游戏内探针,duplicates 才带 dup 字段)。
const PAK_SCAN_TTL_MS = 5 * 60 * 1000;
let pakScanCache = { at: 0, summary: null };

function locateAddonsDir() {
  const cands = steamPaths.gameFileCandidates("Deadlock", "game/citadel/addons/.dmm.json", []).concat(
    ["C:/SteamLibrary", "F:/SteamLibrary", "D:/SteamLibrary"].map(function (lib) {
      return lib + "/steamapps/common/Deadlock/game/citadel/addons/.dmm.json";
    })
  );
  for (const c of cands) {
    if (c && fs.existsSync(c)) return path.dirname(c);
  }
  return null;
}

function foreignPakSummary(force) {
  const now = Date.now();
  if (!force && pakScanCache.summary && now - pakScanCache.at < PAK_SCAN_TTL_MS) return pakScanCache.summary;
  const addonsDir = locateAddonsDir();
  let summary;
  if (!addonsDir) {
    summary = { count: 0, duplicates: false, missing: false, items: [], error: "addons dir not found" };
  } else {
    summary = pakScan.summarize(pakScan.scanAddons(addonsDir));
  }
  pakScanCache = { at: now, summary: summary };
  if (summary.duplicates) {
    log("warn", "检测到 " + summary.count + " 份含 BabelTower 面板的 vpk 并存: " +
      summary.items.map(function (h) { return h.file + "(" + h.version + ")"; }).join(", ") +
      " — 同 ID 面板混合加载会导致版本串错乱/行为不可预测,请只保留一份(其余改名或经 DMM 卸载)");
  } else if (summary.error) {
    log("warn", "排外扫描失败: " + summary.error);
  }
  return summary;
}

function runBtipcGet(o) {
  const kind = String(o.get || "");
  if (kind === "health") {
    const cfgH = configStore.load();
    const r = { ok: true, provider: cfgH.provider, version: readLocalVersion() || "unknown" };
    // 排外扫描(2026-10-28):仅重复安装时带 dup(正常时零增量,不占位泵预算);
    // 游戏内 boot 探针/health 必经此处,读到即状态条告警。
    try {
      const pakS = foreignPakSummary(false);
      if (pakS.duplicates) {
        r.dup = pakS.items.map(function (h) { return h.file + "(" + h.version + ")"; });
      }
    } catch (eDup) {}

    return r;
  }
  const clientFp = typeof o.fp === "string" && o.fp ? o.fp : null;
  const expect = typeof o.exp === "string" && o.exp ? o.exp : null;
  // btipc11:配置差分同步(游戏可见配置)。两段式:握手报本地指纹 → same(1 帧)或只传增删改。
  // 桥侧 kind 用 "config";游戏侧 op 名用 "configsync"(与 op=config 的**写**语义区分开)。
  if (kind === "config" || kind === "configsync") {
    const cfg = configStore.load();
    const visible = configStore.maskCompact(cfg);
    const fp = configStore.configRev(cfg);
    configHistoryPush(visible, fp); // 自愈:历史缺当前版就补上
    return syncData.syncGet("config", { visible: visible, fp: fp }, configHistoryBaseline(clientFp), clientFp, o.off, o.lim, expect);
  }
  if (kind !== "gamenames" && kind !== "quickchat") return { ok: false, error: "unknown_get" };
  const current = readSyncConfig(kind);
  if (!current) return { ok: false, error: kind + "_not_found" };
  return syncData.syncGet(kind, current, readSyncBaseline(kind), clientFp, o.off, o.lim, expect);
}

// btipc05:TRQ op 通道 —— 设置面板「保存/测试」+ 开机读配置(旧通道 6726 后已死,迁移)。
// 载荷/响应回路与 HTTP /api/v1/config、/api/v1/test 同语义(同一 configStore/runTranslate)。
// 响应恒为 JSON:空响应会被游戏侧判 translate_error,掩盖真实错误。
function gamePatch(patch) {
  // Game persists its UI preferences only. Provider, key, log and path changes require desktop RPC.
  const ui=patch?.ui;
  if(!ui || Object.keys(patch).some(k=>k!=="ui") ||
     Object.keys(ui).some(k=>!["uiLang","outgoingTarget"].includes(k)) ||
     Object.values(ui).some(v=>typeof v!=="string" || v.length>32)) return null;
  return {ui};
}
async function runBtipcOp(op, body, timeoutMs) {
  if (op === "config") {
    let obj = null;
    try { obj = JSON.parse(body || "{}"); } catch (e) { return { ok: false, error: "bad_json" }; }
    // revOnly(2026-10-20):只要一个 8 位指纹(应答约 30B)。给游戏的运行时
    // "配置变了没"轻量轮询用 —— 全量读在 BTIPC 上要 24s,不能常做。
    if (obj && obj.revOnly === true) {
      return { ok: true, rev: configStore.configRev(configStore.load()) };
    }
    // btipc07:数据接口("get" 字段)优先于配置读写;两者互斥(config 写只在有 obj.config 时发生)
    if (obj && typeof obj.get === "string") return runBtipcGet(obj);
    const current = configStore.load();
    if (obj.config) {
      if (!gamePatch(obj.config)) return {ok:false,error:"desktop_only"};
      const next = configStore.applyMaskedUpdate(current, obj.config);
      configStore.save(next);
      // 2026-10-31 诊断:写入来源(方向错乱排查——上次两次写入来源不明)
      log("info", "config saved (btipc)");
      onConfigSaved(); // 面板保存 → 同样叫醒游戏的长轮询
      // btipc05b:写应答只回 {ok:true}。原先回 maskCompact(≈400B=40 帧)在真机
      // 600ms/帧节拍下要 24s+ —— 游戏侧 8s 死线必超时,实车 34 连败(UI 报假失败,
      // 其实已落盘)。保存方用本地收集的 p 回填,不需要回执里的 config。
      return { ok: true };
    }
    // 读:与 GET /api/v1/config 同形(精简 mask)。体积 ≈400B=40 帧 ×600ms/帧 ≈24s,
    // 游戏侧 op=config 读分支已配 35s 死线(btipc05b),此处只管给全量。
    return { ok: true, config: configStore.maskCompact(current), rev: configStore.configRev(current) };
  }
  if (op === "test") {
    let obj = null;
    try { obj = JSON.parse(body || "{}"); } catch (e) { obj = null; }
    const cfg = configStore.load();
    try {
      const result = await runTranslate(cfg, {
        text: (obj && obj.text) || "hello",
        targetLanguage: (obj && obj.targetLanguage) || "zh-Hans",
        sourceLanguage: (obj && obj.sourceLanguage) || "auto",
        timeoutMs: timeoutMs,
      });
      log("info", "test ok (btipc)");
      // btipc05b:去掉 message(≈30B≈3 帧)——游戏侧只读 translation,瘦身让应答
      // 稳落 3 帧内,免 CRC 重试偶发顶到 8s 死线。
      return { ok: true, translation: result.translation };
    } catch (e) {
      log("info", "test failed (btipc): " + ((e && e.message) || String(e)));
      return { ok: false, error: (e && e.message) || "unknown_error" };
    }
  }
  if (op === "log") {
    // P2(2026-10-11):与 POST /api/v1/log 逐字段同语义(bad_json / skipped / written /
    // chat_log_write_failed),复用 appendChatLog —— 迁移只换通道,不换契约。
    // 注意:形参名是 body(env.text 传入的 JSON 字符串),不得再 let body 遮蔽(05c 教训:
    // 同名遮蔽 + 引用不存在的变量,strict 下 ReferenceError 被 catch 吞成 bad_json 假象)。
    let bodyObj = null;
    try { bodyObj = JSON.parse(body || ""); } catch (e) { return { ok: false, error: "bad_json" }; }
    const cfgL = configStore.load();
    if (!(cfgL.chatLog && cfgL.chatLog.enabled)) return { ok: true, skipped: "chat_log_disabled" };
    try {
      const n = appendChatLog(cfgL, bodyObj);
      log("info", "chat log written (btipc): " + n + " lines");
      return { ok: true, written: n };
    } catch (e) {
      log("warn", "chat log write failed (btipc): " + (e && e.message ? e.message : String(e)));
      return { ok: false, error: "chat_log_write_failed" };
    }
  }
  return { ok: false, error: "unknown_op" };
}

// ⑥ 翻译请求:窗口先存在(frames=null → 客户端拿 BUSY),数据帧后填充。
// 翻译耗时(100ms~8s/超时)完全落在窗口等待期,不污染 BTIPC 传输状态机。
// P2(2026-10-11):op=log 聊天日志迁 BTIPC(旧面板 HTTP 通道 6726 后死,日志静默丢失)。
// 冻结信封白名单只有 config|test(transport.js 冻结,不为 log 开口),日志载荷由桥侧按首行
// 形状识别:首行恰为 "op=log"(6 字符 + 换行)。聊天/出站文本单行无换行,不存在误吞;
// 形状不符 → false → 照旧按裸文本翻译(向后兼容)。
function matchChatLogTrq(raw) {
  if (typeof raw !== "string") return false;
  const nl = raw.indexOf("\n");
  if (nl !== 6) return false;
  return raw.slice(0, nl) === "op=log";
}

async function onBtipcTranslateReq(parsed) {
  const win = parsed.win;
  const raw = parsed.payload.toString("utf8");
  // ⑥-整合信封(checklist §14):首行 t=<target>[;tm=<ms>] 携带出站目标语言与翻译超时。
  // 无信封(/bt6737 冒烟、E2E 裸文本)→ undefined,回退 config 默认(向后兼容)。
  let env = outbound.envelope(raw, btipcCh.parseTrqEnvelope);
  // P2:op=log 合成 env —— 复用 op 通道全链路(BUSY 窗/应答帧/异常收敛),text = 信封体(JSON)。
  if (!env.op && matchChatLogTrq(raw)) env = { text: raw.slice(7), target: undefined, timeoutMs: undefined, op: "log" };
  const text = env.text;
  const targetLanguage = env.target;
  const tReq = Date.now();
  // acceptReq 建窗;frames 保持 null → serveDL 返 BUSY。setFrames 失败(窗口已 GC)时静默丢弃。
  const tr = btipcCh.acceptReq(win, parsed.id, parsed.payload);
  tr.translate = true;
  btipcTrqInflight.add(win);
  log("info", "BTIPC TRQ w=" + win + " id=" + parsed.id + " len=" + parsed.len +
      (env.op ? " op=" + env.op : " target=" + (targetLanguage || "(default)")) +
      (desktopToken ? "" : " text=" + JSON.stringify(text.slice(0, 60))) + " (BUSY until " + (env.op ? "op handled" : "translated") + ")");

  let out = null;
  let errMsg = null;
  try {
    if (env.op) {
      let message;
      if(env.op==="config"){try{message=JSON.parse(env.text);}catch{}}
      if(message?.get==="voice"){
        const value=await voiceChat?.read(message)||"!";
        out=message.panel?JSON.stringify({ok:true,voice:value}):value;
      }else out=JSON.stringify(await runBtipcOp(env.op, env.text, env.timeoutMs));
    } else {
      const cfg = configStore.load();
      const result = await runTranslate(cfg, {
        text: text,
        targetLanguage: targetLanguage, outgoing: env.outgoing,
        timeoutMs: env.timeoutMs,
      });
      out = String(result.translation == null ? "" : result.translation);
    }
  } catch (e) {
    if (env.op) out = JSON.stringify({ ok: false, error: (e && e.message) || String(e) });
    else errMsg = (e && e.message) || String(e);
  }

  btipcTrqInflight.delete(win);
  const dt = Date.now() - tReq;
  let frames;
  try {
    // 失败也 setFrames:空 END 帧让客户端走到 Promise 结算,而不是耗到 REQ_TIMEOUT。
    frames = btipcCh.encode(parsed.id, out == null ? "" : out);
  } catch (e) {
    log("warn", "BTIPC TRQ encode failed w=" + win + ": " + e.message);
    frames = btipcCh.encode(parsed.id, ""); errMsg = "transport_overflow";
  }
  if (!btipcCh.setFrames(win, frames)) {
    log("info", "BTIPC TRQ w=" + win + " dropped: window gone (GC/CAN)");
    return;
  }
  if (errMsg !== null) {
    log("warn", "BTIPC TRQ w=" + win + " translate failed after " + dt + "ms: " + errMsg.slice(0, 120) +
        " -> empty END frame (client rejects as translate_error)");
  } else {
    log("info", "BTIPC TRQ w=" + win + " ok dt=" + dt + "ms out=" + out.length + "B frames=" + frames.length);
  }
}

// 窗口 GC(§6):END 帧服务后 END_GC_MS(45s),或 60s 无活动。
// 曾用 10s → 桥在客户端仍在重试时删窗 → 128 面板全 404 → 20 连发 4 次 crc_dead(2026-10-02 实车)。
// 改动这两个常量前先看 tests/btipc/window_gc.test.js 钉的不变量。
setInterval(function () {
  const n = btipcCh.gc();
  if (n > 0) log("info", "BTIPC GC removed=" + n + " remain=" + btipcCh.size());
}, 10000);
nameProtect.load();
nameProtect.watchLocalization();
const termIndex = desktopToken ? createLexicon(path.join(__dirname, "..", "config", "terminology.local.json"),
  path.join(path.dirname(configStore.configPath()), "terminology.custom.json")) : terminology.load();
const desktopAdmin = desktopToken ? createAdmin({ cache:{status:()=>translationFlow.status(),prune:()=>translationFlow.prune()}, saveCache: () => saveForUpdate(), clearCache: () => translationFlow.clear(), token: desktopToken, config: configStore, lexicon: termIndex,
  stats: statistics, translateTest: (cfg, provider, text) => runTranslate(cfg, { provider, text }, true) }) : null;
// 快捷语音模板:启动时从游戏本地化生成(失败不阻塞桥启动,客户端用兑底语料)
// 2026-09-17 v3:原始模板字典(免正则),客户端 token 走查匹配
try {
  const qcBuilt = quickchat.build();
  if (qcBuilt.ok) {
    // 唯一写入口 core/quickchat.js writeBridgeConfig(fingerprint 随写随传,漏写 = 客户端握手永远告警)
    const qcPath = quickchat.writeBridgeConfig(qcBuilt);
    console.log("[quickchat] templates generated:", qcBuilt.count, "keys, fingerprint:", qcBuilt.fingerprint);
  } else {
    console.log("[quickchat] templates build failed (client fallback in effect):", qcBuilt.error);
  }
} catch (e) {
  console.log("[quickchat] templates build error (non-fatal):", e.message);
}

const MAX_BODY_BYTES = 64 * 1024;
const MAX_TEXT_CHARS = 4000; // 单条聊天文本长度上限

const translationFlow = createTranslationFlow();
const saveForUpdate = desktopToken && process.env.LINGUA_VAULT
  ? require("./desktop/update_cache").handoff(translationFlow, process.env.TEMP, process.env.LINGUA_VAULT) : () => {};

// ---------- 日志(可选落盘,绝不含 apiKey) ----------
let activeConfig = null;

// 本地时间戳(2026-09-17:由 UTC toISOString 改为本地时区。
// UTC 时间戳比文件时间慢 8 小时,排查问题时会误判日志时段)
function pad2(n) { return n < 10 ? "0" + n : String(n); }
function localTimestamp() {
  const d = new Date();
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) +
    " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
}

// 日志目录自动创建(2026-10-03 修「日志目录不会自动创建」):
// 发布包与 git clone 里都没有 logs/(.gitignore 排除),旧代码直接 appendFileSync 会被
// ENOENT 静默吞掉 → 桥跑得起来但 logs\bridge.log 永远不存在,而 restart_bridge.ps1、
// run-bridge.bat、排障文档全都在让用户"把 logs\bridge.log 发过来"。
// 首次写日志补建目录;建成功后置位不再探测,免得每行日志都做一次 existsSync。
let logDirOk = false;
function ensureLogDir(file) {
  if (logDirOk) return;
  try {
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    logDirOk = fs.existsSync(dir);
  } catch (e) {}
}

function log(level, msg) {
  const ts = localTimestamp();
  const line = "[" + ts + "] [" + level + "] " + msg;
  // 任何日志都不允许包含 apiKey;调用方自行保证
  // _capSuppress:log() 自己已落盘,别让下面的 console 捕获再写一遍(否则每行出现两次)
  _capSuppress = true;
  try { console.log(line); } catch (e) {}
  _capSuppress = false;
  try {
    if (activeConfig && activeConfig.logFile) {
      const file = path.resolve(__dirname, "..", activeConfig.logFile);
      ensureLogDir(file);
      fs.appendFileSync(file, line + "\n", "utf8");
    }
  } catch (e) {}
}

// ---------- console.* 捕获:让 provider 内部的诊断也进日志 ----------
// 起因(2026-10-15 实机):各 provider 用 console.log 打自己的诊断(如 bing 命中 429 限流时的
// 退避提示),而桥是**隐藏窗口**启动的,stdout 没有任何人接 → 这些日志全部蒸发。
// 后果:游戏侧一次翻译慢了 8 秒,logs\bridge.log 里找不到"限流"二字,只能靠时间吻合反推,
// 最后是读 provider 源码里"1s→2s→4s"的退避表才对上的。**缺这条,provider 内部问题永远是黑盒。**
let _capSuppress = false;
function captureConsoleToLog() {
  for (const level of ["log", "warn", "error"]) {
    const orig = console[level] ? console[level].bind(console) : function () {};
    console[level] = function () {
      const parts = [];
      for (const a of arguments) {
        try {
          if (typeof a === "string") parts.push(a);
          else if (a && a.stack) parts.push(String(a.stack));
          else parts.push(JSON.stringify(a));
        } catch (e) { parts.push(String(a)); }
      }
      const text = parts.join(" ");
      try { orig(text); } catch (e) {}
      if (_capSuppress) return;
      try {
        // 日志路径**不能依赖 activeConfig 是否已加载**:捕获装在文件前段(L460 附近),
        // 而 activeConfig 到 L1400 多才赋值 —— 早期(配置解析、provider 注册阶段)的
        // console 输出会因 activeConfig 为 null 被整段丢弃。实测踩过:自证标记打了,
        // 日志里却没有,一度以为捕获没装上。回落用默认 logs/bridge.log。
        const desktopLog = desktopToken ? path.join(path.dirname(configStore.configPath()), "logs", "bridge.log") : null;
        const rel = (activeConfig && activeConfig.logFile) ? activeConfig.logFile : desktopLog || "logs/bridge.log";
        const file = path.resolve(__dirname, "..", rel);
        ensureLogDir(file);
        fs.appendFileSync(file, "[" + localTimestamp() + "] [console." + level + "] " + text + "\n", "utf8");
      } catch (e) {}
    };
  }
}
try { captureConsoleToLog(); } catch (e) {}
// 自证标记:这一行走 console 而不是 log(),所以**它出现在 logs\bridge.log 里就说明捕获已装上**。
// 用途:以后任何时候怀疑"provider 日志又丢了",先看这一行在不在 —— 不用再去猜。
try { console.log("[bridge] console capture active (provider 诊断会进 logs/bridge.log)"); } catch (e) {}

// ---------- 进程监视:记录游戏开关状态;桥常驻,不随游戏退出 ----------
// 2026-08-12 修复(0.1.3-beta.5):原逻辑游戏退出后 process.exit(0) 自杀,
// 导致"关游戏再开就没桥"。改为常驻:游戏退出后桥保持运行,下次游戏启动直接可用。
// 2026-08-13 合并 Thirt927 贡献:tasklist 偶发失败/空输出跳过本轮;
// 游戏"消失"需连续确认 WATCH_CONFIRM_MISSES 次(约 6 秒)才判定退出(仍不自杀)。
const WATCH_INTERVAL_MS = 2000;
const WATCH_CONFIRM_MISSES = 3;
let gameProcessSeen = false;
let watchMissCount = 0;
let watchTimer = null;

// ---------- 通道心跳(2026-10-19, 桌面端 设置页健康卡用) ----------
// 浏览器设置页直连 8791,只能证明"人→桥"活着;游戏↔桥是否连通只有桥看得见。
// 四个观测点覆盖两条通道的两个方向:
//   btpcDl     游戏 Image 面板在轮询 GET /btipc/dl   → BTIPC 下行(桥→游戏)在跑
//   consoleLog 游戏 console.log 出现 marker 行        → BTIPC 出站(游戏→桥)在跑
//   bridgeNav  游戏内浏览器导航到 /bridge             → HTML 桥页已加载
//   gameFetch  游戏内桥页同源调 /api/v1/*             → HTML 桥取数链路在跑
// 值为 Date.now();0 = 桥本次启动后从未观测到(不是"断了一分钟",是"压根没连上过")。
const channelPulse = { startedAt: Date.now(), btpcDl: 0, bridgeNav: 0, gameFetch: 0, consoleLog: 0 };
function touchChannel(name) {
  if (Object.prototype.hasOwnProperty.call(channelPulse, name)) channelPulse[name] = Date.now();
}

// ---------- 游戏侧界面语言(2026-10-19, 桌面端 本地化默认值用) ----------
// 游戏每次导航 /bridge 都会带 &lang=<zh|en>(取 mod 的界面语言设置),桥记下最后一次值。
// 桌面设置页据此决定默认显示中文还是英文;用户可在页面右上角覆盖。
let gameLangPulse = { value: null, at: 0 };
// 系统 UI 语言(Windows Get-Culture,如 en-US → en;启动读一次,系统语言不常变)。
// 2026-10-29:游戏侧 mod 界面语言 auto 模式的兜底真源——修复英文系统用户被默认
// 中文 UI 坑(GB 用户反馈:面板/UMM 选项全是中文看不懂,弃坑)。
let sysLangPulse = { value: null, at: 0 };
function readSystemLang() {
  if (sysLangPulse.value) return sysLangPulse.value;
  try {
    const out = Intl.DateTimeFormat().resolvedOptions().locale;
    const m = /([a-z]{2})-[A-Za-z]+/.exec(String(out || ""));
    if (m) sysLangPulse = { value: m[1], at: Date.now() };
  } catch (e) {}
  return sysLangPulse.value;
}
readSystemLang();
function normalizeGameLang(raw) {
  const s = String(raw || "").toLowerCase();
  if (!s) return null;
  // 2026-10-29 扩展:游戏侧 gameUiLang() 上报完整 code 集(zh-Hans/zh-Hant/ja/ko/...),
  // 旧值 zh/en 兼容。注意 zh-hant 判定必须在 zh 之前("zh-hant" 也以 zh 开头)。
  if (s.indexOf("zh-hant") !== -1 || s.indexOf("tchinese") !== -1) return "zh-Hant";
  if (s.indexOf("zh") === 0 || s.indexOf("chinese") !== -1 || s.indexOf("zh-hans") !== -1) return "zh-Hans";
  if (s.indexOf("english") !== -1 || s.indexOf("en") === 0) return "en";
  if (s.indexOf("japanese") !== -1 || s === "ja") return "ja";
  if (s.indexOf("korean") !== -1 || s === "ko") return "ko";
  if (s.indexOf("french") !== -1 || s === "fr") return "fr";
  if (s.indexOf("german") !== -1 || s === "de") return "de";
  if (s.indexOf("spanish") !== -1 || s === "es") return "es";
  if (s.indexOf("russian") !== -1 || s === "ru") return "ru";
  if (s.indexOf("brazillian") !== -1 || s.indexOf("portuguese") !== -1 || s === "pt-br") return "pt-BR";
  return null;
}

function noteGameLang(raw) {
  const v = normalizeGameLang(raw);
  if (v) gameLangPulse = { value: v, at: Date.now() };
}

// Steam 语言静态真源(注册表 HKCU\Software\Valve\Steam\Language,如 schinese)。
// 游戏 mod 离线后 gameLangPulse 是陈旧值(2026-10-28 晚实测:验证时模拟的 english
// 脉冲停到第二天,用户 auto 模式看到英文而游戏是中文)。gameLangPulse 超 TTL 未
// 更新 → health 回落到这里;Steam 界面语言默认即各游戏的语言(per-game 无
// override 时),作为"游戏语言"的离线估计比陈旧脉冲准得多。
let steamLangStatic = null;
let steamLangAt = 0;
const STEAMLANG_TTL_MS = 60 * 1000; // 60s 缓存:用户切语言后 1 分钟内网页跟随,无需重启游戏/桥

// "游戏界面语言"的权威真源:
// ① per-game:Deadlock 所在库 appmanifest_1422450.acf 的 UserConfig.language
//   (Steam → Deadlock → 属性 → 语言;用户实测:全局 schinese 而 Deadlock 是 english,
//    读全局会把英文游戏报成中文——2026-10-29 用户复测的最终根因)
// ② 无 per-game 覆盖时回落:注册表全局 Steam 语言
function readSteamLanguageRaw() {
  try {
    const libs = steamPaths.steamLibraries ? steamPaths.steamLibraries() : [];
    for (const lib of libs) {
      const amf = path.join(lib, "steamapps", "appmanifest_1422450.acf");
      if (!fs.existsSync(amf)) continue;
      const t = fs.readFileSync(amf, "utf8");
      const uc = /"UserConfig"\s*\{([^}]*)\}/.exec(t);
      const scope = uc ? uc[1] : t;
      const m = /"language"\s*"([^"]*)"/i.exec(scope) || /"Language"\s*"([^"]*)"/.exec(t);
      if (m && m[1]) return m[1];
    }
  } catch (e) {}
  try {
    const out = require("child_process").execSync(
      'reg query "HKCU\\Software\\Valve\\Steam" /v Language',
      { encoding: "utf8", timeout: 5000 });
    const m = /Language\s+REG_SZ\s+(\S+)/.exec(out);
    return m ? m[1] : null;
  } catch (e) {
    return null;
  }
}

function steamLanguage() {
  if (steamLangStatic !== null && Date.now() - steamLangAt <= STEAMLANG_TTL_MS) return steamLangStatic;
  let v = normalizeGameLang(readSteamLanguageRaw());
  // 读取失败(库未找到/注册表不可读)时保留旧值,TTL 内重试;成功才刷新
  if (v) { steamLangStatic = v; steamLangAt = Date.now(); }
  return steamLangStatic;
}

// 游戏每 ~2s 上报一次 &lang=;超过 GAMELANG_TTL_MS 未更新 = 游戏已离线,
// 脉冲是陈旧值 → 回落 Steam 语言静态估计(可能为 null,网页再回落浏览器语言)。
const GAMELANG_TTL_MS = 10 * 60 * 1000;
function effectiveGameLang() {
  if (gameLangPulse.value && Date.now() - gameLangPulse.at <= GAMELANG_TTL_MS) return gameLangPulse.value;
  return steamLanguage();
}

function isGameWatchActive() {
  if (process.argv.indexOf("--no-watch") !== -1) return false;
  if (activeConfig && activeConfig.watchGame === false) return false;
  return true;
}

function checkGameProcess() {
  const gameExe = String((activeConfig && activeConfig.watchGameExe) || "deadlock.exe").toLowerCase();
  execFile(
    "tasklist",
    ["/FI", "IMAGENAME eq " + gameExe, "/FO", "CSV", "/NH"],
    { windowsHide: true },
    function (err, stdout) {
      if (err) {
        // tasklist 执行失败(系统繁忙/被杀软拦截):跳过本轮,不改变状态,避免误判
        if (!process.exitCode) watchTimer = setTimeout(checkGameProcess, WATCH_INTERVAL_MS);
        return;
      }
      const running = String(stdout || "").toLowerCase().indexOf(gameExe) !== -1;
      if (running) {
        if (!gameProcessSeen) {
          log("info", "检测到 " + gameExe + " 运行,监视其退出(需连续 " + WATCH_CONFIRM_MISSES + " 次未检测到才记录退出)");
        }
        gameProcessSeen = true;
        watchMissCount = 0;
      } else if (gameProcessSeen) {
        watchMissCount += 1;
        if (watchMissCount >= WATCH_CONFIRM_MISSES) {
          // 桥常驻:游戏退出后桥保持运行,等待下次游戏启动
          log("info", gameExe + " 已退出,桥保持运行(等待下次游戏启动)");
          gameProcessSeen = false;
          watchMissCount = 0;
        } else {
          log("info", "未检测到 " + gameExe + " (" + watchMissCount + "/" + WATCH_CONFIRM_MISSES + "),等待确认...");
        }
      }
      if (!process.exitCode) watchTimer = setTimeout(checkGameProcess, WATCH_INTERVAL_MS);
    }
  );
}

function startGameWatch() {
  if (!isGameWatchActive()) return;
  checkGameProcess();
}

function readLocalVersion() {
  try {
    return fs.readFileSync(path.join(__dirname, "..", "VERSION"), "utf8").trim();
  } catch (e) {
    return null;
  }
}

// ---------- 请求体解析 ----------
function readBody(req, onDone) {
  const chunks = [];
  let size = 0;
  let tooBig = false;
  req.on("data", (chunk) => {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      tooBig = true;
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", () => {
    if (tooBig) {
      onDone(new Error("body_too_large"));
      return;
    }
    onDone(null, Buffer.concat(chunks).toString("utf8"));
  });
  req.on("error", (e) => onDone(e));
}

function parseJson(raw) {
  try {
    return JSON.parse(raw || "{}");
  } catch (e) {
    return null;
  }
}

// ---------- 配置观察页(2026-10-20) ----------
// 目的:桌面保存 → 游戏**立刻**知道(≈0.3s),而不是"游戏每隔 N 秒问一次"。
// 关键约束(2026-10-20 实测):引擎只在页面 **load 完成** 后才把 title 暴露给脚本,
// 所以页面必须**立即返回** —— 长轮询(挂住 20s)的页面 load 永不完成,title 永远读不到,
// 那条路是死的(实测:长轮询跑了一整局,一次都没送达)。
// 因此:这个页面零 JS,标题里直接带当前配置指纹;游戏每 ~200ms 换一次 URL 重新加载,
// 指纹一变就重读配置。页面走独立面板,和请求面板零干扰(单槽语义不会互相顶掉)。
function watchPage(rev) {
  return "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>LCTW" + rev + "</title></head><body></body></html>";
}
let watchHits = 0; // 观察页命中计数(日志抽样用)

// ---------- 配置变更长轮询(2026-10-20) ----------
// 这就是"桥向游戏发送信息,游戏再读配置":游戏把一个长轮询挂在桥上,网页一保存,
// 桥立刻把它叫醒 → 游戏几百毫秒内知道"配置变了",然后自己去读配置(不走 title 通道,
// 避免 512 字符上限)。挂在**独立面板**上,不占请求面板的单槽。
// 兜底:若某台机器上观察面板的 title 读不到(引擎不给未激活面板暴露 title),
// 游戏会自动降级到 /watch 观察页轮询,见 core/web 与游戏侧 configWatchTick。
const CONFIG_WATCH_HOLD_MS = 20000;
const configWatchers = new Set();

function notifyConfigWatchers() {
  let rev = "";
  try { rev = configStore.configRev(configStore.load()); } catch (e) { return; }
  configWatchers.forEach(function (w) {
    if (w.done || w.rev === rev) return;
    w.done = true;
    configWatchers.delete(w);
    try { clearTimeout(w.timer); } catch (e) {}
    try { sendJson(w.res, 200, { ok: true, rev: rev, changed: true }); } catch (e) {}
  });
}

// 保存后叫醒等待者(网页保存 / 面板保存两条路径共用)
function onConfigSaved() {
  // btipc11:记一版配置历史(差分同步的基线来源)
  configHistoryNote();
  try { notifyConfigWatchers(); } catch (e) {}
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  // ACAO 收敛(B1 2026-10-10):本函数不再无条件发 `*`;跨源回显统一走 requestHandler
  // 顶部的 applyCors(仅回显本地同源 Origin)。无 CORS 头 = 浏览器默认阻读。
  res.end(body);
}

// ---------- 聊天日志(按比赛 ID 划分) ----------
// ---------- 聊天日志轮转与清理 ----------
// 单文件写入上限: 超过则把当前 .jsonl 整体重命名为带时间戳的备份,
// 后续写入落到全新文件(标准日志滚动思路, 不丢任何已写内容)。
const CHAT_LOG_MAX_BYTES = 5 * 1024 * 1024;        // 5MB
const CHAT_LOG_ROTATE_KEEP_DAYS = 7;              // 轮转备份(*.jsonl.rotated)保留 7 天
const CHAT_LOG_CLEANUP_DAYS = 30;                // 启动时清理: 活动日志(*.jsonl)超 30 天删除
const CHAT_LOG_ROTATED_SUFFIX = ".jsonl.rotated"; // 轮转备份后缀(前面再拼时间戳)

// 轮转: 若当前 <matchId>.jsonl 超过 CHAT_LOG_MAX_BYTES, 整体重命名为
// <matchId>.<时间戳>.jsonl.rotated, 后续 appendFileSync 会重新创建空的 .jsonl。
// 已写入的内容全部保留在备份里, 不影响 API 返回值(written=本次写入行数)。
function rotateChatLogIfNeeded(dir, matchId) {
  const file = path.join(dir, matchId + ".jsonl");
  let stat;
  try { stat = fs.statSync(file); } catch (e) { return; } // 文件不存在则无需轮转
  if (!stat.isFile() || stat.size <= CHAT_LOG_MAX_BYTES) return;
  // 时间戳精确到秒并替换文件系统非法字符(: .), 避免同秒多次轮转互相覆盖
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const rotated = path.join(dir, matchId + "." + stamp + CHAT_LOG_ROTATED_SUFFIX);
  try {
    fs.renameSync(file, rotated);
    log("info", "chat log rotated: " + path.basename(file) + " (" + stat.size + " bytes) -> " + path.basename(rotated));
  } catch (e) {
    // 轮转失败不致命: 下次写入仍会触发, 不影响本次日志记录
    log("warn", "chat log rotate failed: " + (e && e.message ? e.message : String(e)));
  }
}

// 启动清理: 扫描日志目录, 删除超龄文件(只处理聊天日志相关文件, 不碰其他)。
//   活动日志 (*.jsonl)            超 CHAT_LOG_CLEANUP_DAYS   (30) 天 -> 删除
//   轮转备份 (*.jsonl.rotated)    超 CHAT_LOG_ROTATE_KEEP_DAYS (7) 天 -> 删除
function cleanupOldChatLogs(dir) {
  let entries;
  try { entries = fs.readdirSync(dir); } catch (e) { return; }
  const now = Date.now();
  for (const name of entries) {
    const full = path.join(dir, name);
    let stat;
    try { stat = fs.statSync(full); } catch (e) { continue; }
    if (!stat.isFile()) continue;
    let maxAgeDays = 0;
    if (name.endsWith(CHAT_LOG_ROTATED_SUFFIX)) {
      maxAgeDays = CHAT_LOG_ROTATE_KEEP_DAYS;
    } else if (name.endsWith(".jsonl")) {
      maxAgeDays = CHAT_LOG_CLEANUP_DAYS;
    } else {
      continue; // 不碰无关文件
    }
    const ageMs = now - stat.mtimeMs;
    if (ageMs > maxAgeDays * 24 * 60 * 60 * 1000) {
      try {
        fs.unlinkSync(full);
        log("info", "chat log cleaned (>" + maxAgeDays + "d): " + name);
      } catch (e) {
        log("warn", "chat log cleanup failed: " + name + " " + (e && e.message ? e.message : String(e)));
      }
    }
  }
}

function safeMatchId(id) {
  // 只保留字母数字与 - _ . 防止路径穿越
  return String(id || "unknown").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64) || "unknown";
}

function appendChatLog(cfg, body) {
  const matchId = safeMatchId(body.matchId || (body.lines && body.lines[0] && body.lines[0].matchId) || "");
  const lines = Array.isArray(body.lines) ? body.lines : [];
  if (!lines.length) return 0;
  const dir = path.resolve(__dirname, "..", String((cfg.chatLog && cfg.chatLog.dir) || "logs/chat"));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, matchId + ".jsonl");
  const out = [];
  for (const ln of lines) {
    out.push(JSON.stringify({
      t: String(ln.t || new Date().toISOString()),
      matchId: matchId,
      sender: String(ln.sender || ""),
      hero: String(ln.hero || ""),
      heroId: String(ln.heroId || ""),
      steamid: String(ln.steamid || ""),
      channel: String(ln.channel || ""),
      isOwn: !!ln.isOwn,
      text: String(ln.text || "").slice(0, 2000),
    }));
  }
  fs.appendFileSync(file, out.join("\n") + "\n", "utf8");
  // 写入后检查单文件大小, 超 5MB 则滚动(重命名旧文件为带时间戳备份)
  rotateChatLogIfNeeded(dir, matchId);
  return out.length;
}

// ---------- 翻译执行 ----------
async function runTranslate(cfg, payload, connectionOnly = false, signal) {
  if(speech && ((payload.provider||cfg.provider)==="aliyun"||cfg.fallbackProviders?.includes("aliyun"))) {
    const model=speech.settings.options.translationModel||require("./providers/aliyun").models[0];
    let apiKey="";
    try {apiKey=speech.settings.translation().key;}catch{}
    cfg={...cfg,aliyun:{apiKey,model}};
  }
  const providerId = payload.provider || cfg.provider;
  const provider = providerRegistry.getProvider(providerId);
  if (!provider) {
    throw Object.assign(new Error("未知翻译服务商: " + (payload.provider || cfg.provider)), { status: 400 });
  }
  const text = String(payload.text || "").trim();
  if (!text) throw Object.assign(new Error("空文本"), { status: 400 });
  if (text.length > MAX_TEXT_CHARS) throw Object.assign(new Error("文本过长"), { status: 400 });
  const started = performance.now();
  const recorder = statistics?.session();
  const metrics = connectionOnly && recorder ? { api: recorder.probe } : recorder;
  let translation;
  try {
    translation = await translateMessage(cfg, payload, providerId, provider, text, connectionOnly, metrics, signal);
    return translation;
  } catch (error) {
    if (!desktopToken) throw error;
    if (["outbound_overflow","unsafe_output","incomplete_output"].includes(error.message))
      throw Object.assign(new Error(error.message), { status: 422 });
    throw Object.assign(new Error(error.status === 504 ? "provider_timeout" : "provider_failed"), { status: error.status || 502 });
  } finally {
    if (!connectionOnly) metrics?.result(translation, performance.now() - started);
  }
}

async function translateMessage(cfg, payload, providerId, provider, text, connectionOnly, statistics, signal) {
  const requested = Number(payload.timeoutMs);
  const timeoutMs = Math.min(2_147_483_647, Math.max(1,
    Math.floor(Number.isFinite(requested) && requested > 0 ? requested : cfg.timeoutMs)));
  const baseOpts = {
    sourceLanguage: payload.sourceLanguage || cfg.defaults.sourceLanguage || "auto",
    targetLanguage: payload.targetLanguage || cfg.defaults.targetLanguage || "zh-Hans",
  };
  const primary = { id: providerId, adapter: provider, settings: cfg[providerId] || {} };
  const fallbacks = [];
  const fallbackIds = !connectionOnly && Array.isArray(cfg.fallbackProviders) ? cfg.fallbackProviders : [];
  for (const id of new Set(fallbackIds)) {
    if (id === providerId) continue;
    const adapter = providerRegistry.getProvider(id);
    const settings = cfg[id] || {};
    if (adapter && (adapter.requiresKey === false || settings.apiKey)) fallbacks.push({ id, adapter, settings });
  }
  const contextual = Boolean(terminology.direction(baseOpts.targetLanguage));
  const scope = [primary, ...fallbacks].map(({ id, settings }) =>
    [id, settings.model, settings.baseUrl, settings.endpoint, settings.region]);
  const parallel = !connectionOnly && cfg.desktop?.parallel === true;
  const sendPlan = connectionOnly ? null : outbound.plan(text, baseOpts.targetLanguage, payload.outgoing);
  const english = outbound.preserveEnglish(text,baseOpts.targetLanguage,sendPlan);
  const body = english?.body ?? text;
  const match = contextual ? terminology.gameTerms(termIndex,body,baseOpts.targetLanguage) : null;
  const revision = match?.tactical || match?.binding.length || english ? termIndex.revision + ":terms-28" : termIndex.revision;
  const key = JSON.stringify([sendPlan, revision, scope, parallel, baseOpts.targetLanguage, baseOpts.sourceLanguage, text]);
  let style;
  if (!connectionOnly) {
    const cached = translationFlow.cached(key);
    if (cached) { statistics?.cacheHit(); return { ...cached, viaCache: true }; }
    statistics?.cacheMiss();
    let dictHit = dictionary.lookup(text, baseOpts.targetLanguage);
    if (!dictHit && match?.call) dictHit={translation:match.call,detectedLanguage:"en",viaDictionary:true};
    if (!dictHit && english?.direct) dictHit={translation:text,detectedLanguage:"en",viaDictionary:true};
    if (!dictHit && match?.binding.length===1 && terminology.normalize(text)===terminology.normalize(match.binding[0][0]) && !sendPlan?.gameEnglish)
      dictHit={translation:match.binding[0][1],viaDictionary:true};
    if (!dictHit && sendPlan?.gameEnglish) {
      style = outbound.gameStyle(text, match.hints, match.custom);
      if (style.direct) dictHit = { translation: style.direct, detectedLanguage: "zh", viaDictionary: true };
    }
    if (dictHit) {
      try { return outbound.validate(dictHit, sendPlan); }
      catch (e) { statistics?.outbound(sendPlan, text.length, e.size, e.message); throw e; }
    }
  }
  const operation = async () => {
    let rejected;
    const binding = match?.binding.map(pair=>style?.terms[match.hints.indexOf(pair)]??pair)??[];
    let substituted;
    if (sendPlan?.budget <= 0) {
      statistics?.outbound(sendPlan, text.length, 0, "outbound_overflow"); throw Error("outbound_overflow");
    }
    const translate = async ({ id, adapter, settings }, budget) => {
      const { apiKey, region, endpoint, baseUrl, model } = settings;
      const opts = { ...baseOpts, ...budget, apiKey, region, endpoint, baseUrl, model };
      let engine = id;
      if (id === "openai") {
        try { if (new URL(baseUrl).hostname === "api.deepseek.com") engine = "deepseek"; } catch {}
      }
      if (id === "openai" && contextual) {
        opts.compactInstruction = outbound.instruction(sendPlan);
        if (opts.compactInstruction) statistics?.compressed?.();
        if (style) opts.compactInstruction += style.prompt;
        const hints = style?.terms ?? match.hints;
        if (hints.length) opts.terminology = hints;
      }
      if (id==="aliyun" && binding.length) opts.terminology=binding;
      let input=body;
      if(id!=="openai" && id!=="aliyun" && binding.length){
        // Preserve the Chinese verb context for auto-detection. gameStyle already shortens ult/cd.
        const pairs=style?binding.filter(([from,to])=>!["ult","cd"].includes(to)||match.custom.has(match.hints.find(p=>p[0]===from))):binding;
        input=substituted??=terminology.substitute(body,pairs);
        if(input!==body && opts.sourceLanguage==="auto" && sendPlan?.gameEnglish)opts.sourceLanguage="zh-Hans";
      }
      if (statistics && (id === "openai" || id === "bing" || id === "aliyun")) {
        opts.onApiResult = event => statistics.api(engine, model, event);
        return { ...await adapter.translate(input, opts), engine };
      }
      const start = performance.now();
      try {
        const result = await adapter.translate(input, opts);
        statistics?.api(engine, model, { duration: performance.now() - start, outcome: "success" });
        return { ...result, engine };
      } catch (error) {
        const canceled = budget.signal.reason?.code === "parallel_winner";
        statistics?.api(engine, model, { duration: performance.now() - start, outcome: canceled ? "canceled" : "failure" });
        throw error;
      }
    };
    const onFallback = (id, error) => {
      log("info", "fallback -> " + id + (desktopToken ? "" : " (primary " + providerId + " failed: " + error.slice(0, 80) + ")"));
    };
    const checked = async (entry, budget) => {
      try {
        const result = terminology.guarded(await translate(entry, budget),match?.named);
        if (style) result.translation = style.shorten(result.translation);
        if(english?.body) result.translation=english.prefix+result.translation+english.suffix;
        return outbound.validate(result, sendPlan);
      }
      catch (e) {
        if (["outbound_overflow","unsafe_output","incomplete_output"].includes(e.message)) rejected = e;
        throw e;
      }
    };
    let result;
    try {
      result = await translateWithBudget(timeoutMs, primary, fallbacks, checked, onFallback, parallel,signal);
      if (sendPlan) statistics?.outbound(sendPlan, text.length, result.translation.length, "validated");
    } catch (e) {
      if (sendPlan) statistics?.outbound(sendPlan, text.length, rejected?.size,
        rejected?.message || (e.status === 504 ? "provider_timeout" : "provider_failed"));
      throw rejected || e;
    }
    return result;
  };
  return connectionOnly || signal ? operation() : translationFlow.share(key, timeoutMs, operation, statistics?.joined);
}

// ---------- 桥页面(供游戏内隐藏 HTML 面板加载) ----------
function bridgePage(query) {
  const id = String(query.get("id") || "x");
  const op = String(query.get("op") || "translate");
  const safeId = JSON.stringify(id);

  // 页面 JS:同源调用受限 API,结果写回 document.title(前缀 LCT + 请求 id)。
  // Panorama 侧轮询 panel.title 读取,按 id 前缀匹配响应。
  return [
    "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>lct-bridge</title></head><body>",
    "<script>",
    "(function(){",
    "var id=" + safeId + ";",
    "var q=new URLSearchParams(location.search);",
    "var op='" + String(op).replace(/[^a-z]/g, "") + "';",
    "var done=false;",
    "function out(p,outId){var s='LCT'+(outId||id)+JSON.stringify(p);",
    "try{document.title=s;}catch(e){}",
    "try{location.hash='#'+encodeURIComponent(s);}catch(e){}",
    "}",
    // op=watch:配置变更长轮询(2026-10-20)。桥在网页保存时立刻回,否则最多挂 20s。
    // 结果写进标题前缀 LCTW(与请求应答的 LCT+id 区分),由游戏侧读。
    // **这一段必须排在通用 'lct-alive' 之前**:引擎会把同一帧里的两次标题变更合并,
    // 只送第一个 → 后面再写 'lct-watch' 游戏就收不到,长轮询会被当成"没起来"而重挂。
    // watch 页面因此只写一次标题:'lct-watch'(活着、在等)。
    "if(op==='watch'){",
    "try{document.title='lct-watch';}catch(e){}",
    "var wq='/api/v1/watch?rev='+encodeURIComponent(q.get('rev')||'');",
    "fetch(wq).then(function(r){return r.json();})",
    ".then(function(j){if(done)return;done=true;try{document.title='LCTW'+JSON.stringify(j);}catch(e){}})",
    ".catch(function(e){/* 被导航顶掉/失败:不写标题,避免盖掉请求应答的标题 */});",
    "return;",
    "}",
    "var lastH=null;function onHash(){",
"var h=location.hash.slice(1);if(h.indexOf('LCTQ:')!==0)return;",
"var msg;try{msg=JSON.parse(decodeURIComponent(h.slice(5)));}catch(e){return;}",
"if(!msg||!msg.q||msg.q===lastH)return;lastH=msg.q;",
"if(typeof msg.id!=='string')return;",
"var op=String(msg.op||'').replace(/[^a-z]/g,'');",
"var req=msg.d||{};",
"var path='/api/v1/'+(op==='translate'?'translate':op);",
"fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(req)})",
".then(function(r){return r.json();})",
".then(function(j){out(j,msg.id);})",
".catch(function(e){out({ok:false,error:String(e)},msg.id);});",
"};",
"if(q.get('boot')==='1'){",
"try{document.title='lct-alive';}catch(e){}",
"try{fetch('/api/v1/probe-ack?id='+encodeURIComponent(id)+'&ok=1&stage=boot').catch(function(e){});}catch(e){}",
"setTimeout(function(){try{document.title='lct-x';}catch(e){}setTimeout(function(){try{document.title='lct-alive';}catch(e){}},250);},500);",
"window.addEventListener('hashchange',onHash);",
"if(location.hash.indexOf('#LCTQ:')===0){setTimeout(onHash,0);}",
"return;",
"}",
"try{document.title='lct-alive';}catch(e){}",
    "var t=Math.max(Number(q.get('timeoutMs'))||8000,8000);",
    "setTimeout(function(){if(!done){done=true;out({ok:false,error:'bridge_timeout'});}},t);",
    "var req={operation:op,outgoing:q.get('outgoing'),text:q.get('text')||'',sourceLanguage:q.get('source')||'auto',targetLanguage:q.get('target')||'zh-Hans',timeoutMs:Number(q.get('timeoutMs'))||undefined};",
    "var d=q.get('d');if(d){try{req=JSON.parse(d);}catch(e){}}",
    "var path='/api/v1/'+(op==='translate'?'translate':op)+(q.toString()?'?'+q.toString():'');",
    "var fetchOpts={method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(req)};",
    "if(op==='health'){fetchOpts={method:'GET'};}",
    "fetch(path,fetchOpts)",
    ".then(function(r){return r.json();})",
    ".then(function(j){if(done)return;done=true;out(j);})",
    ".catch(function(e){if(done)return;done=true;out({ok:false,error:String(e)});});",
    "})();",
    "</script></body></html>",
  ].join("");
}

// ---------- API 路由 ----------
// GET 兼容:translate/test 无 body 时用 query 参数(text/source/target/provider)构造。
// 2026-10-10 B1:?d=<JSON> 请求体通道整体删除 —— 那是 AsyncWebRequest 时代的无鉴权
// 写面(config 保存可改 baseUrl/endpoint → 下一次翻译把 Key 发去攻击者服务器)。
// 写操作只剩 POST 与 BTIPC op=config 两条受控路径。
function bodyFromRequest(url, bodyObj) {
  if (bodyObj) return bodyObj;
  if (url.pathname === "/api/v1/translate") {
    return {
      text: url.searchParams.get("text") || "",
      sourceLanguage: url.searchParams.get("source") || "auto",
      outgoing: url.searchParams.get("outgoing"),
      targetLanguage: url.searchParams.get("target") || "zh-Hans",
      provider: url.searchParams.get("provider") || undefined,
      timeoutMs: Number(url.searchParams.get("timeoutMs")) || undefined,
    };
  }
  return null;
}

async function handleApi(req, res, url, bodyObj) {
  const p = url.pathname;

  if (p === "/api/v1/log" && (req.method === "POST" || req.method === "GET")) {
    bodyObj = bodyFromRequest(url, bodyObj);
    if (!bodyObj) return sendJson(res, 400, { ok: false, error: "bad_json" });
    const cfgL = configStore.load();
    if (!(cfgL.chatLog && cfgL.chatLog.enabled)) return sendJson(res, 200, { ok: true, skipped: "chat_log_disabled" });
    try {
      const n = appendChatLog(cfgL, bodyObj);
      sendJson(res, 200, { ok: true, written: n });
    } catch (e) {
      log("warn", "chat log write failed: " + (e && e.message ? e.message : String(e)));
      sendJson(res, 500, { ok: false, error: "chat_log_write_failed" });
    }
    return;
  }

  if (p === "/api/v1/probe-ack") {
    // 探针回执(2026-10-30):页面 JS 收到 health 响应后回执——ack 到达即证明
    // 页面执行+响应送达;若同 boot 探针仍失败,则 document.title 赋值静默失败
    // (10-29 引擎变化:title→Panorama 同步被切)。
    const ackId = String(url.searchParams.get("id") || "?");
    const ackOk = url.searchParams.get("ok") === "1";
    log("info", "PROBE-ACK id=" + ackId + " ok=" + (ackOk ? "1" : "0") +
      " (page received response" + (ackOk ? "" : " with error") + ")");
    return sendJson(res, 200, { ok: true });
  }
if (p === "/api/v1/health") {
    // 探针轻量响应(2026-10-29):CEF 的 document.title 容量 ~1024 字符——全量 health
    // 响应(1030+ 字符,加 sysLang/foreignPaks 后)超限,title 写回被截断 → 游戏
    // JSON.parse 失败 → 探针恒 bridge_nav_failed(10-29 全天实车)。探针只需
    // ok + sysLang + foreignPaks 摘要,≤300 字符安全。完整响应仍服务 桌面端。
    if (url.searchParams.get("id") === "probe") {
      const pakL = foreignPakSummary(false);
      return sendJson(res, 200, {
        ok: true,
        version: readLocalVersion() || "unknown",
        sysLang: sysLangPulse.value,
        foreignPaks: { count: pakL.count, duplicates: pakL.duplicates },
      });
    }
    const cfgH = configStore.load();
    const pakS = foreignPakSummary(false);
    const healthResp = {
      ok: true,
      name: "Lingua Bridge",
      version: readLocalVersion() || "unknown",
      provider: cfgH.provider,
      providers: providerRegistry.listProviders(),
      fallbackProviders: Array.isArray(cfgH.fallbackProviders) ? cfgH.fallbackProviders : [],
      // 排外扫描结果(2026-10-28):游戏内状态条与 桌面端 据此显示"重复安装"告警
      foreignPaks: { count: pakS.count, duplicates: pakS.duplicates, missing: pakS.missing,
        items: pakS.items.map(function (h) { return { file: h.file, version: h.version }; }) },
      // 系统 UI 语言(2026-10-29):游戏侧 mod 界面语言 auto 模式的兜底真源——
      // 修复英文系统用户被默认中文 UI 坑(GB 用户反馈)。启动读一次缓存(系统语言不常变)
      sysLang: sysLangPulse.value,
      chatLog: { enabled: !!cfgH.chatLog?.enabled },
      // 游戏↔桥连通性(2026-10-19):桌面端 健康卡据此判断"通道断了没有"。
      // byChannel 里 0 表示本次桥启动后从未观测到该方向有流量。
      gameRunning: !!gameProcessSeen,
      // 游戏侧界面语言(zh/en),来自 mod 每次 /bridge 导航带的 &lang=;
      // 桌面端 页面据此决定默认语言,null 表示还没收到过。2026-10-19
      gameLang: effectiveGameLang(),
      gameLangAt: gameLangPulse.at,
      channels: {
        now: Date.now(),
        startedAt: channelPulse.startedAt,
        byChannel: {
          btpcDl: channelPulse.btpcDl,
          consoleLog: channelPulse.consoleLog,
          bridgeNav: channelPulse.bridgeNav,
          gameFetch: channelPulse.gameFetch,
        },
      },
    };

    sendJson(res, 200, healthResp);
    return;
  }

  if (p === "/api/v1/gamenames") {
    if (req.method !== "GET") {
      sendJson(res, 405, { ok: false, error: "method_not_allowed" });
      return;
    }
    const gamenamesPath = path.join(__dirname, "..", "config", "gamenames.json");
    try {
      const data = JSON.parse(fs.readFileSync(gamenamesPath, "utf8"));
      // btipc07:补 fingerprint(与 BTIPC get=gamenames 同源),客户端可离线判断兜底是否过期
      sendJson(res, 200, { ok: true, count: Object.keys(data).length, fingerprint: syncData.namesFingerprint(data), names: data });
    } catch (e) {
      sendJson(res, 200, { ok: false, error: "gamenames_not_found" });
    }
    return;
  }

  if (p === "/api/v1/quickchat") {
    if (req.method !== "GET") {
      sendJson(res, 405, { ok: false, error: "method_not_allowed" });
      return;
    }
    const quickchatPath = path.join(__dirname, "..", "config", "quickchat.json");
    try {
      const data = JSON.parse(fs.readFileSync(quickchatPath, "utf8"));
      // v3(2026-09-17): 原始模板数组(免正则,客户端分段比对);兼容读取旧 v2 patterns 字段
      let templates = [];
      if (Array.isArray(data.templates)) {
        templates = data.templates;
      } else if (data.templates && typeof data.templates === "object") {
        for (const k of Object.keys(data.templates)) {
          for (const t of data.templates[k]) templates.push(t);
        }
      } else if (Array.isArray(data.patterns)) {
        templates = data.patterns; // 旧版桥配置尚持 v2 时,发正则串无意义,但不至于报错
      }
      // fingerprint(内容指纹)透传:客户端 syncQuickChat 与兑底指纹比对,防"模板变了 version 忘 bump"
      sendJson(res, 200, { ok: true, version: data.version || 3, fingerprint: data.fingerprint || null, count: templates.length, templates: templates });
    } catch (e) {
      sendJson(res, 200, { ok: false, error: "quickchat_not_found" });
    }
    return;
  }

  if (p === "/api/v1/translate" && (req.method === "POST" || req.method === "GET")) {
    bodyObj = bodyFromRequest(url, bodyObj);
    if (!bodyObj || !String(bodyObj.text || "").trim()) return sendJson(res, 400, { ok: false, error: "bad_json" });
    const cfg = configStore.load();
    try {
      const result = await runTranslate(cfg, bodyObj);
      log("info", desktopToken ? "translate ok" : "translate ok: " + String(bodyObj.text || "").slice(0, 60).replace(/\s+/g, " ") + " [target=" + (bodyObj.targetLanguage || cfg.defaults.targetLanguage || "zh-Hans") + "]");
      sendJson(res, 200, {
        ok: true,
        translation: result.translation,
        detectedLanguage: result.detectedLanguage,
      });
    } catch (e) {
      log("warn", desktopToken ? "translate failed" : "translate failed: " + (e && e.message ? e.message : String(e)));
      sendJson(res, e && e.status ? e.status : 502, { ok: false, error: (e && e.message) || "unknown_error" });
    }
    return;
  }

  if (p === "/api/v1/test" && (req.method === "POST" || req.method === "GET")) {
    const cfg = configStore.load();
    const tBody = bodyFromRequest(url, bodyObj);
    try {
      const result = await runTranslate(cfg, {
        text: (tBody && tBody.text) || "hello",
        targetLanguage: (tBody && tBody.targetLanguage) || "zh-Hans",
        sourceLanguage: (tBody && tBody.sourceLanguage) || "auto",
      });
      log("info", "test ok");
      sendJson(res, 200, { ok: true, translation: result.translation, message: "连接成功" });
    } catch (e) {
      log("warn", "test failed: " + (e && e.message ? e.message : String(e)));
      sendJson(res, 200, { ok: false, error: (e && e.message) || "unknown_error" });
    }
    return;
  }

  // 配置变更长轮询:游戏挂着等"配置变了没"。
  // 指纹已变 → 立刻回;没变 → 挂住最多 20 秒,期间网页一保存就被 notifyConfigWatchers 叫醒。
  if (p === "/api/v1/watch") {
    const want = String(url.searchParams.get("rev") || "");
    const cur = configStore.configRev(configStore.load());
    if (want !== cur) {
      sendJson(res, 200, { ok: true, rev: cur, changed: true });
      return;
    }
    const w = { res: res, rev: cur, done: false, timer: null };
    w.timer = setTimeout(function () {
      if (w.done) return;
      w.done = true;
      configWatchers.delete(w);
      try { sendJson(res, 200, { ok: true, rev: cur, changed: false }); } catch (e) {}
    }, CONFIG_WATCH_HOLD_MS);
    configWatchers.add(w);
    res.on("close", function () {
      if (w.done) return;
      w.done = true;
      configWatchers.delete(w);
      try { clearTimeout(w.timer); } catch (e) {}
    });
    return;
  }

  if (p === "/api/v1/config") {
    if (req.method === "GET") {
      // 2026-10-10 B1:GET + ?d= 保存配置通道删除(无鉴权写 → 恶意网页可改 baseUrl
      // 等端点,下一次翻译把 API Key 外泄)。保存走 POST 或 BTIPC op=config(游戏现用)。
      if (url.searchParams.get("d")) {
        log("warn", "B1 rejected legacy GET config write, host=" + String(req.headers.host || "-"));
        sendJson(res, 410, { ok: false, error: "config_write_removed_use_post_or_op_config" });
        return;
      }
      // 读取用精简 mask:完整 mask 约 700 字符会超出 title 通道(约 512)上限,
      // 导致游戏侧 JSON 解析失败(2026-08-14 保存失效根因)
      if (url.searchParams.has("full")) return sendJson(res,404,{ok:false,error:"not_found"});

      sendJson(res, 200, { ok: true, config: configStore.maskCompact(configStore.load()), rev: configStore.configRev(configStore.load()) });
      return;
    }
    if (req.method === "POST") {
      if (!bodyObj) return sendJson(res, 400, { ok: false, error: "bad_json" });
      // revOnly(2026-10-20):轻量指纹读(应答约 30B),给游戏运行时轮询"配置变了没"用。
      // 早于 get 分支判断:指纹读不是数据接口,不能落进 runBtipcGet。
      if (bodyObj.revOnly === true) {
        sendJson(res, 200, { ok: true, rev: configStore.configRev(configStore.load()) });
        return;
      }
      // 2026-10-16 实车:B 方案后读经 https 进来,带 get 的握手被当普通读回
      // maskCompact(无 fingerprint)→ 游戏侧 bad_handshake。与 runBtipcOp 的
      // op=config 分支同序:get 优先、两者互斥;get 读不落盘。
      if(bodyObj?.get==="voice"&&bodyObj.panel===true){
        return sendJson(res,200,{ok:true,voice:await voiceChat?.read(bodyObj)||"!"});
      }
      if (bodyObj && typeof bodyObj.get === "string") {
        sendJson(res, 200, runBtipcGet(bodyObj));
        return;
      }
      const current = configStore.load();
      if (bodyObj.config && !gamePatch(bodyObj.config)) return sendJson(res,403,{ok:false,error:"desktop_only"});
      const next = bodyObj.config ? configStore.applyMaskedUpdate(current, bodyObj.config) : current;
      if (bodyObj.config) { configStore.save(next); onConfigSaved(); }

      sendJson(res, 200, { ok: true, config: configStore.maskCompact(next), rev: configStore.configRev(next) });
      return;
    }
  }
  if (p === "/api/v1/configsync") {
    // 2026-10-31:hash 通道的配置差分读取(此前只有 BTIPC op=config 的 get 分支,
    // 面板通道的 configsync POST 落在无路由端点挂起超时,差分退化为 BTIPC 慢帧)。
    // 与 POST /api/v1/config 的 bodyObj.get 分支同构:get 优先、只读不落盘。
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "method_not_allowed" });
      return;
    }
    if (!bodyObj) return sendJson(res, 400, { ok: false, error: "bad_json" });
    if (bodyObj && typeof bodyObj.get === "string") {
      sendJson(res, 200, runBtipcGet(bodyObj));
      return;
    }
    sendJson(res, 400, { ok: false, error: "bad_configsync" });
    return;
  }

  sendJson(res, 404, { ok: false, error: "not_found" });
}

// ---------- 服务器(双回环监听) ----------
// 同一个请求处理器创建两个 http.Server:一个绑 IPv4 回环(127.0.0.1),一个绑 IPv6 回环(::1)。
// 原因:游戏客户端用 BRIDGE_HOST="localhost",而 Windows 上 localhost 优先解析为 IPv6 回环 ::1;
// 若只绑 127.0.0.1,游戏连 localhost 会落到 ::1 被拒 => bridgeUp 永远 false => 面板显示"未运行"。
// 双回环后无论 localhost 解析到哪个都连得上,且两者均不暴露到局域网。
// ---------- EXP-6726g:最小 PNG 编码器(尺寸编码信道的回传载体) ----------
// RGB 真8位,单 IDAT,filter 全 0;尺寸即数据(游戏侧读面板固有宽高解码)
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function pngCrc(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(pngCrc(body), 0);
  return Buffer.concat([len, body, crc]);
}
function makeRgbPng(w, h) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  const raw = Buffer.alloc((w * 3 + 1) * h); // 每行前置 filter byte 0
  const idat = require("zlib").deflateSync(raw, { level: 1 });
  return Buffer.concat([PNG_SIG, pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", Buffer.alloc(0))]);
}

// B1 安全取证(游戏内实测 2026-10-10):每个 method+path+origin+host 组合首次落一行,
// 上限 30 —— 目的是拿到游戏 Panorama 实际发出的 Origin/Host(决定端点校验与 ACAO 收敛
// 怎么写),不是全量访问日志。去重后 /btipc/dl 高频轮询也只占 1 行。
const REQ_HDR_SEEN = new Set();
const REQ_HDR_CAP = 30;
function logReqHdr(req, pathname) {
  try {
    const org = req.headers.origin || "-";
    const hst = req.headers.host || "-";
    const key = req.method + "|" + pathname + "|" + org + "|" + hst;
    if (REQ_HDR_SEEN.has(key) || REQ_HDR_SEEN.size >= REQ_HDR_CAP) return;
    REQ_HDR_SEEN.add(key);
    log("info", "REQHDR method=" + req.method + " path=" + pathname + " origin=" + org + " host=" + hst);
  } catch (e) {}
}

// B1(2026-10-10):跨站请求守卫。见 requestHandler 内的三道闸说明。
const LOOPBACK_HOST_RE = /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/;
// 2026-10-15(https 面板通道实机):Origin 白名单**必须同时包含 TLS 终结进程自己的 https 源**。
// 起因:面板页面由 https://localhost:8792 提供,它同源 fetch /api/v1/translate 时带
// `Origin: https://localhost:8792`,而白名单当时只有 http 那三个 → B1 挡下,游戏侧表现为
// "翻译不可用(timeout/error),发原文"。实测日志:`B1 blocked: POST /api/v1/translate
// reason=origin:https://localhost:8792`,同一时刻 `https panel: ALIVE` —— 通道是通的,被自己的闸挡了。
// 这类 bug 只有端到端实跑才暴露:单测里页面从不真的发 Origin。
// 白名单只收**回环地址 + 本项目自己的监听端口**,不放宽成任意源。
// 白名单必须在**PORT 定义之后**求值。PORT 定义在文件末尾附近(config 加载后),
// 而本守卫在 requestHandler 之前 —— 写成模块级常量会在 PORT 初始化前被求值,
// 抛 `ReferenceError: Cannot access 'PORT' before initialization`,桥直接崩。
// 2026-10-15 自踩:第一次修这个 bug 时就是这么崩的,现象是"改完重启桥就起不来"。
const PANEL_HTTPS_PORT = Number(process.env.BABEL_TOWER_HTTPS_PORT || 8792);
function localOrigins() {
  const hosts = ["127.0.0.1", "localhost", "[::1]"];
  const out = new Set();
  for (const h of hosts) {
    out.add("http://" + h + ":" + PORT);
    out.add("https://" + h + ":" + PANEL_HTTPS_PORT);
  }
  return out;
}
function isLocalOrigin(o) { return localOrigins().has(o); }
function crossSiteBlockReason(req) {
  try {
    const host = String(req.headers.host || "");
    if (!LOOPBACK_HOST_RE.test(host)) return "host:" + host.slice(0, 60);
    const sfs = req.headers["sec-fetch-site"];
    const org = req.headers.origin;
    if (sfs == null && org == null) return null; // 游戏 / 本地工具:零浏览器元数据
    if (sfs != null && sfs !== "same-origin" && sfs !== "none") {
      return "sec-fetch-site:" + String(sfs).slice(0, 40);
    }
    if (org != null) {
      const o = String(org);
      if (!isLocalOrigin(o)) return "origin:" + o.slice(0, 80);
    }
    return null; // 同源元数据(bridgePage 场景):放行
  } catch (e) {
    return "guard_error";
  }
}
// B1:ACAO 收敛 —— 只对本项目自己的本地源回显,其余请求不发 CORS 头(浏览器默认阻读)。
// 游戏不读跨域响应(实测零 Origin),回显服务于同源 bridgePage(含 https 面板页面)。
function applyCors(req, res) {
  try {
    const org = req.headers.origin;
    if (org == null) return;
    const o = String(org);
    if (isLocalOrigin(o)) {
      res.setHeader("Access-Control-Allow-Origin", o);
    }
  } catch (e) {}
}

const requestHandler = (req, res) => {
  let url;
  try {
    url = new URL(req.url, "http://127.0.0.1");
  } catch (e) {
    res.statusCode = 400;
    res.end("bad request");
    return;
  }
  // /watch 是游戏每 ~200ms 一次的观察页(高频),不逐条记(否则日志一天几万行)
  if (url.pathname !== "/watch") logReqHdr(req, url.pathname);
  // ---------- B1 安全边界(2026-10-10 游戏内实测取证后落地) ----------
  // 实测(REQHDR):游戏 Panorama 请求不带 Origin / Sec-Fetch-* 元数据,Host 恒为
  // 127.0.0.1:8791;游戏 HTTP 只打 /btipc/dl + /test.png。
  // 恶意网页的 fetch/img 必带 Sec-Fetch-Site: cross-site(或跨源 Origin);
  // DNS rebinding 则 Host 变成攻击者域名。三道闸:
  //   ① Host 非回环前缀 → 拒(DNS rebinding);
  //   ② 带浏览器元数据但非同源 → 拒(恶意网页);
  //   ③ 无元数据 → 放行(游戏 / 本地工具,与实测一致)。
  // 配套:GET ?d= 写通道整体删除(config 保存 → 410;translate/test/log 不再解析 ?d=),
  // 写操作只剩 POST 与 BTIPC op=config 两条受控路径。
  const _csReason = crossSiteBlockReason(req);
  if (_csReason) {
    log("warn", "B1 blocked: " + req.method + " " + url.pathname + " reason=" + _csReason);
    res.statusCode = 403;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ ok: false, error: "forbidden_cross_site" }));
    return;
  }
  res.setHeader("X-Content-Type-Options","nosniff");
  res.setHeader("Referrer-Policy","no-referrer");
  if (url.pathname === "/bridge") res.setHeader("Content-Security-Policy","default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'");
  applyCors(req, res);

  if (url.pathname === "/desktop/v1/rpc" && desktopAdmin) {
    const fail = (status, code) => sendJson(res, status, { ok: false, error: { code, message: code } });
    if (req.method !== "POST") return fail(405, "method_not_allowed");
    if (!desktopAdmin.authorized(req.headers["x-babel-desktop-token"])) return fail(401, "unauthorized");
    (async () => {
      const parts = [];
      let size = 0;
      for await (const part of req) {
        size += part.length;
        if (size <= 4 * 1024 * 1024) parts.push(part);
      }
      if (size > 4 * 1024 * 1024) return fail(413, "body_too_large");
      const json = parseJson(Buffer.concat(parts).toString("utf8"));
      if (json === null) return fail(400, "invalid_json");
      const response = await desktopAdmin.call(json);
      if(response.status===200 && ["config.save","voice.configure"].includes(json.method))onConfigSaved();
      return sendJson(res, response.status, response.body);
    })().catch(() => { if (!res.headersSent) fail(500, "internal_error"); });
    return;
  }

  // EXP-6726f:图片通道探针 — 游戏 Image 面板 SetImage(http://...) 的请求是否到达桥。
  // 到达即记 IMG-HIT 日志(带 id 参数区分探测来源);返回 1x1 透明 PNG + 禁缓存。
  if (url.pathname === "/test.png") {
    log("info", "IMG-HIT id=" + (url.searchParams.get("id") || "?") + " (Image panel request REACHED bridge)");
    const PNG1x1 = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      "base64"
    );
    res.statusCode = 200;
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "no-store, max-age=0");
    /* ACAO 已收敛到 requestHandler 顶部 applyCors(B1 2026-10-10) */
    res.end(PNG1x1);
    return;
  }

  // BTIPC v1 下行(规格 docs/btipc-v1.md §3.1/§6):每面板一位 —— 位=1 → 200 PNG,位=0 → 404。
  // 帧号只由轮号现算 idx = r - frameStartRound(§4.0 幂等),未知窗口 → 404。
  if(url.pathname==="/voice/ready" && req.method==="GET"){
    res.setHeader("Cache-Control","no-store");
    const id=url.searchParams.get("s"), state=url.searchParams.get("rec");
    if(!(state===null ? voiceChat?.ready(id) : voiceChat && voiceChat.recording(id)===(state==="1"))){res.statusCode=404;res.end();return;}
    res.setHeader("Content-Type","image/png");
    res.end(makeRgbPng(1,1));return;
  }
  if (url.pathname === "/btipc/dl") {
    touchChannel("btpcDl");
    const out = btipcCh.serveDL({
      w: url.searchParams.get("w") || "",
      r: url.searchParams.get("r") || "",
      p: url.searchParams.get("p") || "",
      t: url.searchParams.get("t") || "",
    });
    res.statusCode = out.status;
    res.setHeader("Cache-Control", "no-store, max-age=0");
    /* ACAO 已收敛到 requestHandler 顶部 applyCors(B1 2026-10-10) */
    if (out.status === 200) {
      res.setHeader("Content-Type", "image/png");
      res.end(makeRgbPng(1, 1));
    } else {
      res.end();
    }
    return;
  }

  // 配置观察页(2026-10-20):游戏独立面板每 ~200ms 加载一次,标题里带当前配置指纹。
  // 指纹一变 → 游戏重读配置 → 网页改设置 ≈0.3s 生效。页面零 JS、立即返回(引擎只在
  // load 完成后才暴露 title,长轮询页面 load 永不完成 → title 永远读不到,实测死路)。
  if (url.pathname === "/watch") {
    const rev = configStore.configRev(configStore.load());
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(watchPage(rev));
    // 高频请求:逐条记会刷爆日志 → 每 100 条记一次
    watchHits = (watchHits || 0) + 1;
    if (watchHits % 100 === 1) log("info", "watch poll (rev=" + rev + ")");
    return;
  }

  if (url.pathname === "/bridge") {
    touchChannel("bridgeNav");
    noteGameLang(url.searchParams.get("lang"));
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    /* ACAO 已收敛到 requestHandler 顶部 applyCors(B1 2026-10-10) */
    res.end(bridgePage(url.searchParams));
    return;
  }

  if (url.pathname.indexOf("/api/v1/") === 0) {
    // 游戏内桥页的取数:HTTPS(8792)代理会给所有转发请求打 x-bt-via: https-panel;
    // 桌面浏览器页直接打 8791,不带这个头 → 两者可区分,不会把"人"的点击误当"游戏还活着"。
    if (req.headers["x-bt-via"] === "https-panel" || req.headers["x-bt-channel"] === "game") {
      touchChannel("gameFetch");
    }
    readBody(req, (err, raw) => {
      if (err) return sendJson(res, 413, { ok: false, error: "body_too_large" });
      const bodyObj = req.method === "POST" ? parseJson(raw) : null;
      handleApi(req, res, url, bodyObj).catch((e) => {
        log("error", "api crash: " + (e && e.stack ? e.stack : String(e)));
        sendJson(res, 500, { ok: false, error: "internal_error" });
      });
    });
    return;
  }

  res.statusCode = 404;
  res.end("not found");
};

const cfg = configStore.load();
activeConfig = cfg;
const PORT = Number(cfg.port) || 8791;
const HOST_V4 = "127.0.0.1";
const HOST_V6 = "::1";

// 启动清理: 删除 logs/chat 中超 30 天的活动日志 / 超 7 天的轮转备份
(() => {
  if (!cfg.chatLog?.enabled) return;
  const dir = path.resolve(__dirname, "..", String((cfg.chatLog && cfg.chatLog.dir) || "logs/chat"));
  cleanupOldChatLogs(dir);
})();

startGameWatch();

startGameLogTail();

// ---------- EXP6727: 游戏 console.log 尾随(B 通道) ----------
// 链路: Panorama $.Msg / ConsoleCommand("echo ...") -> 游戏 console.log(-condebug)
//      -> 桥轮询尾随 -> logs/bridge.log(命中 gameLogMarkers 的行)。
// 这是已证实的出站信道(console.log 实测有 [PanoramaScript] [LCT] 行),
// 用于: ① 自动采集游戏内诊断探针结果; ② 评估 B 通道作为长期出站方案的吞吐/截断/编码表现。
// 设计要点:
//   - 游戏通常在桥之后启动,文件不存在时静默重试(每秒),找到后才开始尾随;
//   - 游戏重启会截断/轮转文件(size < pos -> 归零重来);
//   - 行过滤靠 marker([LCT] / BT_),防引擎日志刷屏;命中行的后续行(同批最多 3 行)
//     作为多行消息续行一并转发(测 B6 换行完整性);
function startGameLogTail() {
  if (cfg.gameLogTail === false) return;
  const markers = Array.isArray(cfg.gameLogMarkers) && cfg.gameLogMarkers.length
    ? cfg.gameLogMarkers
    : ["[LCT]", "BT_"];
  const GAME_LOG_REL = "game/citadel/console.log";
  // 候选顺序:显式配置 > DEADLOCK_ROOT > Steam 注册表安装路径 + libraryfolders.vdf
  // 登记的【全部】库(2026-10-03 修「漏查 D 盘游戏日志」:旧代码只写死 F: 与
  // C:\Program Files (x86)\Steam 两条,库在 D:/E:/G: 或自定义 Steam 路径的用户
  // 永远找不到文件 → tail 起不来 → BTIPC 上行全断)> 老写死路径兜底。
  function buildCandidates() {
    const head = [cfg.gameLogPath];
    try {
      if (process.env.DEADLOCK_ROOT) head.push(path.join(process.env.DEADLOCK_ROOT, GAME_LOG_REL));
    } catch (e) {}
    let c;
    try {
      c = steamPaths.gameFileCandidates("Deadlock", GAME_LOG_REL, head);
    } catch (e) {
      c = [];
      (head || []).forEach(function (p) { if (p) c.push(p); });
    }
    // 放最后而不是最前:注册表/vdf 意外读不到时保底,又不会让残留的旧安装目录挤掉新装。
    // 2026-10-15:本机游戏迁到 C:\SteamLibrary(NVMe),补进兜底;旧 F: 留作历史兼容。
    ["C:/SteamLibrary", "F:/SteamLibrary", "D:/SteamLibrary", "C:/Program Files (x86)/Steam", "C:/Program Files/Steam"]
      .forEach(function (lib) {
        const p = lib + "/steamapps/common/Deadlock/" + GAME_LOG_REL;
        if (c.indexOf(p) === -1) c.push(p);
      });
    return c;
  }

  let candidates = buildCandidates();
  let foundPath = null;
  let filePos = 0;
  let partial = "";
  let probeTicks = 0;

  // BTIPC 的上行载荷(含设置面板保存时的 API Key)以 base64 出现在游戏 console.log 里 ——
  // 那不是"日志",那是**运输通道**:core/btipc/transport.js 的 REQ_RE 就从这一行里解析 b64。
  // 所以**绝不能在这里改原文**,改了整个 BTIPC 会当场断。
  //
  // 正确的一层是"桥把游戏行抄进 logs\bridge.log"这一步:抄进我们自己的日志、
  // 而随安装包"导出诊断"发出去的正是这个文件。所以抄的时候对 b64 打码,
  // onBtipcGameLine 仍拿**原封不动**的那一行走协议。
  // base64 不是加密 —— 不打码就等于把 Key 明文存进一个会被外发的文件。
  // 注意判据用「取出来比对」而不是正则前瞻:前瞻里写 \*(星号)极易多写一层转义,
  // 结果是 "Nothing to repeat" 的语法错(2026-10-15 踩过)。取值比对没有这个坑。
  function redactBtipcPayload(line) {
    // 分段步骤**照抄** core/btipc/transport.js 的解析顺序(先找 "[LCT] " → 去 "BTIPC " →
    // 再对 rest 套 REQ_RE),这样两条路径永远看到同一段文本。
    // 2026-10-15 踩过两次:
    //   ① 正则写成"id= 前有两个 token" → 永远匹配不上,打码静默空转;
    //   ② 用 ^ 锚在行首 → 真实行前面有时间戳和 [LCT] BTIPC,又一次匹配不上。
    // 两次都是**假安全感**:看着有防护,实际一行都没遮。而明文 grep 验不出来 ——
    // Key 在 base64 里,搜明文永远搜不到,于是"没搜到"被当成"已打码"。
    // 所以校验必须**解码后比对**,不能对日志做明文搜索。
    const s = String(line);
    const at = s.indexOf("[LCT] ");
    if (at === -1) return s;
    const head = s.slice(0, at + 6);
    const seg = s.slice(at + 6);
    if (seg.indexOf("BTIPC ") !== 0) return s;
    const rest = seg.slice(6);
    if (rest.indexOf("REQ ") !== 0 && rest.indexOf("TRQ ") !== 0) return s;
    const m = /^(?:REQ|TRQ) w=\S+ id=\S+ len=\d+ crc=\S+ b64=(\S+)/.exec(rest);
    if (!m) return s;
    const b64 = m[1];
    let decoded;
    try { decoded = Buffer.from(b64, "base64").toString("utf8"); } catch (e) { return s; }
    const km = decoded.match(/"apiKey":"([^"]*)"/);
    if (!km || !km[1]) return s;
    // 占位符 ******** 是打码回传用的,不是机密 —— 留着它有排障价值(能看出"Key 没变")
    if (/^\*+$/.test(km[1])) return s;
    return head + seg.slice(0, 6) + rest.slice(0, rest.length - b64.length) +
      "<redacted " + b64.length + "B,载荷含 apiKey>";
  }

  function emit(line) {
    touchChannel("consoleLog");
    if (desktopToken) return;
    if (line.length > 4000) line = line.slice(0, 4000) + "...<truncated>";
    log("game", redactBtipcPayload(line).replace(/\r$/, ""));
  }

  // console.log tail 轮询间隔 = 上行 RTT 的主要来源(游戏写行 → 这里扫到)。
  // 1000ms 时期实测上行 RTT 均值 0.57s(秒级量化;理论均 0.5s)。
  // tail 是增量读(只读 size-filePos),提频只多几次 statSync,IO 成本可忽略:
  // 1Hz 实测桥 CPU 0.47% 单核 / 65MB(2026-10-15),4Hz 预期 <2%。
  // 250ms → 理论上行均值 ~0.125s。注意 FIRST_SHOT_DELAY_MS(客户端 1200ms)仍按
  // 1Hz 时代的假设保留,两者要联动下调必须各自单独实测(一次只改一个变量)。
  const GAME_LOG_TAIL_INTERVAL_MS = 250;
  const TAIL_PROBE_RESCAN_TICKS = Math.round(60000 / GAME_LOG_TAIL_INTERVAL_MS); // 保住"每 60s 重扫候选"语义,不随提频被加速
  setInterval(function () {
    try {
      if (!foundPath) {
        // 库是后来才加的 / 注册表当时读不到:没找到就每 60s 重扫一次候选,
        // 免得启动时机不对就永远停在第一份候选上。
        probeTicks += 1;
        if (probeTicks % TAIL_PROBE_RESCAN_TICKS === 0) candidates = buildCandidates();
        for (let i = 0; i < candidates.length; i += 1) {
          const c = candidates[i];
          try {
            if (c && fs.existsSync(c)) { foundPath = c; break; }
          } catch (e) {}
        }
        if (!foundPath) return;
        partial = "";
        // 从文件末尾开始: 只采集启动后的新行,不重放历史会话(否则旧 [LCT] 行混入难分辨)
        try { filePos = fs.statSync(foundPath).size; } catch (e) { filePos = 0; }
        log("info", "game console.log found: " + foundPath + " (tail started at pos " + filePos + ", markers: " + markers.join(", ") + ")");
      }
      let st;
      try { st = fs.statSync(foundPath); } catch (e) { return; }
      if (st.size < filePos) { filePos = 0; partial = ""; } // 游戏重启截断/轮转
      if (st.size === filePos) return;
      const len = st.size - filePos;
      const buf = Buffer.alloc(len);
      const fd = fs.openSync(foundPath, "r");
      fs.readSync(fd, buf, 0, len, filePos);
      fs.closeSync(fd);
      filePos = st.size;
      let text = partial + buf.toString("utf8");
      const lastNl = text.lastIndexOf("\n");
      if (lastNl === -1) { partial = text; return; }
      partial = text.slice(lastNl + 1);
      text = text.slice(0, lastNl);
      const lines = text.split(/\r?\n/);
      let contBudget = 0;
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (!line) continue;
        let hit = false;
        for (let m = 0; m < markers.length; m += 1) {
          if (line.indexOf(markers[m]) !== -1) { hit = true; break; }
        }
        if (hit) {

          if(!line.includes("[LCT] V3 "))emit(line);
          onBtipcGameLine(line); // BTIPC REQ/CAN(非 BTIPC 行在解析内静默忽略)
          contBudget = 3; // 命中行之后同批的后续行视作多行消息续行
        } else if (contBudget > 0) {
          contBudget -= 1;
          emit("  (cont) " + line);
        }
      }
    } catch (e) {
      // 尾随失败不能影响桥本体
    }
  }, GAME_LOG_TAIL_INTERVAL_MS);

  // ---------- -condebug 缺失告警 ----------
  // 游戏必须带 -condebug 启动才会写 game/citadel/console.log;没有它,BTIPC 上行
  // (游戏→桥唯一的通路,AsyncWebRequest 已被移除、面板导航已失效)整个断掉,
  // mod 表现为"装了完全没反应"。该参数是玩家/启动器启动项,mod 侧无法强制,
  // 只能明确报警并给出修复步骤,免得用户对着静默失败排查一小时。
  const CONDEBUG_WARN_MS = 90000; // 游戏起来 90s 还没有本次启动的 console.log 才判缺失
  let condebugGameAt = 0;
  let condebugChecked = false;
  setInterval(function () {
    try {
      if (!gameProcessSeen) { condebugGameAt = 0; condebugChecked = false; return; }
      if (condebugChecked) return;
      const now = Date.now();
      if (!condebugGameAt) condebugGameAt = now;
      if (now - condebugGameAt < CONDEBUG_WARN_MS) return;
      let fresh = false;
      if (foundPath) {
        try { fresh = fs.statSync(foundPath).mtimeMs >= condebugGameAt; } catch (e) { fresh = false; }
      }
      condebugChecked = true; // 每次游戏启动只判一次,判过就不再重复
      if (fresh) return;
      log("warn", "游戏已运行 " + Math.round(CONDEBUG_WARN_MS / 1000) +
        "s,仍没有本次启动产生的 console.log => 缺少 -condebug 启动参数," +
        "BTIPC 上行(游戏→桥)不通,mod 会完全不工作。" +
        "修复:Steam 库 → Deadlock 右键 → 属性 → 常规 → 启动选项填 -condebug(设一次即可);" +
        "或打开灵语的插件管理检查启动参数。");
    } catch (e) {}
  }, 5000);
}

// 端口被占用 = 已有实例在运行,静默退出(与启动器/开机自启场景兼容)。
// 两台 server 都 EADDRINUSE 才说明确有实例在跑;单台绑定失败(如该回环未启用)忽略。
let listenErrors = 0;
function onServerError(e) {
  if (e && e.code === "EADDRINUSE") {
    listenErrors += 1;
    if (listenErrors >= 2) process.exit(0);
    return;
  }
  log("error", "server error: " + ((e && e.message) || String(e)));
  process.exit(1);
}

function makeServer(host) {
  const s = http.createServer(requestHandler);
  s.on("error", onServerError);
  s.listen(PORT, host, () => {
    log("info", "Lingua bridge listening on http://" + host + ":" + PORT);
    log("info", "provider: " + cfg.provider + ", target: " + cfg.defaults.targetLanguage + " (key set: " + (!!(cfg.microsoft && cfg.microsoft.apiKey)) + ")");
  });
  return s;
}

// 隐藏 HTML 面板的 https 通道**不在本进程内开监听**,而是交给独立进程
// core/bridge_https.js(TLS 终结 + 反代到本进程 8791)。三个理由:
//   ① 本文件的安全护栏要求"整个桥只有一处 listen 调用,且形如 (PORT, host)",
//      不许出现内联绑定地址的第二个监听;
//   ② 证书缺失/过期/TLS 握手失败**绝不能连带 BTIPC 一起死** —— 独立进程才有这个隔离;
//   ③ 面板页面同源 fetch('/api/v1/…') 由代理原样转发,桥的路由与状态零改动。
// 证书由灵语向导按用户授权配置，之后应完全退出并重启 Steam。
// (信任库由 Steam 宿主缓存,只重启游戏不生效 —— 2026-10-15 实测)。

// 先绑 IPv4,再绑 IPv6(任一成功即可服务;两者都成功则双栈可达)
makeServer(HOST_V4);
makeServer(HOST_V6);
