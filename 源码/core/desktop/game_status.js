"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const steam = require("../steam_paths");

// A Steam build and a client number must be verified together.
const supportedGames = [
  { build: "27545739", client: "6916", source: "user", verifiedPlugin: "1.2.5-6726-btipc14-voice32" },
  { build: "27542049", client: "6915", source: "user" },
  { build: "27334807", client: "6913", source: "user" },
  { build: "27303976", client: "6909", source: "baseline" },
];
function supportedGame(build, client) {
  return supportedGames.find(game => game.build === build && game.client === client);
}
const KNOWN_BUILD = supportedGames[0].build;
const APP_ID = "1422450";
const read = file => fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
const value = (text, key) => text.match(new RegExp(`"${key}"\\s+"([^"\\r\\n]*)"`, "i"))?.[1] ?? null;

function installedGame(libraries, selected) {
  for (const library of libraries) {
    const manifest = read(path.join(library, "steamapps", `appmanifest_${APP_ID}.acf`));
    const name = value(manifest, "installdir");
    if (!name || name === "." || name === ".." || /[/\\:]/.test(name)) continue;
    const root = path.join(library, "steamapps", "common", name);
    if (selected && path.relative(root, selected)) continue;
    const exe = path.join(root, "game", "bin", "win64", "deadlock.exe");
    if (value(manifest, "appid") === APP_ID && fs.statSync(exe, { throwIfNoEntry: false })?.isFile() &&
        fs.existsSync(path.join(root, "game", "citadel", "steam.inf"))) return { root, manifest };
  }
  return null;
}

function vdfSection(text, key) {
  // Escaped strings can contain braces; only tokens outside quotes count.
  const tokens = text.matchAll(/"((?:\\.|[^"\\])*)"|([{}])/g);
  let depth = 0;
  let opening = false;
  let start = 0;
  for (const match of tokens) {
    const [, quoted, brace] = match;
    if (!depth) {
      if (opening && brace === "{") { depth = 1; start = match.index + 1; continue; }
      opening = quoted?.toLowerCase() === key.toLowerCase();
    } else if (brace === "{") depth++;
    else if (brace === "}" && --depth === 0) return text.slice(start, match.index);
  }
  return "";
}

function activeAccount() {
  if (process.platform !== "win32") return null;
  try {
    const result = execFileSync("reg.exe", ["query", "HKCU\\Software\\Valve\\Steam\\ActiveProcess", "/v", "ActiveUser"],
      { timeout: 2000, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    const id = Number(result.match(/REG_DWORD\s+(0x[\da-f]+)/i)?.[1] || 0);
    return id > 0 ? String(id) : null;
  } catch { return null; }
}

function launchOption(steamRoot) {
  if (!steamRoot) return null;
  const users = read(path.join(steamRoot, "config", "loginusers.vdf"));
  const ids = [...users.matchAll(/"(7656\d{13})"\s*\{([^{}]*)\}/g)];
  const recent = ids.find(([, , block]) => value(block, "MostRecent") === "1") ||
    ids.filter(([, , block]) => Number(value(block, "Timestamp")) > 0)
      .sort((a, b) => Number(value(b[2], "Timestamp")) - Number(value(a[2], "Timestamp")))[0] ||
    (ids.length === 1 ? ids[0] : null);
  const account = activeAccount() || (recent ? String(BigInt(recent[1]) - 76561197960265728n) : null);
  if (!account) return null;
  const file = path.join(steamRoot, "userdata", account, "config", "localconfig.vdf");
  if (!fs.existsSync(file)) return null;
  const apps = vdfSection(vdfSection(vdfSection(vdfSection(read(file), "Software"), "Valve"), "Steam"), "apps");
  if (!apps) return null;
  return /(?:^|\s)-condebug(?:\s|$)/i.test(value(vdfSection(apps, APP_ID), "LaunchOptions") || "");
}

function installedAddon(citadel) {
  const folder = path.join(citadel, "addons");
  const { resourcePaths } = require("./mod_compat");
  let names;
  try { names = fs.readdirSync(folder); } catch { return null; }
  for (const name of names) {
    if (!/^pak\d+_dir\.vpk$/i.test(name)) continue;
    const file = path.join(folder, name);
    // This is a convenience read. Ownership and lock decisions happen in
    // plugin_inventory after validating paths and all active mounts.
    try {
      const st = fs.lstatSync(file);
      if (!st.isFile() || st.nlink !== 1) continue;
      if (resourcePaths(file)?.has?.("panorama/scripts/lingua_chat.vjs_c")) return file;
    } catch { /* unreadable candidates are handled in plugin inventory */ }
  }
  return null;
}

function processRunning(executable = "deadlock.exe") {
  if (process.platform !== "win32") return null;
  try {
    const output = execFileSync("tasklist.exe", ["/FI", "IMAGENAME eq " + executable, "/FO", "CSV", "/NH"],
      { windowsHide: true, timeout: 3500, encoding: "utf8" });
    return output.toLowerCase().includes('"' + executable + '",');
  } catch { return null; }
}

function detectGame({ roots = steam.steamRoots(), libraries = steam.steamLibraries(), running = processRunning, selected = null, skipLaunch = false } = {}) {
  const steamRoot = roots.find(root => fs.existsSync(path.join(root, "steam.exe"))) || null;
  const game = installedGame(libraries, selected);
  const report = { steamPath: steamRoot, gamePath: game?.root || null, running: running(), installedVpk: null,
    build: null, clientVersion: null, knownBuild: KNOWN_BUILD, versionChanged: null, condebug: null, searchPaths: null, issues: [] };
  if (!steamRoot) report.issues.push("steam_not_found");
  if (!game) { report.issues.push("deadlock_not_found"); return report; }
  const citadel = path.join(game.root, "game", "citadel");
  const info = read(path.join(citadel, "gameinfo.gi"));
  const section = info.match(/\bSearchPaths\s*\{([^{}]*)\}/i)?.[1] || "";
  const has = (role, target) => new RegExp(`^[ \\t]*"?${role}"?[ \\t]+"?${target}"?(?:[ \\t\\r]|$)`, "im").test(section);
  report.searchPaths = { addons: has("Game", "citadel[/\\\\]addons"), mod: has("Mod", "citadel"), write: has("Write", "citadel") };
  report.installedVpk = installedAddon(citadel);
  report.condebug = skipLaunch ? null : launchOption(steamRoot);
  report.build = value(game.manifest, "buildid");
  report.clientVersion = read(path.join(citadel, "steam.inf")).match(/^ClientVersion=(\d+)/m)?.[1] ?? null;
  const matched = supportedGame(report.build, report.clientVersion);
  if (matched) report.knownBuild = matched.build;
  report.versionChanged = report.build && report.clientVersion ? !matched : null;
  if (!report.installedVpk) report.issues.push("babeltower_vpk_missing");
  if (!report.searchPaths.addons) report.issues.push("addon_path_missing");
  if (report.searchPaths.addons && (!report.searchPaths.mod || !report.searchPaths.write)) report.issues.push("base_paths_incomplete");
  if (report.condebug === false) report.issues.push("condebug_missing");
  if (report.condebug === null) report.issues.push("launch_options_unknown");
  if (report.versionChanged) report.issues.push("version_changed");
  return report;
}

module.exports = { detectGame, processRunning, activeAccount, KNOWN_BUILD, supportedGame };
