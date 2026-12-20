"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { issue } = require("./plugin_formats");

const hash = data => createHash("sha256").update(data).digest("hex");
const fileHash = file => fs.existsSync(file) ? hash(fs.readFileSync(file)) : null;
const readJson = file => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
function atomic(file, bytes) {
  const temp = file + ".lingua-" + randomUUID();
  try {
    fs.writeFileSync(temp, bytes, { flag: "wx", flush: true });
    fs.renameSync(temp, file);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}
const save = (file, value) => atomic(file, JSON.stringify(value, null, 2));
function within(root, file) {
  const rel = path.relative(root, file);
  return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep);
}
function guard(file, roots) {
  if (!roots.some(root => within(root, file))) issue("outside_scope", "目标位于授权范围之外");
  let cursor = path.resolve(file);
  while (true) {
    const stat = fs.lstatSync(cursor, { throwIfNoEntry: false });
    if (stat && (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1))) issue("link_blocked", "拒绝通过链接写入");
    if (path.dirname(cursor) === cursor) break;
    cursor = path.dirname(cursor);
  }
}

// Backups are private. Persist intent before touching any game or account file.
function transaction(folder, roots, verifyTarget, hook) {
  const journal = path.join(folder, "pending.json");
  const record = path.join(folder, "installed.json");
  const last = path.join(folder, "last.json");
  const lock = path.join(folder, "operation.lock");
  for (const file of [journal,record,last,lock]) guard(file,[folder]);
  function acquire() {
    for (const file of [journal,record,last,lock]) guard(file,[folder]);
    if (fs.existsSync(lock)) {
      const pid = Number(fs.readFileSync(lock, "utf8"));
      if (pid > 0) {
        try { process.kill(pid, 0); issue("busy", "已有插件操作正在执行"); }
        catch (e) { if (e.code !== "ESRCH") throw e; }
      }
      fs.unlinkSync(lock);
    }
    fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
  }
  function rollback() {
    const job = readJson(journal);
    if (!job) return;
    if (job.migration) {
      const active = readJson(record), move=job.migration;
      const committed = active?.game===move.game && active.target===move.to && active.sha256===move.after &&
        JSON.stringify(active.history?.at(-1)?.steps) === JSON.stringify(job.steps);
      if (JSON.stringify(active) !== JSON.stringify(job.previous) && !committed)
        issue("recovery_conflict", "安装记录已被外部更新，保留文件与恢复记录");
    }
    for (const step of job.steps.slice().reverse()) {
      guard(step.file, roots);
      verifyTarget(step,true);
      if (step.kind === "mkdir") {
        if (fs.existsSync(step.file) && !fs.readdirSync(step.file).length) fs.rmdirSync(step.file);
        continue;
      }
      if (step.kind === "rmdir") {
        if (!fs.existsSync(step.file)) fs.mkdirSync(step.file);
        continue;
      }
      const actual = fileHash(step.file);
      if (actual === step.before) continue;
      if (actual !== step.after) issue("recovery_conflict", "文件已被外部更新，保留新文件和恢复记录");
      if (step.before === null) fs.unlinkSync(step.file);
      else {
        guard(step.backup, [folder]);
        const bytes = fs.readFileSync(step.backup);
        if (hash(bytes) !== step.before) issue("backup_invalid", "备份校验失败，已停止恢复");
        atomic(step.file, bytes);
      }
    }
    if (job.previous) save(record, job.previous);
    else if (fs.existsSync(record)) fs.unlinkSync(record);
    fs.unlinkSync(journal);
  }
  function recover() {
    acquire();
    try { rollback(); } finally { fs.unlinkSync(lock); }
  }
  async function commit(plan, nextRecord, update, check) {
    acquire();
    try {
      if (fs.existsSync(journal)) issue("pending", "请先恢复上次中断的操作");
      const job = { id: randomUUID(), action: plan.action, previous: readJson(record), migration: plan.migration || undefined, steps: [] };
      const archive = path.join(folder, "backups", job.id);
      guard(archive, [folder]);
      fs.mkdirSync(archive, { recursive: true });
      for (const change of plan.changes) {
        const { file } = change;
        guard(file, roots);
        verifyTarget(change);
        let parent = path.dirname(file);
        while (!fs.existsSync(parent)) parent = path.dirname(parent);
        fs.accessSync(parent, fs.constants.W_OK);
        if (fs.existsSync(file)) fs.accessSync(file, fs.constants.W_OK);
      }
      try {
        save(journal, job);
        for (const [i, change] of plan.changes.entries()) {
          await update(i, change.label);
          const { file, kind, data, before } = change;
          guard(file, roots);
          verifyTarget(change);
          const step = { file, kind, before, after: data ? hash(data) : null };
          if (kind === "write" || kind === "delete") {
            if (fileHash(file) !== before) issue("stale_plan", "文件在预览后已变化，请重新检测");
            if (before !== null) {
              step.backup = path.join(archive, i + ".bak");
              if (change.adopt) nextRecord.original = { id: job.id, index: i, sha256: before };
              fs.copyFileSync(file, step.backup, fs.constants.COPYFILE_EXCL);
              if (fileHash(step.backup) !== before) issue("backup_invalid", "备份与原文件不符");
            }
          } else if (fs.existsSync(file) !== (kind === "rmdir")) issue("stale_plan", "目录状态已变化");
          job.steps.push(step);
          save(journal, job);
          if (kind === "mkdir") fs.mkdirSync(file);
          else if (kind === "rmdir") fs.rmdirSync(file);
          else if (kind === "delete") fs.unlinkSync(file);
          else if (before === null) fs.writeFileSync(file, data, { flag: "wx", flush: true });
          else atomic(file, data);
          if (hook) hook(i, step);
        }
        await update(plan.changes.length, "复检文件、哈希与配置");
        check();
        if (nextRecord) {
          nextRecord.history.push({ time: new Date().toISOString(), action: plan.action, steps: job.steps });
          save(record, nextRecord);
        } else if (fs.existsSync(record)) fs.unlinkSync(record);
        save(path.join(archive, "transaction.json"), job);
        if (fs.existsSync(journal)) fs.unlinkSync(journal);
      } catch (error) {
        if (fs.existsSync(journal)) rollback();
        throw error;
      }
    } finally { fs.unlinkSync(lock); }
  }
  return { record, journal, last, commit, recover };
}
module.exports = { hash, fileHash, save, readJson, guard, within, transaction };
