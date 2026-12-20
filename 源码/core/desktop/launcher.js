"use strict";

const fs = require("node:fs");
const path = require("node:path");
const config = require("../config");

// This entry point is used only by the desktop supervisor. A profile is seeded
// once, then saved through the normal bridge config store.
const folder = process.env.BABEL_TOWER_CONFIG_DIR;
const port = Number(process.env.BABEL_TOWER_HTTP_PORT);
if (!folder || !process.env.BABEL_TOWER_DESKTOP_TOKEN || !Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error("desktop_profile_required");
}
fs.mkdirSync(folder, { recursive: true });
fs.mkdirSync(path.join(folder, "logs"), { recursive: true });
for (const name of ["gamenames.json", "quickchat.json", "dictionary.json"]) {
  const source = path.join(__dirname, "..", "..", "config", name);
  if (fs.existsSync(source)) {
    try { fs.copyFileSync(source, path.join(folder, name), fs.constants.COPYFILE_EXCL); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
  }
}

const profileExists = fs.existsSync(config.configPath());
const importFile = process.env.BABEL_TOWER_IMPORT_CONFIG;
let settings = config.DEFAULTS;
if (profileExists) {
  try { settings = config.load(); }
  catch (error) { if (error.code === "config_unreadable") process.exit(78); throw error; }
}
else if (importFile && fs.existsSync(importFile)) {
  try { settings = JSON.parse(fs.readFileSync(importFile, "utf8")); }
  catch { throw new Error("desktop_import_invalid"); }
}
const gameMode = port === 8791 && Number(process.env.BABEL_TOWER_HTTPS_PORT) === 8792;
const safe = {
  ...settings, port, gameLogTail: gameMode, watchGame: gameMode,
  logFile: path.join(folder, "logs", "bridge.log"),
  chatLog: { enabled: false, dir: path.join(folder, "logs", "chat") },
};
if (!profileExists || JSON.stringify(safe) !== JSON.stringify(settings)) config.save(safe);

require("../bridge_server");
