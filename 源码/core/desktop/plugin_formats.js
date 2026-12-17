"use strict";

const fs = require("node:fs");
const path = require("node:path");

function issue(code, message, status = 409) {
  throw Object.assign(new Error(message), { code, status });
}

// Keep byte order marks, line endings and all unmodified spans intact.
function document(buffer) {
  const utf16 = buffer[0] === 255 && buffer[1] === 254;
  const encoding = utf16 ? "utf16le" : "utf8";
  const text = buffer.toString(encoding);
  if (!Buffer.from(text, encoding).equals(buffer)) issue("encoding_unknown", "无法无损读取配置编码");
  return { text, encode: value => Buffer.from(value, encoding), newline: text.includes("\r\n") ? "\r\n" : "\n" };
}

function tokens(text) {
  const out = [];
  const regex = /\/\/[^\r\n]*|"(?:\\.|[^"\\])*"|[{}]|[^\s{}"]+/gy;
  let pos = 0;
  while (pos < text.length) {
    if (/\s/.test(text[pos])) { pos++; continue; }
    regex.lastIndex = pos;
    const match = regex.exec(text);
    if (!match) issue("malformed_config", "配置有未闭合的引号");
    const raw = match[0];
    if (!raw.startsWith("//")) out.push({ start: pos, end: regex.lastIndex, raw,
      value: raw.startsWith('"') ? raw.slice(1, -1) : raw });
    pos = regex.lastIndex;
  }
  return out;
}

// Parse only immediate children. Escaped quotes and braces in values are not structure.
function entries(input) {
  const list = tokens(input);
  let index = 0;
  function parse(nested) {
    const children = [];
    while (index < list.length) {
      const key = list[index++];
      if (key.raw === "}" && nested) return { children, close: key.start };
      const value = list[index++];
      if (!value || ["{", "}"].includes(key.raw) || value.raw === "}") issue("malformed_config", "配置结构不完整");
      const row = { key: key.value.toLowerCase(), start: key.start, value };
      if (value.raw === "{") Object.assign(row, parse(true));
      children.push(row);
      if (list[index]?.raw.startsWith("[")) index++;
    }
    if (nested) issue("malformed_config", "配置缺少结束括号");
    return { children };
  }
  return parse(false);
}

function child(node, key) {
  const hits = node?.children?.filter(row => row.key === key.toLowerCase()) || [];
  if (hits.length > 1) issue("duplicate_section", "配置存在重复的 " + key + "，请检查后重试");
  return hits[0];
}

function pathRows(bytes, remove = [], shared = false, uninstall = false) {
  const { text, encode, newline } = document(bytes);
  const list = tokens(text);
  const blocks = list.filter((token, i) => token.value.toLowerCase() === "searchpaths" && list[i + 1]?.raw === "{");
  if (blocks.length !== 1) issue("searchpaths_unknown", "找不到唯一的 SearchPaths，无法安全编辑");
  const start = list.indexOf(blocks[0]) + 2;
  const rows = [];
  let i = start;
  for (; i < list.length && list[i].raw !== "}"; i += 2) {
    const k = list[i], v = list[i + 1];
    if (!v || /[{}]/.test(k.raw + v.raw) || k.raw.startsWith("[")) issue("searchpaths_unknown", "不支持的搜索路径格式");
    rows.push({ key: k.value.toLowerCase(), value: v.value.replaceAll("\\", "/").replace(/\/+/g, "/").replace(/^(\.\/)+|\/$/g, "").toLowerCase(), start: k.start, end: v.end });
  }
  const role = (row, key) => row.key.split("+").includes(key);
  const base = rows.find(row => role(row, "game") && row.value === "citadel");
  if (!base || !list[i]) issue("searchpaths_unknown", "缺少 Game citadel 或结束括号");
  const lineStart = pos => text.lastIndexOf("\n", pos - 1) + 1;
  const indent = text.slice(lineStart(base.start), base.start);
  if (indent.trim()) issue("searchpaths_unknown", "游戏路径行格式异常");
  const mounts = [...new Set(rows.filter(row => role(row,"game") &&
    /^citadel\/addons(?:[2-9]|10)?(?:\/profile_[a-z0-9_-]+)?$/.test(row.value)).map(row => row.value))];
  const primary = mounts.filter(value => /^citadel\/addons(?:\/|$)/.test(value));
  if (primary.length > 1) issue("mod_path_conflict", "检测到多个活动的 DMM 配置，请在管理器中只启用一个配置");
  const mount = primary[0] || "citadel/addons";
  const required = { addons: ["Game", mount], mod: ["Mod", "citadel"], write: ["Write", "citadel"] };
  const flags = {};
  const added = [];
  const matches = {};
  for (const [id, [key, value]] of Object.entries(required)) {
    const hits = rows.filter(r => role(r, key.toLowerCase()) && (id !== "addons" || (r.value === value && r.start < base.start)));
    // Preserve foreign rows. Only a mount before the base overrides its chat layout.
    if (hits.length === 1 && remove.includes(id)) {
      const row = hits[0];
      if (text.slice(row.start, row.end) === required[id].join("\t\t\t\t")) matches[id] = row;
    }
    flags[id] = Boolean(hits.length);
    if (!hits.length) added.push(id);
  }
  if (!uninstall) {
    const insertion = added.map(id => indent + required[id].join("\t\t\t\t") + newline).join("");
    const at = lineStart(base.start);
    return { flags, added, mount, mounts, output: encode(text.slice(0, at) + insertion + text.slice(at)) };
  }
  let updated = text;
  const retained = shared;
  if (!retained) {
    const rowsToRemove = Object.values(matches).sort((a,b) => b.start - a.start);
    for (const row of rowsToRemove) {
      const from = lineStart(row.start);
      const end = text.indexOf("\n", row.end);
      if (end < 0 || text.slice(from, row.start).trim() || text.slice(row.end, end).trim()) {
        issue("line_changed", "灵语添加的配置行已被其他程序编辑，请手动确认");
      }
      updated = updated.slice(0, from) + updated.slice(end + 1);
    }
  }
  return { flags, added: [], retained, output: encode(updated) };
}

