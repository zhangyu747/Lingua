"use strict";

const { timingSafeEqual } = require("node:crypto");
const { performance } = require("node:perf_hooks");
const registry = require("../providers/registry");
const { createPluginManager } = require("./plugin_manager");
const path = require("node:path");
const billing=require("./billing");
const mt=require("../providers/aliyun");
function configureSpeech(config,patch) {
  if(!config.speech)bad("语音模块不可用","voice_unavailable",503);
  config.closeDraft?.();
  return config.speech.configure(patch).catch(e=>bad(e.message==="shortcut_in_use"?"此快捷键已被占用，请重新绑定":e.message==="invalid_shortcut"?"快捷键无效或系统保留，请重新绑定":"语音或翻译配置无效",/^[a-z_]+$/.test(e.message)?e.message:"voice_config_failed"));
}

function bad(message, code = "invalid_argument", status = 400) {
  throw Object.assign(new Error(message), { code, status });
}

function asRecord(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) bad("参数必须是对象");
  return input;
}

const tags = /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/i;
function language(value) {
  if (typeof value !== "string" || !tags.test(value)) bad("无效的目标语言");
  return value;
}

function endpoint(input) {
  let url;
  try { url = new URL(input); } catch { bad("无效的接口地址"); }
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if ((!local || url.protocol !== "http:") && url.protocol !== "https:") bad("远程接口必须使用 HTTPS");
  if (url.username || url.password || url.search || url.hash || url.href.length > 512) bad("接口地址不能包含凭证、参数或片段");
  return url.href.replace(/\/$/, "");
}

function publicEndpoint(input) {
  if (!input) return null;
  try {
    const url = new URL(input);
    url.username = url.password = url.search = url.hash = "";
    return url.href.replace(/\/$/, "");
  } catch { return null; }
}

function pricing(input) {
  const { currency, models } = asRecord(input);
  if (!/^[A-Z]{3}$/.test(currency)) bad("费用币种使用三个大写字母");
  const out = Object.create(null);
  for (const [id, model] of Object.entries(asRecord(models))) {
    if (!/^[\w./:+-]{1,100}$/.test(id)) bad("无效的模型价格键");
    const { inputPerMillion, outputPerMillion, cachedInputPerMillion } = asRecord(model);
    const numbers = [inputPerMillion, outputPerMillion, ...(cachedInputPerMillion === undefined ? [] : [cachedInputPerMillion])];
    if (!numbers.every(n => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1e6)) bad("模型价格必须是非负数字");
    out[id] = { inputPerMillion, outputPerMillion, ...(cachedInputPerMillion === undefined ? {} : { cachedInputPerMillion }) };
  }
  return { currency, models: out };
}

function configuration(config, cfg = config.load()) {
  const view = config.mask(cfg);
  const providers = registry.listProviders().map(adapter => {
    const ali=adapter.id==="aliyun";
    const p=ali ? {hasApiKey:config.speech?.settings.view().hasAliyunKey,
      model:config.speech?.settings.options.translationModel||mt.models[0]} : view[adapter.id]||{};
    const key=adapter.id==="openai"&&/^https:\/\/api\.deepseek\.com(\/|$)/i.test(p.baseUrl)?"deepseek":adapter.id;
    const reference=p.model?billing.match(key+"/text/"+p.model,cfg.desktop?.reference):null;
    return { id: adapter.id,
      ...(ali?{models:mt.models,protocol:"qwen-mt"}:{}),
      reference,referenceStatus:reference?"参考价格，不代表实际账单。":"暂未收录参考价格",
      label: adapter.label, requiresKey: adapter.requiresKey,
      hasApiKey: Boolean(p.hasApiKey), baseUrl: publicEndpoint(p.baseUrl), model: p.model || null,
      endpoint: publicEndpoint(p.endpoint), region: p.region || null };
  });
  return { primary: cfg.provider, fallbacks: cfg.fallbackProviders || [], providers, timeoutMs: cfg.timeoutMs,
    autoTest: cfg.desktop?.autoTest===true, parallel: cfg.desktop?.parallel === true, incomingLanguage: cfg.defaults.targetLanguage,
    outgoingLanguage: cfg.ui.outgoingTarget, outgoingMode: cfg.ui.outgoing, displayMode: cfg.ui.displayMode,
    pricing: cfg.desktop?.pricing || { currency: "USD", models: {} } };
}

