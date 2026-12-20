import { useEffect, useState } from 'react';
import { client } from './client';
import type { PluginAction, PluginStatus, Preview, Progress } from './pluginTypes';

const names = { install: '安装', repair: '修复', uninstall: '卸载' };
const descriptions: Record<string, string> = {
  legacy_plugin:'检测到旧版插件', takeover_required:'外部安装，需要确认接管', ready: '已安装，待游戏验证', not_installed: '尚未安装插件', vpk_missing: '插件文件缺失',
  vpk_corrupt: '插件哈希异常', plugin_version_mismatch: '已有不同版本的插件', chat_conflict:'其他 MOD 修改了聊天布局', vpk_unreadable:'无法核验 MOD 目录树', mod_conflict: '翻译插件重复或没有可用文件编号',
  version_changed: '游戏已更新', compatibility_unknown: '兼容性待实测，请在游戏内确认聊天效果', config_missing: '加载配置缺失',
  interrupted: '上次操作中断，需恢复', game_running: '请先关闭 Deadlock', game_state_unknown: '游戏进程状态未知',
  steam_not_found: '未找到 Steam', deadlock_not_found: '未找到 Deadlock', account_unconfirmed: '未确认当前账号',
  resource_invalid: '安装资源缺失或校验失败', close_steam: '请自行退出 Steam 后重试', condebug_missing: '缺少 -condebug',
  launch_options_unknown: '无法读取启动参数', last_operation_failed: '上次操作失败', record_path_changed: '原有安装记录属于其他路径',
  gameinfo_unreadable: '无法读取 gameinfo.gi', mod_path_conflict: '其他 MOD 的加载路径存在冲突',
  resource_conflict: '其他 MOD 与灵语使用同一资源', slot_occupied: '原插件编号已被占用，修复会预览可用的新编号', ownership_uncertain: '实际文件与安装记录不符，已保留',
  searchpaths_unknown: '无法安全编辑 SearchPaths', malformed_config: '配置结构异常', encoding_unknown: '配置编码无法无损保存',
};
const running = (x: boolean | null) => x === null ? t('未知','Unknown') : x ? t('运行中','Running') : t('已关闭','Closed');
export const label = (x: string) => t(descriptions[x] ?? x,x.replaceAll('_',' '));


