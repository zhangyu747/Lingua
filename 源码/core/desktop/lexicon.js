"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const terminology = require("../terminology");
const { writeFileAtomic } = require("../config");

const MAX_CUSTOM = 3000;
const MAX_ALIASES = 20;

function invalid(message, code = "invalid_term", status = 400) {
  throw Object.assign(new Error(message), { code, status });
}

function cleanString(value) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 96 || /[\r\n\u0000-\u001F]/u.test(value)) {
    invalid("词条字段须为 1–96 个可显示字符");
  }
  return value.trim();
}

function cleanAliases(values) {
  if (values === undefined) return [];
  if (!Array.isArray(values) || values.length > MAX_ALIASES) invalid("每种语言最多 20 个别名");
  return [...new Set(values.map(cleanString))];
}

function cleanTerm(input, id = randomUUID()) {
  if (!input || typeof input !== "object" || Array.isArray(input)) invalid("词条必须是对象");
  return {
    id, en: cleanString(input.en), zh: cleanString(input.zh), category: cleanString(input.category),
    aliases: { en: cleanAliases(input.aliases?.en), zh: cleanAliases(input.aliases?.zh) },
    status: "custom", ambiguous: true, source: ["local-user"],
  };
}

function createLexicon(defaultFile, profileFile) {
  const read = (file, fallback) => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : fallback;
  let official;
  let custom;
  let index;
  let revision;

  function loadCustom(data) {
    if (data.schemaVersion !== 1 || !Array.isArray(data.entries) || data.entries.length > MAX_CUSTOM) {
      invalid("词库格式不受支持，最多 3000 条", "invalid_lexicon");
    }
    const terms = new Map();
    const ids = new Set();
    for (const input of data.entries) {
      const id = typeof input?.id === "string" && /^[\w-]{1,64}$/.test(input.id) ? input.id : randomUUID();
      if (ids.has(id)) invalid("词库含重复 ID", "invalid_lexicon");
      ids.add(id);
      const item = cleanTerm(input, id);
      const pair = [item.en, item.zh].map(terminology.normalize).join("\0");
      if (terms.has(pair)) invalid("词库含重复中英词条", "duplicate_term");
      terms.set(pair, item);
    }
    return [...terms.values()];
  }

  function prepare(base, additions) {
    if (base.schemaVersion !== 1 || !Array.isArray(base.entries)) invalid("出厂词库格式不受支持", "invalid_lexicon");
    return terminology.buildIndex([...base.entries, ...additions]);
  }

  function activate(base, additions, candidate) {
    official = base;
    custom = additions;
    index = candidate;
    revision = createHash("sha256").update(JSON.stringify([base.entries, additions])).digest("hex").slice(0, 16);
  }

  function reload() {
    const base = read(defaultFile, { schemaVersion: 1, version: "unavailable", entries: [] });
    const additions = loadCustom(read(profileFile, { schemaVersion: 1, entries: [] }));
    activate(base, additions, prepare(base, additions));
  }

  function commit(input) {
    const next = loadCustom({ schemaVersion: 1, entries: input });
    const candidate = prepare(official, next);
    fs.mkdirSync(path.dirname(profileFile), { recursive: true });
    writeFileAtomic(profileFile, JSON.stringify({ schemaVersion: 1, entries: next }, null, 2) + "\n");
    activate(official, next, candidate);
  }

  reload();
  const meta = () => {
    const entries = [...official.entries, ...custom];
    const categories = Object.create(null);
    for (const row of entries) categories[row.category] = (categories[row.category] || 0) + 1;
    return { version: official.version || "unavailable", revision, count: entries.length,
      defaultCount: official.entries.length, customCount: custom.length, categories };
  };
  return {
    get revision() { return revision; },
    hints: (text, target, onCustom, onMatch) => terminology.lookup(index, text, target, onCustom, onMatch),
    meta,
    list({ query = "", category = "", customOnly = false, offset = 0, limit = 50 } = {}) {
      const search = typeof query === "string" ? terminology.normalize(query).slice(0, 96) : "";
      const entries = (customOnly ? custom : [...official.entries, ...custom]).filter(row => (
        (!category || row.category === category) && (!search || [row.en, row.zh, ...(row.aliases?.en || []), ...(row.aliases?.zh || [])]
          .some(part => terminology.normalize(part).includes(search)))
      ));
      const from = Math.max(0, Math.floor(Number(offset) || 0));
      const size = Math.min(200, Math.max(1, Math.floor(Number(limit) || 50)));
      return { total: entries.length, offset: from, limit: size, entries: entries.slice(from, from + size) };
    },
    add(input) {
      const item = cleanTerm(input);
      commit([...custom, item]);
      return item;
    },
    update(id, input) {
      if (!custom.some(row => row.id === id)) invalid("自定义词条不存在", "term_not_found", 404);
      const item = cleanTerm(input, id);
      commit(custom.map(row => row.id === id ? item : row));
      return item;
    },
    remove(id) {
      const next = custom.filter(row => row.id !== id);
      if (next.length === custom.length) invalid("自定义词条不存在", "term_not_found", 404);
      commit(next);
      return meta();
    },
    export: () => ({ schemaVersion: 1, entries: [...custom] }),
    import(data, mode) {
      if (!['merge', 'replace'].includes(mode)) invalid("导入模式必须是 merge 或 replace", "invalid_lexicon");
      const incoming = loadCustom(data || {});
      // Import IDs are document-local; the destination owns its IDs after merge.
      const key = row => [row.en, row.zh].map(terminology.normalize).join("\0");
      const next = new Map((mode === "merge" ? custom : []).map(row => [key(row), row]));
      for (const row of incoming) if (!next.has(key(row))) next.set(key(row), { ...row, id: randomUUID() });
      commit([...next.values()]);
      return meta();
    },
    reset() { commit([]); return meta(); },
    reload() { reload(); return meta(); },
  };
}

module.exports = { createLexicon };