async function updateConfig(config, input) {
  let shared;
  const args = asRecord(input);
  const current = config.load();
  const patch = { ui: {}, defaults: {} };
  const choice = id => typeof id === "string" && registry.getProvider(id) && registry.listProviders().some(row => row.id === id);
  if (args.primary !== undefined) {
    if (!choice(args.primary)) bad("未知主引擎");
    patch.provider = args.primary;
    patch.ui.provider = args.primary;
  }
  if (args.fallbacks !== undefined) {
    if (!Array.isArray(args.fallbacks) || !args.fallbacks.every(choice)) bad("无效的备用引擎列表");
    patch.fallbackProviders = [...new Set(args.fallbacks)].filter(id => id !== (patch.provider || current.provider));
  }
  if (args.timeoutMs !== undefined) {
    if (!Number.isInteger(args.timeoutMs) || args.timeoutMs < 500 || args.timeoutMs > 120000) bad("超时须为 500–120000 毫秒");
    patch.ui.timeoutMs = patch.timeoutMs = args.timeoutMs;
  }
  if (args.incomingLanguage !== undefined) patch.ui.targetLanguage = patch.defaults.targetLanguage = language(args.incomingLanguage);
  if (args.outgoingLanguage !== undefined) patch.ui.outgoingTarget = language(args.outgoingLanguage);
  if (args.outgoingMode !== undefined) {
    if (!["off", "translation", "bilingual"].includes(args.outgoingMode)) bad("无效的发送模式");
    patch.ui.outgoing = args.outgoingMode;
  }
  if (args.displayMode !== undefined) {
    if (!["bilingual", "translation_only"].includes(args.displayMode)) bad("无效的显示方式");
    patch.ui.displayMode = args.displayMode;
  }

  if (args.providerSettings !== undefined) {
    const setting = asRecord(args.providerSettings);
    const { id, apiKey, baseUrl, model, endpoint: url, region } = setting;
    if (!choice(id) || id === "bing") bad("该引擎无需凭证或不存在");
    const changes = {};
    if (apiKey !== undefined) {
      if (apiKey !== null && (typeof apiKey !== "string" || !apiKey.trim() || apiKey.length > 1024 || /[\r\n]/.test(apiKey))) bad("无效的 API Key");
      changes.apiKey = apiKey === null ? "" : apiKey.trim();
    }
    if (id === "openai") {
      if (baseUrl !== undefined) changes.baseUrl = endpoint(baseUrl);
      if (model !== undefined) {
        if (typeof model !== "string" || !/^[\w./:+-]{1,100}$/.test(model)) bad("无效的模型名称");
        changes.model = model;
      }
    }
    if (id === "microsoft" || id === "deepl") {
      if (url !== undefined) changes.endpoint = endpoint(url);
      if (id === "microsoft" && region !== undefined) {
        if (typeof region !== "string" || !/^[a-z0-9-]{0,60}$/i.test(region)) bad("无效的 Azure 区域");
        if (region) changes.region = region;
        else changes.clearRegion = true;
      }
    }
    if(id==="aliyun"){
      if(baseUrl!==undefined||url!==undefined)bad("百炼地址固定");
      shared={};
      if(apiKey!==undefined)shared.aliyunKey=apiKey===null?null:apiKey.trim();
      if(model!==undefined)shared.translationModel=model;
      if(setting.protocol!==undefined)shared.translationProtocol=setting.protocol;
    }else patch[id] = changes;
  }

  const next = config.applyMaskedUpdate(current, patch);
  next.desktop = { ...(current.desktop || {}) };
  if(args.autoTest!==undefined){
    if(typeof args.autoTest!=="boolean")bad("自动检测开关无效");
    next.desktop.autoTest=args.autoTest;
  }
  if (args.parallel !== undefined) {
    if (typeof args.parallel !== "boolean") bad("并行选项必须为布尔值");
    next.desktop.parallel = args.parallel;
  }
  if (args.pricing !== undefined) next.desktop.pricing = pricing(args.pricing);
  if(args.reference!==undefined){
    try{next.desktop.reference=billing.validate(args.reference);}catch{bad("无效的单价、汇率或日期");}
  }
  if(shared)await configureSpeech(config,shared);
  if(Object.keys(args).length===1&&args.autoTest!==undefined){
    config.save({...current,desktop:next.desktop});
    return configuration(config);
  }
  config.closeDraft?.();
  config.save(next);
  return configuration(config);
}

function authorized(expected, supplied) {
  const value = Buffer.from(typeof supplied === "string" ? supplied : "");
  return value.length === expected.length && timingSafeEqual(value, expected);
}

