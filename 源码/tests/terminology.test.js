"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { spawn } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { buildIndex, lookup, load, MAX_HINTS } = require("../core/terminology");
const { localization } = require("../scripts/build_terminology");

const root = path.join(__dirname, "..");
const liveLexicon = path.join(root, "config", "terminology.local.json");
const mock = path.join(__dirname, "helpers", "terminology_provider_stub.cjs");
const testTerms = [
  { en: "Warden", zh: "沃督", status: "official" },
  { en: "Mina", zh: "米娜", status: "official" },
  { en: "Warp Stone", zh: "传送石", status: "official", aliases: { zh: ["跳刀"], en: ["WS"] } },
  { en: "Mini Turret", zh: "迷你炮塔", status: "official" },
  { en: "Mid-Boss", zh: "中区头目", status: "official", aliases: { en: ["midboss", "mid boss"] } },
  { en: "Ultimate", zh: "大招", status: "community", aliases: { en: ["ult"] } },
  { en: "Push", zh: "推进", status: "community" },
  { en: "Push the lane", zh: "推线", status: "community" },
  { en: "Farm", zh: "发育", status: "community", aliases: { en: ["farming"] } },
  { en: "Feed", zh: "送人头", status: "community" },
  { en: "Temple Crab", zh: "螃蟹王", status: "unverified" },
];

test("whole words, aliases, longest matches, overlap, directions and caps", () => {
  const index = buildIndex(testTerms);
  assert.deepEqual(lookup(index, "FOCUS mInA, she has ULT.", "zh-Hans"), [["Mina", "米娜"], ["ult", "大招"]]);
  assert.deepEqual(lookup(index, "我用跳刀打中区头目以后用传送石", "en"), [["跳刀", "Warp Stone"], ["中区头目", "Mid-Boss"]]);
  assert.deepEqual(lookup(index, "push the lane, PUSH and Mid–Boss / midboss", "zh-Hans"),
    [["Push the lane", "推线"], ["Push", "推进"], ["Mid-Boss", "中区头目"]]);
  assert.deepEqual(lookup(index, "terminal alterultimate Minaland microwS Good morning. Temple Crab", "zh-Hans"), []);
  assert.deepEqual(lookup(index, "我在米娜旁边", "zh-Hant"), []);
  assert.equal(lookup(index, testTerms.map(x => x.en).join(", "), "zh-Hans").length, MAX_HINTS);
  const conflicting = buildIndex([
    { en: "x1", zh: "甲", aliases: { en: ["AAA"] }, status: "official" },
    { en: "x2", zh: "乙", aliases: { en: ["AAA"] }, status: "official" },
  ]);
  assert.deepEqual(lookup(conflicting, "aaa", "zh-Hans"), []);
});

test("Valve localization keeps exact titles and ignores commented records", () => {
  const kv = localization('  // "wrong" "obsolete"\n "first""It\\\"s Fine"\n "second" "武器·II"');
  assert.deepEqual([...kv], [["first", 'It"s Fine'], ["second", "武器·II"]]);
});

test("generated local roster, equipped skills, and item/monster labels", { skip: !fs.existsSync(liveLexicon) }, () => {
  const data = JSON.parse(fs.readFileSync(liveLexicon, "utf8"));
  const index = load(liveLexicon);
  const heroes = data.entries.filter(entry => entry.category === "hero");
  const skills = data.entries.filter(entry => entry.category === "skill");
  for (const hero of heroes) {
    assert.equal(skills.filter(skill => skill.owners.includes(hero.id.replace(/:n$/, ""))).length, 4, hero.id);
  }
  assert.ok(heroes.length >= 35);
  assert.deepEqual(index.hints("Warden, use Warp Stone with Mini Turret", "zh-Hans"),
    [["Warden", "沃督"], ["Warp Stone", "传送石"], ["Mini Turret", "迷你炮塔"]]);
  assert.ok(index.hints("Slum Shroom I, Rejuvenator, Victor", "zh-Hans").length === 3);
  assert.ok(index.hints("Focus Mina, she has ult.", "zh-Hans").length === 2);
  assert.ok(index.hints("普普通通的你好", "en").length === 0);
});

async function openPort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

