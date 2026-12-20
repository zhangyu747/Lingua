"use strict";
const fs = require("node:fs");
const path = require("node:path");
const steamPaths = require("../steam_paths");
const { resourcePaths, hasChatLayout, freeSlot, slotNumber } = require("./mod_compat");
const { scanAddons } = require("../pak_scan");
const { detectGame, processRunning, activeAccount, supportedGame } = require("./game_status");
const { issue, pathRows, launchOptions, accountFile } = require("./plugin_formats");
const { fileHash, readJson, guard, save } = require("./plugin_files");

const resource = {
  file: "pak01_dir.vpk", version: "1.2.5-6726-btipc14-voice32",
  sha256: "55fa06b02e387b52fe97178f414ad9490f8a96a1f518f7c80539d8520f6154dc",
  previous: "99665203378ed8f3b1a3dabeb6c4fc5f528ebcd4ada5a559f8825bdaa309e7e0",
};
// Byte identities from the shipped packages. A panel ID alone is not ownership.
const known = new Map([
  ["6fa306b5b4b7baf4006edc0afce78b0f417a8241bdddb989508b225d0ec48324","1.2.5-6726-btipc14-voice29-input1"],
  ["5dfe52d35603ff1f573022e2e6c36c3dd0ba49fedccac93b382f196f4202c518","1.2.5-6726-btipc14-voice29"],
  ["42dab123104a647149162659989abf409d1cd4c761066a44c45a5edb54adae18","1.2.5-6726-btipc14-voice30"],
  ["80163be6a4c0e86ac6a282114950baba718ecb78fcf70c77100f7cd3e1813501","1.2.5-6726-btipc14-voice26"],
  ["7de2fa9b7a38f09f94430a7d427d340152b3e4d8fd74ba001851b9c6d5655f0c","1.2.5-6726-btipc14-voice21"],
  ["b0b7d246149f5fb500f6d8fa080f99df6a1e4c4b1bb548cc067800f7d897126a","1.2.5-6726-btipc14-voice25"],
  [resource.sha256,resource.version],["100c089e105ee512f8f4ae3db248096a4f8f7e571437435361b2d89f1b39f0cb","1.2.5-6726-btipc14-15"],
  ["8032cd58564251da56b59d07c315a9de8d55230e76d747ca3dce539691ad1b69","1.2.5-6726-btipc14-12"],
  [resource.previous,"1.2.5-6726-btipc14-07"],
  ["8d0b6be68d4b6bcafabcd25739caefc78672ebcf3fcb59137c5af44c87e7cb3c","1.2.5-6726-btipc14-07"],
  ["fd2b86c7f4502a9079975b94bef2b35337efda60f1f7d6e27a265fcbe111e06e","1.2.5-6726-btipc14"],
]);
function environment(profile, sandbox) {
  const runtime = path.resolve(__dirname, "../..");
  const live = process.env.LINGUA_MODE === "live" && fs.existsSync(path.join(runtime, "deployed-12"));
  if (sandbox) {
    const tests = path.resolve(__dirname, "../../../临时");
    guard(sandbox.root, [tests]);
    for (const target of [profile, sandbox.steam, sandbox.resource]) guard(target, [sandbox.root]);
  }
  const folder = path.join(profile, "plugin");
  guard(folder, [profile]);
  fs.mkdirSync(folder, { recursive: true });
  return { folder, sandbox, mode: sandbox ? "simulation" : live ? "live" : "read-only",
    asset: sandbox?.resource || path.join(runtime, "assets", resource.file),
    preferences: path.join(folder, "selection.json") };
}
function processes(env) {
  const mock = env.sandbox;
  return mock ? { game: mock.gameRunning, steam: mock.steamRunning } :
    { game: processRunning(), steam: processRunning("steam.exe") };
}
function inspect(env, selection, recordOverride) {
  const { preferences, sandbox, folder, asset, mode } = env;
  for (const meta of [preferences, ...["installed.json","pending.json","last.json"].map(name=>path.join(folder,name))])
    guard(meta,[folder]);
  const saved = readJson(preferences) || {};
  const selected = selection === undefined ? saved.game : selection;
  const state = processes(env);
  const roots = sandbox ? [sandbox.steam] : steamPaths.steamRoots();
  const libraries = [];
  for (const root of roots) {
    if (!fs.existsSync(path.join(root, "steam.exe"))) continue;
    libraries.push(root);
    for (const dir of ["steamapps", "config"]) {
      libraries.push(...steamPaths.libraryPathsFromVdf(path.join(root, dir, "libraryfolders.vdf")));
    }
  }
  if (selected) {
    if (typeof selected !== "string" || !path.isAbsolute(selected) || path.basename(path.dirname(selected)).toLowerCase() !== "common" ||
      path.basename(path.resolve(selected, "../..")).toLowerCase() !== "steamapps") {
      if (selection === undefined) return inspect(env, null, recordOverride);
      issue("invalid_path", "请选中包含 game 子目录的 Deadlock 安装目录", 400);
    }
    libraries.unshift(path.resolve(selected, "../../.."));
  }
  if (sandbox) for (const file of libraries) guard(file, [sandbox.root]);
  const info = detectGame({ roots, libraries: [...new Set(libraries)], selected, running: () => state.game, skipLaunch: true });
  if (selection === undefined && selected && !info.gamePath) return inspect(env, null, recordOverride);
  if (selection && !info.gamePath) issue("invalid_path", "目录与 Deadlock 清单或游戏文件不符", 400);
  const rec = recordOverride === undefined ? readJson(path.join(folder, "installed.json")) : recordOverride;
  const pending = fs.existsSync(path.join(folder, "pending.json"));
  const last = readJson(path.join(folder, "last.json"));
  const issues = info.issues.filter(x => ["steam_not_found", "deadlock_not_found"].includes(x));
  const result = { ...info, mode, steamRunning: state.steam, issues, pending, lastError: last?.state === "failed" ? last.message : null,
    pluginVersion: resource.version, detectedVersion: null, assetOk: fileHash(asset) === resource.sha256,
    integrity: "unknown", compatibility: "unknown", ownership: "none", status: "not_found", otherMods: [], accountConfirmed: false,
    recommendedOption: "-condebug", verifiedInGame: false, launchEditable: false };
  const snapshot = { result, rec, state };
  if (pending) issues.push("interrupted");
  if (last?.state === "failed") issues.push("last_operation_failed");
  if (state.game) issues.push("game_running");
  if (state.game === null) issues.push("game_state_unknown");
  if (!result.assetOk) issues.push("resource_invalid");
  if (!info.gamePath) return snapshot;
  const citadel = path.join(info.gamePath, "game", "citadel");
  const gi = path.join(citadel, "gameinfo.gi");
  try {
    snapshot.giBytes = fs.readFileSync(gi);
    snapshot.paths = pathRows(snapshot.giBytes);
    result.searchPaths = snapshot.paths.flags;
  } catch (error) {
    snapshot.pathError = error;
    issues.push(error.status ? error.code : "gameinfo_unreadable");
  }
  const directory = path.join(info.gamePath, "game", snapshot.paths?.mount || "citadel/addons");
  if (rec?.createdVpk && typeof rec.target === "string" && path.relative(directory,path.dirname(rec.target)))
    issues.push("record_path_changed");
  const tracked = rec?.createdVpk && known.has(rec.sha256) && typeof rec.target==="string" &&
    path.dirname(rec.target)===directory && /^pak\d+_dir\.vpk$/i.test(path.basename(rec.target));
  let target = tracked ? rec.target : path.join(directory, resource.file);
  Object.assign(snapshot, { citadel, directory, target, gi });
  if (rec && path.relative(rec.game, info.gamePath)) issues.push("record_path_changed");
  const match = supportedGame(info.build, info.clientVersion);
  if (!match) {
    issues.push("version_changed", "compatibility_unknown");
    result.versionChanged = true;
  } else result.compatibility = "known";
  guard(directory,[info.gamePath]);
  const exists = fs.existsSync(directory);
  const entries = exists ? fs.readdirSync(directory) : [];
  const mods = entries.filter(name => /\.vpk$/i.test(name));
  const scan = exists ? scanAddons(directory) : { hits: [] };
  const hits = scan.hits.filter(hit => !hit.disabled);
  if (scan.error || hits.length > 1) issues.push("mod_conflict");
  const hit = hits.find(item => /^pak\d+_dir\.vpk$/i.test(item.file));
  if (hits.length && !hit) issues.push("mod_conflict");
  if (!rec && !hits.length) {
    const available = freeSlot(directory, entries);
    if (available) snapshot.target = target = available;
    else issues.push("mod_conflict");
  }
  const file = hit ? path.join(directory, hit.file) : target;
  const owned = Boolean(tracked && !issues.includes("record_path_changed"));
  guard(file,[info.gamePath]);
  const present = fs.existsSync(file);
  let actual = null;
  if (present) {
    try {
      if (fs.statSync(file).size <= 10 * 1024 * 1024) actual = fileHash(file);
    } catch {
      snapshot.targetUnreadable = true;
      issues.push("vpk_unreadable");
    }
  }
  const recognized = known.has(actual);
  const changedOwner = owned && recognized && actual !== rec.sha256;
  if (changedOwner) issues.push("ownership_uncertain");
  const slot = slotNumber(path.basename(target));
  const slotReserved = owned && entries.some(name => slotNumber(name) === slot &&
    name.toLowerCase() !== path.basename(target).toLowerCase());
  const exactAtOld = owned && file === target && present && actual === rec.sha256;
  // Do not treat a readable-but-unknown byte stream as proof of a foreign
  // package. Only positively parsed foreign VPK metadata permits relocation.
  let safeTruncation = false;
  if (owned && file === target && present && actual && !recognized && !hit && result.assetOk) {
    const n = fs.statSync(target).size;
    if (n >= 256 && n < fs.statSync(asset).size) {
      const bytes = fs.readFileSync(target);
      safeTruncation = fileHash(target) === actual && fs.readFileSync(asset).subarray(0,bytes.length).equals(bytes);
    }
  }
  const foreignAtOld = owned && (!safeTruncation || slotReserved) && file === target && present && !recognized && !hit &&
    !snapshot.targetUnreadable && resourcePaths(target) instanceof Set;
  if (owned && !changedOwner && !snapshot.targetUnreadable &&
      ((!present && !hit && slotReserved) || exactAtOld && slotReserved || foreignAtOld)) {
    snapshot.relocation = {from: target, to: freeSlot(directory, entries), remove: exactAtOld,
      before: rec.sha256, after: resource.sha256, game: info.gamePath, mount: snapshot.paths?.mount};
    issues.push("slot_occupied");
  }
  // DMM may reassign pak numbers. Never infer ownership from a slot number alone.
  if (owned && hits.length === 1 && hit && file !== target && actual === rec.sha256) {
    snapshot.renumbered = true;
    delete snapshot.relocation;
    snapshot.target = target = file;
    issues.push("config_missing");
  }
  if (!owned && recognized && hit) snapshot.target = target = file;
  snapshot.actual = actual;
  result.installedVpk = hit || recognized ? file : null;
  result.integrity = recognized ? "match" : !fs.existsSync(file) ? "missing" : "mismatch";
  result.detectedVersion = known.get(actual) || hit?.version || null;
  result.legacy = recognized && actual !== resource.sha256;
  result.canRestore = Boolean(owned && rec.original && known.has(rec.original.sha256));
  result.otherMods = mods.filter(name => path.join(directory, name) !== result.installedVpk);
  result.ownership = owned && !changedOwner ? "lingua" : result.installedVpk ? "existing" : "none";
  if (owned && hit && file !== target) issues.push("mod_conflict");
  if (rec?.preexisting?.plugin && !hit && rec.preexisting.plugin !== target &&
      path.dirname(rec.preexisting.plugin) === directory && fs.existsSync(rec.preexisting.plugin)) issues.push("mod_conflict");
  if (!actual && !present) issues.push(rec ? "vpk_missing" : "not_installed");
  else if (!recognized && !snapshot.targetUnreadable) {
    if (hit && hit.version !== resource.version && !(owned && hit.version===known.get(rec.sha256))) issues.push("plugin_version_mismatch");
    else if (hit || owned) issues.push("vpk_corrupt");
    else issues.push("mod_conflict");
  }
  const active = result.otherMods.map(name => [directory, name]);
  for (const mount of snapshot.paths?.mounts || []) {
    if (mount === snapshot.paths.mount) continue;
    const folder = path.join(info.gamePath, "game", mount);
    if (!fs.existsSync(folder)) continue;
    guard(folder,[info.gamePath]);
    for (const name of fs.readdirSync(folder)) {
      if (/^pak\d+_dir\.vpk$/i.test(name)) active.push([folder, name]);
    }
  }
  const bundledPaths = result.assetOk && active.length ? resourcePaths(asset) : false;
  for (const [folder, name] of active) {
    if (!/^pak\d+_dir\.vpk$/i.test(name) || (owned && path.join(folder, name) === target && (!snapshot.relocation || snapshot.relocation.remove))) continue;
    const candidate = path.join(folder, name);
    guard(candidate,[info.gamePath]);
    const entries = resourcePaths(candidate);
    const layout = entries && hasChatLayout(entries);
    const duplicate = entries && bundledPaths && [...bundledPaths].find(name => entries.has(name));
    const code = entries === null ? "vpk_unreadable" : layout ? "chat_conflict" : duplicate ? "resource_conflict" : null;
    if (code) {
      issues.push(code);
      snapshot.conflict ??= { code, resource: duplicate, name: path.relative(citadel,candidate) };
    }
  }
  if (snapshot.paths?.added.length) issues.push("config_missing");
  try {
    const user = sandbox ? sandbox.account : activeAccount();
    const current = accountFile(info.steamPath, user);
    const candidate = current || (!user ? accountFile(info.steamPath, null, true) : null);
    if (current && user && current !== saved.confirmedFile) save(preferences, { ...saved, confirmedFile: current });
    result.accountConfirmed = Boolean(current || (candidate && candidate === saved.confirmedFile));
    snapshot.account = candidate;
    if (candidate) {
      snapshot.vdf = fs.readFileSync(candidate);
      snapshot.launch = launchOptions(snapshot.vdf);
      result.condebug = snapshot.launch.present;
      result.launchEditable = result.accountConfirmed && state.steam === false;
      if (!result.condebug) issues.push("condebug_missing");
    } else issues.push("launch_options_unknown");
  } catch { issues.push("launch_options_unknown"); }
  if (result.condebug !== true && !result.accountConfirmed) issues.push("account_unconfirmed");
  if (result.condebug !== true && state.steam !== false) issues.push("close_steam");
  if (result.legacy) issues.push("legacy_plugin");
  if (recognized && !owned) issues.push("takeover_required");
  result.status = issues.find(code => !["game_running", "last_operation_failed", "version_changed", "compatibility_unknown"].includes(code)) || "ready";
  if (pending) result.status = "interrupted";
  // The reported in-game check applies to one client/build pair and the exact shipped plugin.
  result.verifiedInGame = match?.verifiedPlugin === resource.version && actual === resource.sha256 &&
    !changedOwner && !snapshot.conflict && !issues.includes("mod_conflict");
  return snapshot;
}
module.exports = { known, resource, environment, inspect, processes };