function createAdmin({ token, config, lexicon, stats, translateTest, cache, clearCache, saveCache }) {
  const expected = Buffer.from(token);
  const plugins = createPluginManager(path.dirname(config.configPath()));
  const errors = [];
  const version = "1.2.1";
  const policy = require("../outbound").policy;
  let tested = null;
  const byProvider = new Map();
  function fingerprint(cfg) {
    return require("node:crypto").createHash("sha256").update(JSON.stringify([cfg.provider,cfg.fallbackProviders,cfg.timeoutMs,...registry.listProviders().map(p=>cfg[p.id]),config.speech?.settings.options?.translationModel,config.speech?.settings.keys?.aliyun])).digest("hex");
  }
  function overview() {
    const cfg = config.load();
    const view = configuration(config, cfg);
    const revision = fingerprint(cfg);
    const engine = view.providers.find(p => p.id === cfg.provider);
    const engineName = engine?.id === "openai" && /^https:\/\/api\.deepseek\.com(\/|$)/i.test(engine.baseUrl) ? "deepseek" : engine?.id ?? null;
    return { version, engine: engineName, primary: engine?.id ?? null, fallbacks: view.fallbacks,
      configured: !!engine && (!engine.requiresKey || engine.hasApiKey), parallel: view.parallel,
      connections: Object.fromEntries([...byProvider].filter(([,v]) => v.fingerprint === revision).map(([id,v]) => [id,v.summary])),
      connection: tested?.fingerprint === revision ? tested.summary : null,
      policy, ...plugins["plugin.overview"]() };
  }
  function diagnostics() {
    const { engine, plugin, connection } = overview();
    const { translations, successes, failures, successRate, latency, cache, coalesced, longText, storageError } = stats.snapshot();
    const { build, clientVersion, status, compatibility, integrity, issues, condebug, running, steamRunning } = plugin;
    return { version, generated: new Date().toISOString(), os: process.platform + " " + require("node:os").release(),
      bridge: "running", engine, connection, policy, errors: errors.slice(),
      plugin: { build, clientVersion, status, compatibility, integrity, issues, condebug, running, steamRunning },
      statistics: { translations, successes, failures, successRate, latency, cache, coalesced, longText, storageError } };
  }
  const methods = {
    "internal.prepareUpdate": () => { stats.flush(); saveCache(); return {}; },
    "internal.flush": () => { stats.flush(); return {}; },
    "system.overview": overview,
    "diagnostics.get": diagnostics,
    "system.ping": () => ({ protocol: 1 }),
    "config.defaults": () => configuration({ load: () => config.DEFAULTS, mask: config.mask }),
    "config.get": () => configuration(config),
    "voice.status":()=> {
      if(!config.speech)bad("语音模块不可用","voice_unavailable",503);
      const v=config.speech.status(),o=v.settings;
      const model=o.provider==="aliyun"?o.aliyunModel:o.provider==="custom"?o.customModel:o.deepseekModel;
      const reference=billing.match([o.provider,"voice",model].join("/"),config.load().desktop?.reference);
      return {...v,reference,referenceStatus:reference?"参考价格，不代表实际账单。":"暂未收录参考价格"};
    },
    "voice.configure":async args=>{
      await configureSpeech(config,args);
      return methods["voice.status"]();
    },
    "voice.devices":()=>config.speech.devices(),
    "voice.usage":()=>config.speech.usage(),
    "voice.test":async args=>{
      const voice=config.speech;
      if(!voice||!voice.settings.options.enabled||voice.gameGate?.()||voice.current||args.confirmUpload!==true)
        bad("请启用语音，在聊天框外确认上传测试录音","test_unavailable");
      return new Promise((resolve,reject)=>{
        const receive=e=>{
          if(!["error","cancelled","final"].includes(e.type))return;
          voice.off("voice",receive);
          resolve({ok:e.type==="final",code:e.code||e.type,durationMs:e.durationMs,latencyMs:e.latencyMs});
        };
        voice.on("voice",receive);
        try{voice.start("probe");}catch(e){voice.off("voice",receive);reject(e);}
      });
    },
    "voice.cancel":({taskId})=>({cancelled:typeof taskId==="string"&&config.speech.cancel(taskId)}),
    "prices.get":()=>({table:billing.table,options:config.load().desktop?.reference||{},
      disclaimer:billing.disclaimer}),
    "prices.quote":({provider,kind,model,usage={}})=>billing.quote([provider,kind,model].join("/"),usage,config.load().desktop?.reference),
    "config.save": args => updateConfig(config, args),
    "config.test": async ({ provider, text }) => {
      const adapter = registry.listProviders().find(item => item.id === provider);
      if (!adapter) bad("未知测试引擎");
      if (typeof text !== "string" || !text.trim() || text.length > 160) bad("测试文本须为 1–160 字符");
      const cfg = config.load();
      const start=performance.now(), revision=fingerprint(cfg);
      const pending={fingerprint:revision,summary:{provider,pending:true,at:new Date().toISOString()}};
      byProvider.set(provider,pending);
      const remember = (ok, code) => {
        if(byProvider.get(provider)!==pending)return;
        tested = { fingerprint:revision, summary: { provider, ok, code, elapsedMs:Math.round(performance.now()-start), at: new Date().toISOString() } };
        byProvider.set(provider, tested);
      };
      if (adapter.requiresKey && !(provider==="aliyun"?config.speech?.settings.view().hasAliyunKey:cfg[provider]?.apiKey)) { remember(false, "credentials_missing"); bad("尚未配置 API Key", "credentials_missing", 409); }
      try {
        const result = await translateTest(cfg, provider, text);
        remember(true, null);
        return { provider, translation: result.translation, elapsedMs: Math.round(performance.now() - start) };
      } catch (error) {
        const timeout = error.status === 504;
        remember(false,timeout?"test_timeout":[401,403].includes(error.status)?"auth_failed":error.status===429?"rate_limit":"test_failed");
        bad(timeout ? "连接测试超时" : "引擎连接测试失败。请检查地址、凭证或额度。", timeout ? "test_timeout" : "test_failed", timeout ? 504 : 502);
      }
    },
    "lexicon.meta": () => lexicon.meta(),
    "lexicon.list": args => lexicon.list(args),
    "lexicon.add": ({ term }) => lexicon.add(term),
    "lexicon.update": ({ id, term }) => lexicon.update(id, term),
    "lexicon.remove": ({ id }) => lexicon.remove(id),
    "lexicon.export": () => lexicon.export(),
    "lexicon.import": ({ data, mode }) => lexicon.import(data, mode),
    "lexicon.reset": () => lexicon.reset(),
    "lexicon.reload": () => lexicon.reload(),
    "stats.get": ({ range = "all", series = false }) => {
      if (!["today","yesterday","7d","30d","all"].includes(range)) bad("无效日期范围");
      return stats.snapshot(config.load().desktop?.pricing, range, series === true);
    },
    "cache.status":()=>cache.status(),
    "cache.prune":({confirmed})=>{if(confirmed!==true)bad("请先确认");return cache.prune();},
    "cache.clear": ({ confirmed }) => {
      if (confirmed !== true) bad("需要确认清除翻译缓存");
      return clearCache();
    },
    "stats.reset": ({ confirmed }) => {
      if (confirmed !== true) bad("需要确认不可恢复的统计重置");
      if (!stats.reset()) bad("统计文件写入失败，未清除原记录","stats_write_failed",500);
      return { reset: true };
    },
    ...Object.fromEntries(Object.entries(plugins).filter(([k]) => k !== "plugin.overview")),
  };

  // One admin instance per service process. No requests from overview reads.
  setImmediate(()=>{
    try{
      const cfg=config.load();
      if(cfg.desktop?.autoTest!==true)return;
      for(const provider of new Set([cfg.provider,...(cfg.fallbackProviders||[])]))
        void methods["config.test"]({provider,text:"Hi"}).catch(()=>{});
    }catch{} // Diagnostics must not prevent normal service startup.
  });
  return {
    authorized: supplied => authorized(expected, supplied),
    async call(body) {
      try {
        const { method, params = {} } = asRecord(body);
        if (typeof method !== "string" || !Object.hasOwn(methods, method)) bad("未知桌面接口", "method_not_found", 404);
        return { status: 200, body: { ok: true, data: await methods[method](asRecord(params)) } };
      } catch (error) {
        errors.push({ at: new Date().toISOString(), code: error.status && /^[a-z_]{1,50}$/.test(error.code) ? error.code : "internal_error" });
        if (errors.length > 12) errors.shift();
        if (typeof error.status === "number" && typeof error.code === "string") {
          return { status: error.status, body: { ok: false, error: { code: error.code, message: error.message } } };
        }
        return { status: 500, body: { ok: false, error: { code: "internal_error", message: "桌面接口处理失败" } } };
      }
    },
  };
}

module.exports = { createAdmin };