import type {Overview} from './contracts'
import {t,Box,Dot,Row,I,Modal,useJob} from './ui'
export function PluginPanel({initial,setup,working}:{initial:Overview;setup?:'detect'|'plugin';working?:(v:boolean)=>void}) {
  const [info,setInfo]=useState<PluginStatus>(initial.plugin)
  const [job,setJob]=useState<Progress|undefined>(initial.progress)
  const [plan,setPlan]=useState<Preview>()
  const {busy:waiting,run:request,notify:setNotice}=useJob()
  const busy=waiting||job?.state==='running'
  useEffect(()=>{working?.(busy); return ()=>working?.(false)},[busy,working])
  async function scan(auto = false) {
    setPlan(undefined);
    setInfo(await client.rpc(auto ? 'game.discover' : 'plugin.rescan', {}));
    setJob(await client.rpc('plugin.result', {}));
  }
  useEffect(()=>{setInfo(initial.plugin);setJob(initial.progress)},[initial]);
  useEffect(() => {
    if (job?.state !== 'running') return;
    let stopped = false;
    const timer = window.setTimeout(async () => {
      try {
        const update = await client.rpc('plugin.progress', {});
        if (!stopped) {
          setJob(update);
          if (update.state !== 'running') await scan();
        }
      } catch (error) { setNotice(t('无法读取进度','Progress unavailable'),true); setJob(undefined); }
    }, 350);
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [job]);
  async function choose() {
    const path = await client.chooseGameDirectory();
    if (path) {
      setPlan(undefined);
      setInfo(await client.rpc('game.select', { path }));
    }
  }
  async function confirmPlan() {
    if (!plan) return;
    const method = ('plugin.' + plan.action) as 'plugin.install' | 'plugin.repair' | 'plugin.uninstall';
    const result = await client.rpc(method, { id: plan.id, confirmed: true });
    setPlan(undefined);
    setJob(result);
    if (result.state !== 'running') await scan();
  }
  const ready=info.status==='ready',read=info.mode==='read-only'
  const external=info.ownership==='existing'&&info.integrity==='match'
  const actionName=(a:PluginAction,restore=false)=>restore?t('恢复原插件','Restore original'):
    a==='uninstall'?t('完全卸载','Uninstall'):
    a==='install'&&external?t('接管并安装','Adopt and install'):
    a==='repair'&&external?t('接管并修复','Adopt and repair'):
    a==='install'&&info.installedVpk?t('重新安装','Reinstall'):t(names[a],a)
  const preview=(action:PluginAction,restore=false)=>request(async()=>setPlan(await client.rpc('plugin.preview',{action,restore})))
  return <>{setup!=='plugin'&&<Box title="Deadlock" icon="monitor" extra={<button disabled={busy} className="ghost" onClick={()=>request(()=>scan())}><I n="sync"/>{t('重新检测','Scan')}</button>}>
  <Row label="Steam"><span>{info.steamPath||'—'} · {running(info.steamRunning)}</span></Row><Row label="Deadlock">{info.gamePath||'—'} · {running(info.running)}</Row>
  <Row label={t('游戏版本','Game build')}>{info.clientVersion||'—'}　/　Build {info.build||'—'}</Row>
  <div className="actions"><button disabled={busy} onClick={()=>request(()=>scan(true),t('已自动检测','Scanned'))}>{t('自动检测','Discover')}</button><button disabled={busy} onClick={()=>request(choose)}><I n="folder"/>{t('选择游戏目录','Choose folder')}</button>{waiting&&<small>{t('正在处理…','Working…')}</small>}</div></Box>}
  <Box title={t('聊天翻译插件','Chat translation plugin')} icon="box" extra={<Dot ok={ready}>{ready?t('已安装','Installed'):label(info.status)}</Dot>}>
  <Row label={t('已安装版本','Installed')}>{info.detectedVersion||t('未检测到','Not detected')}</Row>
  <Row label={t('内置版本','Bundled')}>{info.pluginVersion} · {info.assetOk?t('资源正常','Verified'):t('异常','Invalid')}</Row>
  <Row label={t('完整性 / 兼容性','Integrity / compatibility')}>{({match:t('校验通过','Match'),missing:t('缺失','Missing'),mismatch:t('不匹配','Mismatch'),unknown:t('未知','Unknown')})[info.integrity]}　/　{info.verifiedInGame?t('兼容性实测通过','Verified in game'):info.compatibility==='known'?t('已知版本','Known build'):t('兼容性未知','Unknown')}</Row>
  <Row label={t('加载路径 / 启动参数','Paths / launch options')}>{info.searchPaths&&Object.values(info.searchPaths).every(Boolean)?t('完整','Complete'):t('待检查','Check')}　/　{info.condebug?'-condebug ✓':<button onClick={()=>request(()=>navigator.clipboard.writeText(info.recommendedOption),t('已复制','Copied'))}>{t('复制','Copy')} -condebug</button>}</Row>
  <p>{read?t('独立预览，真实游戏只读。','Read-only preview. '):''}{external?t('检测到外部安装。确认接管后可恢复原插件或完全卸载。','Confirm adoption to manage this plugin. '):info.ownership==='lingua'&&!ready?t('需要修复。','Repair needed. '):''}{!info.verifiedInGame&&t('实际聊天效果请在游戏内验证。','Check chat in game.')}</p>
  {!!info.issues.length&&<p className="warn">{info.issues.map(label).join(' · ')}</p>}
  {!!info.otherMods.length&&<p>MOD · {info.otherMods.join('、')}</p>}
  {setup==='detect' || (setup&&ready)?null:info.pending?<button disabled={busy||read} onClick={()=>request(async()=>{if(confirm(t('确认恢复中断前的文件？','Restore interrupted operation?'))){await client.rpc('plugin.recover',{confirmed:true});await scan()}})}>{t('恢复中断操作','Recover')}</button>:<div className="actions">{(Object.keys(names) as PluginAction[]).filter(a=>!setup||a!=="uninstall").map(a=><button key={a} className={a==='install'?'primary':a==='uninstall'?'danger push':''} disabled={busy||read||info.running!==false||info.issues.includes("ownership_uncertain")||(a==='uninstall'&&info.status==='not_installed')} onClick={()=>preview(a)}>{actionName(a)}{t('插件','')}</button>)}{!setup&&info.canRestore&&<button disabled={busy||read||info.running!==false||info.issues.includes("ownership_uncertain")} onClick={()=>preview('uninstall',true)}>{t('恢复原插件','Restore original')}</button>}</div>}
  {job&&job.state!=='idle'&&<p role="status"><progress max={job.total||1} value={job.completed}/> {job.completed}/{job.total} {job.message} {job.code}</p>}
  </Box>
  {plan&&<Modal title={actionName(plan.action,plan.restore)+t('预览',' preview')} close={()=>setPlan(undefined)}>
   <p>{t('确认后仅执行以下步骤。游戏运行时请先退出。','Only the listed steps will run. Close the game first.')}</p>
   {!plan.steps.length&&<p>{t('无需修复。可选择重新安装以重新部署内置插件。','No changes needed.')}</p>}
   {plan.steps.map((step,i)=><p key={i}>{step.label} · {step.file}</p>)}
   {plan.warnings.map((x,i)=><p key={i}>{label(x)}</p>)}
   <div className="actions"><button onClick={()=>setPlan(undefined)}>{t('取消','Cancel')}</button><button className="primary push" disabled={busy||!plan.writable||!plan.steps.length} onClick={()=>{setPlan(undefined);void request(confirmPlan)}}>{t('确认','Confirm ')}{actionName(plan.action,plan.restore)}</button></div></Modal>}</>
}
