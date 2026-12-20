"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { spawn } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { createLexicon } = require("../core/desktop/lexicon");
const { detectGame } = require("../core/desktop/game_status");

const root = path.join(__dirname, "..");

function freePort() {
  return new Promise(resolve => {
    const listener = net.createServer().listen(0, "127.0.0.1", () => {
      const port = listener.address().port;
      listener.close(() => resolve(port));
    });
  });
}

test("private desktop API drives the actual bridge without changing the original profile", async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "bt-test-desktop-"));
  const profile = path.join(scratch, "profile");
  const legacy = path.join(scratch, "original.json");
  const fakeSecret = "synthetic-key-never-used-externally";
  const seed = JSON.stringify({ provider: "openai", openai: { apiKey: fakeSecret, baseUrl: "https://api.deepseek.com", model: "deepseek-flash" },
    fallbackProviders: ["bing"], timeoutMs: 1100, ui: { outgoing: "translation", outgoingTarget: "en" } });
  fs.writeFileSync(legacy, seed);
  const port = await freePort();
  const token = "synthetic-desktop-session";
  const child = spawn(process.execPath, ["-r", path.join(__dirname, "helpers", "desktop_provider_stub.cjs"), path.join(root, "core", "desktop", "launcher.js")],
    { cwd: root, env: { ...process.env, BABEL_TOWER_DESKTOP_TOKEN: token, BABEL_TOWER_HTTP_PORT: String(port),
      BABEL_TOWER_CONFIG_DIR: profile, BABEL_TOWER_IMPORT_CONFIG: legacy }, stdio: "ignore" });
  const origin = `http://127.0.0.1:${port}`;
  const post = (pathname, data, headers = {}) => fetch(origin + pathname, { method: "POST",
    headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(data) });
  const rpc = async (method, params = {}, status = 200) => {
    const response = await post("/desktop/v1/rpc", { method, params }, { "x-babel-desktop-token": token });
    assert.equal(response.status, status);
    const envelope = await response.json();
    assert.equal(envelope.ok, status === 200);
    assert.doesNotMatch(JSON.stringify(envelope), /synthetic-key-never-used-externally/);
    return status === 200 ? envelope.data : envelope.error;
  };
  const translate = async text => {
    const response = await post("/api/v1/translate", { text, targetLanguage: "zh-Hans" });
    assert.equal(response.status, 200);
    return (await response.json()).translation;
  };

  try {
    let ready = false;
    for (let i = 0; i < 80; i++) {
      try { ready = (await rpc("system.ping")).protocol === 1; } catch {}
      if (ready || child.exitCode !== null) break;
      await delay(70);
    }
    assert.ok(ready, "managed bridge started");
    assert.equal((await post("/desktop/v1/rpc", { method: "stats.get" })).status, 401);
    assert.equal((await post("/desktop/v1/rpc", { method: "stats.get" }, { origin: "https://other.invalid", "x-babel-desktop-token": token })).status, 403);
    for(const route of ["/","/ui","/ui/","/web/ui.html","/api/v1/version-check","/api/v1/config?full=1"])
      assert.equal((await fetch(origin+route,{redirect:"manual"})).status,404,route);
    assert.equal((await post("/api/v1/config",{config:{openai:{baseUrl:"https://other.invalid"}}})).status,403);
    assert.equal((await post("/api/v1/config",{config:{chatLog:true}})).status,403);
    assert.equal((await fetch(origin+"/api/v1/health")).status,200);
    assert.match(await (await fetch(origin+"/bridge?boot=1")).text(),/lct-alive/);
    assert.equal((await rpc("no.such.method", {}, 404)).code, "method_not_found");
    const settings = await rpc("config.get");
    assert.ok(settings.providers.find(p => p.id === "openai").hasApiKey);
    assert.ok(!JSON.stringify(settings).includes(fakeSecret));
    assert.equal(settings.outgoingLanguage, "en");
    assert.equal((await rpc("stats.get")).translations, 0);
    await rpc("config.save", { timeoutMs: 1100, pricing: { currency: "USD", models: { "deepseek-flash": {
      inputPerMillion: 2, cachedInputPerMillion: 1, outputPerMillion: 8,
    } } } });
    assert.equal(await translate("SEQUENTIAL_FALLBACK"), "模拟 Bing 译文");
    const messages = await Promise.all(Array.from({ length: 6 }, () => translate("no raw chat stored")));
    assert.ok(messages.every(text => text.includes("DeepSeek")));
    await translate("no raw chat stored");
    const stats = await rpc("stats.get");
    assert.equal(stats.cache.hits, 1);
    assert.ok(stats.coalesced >= 1);
    assert.equal(stats.engines.deepseek.requests, 2);
    assert.equal(stats.engines.deepseek.failure, 1);
    assert.equal(stats.engines.bing.requests, 1);
    assert.equal(stats.bingFallbacks, 1);
    assert.equal(stats.usage[0].totalTokens, 23);
    assert.ok(Math.abs(stats.cost.estimate - 0.000070) < 1e-10);
    assert.equal(stats.engines.bing.parallelWins, 0);
    assert.equal((await rpc("config.save", { parallel: true })).parallel, true);
    assert.equal(await translate("PARALLEL_SLOW"), "模拟 Bing 译文");
    await delay(40);
    const parallel = await rpc("stats.get");
    assert.equal(parallel.engines.deepseek.canceled, 1);
    assert.equal(parallel.engines.bing.parallelWins, 1);
    assert.equal(parallel.bingFallbacks, 1);
    assert.equal(parallel.latestResult.route, "parallel");
    assert.equal(parallel.latestResult.engine, "bing");
    assert.equal((await rpc("config.test", { provider: "openai", text: "connection probe" })).provider, "openai");
    const before = await rpc("lexicon.meta");
    await translate("Test Alias");
    const callsBeforeTerm=(await rpc("stats.get")).engines.deepseek.requests;
    const added = await rpc("lexicon.add", { term: { en: "Test Alias", zh: "测试术语", category: "sample", aliases: { en: ["alias-example"], zh: [] } } });
    assert.equal(await translate("Test Alias"),"测试术语");
    assert.equal((await rpc("stats.get")).engines.deepseek.requests,callsBeforeTerm);
    assert.equal((await rpc("lexicon.list", { query: "alias-example", category: "sample" })).total, 1);
    await rpc("lexicon.update", { id: added.id, term: { en: "Changed", zh: "已修改", category: "sample" } });
    const exported = await rpc("lexicon.export");
    assert.equal(exported.entries[0].en, "Changed");
    await rpc("lexicon.remove", { id: added.id });
    await rpc("lexicon.import", { data: exported, mode: "merge" });
    assert.equal((await rpc("lexicon.reload")).customCount, 1);
    assert.equal((await rpc("lexicon.reset")).revision, before.revision);
    assert.equal((await rpc("lexicon.remove", { id: "unknown" }, 404)).code, "term_not_found");
    const status = await rpc("game.get");
    assert.ok(Array.isArray(status.issues));
    assert.equal(status.mode, "read-only");
    assert.equal((await rpc("plugin.status")).gamePath, status.gamePath);
    assert.equal((await rpc("plugin.version")).resource, require("../core/desktop/plugin_inventory").resource.version);
    assert.equal((await rpc("plugin.install", { confirmed: true }, 403)).code, "read_only");
    assert.equal((await rpc("plugin.progress")).state, "idle");
    assert.equal((await rpc("plugin.compatibility")).verifiedInGame, status.verifiedInGame);
    const overview = await rpc("system.overview");
    assert.equal(overview.connection.ok, true);
    assert.equal(overview.engine, "deepseek");
    assert.equal(overview.actions.install, "read_only");
    const outbound = async (text, outgoing = "translation", targetLanguage = "en", code = 200) => {
      const res = await post("/api/v1/translate", { text, targetLanguage, outgoing });
      const body = await res.json();
      assert.equal(res.status, code, JSON.stringify(body).slice(0, 120));
      return body.translation || body.error;
    };
    assert.match(await outbound("RACE_OVERSIZE 这条用主引擎"), /DeepSeek/);
    assert.equal(await outbound("BOUND_401", "translation", "en", 422), "outbound_overflow");
    assert.equal(await outbound("BOUND_401", "", "zh-Hans"), "w".repeat(401));
    assert.equal(await outbound("BOUND_400"), "w".repeat(400));
    assert.equal(await outbound("BOUND_400", "bilingual", "en", 422), "outbound_overflow");
    assert.equal(await outbound("COMMAND_TEST", "translation", "en", 422), "unsafe_output");
    assert.equal(await outbound("MULTILINE 英文"), "Mina wait 12s 😀");
    assert.equal(await outbound("FAIL_BOTH", "translation", "en", 502), "provider_failed");
    await rpc("config.save", { parallel:false });
    assert.equal((await rpc("system.overview")).connection.provider,"openai");
    await rpc("config.save", { timeoutMs:1200 });
    assert.equal((await rpc("system.overview")).connection, null);
    assert.match(await outbound("CUT_TEST"), /Bing/);
    const sentence = "SEMANTIC_TEST 不要中路打 Mina，等12秒大招再去左路防守。" + "请大家耐心等队友集合。".repeat(8);
    const beforeLong = await rpc("stats.get");
    assert.equal(await outbound(sentence), "Don't fight Mina mid. Wait 12s for ult, then defend left.");
    await outbound(sentence);
    const afterLong = await rpc("stats.get");
    assert.equal(afterLong.engines.deepseek.requests, beforeLong.engines.deepseek.requests + 1);
    assert.equal(afterLong.longText.compressions, beforeLong.longText.compressions + 1);
    assert.equal(afterLong.longText.overflowFailures, 2);
    assert.equal(afterLong.successes + afterLong.failures, afterLong.translations);
    assert.ok(afterLong.successRate > 0 && afterLong.successRate < 1);
    assert.equal(await outbound("BOUND_73 撤退", "translation:72"), "w".repeat(73));
    assert.equal(await outbound("BOUND_73 撤退", "translation:72r", "en", 422), "outbound_overflow");
    assert.equal(await outbound("BOUND_72 守中", "translation:72r"), "w".repeat(72));
    assert.equal((await rpc("stats.get")).longText.latest.budget,72);
    assert.equal(await outbound("MULTILINE 英文", "translation:10d"), "Mina wait 12s 😀");
    assert.equal(await outbound("MULTILINE 英文", "translation:10r","en",422), "outbound_overflow");
    assert.equal((await rpc("config.defaults")).primary,"bing");
    assert.equal((await rpc("stats.get")).today,(await rpc("stats.get")).translations);
    const diag = await rpc("diagnostics.get");
    assert.equal(diag.policy.confirmedServerLimit, null);
    assert.doesNotMatch(JSON.stringify(diag), /[\\]|SEMANTIC_TEST|Don't fight|[.]com|模拟|synthetic|apiKey|no raw chat/);
    await rpc("internal.flush");
    const savedStats = await rpc("stats.get");
    const restored = require("../core/desktop/statistics").createStatistics(path.join(profile,"stats07.json")).snapshot();
    assert.equal(restored.translations, savedStats.translations);
    assert.deepEqual(restored.longText, savedStats.longText);
    assert.equal(restored.usage[0].inputTokens, savedStats.usage[0].inputTokens);
    const preClear=await rpc("config.get");
    for(const method of ["stats.reset","cache.clear"])assert.equal((await rpc(method,{},400)).code,"invalid_argument");
    assert.equal((await rpc("stats.get",{range:"invalid"},400)).code,"invalid_argument");
    assert.equal((await rpc("stats.get",{range:"7d",series:true})).series.length,7);
    assert.ok((await rpc("cache.clear",{confirmed:true})).cleared>0);
    assert.equal((await rpc("stats.get")).translations,savedStats.translations);
    await translate("cache retention");
    assert.ok((await rpc("stats.reset",{confirmed:true})).reset);
    assert.equal((await rpc("stats.get")).translations,0);
    await translate("cache retention");
    assert.equal((await rpc("stats.get")).cache.hits,1);
    const pending=translate("PARALLEL_SLOW pre-reset");
    await delay(25);
    assert.ok((await rpc("stats.get")).cache.misses>0);
    assert.ok((await rpc("stats.reset",{confirmed:true})).reset);
    await pending;
    const afterReset=await rpc("stats.get");
    assert.equal(afterReset.translations,0);
    assert.deepEqual(afterReset.engines,{});
    assert.deepEqual(await rpc("config.get"),preClear);
    const replaceKey=apiKey=>rpc("config.save",{providerSettings:{id:"openai",apiKey}});
    const saved=res=>res.providers.find(p=>p.id==="openai").hasApiKey;
    assert.ok(saved(await replaceKey("synthetic-replacement")));
    assert.ok(saved(await rpc("config.save",{parallel:true})));
    assert.ok(!JSON.stringify(await rpc("config.get")).includes("synthetic-replacement"));
    assert.equal(saved(await replaceKey(null)),false);
    assert.equal(fs.readFileSync(legacy, "utf8"), seed);
    assert.doesNotMatch(fs.readFileSync(path.join(profile, "logs", "bridge.log"), "utf8"), /no raw chat stored|synthetic-key-never-used-externally/);
  } finally {
    if (child.exitCode === null) await new Promise(resolve => { child.once("exit", resolve); child.kill(); });
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test("custom index is separate from the stock file and overrides an exact alias after reload", () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "bt-test-lex-"));
  try {
    const stock = path.join(scratch, "stock.json");
    const custom = path.join(scratch, "custom.json");
    const base = JSON.stringify({ schemaVersion: 1, version: "fixture", entries: [{ id: "warden", en: "Warden", zh: "沃督", category: "hero", status: "official" }] });
    fs.writeFileSync(stock, base);
    const lexicon = createLexicon(stock, custom);
    lexicon.add({ en: "Warden", zh: "我的英雄译名", category: "hero" });
    assert.deepEqual(lexicon.hints("Focus Warden.", "zh-Hans"), [["Warden", "我的英雄译名"]]);
    assert.equal(lexicon.reload().customCount, 1);
    lexicon.reset();
    assert.deepEqual(lexicon.hints("Focus Warden.", "zh-Hans"), [["Warden", "沃督"]]);
    assert.equal(fs.readFileSync(stock, "utf8"), base);
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
});

test("game checks do not invent results when Steam is missing", () => {
  const result = detectGame({ roots: [], libraries: [], running: () => null });
  assert.deepEqual(result.issues, ["steam_not_found", "deadlock_not_found"]);
  assert.equal(result.running, null);
  assert.equal(result.versionChanged, null);
});
