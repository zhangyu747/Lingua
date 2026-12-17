"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const MAX_HINTS = 6;
const MAX_HINT_CHARS = 180;
const HAN = /\p{Script=Han}/u;
const WORD = /[\p{L}\p{N}\p{M}_]/u;

function normalize(text) {
  return text.normalize("NFKC").toLowerCase().replace(/[‘’]/g, "'")
    .replace(/[‐‑–—]/g, "-").replace(/\s+/g, " ").trim();
}

function direction(target) {
  if (/^en(?:[-_]|$)/i.test(target)) return "en";
  if (/^zh(?:[-_](?:hans(?:[-_].+)?|cn|sg))?$/i.test(target)) return "zh";
  return null;
}

function buildIndex(entries) {
  const candidates = new Map();
  for (const entry of entries) {
    if (entry.status !== "official" && entry.status !== "community" && entry.status !== "custom") continue;
    for (const language of ["en", "zh"]) {
      const target = language === "en" ? "zh" : "en";
      for (const [i, name] of [entry[language], ...(entry.aliases?.[language] || [])].entries()) {
        if (!name || !entry[target]) continue;
        const key = normalize(name);
        if (!key) continue;
        const rank = (i === 0 ? 3 : 0) + (entry.status === "custom" ? 5 : entry.status === "official" ? 1 : 0);
        const id = target + "\0" + key;
        const previous = candidates.get(id);
        if (!previous || rank > previous.rank) {
          candidates.set(id, { key, name, rank, entry, target, conflict: false });
        } else if (rank === previous.rank && entry[target] !== previous.entry[target]) {
          previous.conflict = true;
        }
      }
    }
  }
  const roots = { en: new Map(), zh: new Map() };
  const conflicts = [];
  for (const candidate of candidates.values()) {
    const { key, target, conflict } = candidate;
    if (conflict) { conflicts.push(key); continue; }
    let children = roots[target];
    for (const char of key) {
      if (!children.has(char)) children.set(char, { children: new Map() });
      const node = children.get(char);
      children = node.children;
    }
    // The empty key is reserved for a complete name at this node.
    children.set("", candidate);
  }
  return { roots, conflicts };
}

function hasWordNeighbor(char) {
  return Boolean(char && WORD.test(char) && !HAN.test(char));
}

function lookup(index, original, targetLanguage, onCustom) {
  const root = index.roots[direction(targetLanguage)];
  if (!root) return [];
  const text = Array.from(normalize(original));
  const seen = new Set();
  const hints = [];
  let chars = 0;
  for (let start = 0; start < text.length && hints.length < MAX_HINTS; start++) {
    let children = root;
    let best = null;
    for (let end = start; end < text.length; end++) {
      const node = children.get(text[end]);
      if (!node) break;
      children = node.children;
      const match = children.get("");
      if (!match) continue;
      if (!HAN.test(text[start]) && hasWordNeighbor(text[start - 1])) continue;
      if (!HAN.test(text[end]) && hasWordNeighbor(text[end + 1])) continue;
      best = { match, end };
    }
    if (!best) continue;
    start = best.end;
    const { entry, name, target } = best.match;
    const id = entry.en + "\0" + entry.zh;
    if (seen.has(id)) continue;
    const pair = [name, entry[target]];
    const length = pair[0].length + pair[1].length + 4;
    if (chars + length > MAX_HINT_CHARS) continue;
    seen.add(id);
    if (entry.status === "custom") onCustom?.(pair);
    hints.push(pair);
    chars += length;
  }
  return hints;
}

function load(file = path.join(__dirname, "..", "config", "terminology.local.json")) {
  // A clean source checkout can run without Valve's local data. A generated file
  // is loaded once per bridge process and changes invalidate that process's cache.
  const raw = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : '{"schemaVersion":1,"entries":[]}';
  const data = JSON.parse(raw);
  if (data.schemaVersion !== 1 || !Array.isArray(data.entries)) throw new Error("Unsupported terminology schema");
  const index = buildIndex(data.entries);
  const revision = crypto.createHash("sha256").update(raw).digest("hex").slice(0, 16);
  return { revision, index, hints: (text, target) => lookup(index, text, target) };
}

module.exports = { buildIndex, lookup, load, direction, normalize, MAX_HINTS, MAX_HINT_CHARS };
