"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { setImmediate: yieldTurn } = require("node:timers/promises");
const { supportedGame } = require("./game_status");
const { environment, inspect, processes, known, resource } = require("./plugin_inventory");
const { hash, fileHash, transaction, readJson, save, guard } = require("./plugin_files");
const { issue, pathRows, launchOptions } = require("./plugin_formats");

function buildPlan(env, snapshot, action, restore = false) {
  if (!["install", "repair", "uninstall"].includes(action)) issue("invalid_action", "未知操作", 400);
  const { result: s, rec, target, directory, gi, giBytes, paths, account, vdf, launch } = snapshot;
  const uninstall = action === "uninstall";
  const changes = [];
  const warnings = [];
  if (s.pending) issue("pending", "请先恢复上次中断的操作");
  if (!s.gamePath || !s.steamPath) issue("not_found", "请先确认 Steam 与游戏目录");
  if (s.running !== false) issue("game_running", "请先自行关闭 Deadlock 并重新检测");
  if (s.compatibility !== "known") issue("compatibility_unknown", "游戏版本发生变化，等待兼容性确认");
  if (s.issues.includes("record_path_changed")) issue("record_path_changed", "游戏目录或 DMM 配置已切换，请先切回原配置再管理已安装的翻译插件");
  if (!uninstall && snapshot.conflict && !s.issues.includes("mod_conflict")) {
    const { code, name } = snapshot.conflict;
    issue(code, name + (code === "chat_conflict" ? " 也修改了聊天布局，请先禁用该 MOD 后重新检测" : " 的资源目录无法核验，请检查文件完整性"));
  }
  if (snapshot.pathError?.code === "mod_path_conflict") throw snapshot.pathError;
  if (!paths || s.issues.includes("mod_conflict")) issue("mod_conflict", "文件名、聊天布局或加载路径存在冲突，保留已有文件");
  if (!uninstall && !s.assetOk) issue("resource_invalid", "缺少已校验的 1.2.5 安装资源");
  const record = rec ? structuredClone(rec) : {
    game: s.gamePath, build: s.build, client: s.clientVersion, pluginVersion: resource.version,
    installedAt: new Date().toISOString(), target, createdVpk: false, createdDirectory: false,
    preexisting: { plugin: s.installedVpk, addons: fs.existsSync(directory), searchPaths: s.searchPaths,
      condebug: s.condebug, mods: s.otherMods }, addedPaths: [], option: null, history: [], sha256: resource.sha256,
  };
  if (snapshot.renumbered) {
    warnings.push("检测到 MOD 重新排序，唯一匹配原安装哈希的翻译插件为 " + path.basename(target) + "，保留原编号下的其他文件");
    record.target = target;
  }
  const actual = snapshot.actual;
  const external = s.ownership === "existing" && known.has(actual);
  if (restore && (!uninstall || !s.canRestore)) issue("backup_invalid","没有可恢复的接管备份");
  if (external) warnings.push(uninstall ? "确认后备份并彻底移除已识别的外部翻译插件，不会自动恢复旧版。" :
    "确认后备份并接管原插件，使用内置版本替换。以后可选择恢复原插件或完全移除。");
  if (rec?.createdVpk && s.ownership !== "lingua") issue("ownership_uncertain","原安装记录与目标不符");
  function write(file, data, label, force = false) {
    const before = fileHash(file);
    if (force || before !== hash(data)) changes.push({ kind: "write", file, data, label, before });
  }
  if (uninstall) {
    if (!record.createdVpk && !external && !record.option && !record.addedPaths.length && !record.createdDirectory)
      issue("not_owned", "没有可安全移除的翻译插件");
    if (fs.existsSync(target) && (!known.has(actual) || (!external && !record.createdVpk)))
      issue("ownership_uncertain", "文件不是已知的翻译插件，已保留");
    if (restore) {
      const original = rec.original;
      const backup = path.join(env.folder,"backups",original.id,original.index+".bak");
      guard(backup,[path.join(env.folder,"backups")]);
      if (!known.has(original.sha256) || fileHash(backup)!==original.sha256) issue("backup_invalid","原插件备份校验失败");
      if (!fs.existsSync(directory)) changes.push({kind:"mkdir",file:directory,label:"创建 addons 目录"});
      write(target,fs.readFileSync(backup),"恢复原翻译插件，游戏仍将加载旧版",true);
    } else if (fs.existsSync(target)) {
      changes.push({kind:"delete",file:target,before:actual,label:"备份并完全移除翻译插件，不恢复旧版"});
    }
    const remainder = fs.existsSync(directory) ? fs.readdirSync(directory).filter(file =>
      restore || path.join(directory, file) !== target) : [];
    const shared = remainder.filter(name=>path.join(directory,name)!==target).some(name => /\.vpk$/i.test(name) || fs.statSync(path.join(directory, name)).isDirectory());
    const cleaned = pathRows(giBytes, record.addedPaths, shared, true);
    if (cleaned.retained && record.addedPaths.length) warnings.push("保留其他 MOD 共用的 SearchPaths");
    write(gi, cleaned.output, "移除由灵语添加的独占加载项");
    if (record.option) {
      if (record.option.file !== account || !s.accountConfirmed || !launch) issue("account_unconfirmed", "请使用原安装账号重新检测");
      if (launch.present) write(account, launchOptions(vdf, true, record.option).output, "仅移除灵语添加的 -condebug");
    }
    if (!restore && record.createdDirectory && !remainder.length && fs.existsSync(directory)) {
      changes.push({ kind: "rmdir", file: directory, label: "移除灵语创建的空目录" });
    }
  } else {
    if (!launch || (!launch.present && !s.accountConfirmed)) issue("account_unconfirmed", "无法确认账号或启动项。请在 Steam 的 Deadlock 属性中添加 -condebug 后重新检测");
    if (s.issues.includes("plugin_version_mismatch")) issue("plugin_version_mismatch", "已有其他版本的插件，请先确认归属");
    if (s.issues.includes("vpk_corrupt")) {
      // Ownership alone cannot authorize overwriting an unrelated replacement.
      const bytes = actual && fs.readFileSync(target);
      const original = fs.readFileSync(env.asset);
      const prefix = bytes && bytes.length >= 256 && bytes.length < original.length && original.subarray(0,bytes.length).equals(bytes);
      if (!record.createdVpk || !(prefix || (s.installedVpk && s.detectedVersion===known.get(record.sha256) &&
          bytes.length===original.length && bytes.subarray(0,128).equals(original.subarray(0,128))))) {
        issue("ownership_uncertain", "无法确认损坏文件的归属，请先将冲突文件另行备份");
      }
    }
    if (action === "install" || external || s.legacy || !s.installedVpk || s.issues.includes("vpk_corrupt")) {
      if (!fs.existsSync(directory)) {
        changes.push({ kind: "mkdir", file: directory, label: "创建 addons 目录" });
        record.createdDirectory = true;
      }
      const data = fs.readFileSync(env.asset);
      if (hash(data) !== resource.sha256) issue("resource_invalid", "安装资源已变化");
      const label = external ? "备份并接管" : s.legacy ? "升级" : s.installedVpk ? "重新安装" : "安装";
      write(target, data, label + "聊天翻译插件 " + resource.version, true);
      if (external) changes[changes.length-1].adopt = true;
      record.target = target;
      record.createdVpk = true;
      record.sha256 = resource.sha256; record.pluginVersion = resource.version;
    }
    if (paths.mount !== "citadel/addons") warnings.push("仅管理当前 DMM 配置 " + paths.mount + "，切换配置前请先卸载灵语插件");
    if (!rec && !external && path.basename(target) !== resource.file)
      warnings.push("已避开其他 MOD 保留的编号，安装至 " + path.basename(target));
    if (s.otherMods.length) warnings.push("发现其他 MOD，保留原有文件与顺序，游戏内兼容性待验证");
    write(gi, paths.output, "补齐 SearchPaths 中的 " + paths.added.join("、"));
    record.addedPaths = [...new Set([...record.addedPaths, ...paths.added])];
    if (!launch.present) {
      if (record.option && record.option.file !== account) issue("account_unconfirmed", "安装记录属于另一个 Steam 账号");
      write(account, launch.output, "为当前账号的 Deadlock 追加 -condebug");
      record.option = { file: account, inserted: launch.inserted, addedSpace: launch.addedSpace };
    }
  }
  if (changes.some(x => x.file === account) && !s.launchEditable) issue("close_steam", "请自行退出 Steam 后重试，或在游戏属性中添加 -condebug");
  const steps = changes.map(({ label, file, kind }) => ({ label, file, kind }));
  if (!uninstall && snapshot.renumbered)
    steps.push({kind:"record",file:target,label:"按原插件哈希更新安装记录中的文件编号"});
  if (uninstall && !steps.length && rec) steps.push({kind:"record",file:path.join(env.folder,"installed.json"),label:"清除失效的安装记录"});
  const digest = hash(JSON.stringify([action, restore, actual, steps, changes.map(c => [c.before, c.data && hash(c.data)]),
    s.gamePath, s.build, s.clientVersion, s.installedVpk, s.otherMods, rec, account, s.condebug, hash(giBytes)]));
  return { action, restore, changes, steps, digest, warnings, next: uninstall ? null : record };
}

