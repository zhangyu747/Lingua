"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { parseArgs } = require("node:util");
const { findDeadlockRoot } = require("../core/game_names");
const { normalize } = require("../core/terminology");
const community = require("../data/terminology/community.json");

const sources = ["citadel_gc_hero_names", "citadel_gc_mod_names", "citadel_heroes", "citadel_main"];
const vdataNames = ["heroes", "abilities"];
const han = /\p{Script=Han}/u;
const neverMatch = new Set(["mid", "base", "park", "pit", "theater", "canal", "plaza", "factory", "campus"]);
const mainTerms = {
  building: ["guardian_unit", "walker_unit", "boss_barracks_unit", "Objective_Enemy_ShieldGenerator",
    "Citadel_AttackerClass_CLASS_BOSS_TIER_3", "Citadel_AttackerClass_CLASS_BOSS_TIER_3_AMBER",
    "Citadel_AttackerClass_CLASS_BOSS_TIER_3_SAPPHIRE"],
  neutral: ["Objective_MidBoss", "neutral_sinners", "Citadel_AttackerClass_CLASS_TROOPER_NEUTRAL",
    "Citadel_AttackerClass_CLASS_SUPER_NEUTRAL", "Citadel_AttackerClass_CLASS_TROOPER",
    "Citadel_AttackerClass_CLASS_TROOPER_MEDIC", "Citadel_AttackerClass_CLASS_TROOPER_MELEE"],
  mechanic: ["Item_Rejuvenator", "citadel_settings_subtitles_filter_soul_urn", "item_info_flex_slots",
    "Citadel_Hero_Stats_Souls", "Citadel_Hero_Stats_Unsecured", "Citadel_Player_Level_SpiritPower",
    "Citadel_Graph_PermanentBuff_SpiritResist", "Citadel_ShopStats_Boons", "Citadel_ShopStats_GoldenStatues",
    "citadel_ability_melee_parry", "Citadel_ZiplineBoostDesc", "guide_upgrades_killing_guardians_header"],
  mode: ["Citadel_Play_StreetBrawl_Title"],
};
const aliasesByKey = {
  "hero_atlas:n": { en: ["abr"], zh: [] },
  "hero_orion:n": { en: ["grey talon", "gray talon"], zh: [] },
  Objective_MidBoss: { en: ["midboss", "mid boss", "temple boss"], zh: ["中立BOSS"] },
  Item_Rejuvenator: { en: ["rejuv", "rejuve"], zh: [] },
  citadel_settings_subtitles_filter_soul_urn: { en: ["urn"], zh: [] },
  item_info_flex_slots: { en: ["flex slot", "flex slots"], zh: [] },
  guardian_unit: { en: ["t1 guardian"], zh: [] },
  walker_unit: { en: ["t2 walker"], zh: [] },
  "viscous_restorative_goo": { en: ["cube"], zh: [] },
};

