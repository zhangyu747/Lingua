"use strict";
const fs = require("node:fs");
const path = require("node:path");
const {spawnSync} = require("node:child_process");
const limit = 16 * 1024 * 1024;

// Called only for a confirmed, verified update. Never persist the normal cache on exit.
function handoff(flow, directory, vault) {
  const file = path.join(directory, "update-cache.sealed");
  function protect(input, action) {
    const r = spawnSync(vault, [action], {input, windowsHide:true, timeout:6000, maxBuffer:limit});
    if (r.status !== 0 || !r.stdout.length) throw Error("cache_protection_failed");
    return r.stdout;
  }
  if (fs.existsSync(file)) {
    try {
      const stat = fs.lstatSync(file);
      if (stat.isFile() && stat.size <= limit && Date.now()-stat.mtimeMs < 1800000)
        flow.restore(JSON.parse(protect(fs.readFileSync(file),"--unseal")));
    } catch { /* An expired or unreadable handoff must not block startup. */ }
    finally { try { fs.unlinkSync(file); } catch { /* Locked handoff */ } }
  }
  return () => {
    const entries = flow.snapshot();
    if (!entries.length) return;
    const encrypted = protect(Buffer.from(JSON.stringify(entries)),"--seal");
    fs.writeFileSync(file,encrypted,{flag:"wx"});
  };
}
module.exports = {handoff};