function createPluginManager(profile, sandbox) {
  const env = environment(profile, sandbox);
  let cache;
  let ticket;
  let progress = readJson(path.join(env.folder, "last.json")) || { state: "idle", completed: 0, total: 0, message: "尚未执行" };
  function scan(selection) {
    const snapshot = inspect(env, selection);
    if (selection === undefined && snapshot.result.gamePath && !readJson(env.preferences)?.game) {
      save(env.preferences, { ...readJson(env.preferences), game: snapshot.result.gamePath });
    }
    cache = snapshot.result;
    return snapshot;
  }
  function idle() {
    if (progress.state === "running") issue("busy", "已有插件操作正在执行");
  }
  function requireWritable() {
    if (env.mode === "read-only") issue("read_only", "开发版只读检测真实游戏，写入限独立模拟环境", 403);
  }
  function files(snapshot) {
    const { target, directory, gi, account, result } = snapshot;
    const roots = env.sandbox ? [env.sandbox.root] : [result.gamePath, path.join(result.steamPath, "userdata")];
    return transaction(env.folder, roots, step => {
      const current = processes(env);
      if (current.game !== false) issue("game_running", "请关闭游戏后继续");
      const manifest = path.resolve(result.gamePath, "../../appmanifest_1422450.acf");
      const build = fs.readFileSync(manifest, "utf8").match(/"buildid"\s+"(\d+)"/i)?.[1];
      const client = fs.readFileSync(path.join(snapshot.citadel, "steam.inf"), "utf8").match(/^ClientVersion=(\d+)/m)?.[1];
      if (!supportedGame(build, client) || build !== result.build || client !== result.clientVersion) {
        issue("compatibility_unknown", "游戏版本已变化，请重新检测");
      }
      const isDir = ["mkdir", "rmdir"].includes(step.kind);
      if (isDir ? step.file !== directory : ![target, gi, account].includes(step.file)) issue("outside_scope", "操作超出已确认目标");
      if (step.file === account) {
        if (current.steam !== false) issue("close_steam", "请先自行退出 Steam");
        const latest = inspect(env);
        if (!latest.result.accountConfirmed || latest.account !== account) issue("account_unconfirmed", "Steam 账号已变化");
      }
    }, sandbox?.hook);
  }
  function preview({ action, restore = false }) {
    idle();
    const plan = buildPlan(env, scan(), action, restore === true);
    ticket = { id: randomUUID(), digest: plan.digest, action, restore:plan.restore };
    return { id: ticket.id, action, restore:plan.restore, steps: plan.steps, warnings: plan.warnings, writable: env.mode !== "read-only" };
  }
  function execute(action, { id, confirmed }) {
    idle();
    requireWritable();
    if (!ticket || id !== ticket.id || action !== ticket.action || confirmed !== true) issue("confirmation_required", "请先预览并确认本次操作");
    const snapshot = scan();
    const plan = buildPlan(env, snapshot, action, ticket.restore);
    if (plan.digest !== ticket.digest) issue("stale_plan", "安装状态已变化，请重新预览");
    ticket = null;
    progress = { id, action, state: "running", completed: 0, total: plan.steps.length + 1, message: "检查访问权限和备份" };
    const tx = files(snapshot);
    async function run() {
      const update = async (completed, message) => {
        progress = { ...progress, completed, message };
        await yieldTurn();
      };
      try {
        await tx.commit(plan, plan.next, update, () => {
          for (const item of plan.changes) {
            const ok = item.kind === "write" ? fileHash(item.file) === hash(item.data)
              : fs.existsSync(item.file) === (item.kind === "mkdir");
            if (!ok) issue("verification_failed", "复检失败 " + item.label);
          }
          const check = inspect(env);
          if (action !== "uninstall") {
            if (check.actual !== resource.sha256 || !check.result.installedVpk || check.result.integrity !== "match" ||
              check.conflict || check.result.issues.includes("mod_conflict") || check.result.condebug !== true || !check.paths || check.paths.added.length) issue("verification_failed", "插件或配置复检失败");
          } else if (!plan.restore && (check.result.installedVpk || fs.existsSync(snapshot.target))) issue("verification_failed", "插件仍然存在");
        });
        progress = { ...progress, state: "done", completed: progress.total, message: plan.restore ? "已恢复原插件并解除接管" : action === "uninstall" ? "卸载完成" : action === "repair" ? "修复完成" : "安装完成" };
      } catch (error) {
        progress = { ...progress, state: "failed", code: error.code || "io_error",
          message: error.status ? error.message : "文件操作失败，请检查权限和占用情况（" + (error.code || "IO") + "）" };
      }
      save(tx.last, progress);
      cache = null;
    }
    setImmediate(() => run().catch(() => { progress = { ...progress, state: "failed", message: "记录结果失败，请检查磁盘权限" }; }));
    return progress;
  }
  function select(game) {
    idle();
    if (fs.existsSync(path.join(env.folder, "pending.json"))) issue("pending", "请先恢复中断的操作");
    if (game && sandbox) guard(game, [sandbox.root]);
    const { result } = scan(game);
    if (result.gamePath) save(env.preferences, { ...readJson(env.preferences), game: result.gamePath });
    ticket = null;
    return result;
  }
  const status = () => cache || scan().result;
  return {
    "game.get": () => scan().result,
    "game.discover": () => select(null),
    "game.select": ({ path: game }) => {
      if (typeof game !== "string" || !game.trim()) issue("invalid_path", "请选择有效的游戏目录", 400);
      return select(game);
    },
    "game.version": () => ({ build: status().build, clientVersion: status().clientVersion }),
    "plugin.overview": () => {
      const snapshot = scan();
      const actions = {};
      for (const action of ["install", "repair", "uninstall"]) {
        try {
          idle(); requireWritable();
          const plan = buildPlan(env, snapshot, action);
          actions[action] = plan.steps.length ? null : "no_change";
        } catch (e) { actions[action] = e.status ? e.code : "inspection_failed"; }
      }
      return { plugin: snapshot.result, progress, actions };
    },
    "plugin.status": status, "plugin.rescan": () => scan().result,
    "plugin.version": () => ({ resource: resource.version, installed: status().detectedVersion }),
    "plugin.compatibility": () => ({ compatibility: status().compatibility, issues: status().issues, verifiedInGame: status().verifiedInGame }),
    "plugin.preview": preview, "plugin.install": args => execute("install", args),
    "plugin.repair": args => execute("repair", args), "plugin.uninstall": args => execute("uninstall", args),
    "plugin.progress": () => progress, "plugin.result": () => progress,
    "plugin.recover": ({ confirmed }) => {
      idle();
      requireWritable();
      if (confirmed !== true) issue("confirmation_required", "请确认恢复操作");
      const current = scan();
      if (!current.result.pending || !current.result.gamePath || current.result.compatibility !== "known") issue("recovery_blocked", "没有可安全恢复的事务");
      const tx = files(current);
      tx.recover();
      progress = { state: "done", completed: 1, total: 1, message: "已恢复上次操作前的文件" };
      save(tx.last, progress);
      return scan().result;
    },
  };
}
module.exports = { createPluginManager };