// Valve files contain commented-out tokens and sometimes adjacent quoted fields.
// Extract names from actual single-line records and retain display punctuation.
function localization(raw) {
  const pairs = raw.matchAll(/^[\t ]*"([^"\r\n]+)"[\t ]*"((?:\\[^\r\n]|[^"\\\r\n])*)"/gm);
  return new Map(Array.from(pairs, ([, key, value]) => [key, value.replace(/\\(["\\])/g, "$1")]));
}

function vdata(raw) {
  return new Map(Array.from(raw.matchAll(/^\t([\w]+) = *\r?\n\t\{\r?\n([\s\S]*?)^\t\}/gm),
    ([, id, block]) => [id, block]));
}

function trimLabel(text) {
  return text?.trim().replace(/\s*[:：]$/, "");
}

function searchAliases(table, key, en, zh) {
  const searchKey = key.replace(/(:n)?$/, "_search$1");
  const enSearch = table.en.get(searchKey) || "";
  const zhSearch = table.zh.get(searchKey) || "";
  const enTags = enSearch.startsWith(en + " ") ? enSearch.slice(en.length).trim().split(/\s+/) : [];
  const zhTags = zhSearch.match(/\p{Script=Han}{2,12}/gu) || [];
  const manual = aliasesByKey[key] || { en: [], zh: [] };
  const unique = (values, canonical) => [...new Set(values.filter(value => normalize(value) !== normalize(canonical)))];
  return {
    en: unique([...enTags.filter(tag => /^(?:[A-Z]{3,5}|[a-zA-Z]{5,15})$/.test(tag)), ...manual.en], en),
    zh: unique([...zhTags, ...manual.zh], zh),
  };
}

function build(gameRoot, vdataRoot) {
  const game = path.join(gameRoot, "game", "citadel");
  const inputs = {};
  const read = (base, relative) => {
    const bytes = fs.readFileSync(path.join(base, relative));
    inputs[relative] = crypto.createHash("sha256").update(bytes).digest("hex");
    return bytes.toString("utf8");
  };
  const steamInf = read(game, "steam.inf");
  const version = steamInf.match(/^ClientVersion=(\d+)/m)?.[1];
  if (!version) throw new Error("ClientVersion not found in steam.inf");
  const tables = Object.fromEntries(sources.map(name => [name, Object.fromEntries(["en", "zh"].map((lang) => {
    const locale = lang === "en" ? "english" : "schinese";
    return [lang, localization(read(game, `resource/localization/${name}/${name}_${locale}.txt`))];
  }))]));
  const heroData = vdata(read(vdataRoot, "scripts/heroes.vdata"));
  const abilityData = vdata(read(vdataRoot, "scripts/abilities.vdata"));
  if (!heroData.size || !abilityData.size) throw new Error("Expected VRF text exports of heroes and abilities");
  const entries = new Map();
  const excluded = { disabledHeroes: 0, disabledItems: 0, duplicates: 0 };
  const review = community.unverified.map(term => ({ ...term, source: ["manual-review"] }));
  const add = (category, tableName, key, owner) => {
    const table = tables[tableName];
    const en = trimLabel(table.en.get(key));
    const zh = trimLabel(table.zh.get(key));
    const source = [`${tableName}:${key}`];
    if (!en || !zh || !han.test(zh) || /[<{]/.test(en + zh)) {
      review.push({ id: key, en: en || null, zh: zh || null, category, status: "unverified", source,
        ...(owner ? { owner } : {}), notes: "缺少有效的简体中文显示标签或标签含变量。" });
      return;
    }
    const pair = [category, normalize(en), normalize(zh)].join("\0");
    if (entries.has(pair)) {
      const existing = entries.get(pair);
      if (!existing.source.includes(source[0])) existing.source.push(source[0]);
      if (owner && !existing.owners.includes(owner)) existing.owners.push(owner);
      excluded.duplicates++;
      return;
    }
    const aliases=searchAliases(table,key,en,zh);
    if(category==="hero"){
      const sortKey=key.replace(/:n$/,"_sort:n");
      const short=trimLabel(table.en.get(sortKey));
      if(short && normalize(short)!==normalize(en) && !aliases.en.includes(short)){
        aliases.en.push(short);
        source.push(tableName+":"+sortKey);
      }
    }
    entries.set(pair, { id: key, en, zh, category, aliases,
      ambiguous: true, status: "official", source, ...(owner ? { owners: [owner] } : {}) });
  };

  for (const [id, block] of heroData) {
    if (id === "hero_base" || id === "hero_targetdummy") continue;
    if (/^\t\t(?:m_bDisabled|m_bInDevelopment|m_bNeedsTesting|m_bLimitedTesting) = true\b/m.test(block)) {
      excluded.disabledHeroes++;
      continue;
    }
    add("hero", "citadel_gc_hero_names", id + ":n");
    for (const [, skill] of block.matchAll(/^\t\t\tESlot_Signature_\d+ = "([^"]+)"/gm)) {
      const table = tables.citadel_heroes.en.has(skill) ? "citadel_heroes" : "citadel_main";
      add("skill", table, skill, id);
    }
  }
  for (const [id, block] of abilityData) {
    if (!/^upgrade_/.test(id) || !/^\t\tm_iItemTier = "EModTier_[1-5]"/m.test(block)) continue;
    if (/^\t\t(?:m_bDisabled|m_bInDevelopment) = "?true\b/m.test(block)) {
      excluded.disabledItems++;
      continue;
    }
    add("item", "citadel_gc_mod_names", id);
  }
  for (const [category, keys] of Object.entries(mainTerms)) {
    for (const key of keys) add(category, "citadel_main", key);
  }
  for (const [key, label] of tables.citadel_main.en) {
    if (/^map_district_/.test(key) && !neverMatch.has(normalize(trimLabel(label)))) add("map", "citadel_main", key);
    if (/^neutral_\w+_[123]$/.test(key)) add("neutral", "citadel_main", key);
  }
  for (const [category, en, zh, enAliases, zhAliases, origin, notes] of community.terms) {
    entries.set([category, normalize(en), normalize(zh)].join("\0"), {
      id: "community:" + en, en, zh, category, aliases: { en: enAliases, zh: zhAliases },
      ambiguous: true, status: "community", source: [community.sources[origin]], ...(notes ? { notes } : {}),
    });
  }
  const ordered = [...entries.values()].sort((a, b) => a.category.localeCompare(b.category, "en") || a.en.localeCompare(b.en, "en"));
  return { schemaVersion: 1, version: `${version}+${community.version}`, gameVersion: version,
    versionDate: steamInf.match(/^VersionDate=(.+)/m)?.[1].trim(),
    source: { game: "Valve Deadlock local install", community: community.sources, inputs },
    excluded, entries: ordered, review };
}

if (require.main === module) {
  const { values } = parseArgs({ options: { game: { type: "string" }, vrf: { type: "string" },
    vdata: { type: "string" }, output: { type: "string" } } });
  const root = values.game || findDeadlockRoot();
  if (!root || !values.output || Boolean(values.vdata) === Boolean(values.vrf)) {
    throw new Error("Usage: node scripts/build_terminology.js [--game <Deadlock>] (--vrf <Source2Viewer-CLI> | --vdata <export root>) --output <new JSON path>");
  }
  let dataRoot = values.vdata;
  if (values.vrf) {
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "deadlock-terminology-"));
    const pack = path.join(root, "game", "citadel", "pak01_dir.vpk");
    const filter = vdataNames.map(name => `scripts/${name}.vdata_c`).join(",");
    execFileSync(path.resolve(values.vrf), ["-i", pack, "-f", filter, "-e", "vdata_c", "-d", "-o", dataRoot, "-q"], { stdio: "inherit" });
    process.stderr.write(`Local VData export: ${dataRoot}\n`);
  }
  const result = build(root, dataRoot);
  fs.writeFileSync(values.output, JSON.stringify(result, null, 2) + "\n", { flag: "wx" });
  process.stdout.write(`${result.entries.length} enabled entries, ${result.review.length} pending review (${result.version})\n`);
}

module.exports = { build, localization, vdata };