test("actual bridge with simulated DeepSeek and Bing requests", async () => {
  // Isolate credentials, dictionary caches, and any bridge-generated files.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "bt-terminology-test-"));
  fs.cpSync(path.join(root, "core"), path.join(scratch, "core"), { recursive: true });
  const configDir = path.join(scratch, "config");
  fs.mkdirSync(configDir);
  const glossary = path.join(configDir, "terminology.local.json");
  const port = await openPort();
  const capture = path.join(scratch, "requests.jsonl");
  const settings = {
    port, provider: "openai", openai: { baseUrl: "https://api.deepseek.com", model: "deepseek-flash", apiKey: "mock" },
    fallbackProviders: ["bing"], timeoutMs: 3500, watchGame: false, gameLogTail: false,
    chatLog: { enabled: false }, logFile: path.join(scratch, "bridge.log"),
  };
  fs.writeFileSync(path.join(configDir, "config.json"), JSON.stringify(settings));
  fs.writeFileSync(path.join(configDir, "dictionary.json"), JSON.stringify({ user: {}, learned: { zh: { "focus warden.": "过时的译文" } } }));
  fs.writeFileSync(glossary, JSON.stringify({ schemaVersion: 1, entries: testTerms }));
  const firstRevision = load(glossary).revision;
  const url = `http://127.0.0.1:${port}`;
  const readRequests = () => fs.readFileSync(capture, "utf8").trim().split("\n").map(JSON.parse);
  const start = async () => {
    const child = spawn(process.execPath, ["-r", mock, path.join(scratch, "core", "bridge_server.js")], {
      cwd: scratch, env: { ...process.env, BABEL_TOWER_CONFIG_DIR: configDir, TERMINOLOGY_TEST_REQUESTS: capture },
      stdio: "ignore",
    });
    for (let attempt = 0; attempt < 80; attempt++) {
      try { if ((await fetch(url + "/api/v1/health")).ok) return child; } catch {}
      if (child.exitCode !== null) throw new Error("Simulated bridge exited");
      await delay(75);
    }
    child.kill();
    throw new Error("Simulated bridge did not start");
  };
  const stop = child => new Promise(resolve => { child.once("exit", resolve); child.kill(); });
  const translate = async (text, targetLanguage = "zh-Hans", outgoing, provider) => {
    const r = await fetch(url + "/api/v1/translate", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, targetLanguage, sourceLanguage: "auto", outgoing, provider }) });
    assert.equal(r.status, 200);
    return r.json();
  };
  let child = await start();
  try {
    const ambiguous = [
      ["Focus Warden.", "集火沃督。"], ["My dad is a prison warden.", "我爸是监狱长。"],
      ["I'm farming.", "我在发育。"], ["I work in farming.", "我从事农业。"],
      ["Push the lane.", "推线。"], ["Push the button.", "按按钮。"],
      ["Don't feed.", "别送人头。"], ["Feed the cat.", "喂猫。"],
    ];
    const concurrent = await Promise.all(Array.from({ length: 8 }, () => translate(ambiguous[0][0])));
    assert.ok(concurrent.every(result => result.translation === ambiguous[0][1]));
    for (const [text, expected] of ambiguous.slice(1)) assert.equal((await translate(text)).translation, expected);
    assert.equal((await translate(ambiguous[0][0])).translation, ambiguous[0][1]);
    const firstBatch = readRequests();
    assert.equal(firstBatch.length, 8, "concurrent repeats share one API call, then hit the cache");
    for (const [i, [text]] of ambiguous.entries()) assert.equal(firstBatch[i].message, text);
    assert.match(firstBatch[1].data.messages[0].content, /real-life names, jobs and actions normally/);
    assert.equal((await translate("我在中区头目那边用传送石。", "en")).translation, "I'll use Warp Stone by the Mid-Boss.");
    assert.equal((await translate("Good morning.")).translation, "早上好。");
    assert.equal((await translate("Focus Mina, she has ult.")).translation, "集火米娜，她有大。");
    assert.equal((await translate("Warden bought Warp Stone.")).translation, "沃督买了传送石。");
    const requests = readRequests();
    assert.equal(requests.length, 13);
    assert.deepEqual(requests[8].data.thinking, { type: "disabled" });
    assert.match(requests[8].data.messages[0].content, /中区头目→Mid-Boss; 传送石→Warp Stone/);
    assert.doesNotMatch(requests[9].data.messages[0].content, /Game hints:/);
    assert.match(requests[10].data.messages[0].content, /\nGame hints: Mina→米娜; ult→大招$/);
    assert.doesNotMatch(requests[11].data.messages[1].content, /LCTPH|LCTZHPH/);
    assert.deepEqual(requests[12], { host: "edge.microsoft.com", data: ["Warden bought Warp Stone."] });
    for (const mode of ["translation","translation:72","translation:72d","bilingual:72"]) {
      assert.equal((await translate("大招","en",mode)).translation,"ult");
      assert.equal((await translate("我的大招快好了","en",mode)).translation,"ult almost up");
    }
    assert.equal(readRequests().length,13,"常用短语不调用付费翻译");
    assert.equal((await translate("大招","en")).translation,"Ultimate","非发送请求不变");
    for (const provider of ["openai","bing"]) {
      const r = await translate("别交大招，等12秒。","en","translation:72",provider);
      assert.equal(r.translation,"Don't use your ult. Wait 12s.");
      if (provider==="openai") assert.match(readRequests().at(-1).data.messages[0].content,/大招→ult\b/);
      const boss = await translate("等大招冷却好了再打中立 Boss","en","translation:72",provider);
      assert.equal(boss.translation,"Wait until my ult's up, then hit the midboss.");
    }
    await stop(child);
    child = null;
    testTerms[0] = { ...testTerms[0], zh: "修订示例" };
    fs.writeFileSync(glossary, JSON.stringify({ schemaVersion: 1, entries: testTerms }));
    assert.notEqual(load(glossary).revision, firstRevision);
    child = await start();
    await translate("Focus Warden.");
    assert.match(readRequests().at(-1).data.messages[0].content, /Warden→修订示例/);
  } finally {
    if (child && child.exitCode === null) await stop(child);
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