function accountFile(steam, active, allowTimestamp = false) {
  if (!steam) return null;
  const users = path.join(steam, "config", "loginusers.vdf");
  let id = active;
  if (!id && fs.existsSync(users)) {
    const accounts = child(entries(fs.readFileSync(users, "utf8")), "users")?.children?.filter(c => /^7656\d{13}$/.test(c.key)) || [];
    const recent = accounts.filter(c => child(c, "mostrecent")?.value.value === "1");
    let chosen = accounts.length === 1 ? accounts[0] : recent.length === 1 ? recent[0] : null;
    if (!chosen && allowTimestamp && !recent.length) {
      const stamp = c => Number(child(c, "timestamp")?.value.value || 0);
      const latest = accounts.sort((a, b) => stamp(b) - stamp(a));
      if (latest.length && stamp(latest[0]) > (latest[1] ? stamp(latest[1]) : 0)) chosen = latest[0];
    }
    if (chosen) id = String(BigInt(chosen.key) - 76561197960265728n);
  }
  if (!id || !/^\d+$/.test(id)) return null;
  const file = path.join(steam, "userdata", id, "config", "localconfig.vdf");
  return fs.existsSync(file) ? file : null;
}

function launchOptions(bytes, remove = false, ownership = {}) {
  const { text, encode, newline } = document(bytes);
  const tree = entries(text);
  let apps = child(tree, "UserLocalConfigStore") || tree;
  for (const key of ["Software", "Valve", "Steam", "apps"]) apps = child(apps, key);
  if (!apps?.children) issue("launch_options_unknown", "无法定位当前账号的应用配置，请在 Steam 手动添加 -condebug");
  const game = child(apps, "1422450");
  const setting = child(game, "LaunchOptions");
  if ((game && !game.children) || (setting && !setting.value.raw.startsWith('"'))) issue("launch_options_unknown", "启动项格式异常");
  const value = setting?.value.value || "";
  const args = [...value.matchAll(/\\"(?:[^\\]|\\(?!"))*\\"|[^\s]+/g)];
  const token = args.find(x => /^-condebug$/i.test(x[0]));
  let output = text;
  let inserted = null;
  if (!token && !remove) {
    if (setting) {
      const at = setting.value.end - 1;
      output = text.slice(0, at) + (value && !/\s$/.test(value) ? " " : "") + "-condebug" + text.slice(at);
    } else {
      const parent = game || apps;
      const at = parent.close;
      const indent = text.slice(text.lastIndexOf("\n", at - 1) + 1, at).match(/^\s*/)[0];
      const field = '"LaunchOptions"\t\t"-condebug"';
      const body = game ? field : '"1422450"' + newline + indent + '\t{' + newline + indent + '\t\t' + field + newline + indent + '\t}';
      inserted = "\t" + body + newline + indent;
      output = text.slice(0, at) + inserted + text.slice(at);
    }
  } else if (remove && token) {
    const from = setting.value.start + 1 + token.index;
    const to = from + token[0].length;
    const insertedAt = ownership.inserted ? text.lastIndexOf(ownership.inserted, from) : -1;
    if (insertedAt >= 0 && insertedAt + ownership.inserted.length >= to) {
      output = text.slice(0, insertedAt) + text.slice(insertedAt + ownership.inserted.length);
    } else {
      const gap = ownership.addedSpace && text[from - 1] === " " ? 1 : 0;
      output = text.slice(0, from - gap) + text.slice(to);
    }
  }
  return { present: Boolean(token), output: encode(output), inserted, addedSpace: Boolean(value && !/\s$/.test(value)) };
}
module.exports = { issue, document, entries, child, pathRows, accountFile, launchOptions };
