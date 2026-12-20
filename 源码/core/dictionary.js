// Contributor: Thirt927 (https://github.com/Thirt927/BabelTower), merged 2026-08-13 under GPL-3.0
// 手工短语只读匹配。保留旧文件的 user 区，任何情况下都不重写用户文件。
"use strict";
const fs = require("node:fs");
const path = require("node:path");
let cache;

function dictPath() {
  return path.join(process.env.BABEL_TOWER_DESKTOP_TOKEN && process.env.BABEL_TOWER_CONFIG_DIR ||
    path.join(__dirname, "..", "config"), "dictionary.json");
}

// 从 config/config.json 读取 dictionary.enabled(默认 true)
function isEnabled() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(path.dirname(dictPath()), "config.json"), "utf8"));
    if (cfg && typeof cfg === "object" && cfg.dictionary && typeof cfg.dictionary.enabled === "boolean") {
      return cfg.dictionary.enabled;
    }
  } catch (e) {}
  return true;
}

function langPrefix(targetLanguage) {
  return String(targetLanguage || "").toLowerCase().split("-")[0];
}

function normalizeKey(s) {
  return String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
}

// 游戏聊天常带句末问号/感叹号。先保留精确匹配，再用去掉首尾标点的
// 候选匹配短词，避免 "wtf?"、"lol!" 这类消息无意义地调用在线接口。
function lookupKeys(text) {
  const exact = normalizeKey(text);
  const stripped = exact
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .replace(/[^\p{L}\p{N}]+$/u, "")
    .replace(/\s+/g, " ")
    .trim();
  return stripped && stripped !== exact ? [exact, stripped] : [exact];
}


function load() {
  if (cache) return cache;
  const filename = dictPath();
  let user = {};
  try {
    const data = JSON.parse(fs.readFileSync(filename, "utf8"));
    if (data?.user && typeof data.user === "object") user = data.user;
  } catch {
    // 缺少文件或格式错误时继续使用在线翻译。
  }
  return cache = { user, enabled: isEnabled() };
}

function lookup(text, targetLanguage) {
  const { user, enabled } = load();
  const entries = user[langPrefix(targetLanguage)];
  if (!enabled || !entries || typeof entries !== "object") return null;
  const keys = lookupKeys(text);
  if (!keys[0] || keys[0].length > 40) return null;
  for (const key of keys) {
    if (!Object.hasOwn(entries, key)) continue;
    const hit = entries[key];
    if (typeof hit === "string" && hit.trim()) {
      return { translation: hit, detectedLanguage: "en", viaDictionary: true };
    }
  }
  return null;
}
module.exports = { lookup };
