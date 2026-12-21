import {invoke} from '@tauri-apps/api/core'
import {useState,useCallback,useEffect} from 'react'
import type {ReactNode} from 'react'
import {Box,Row,Dot,t,I,names,useJob} from './ui'
import {PluginPanel,label} from './PluginPanel'
import {Speech} from './Speech'
import {Translation} from './Translation'
import type {Config,Overview,ServiceStatus} from './contracts'
import {client} from './client'
const steps=[t('欢迎','Welcome'),t('游戏环境','Game environment'),t('插件配置','Plugin setup'),t('翻译引擎','Translation'),t('语音识别','Voice'),t('运行测试','Checks'),t('完成','Finish')]
type Inputs={service?:ServiceStatus;overview?:Overview;config?:Config;fault:string;refresh:()=>Promise<void>;start:()=>void;controls:ReactNode;finish:()=>void}
export function Wizard({service,overview:o,config:c,fault,refresh,start,controls,finish}:Inputs){
 const [step,G]=useState(0),[dirty,D]=useState(false),[working,B]=useState(false)
 const [verified,V]=useState(''),[issue,E]=useState(''),{busy,run,notify}=useJob()
 const edit=useCallback((d:boolean,b:boolean)=>{D(d);B(b)},[])
 const live=service?.state==='running',p=o?.plugin,ready=p?.status==='ready'
 const online=!!(live&&o&&c),engine=c?.primary,connection=engine&&o?.connections?.[engine]
 const saved=!!c&&verified===JSON.stringify(c)
 const locked=busy||working
 const check=()=>run(async()=>{
   V('');E('')
   try{
    await client.rpc('system.ping',{})
    await client.rpc('plugin.rescan',{})
    const current=await client.rpc('config.get',{})
    V(JSON.stringify(current))
    await refresh()
   }catch(e){E(t('本地检查失败，请重新启动服务后重试。','Local check failed. Restart and retry.'));throw e}
 })
 useEffect(()=>{if(step===5&&live)void check()},[step,live])
 const test=()=>run(async()=>{
  if(!engine)return
  try{const value=await client.rpc('config.test',{provider:engine,text:'Defend mid.'})
    notify(t('翻译成功','Test passed')+' · '+value.elapsedMs+' ms')}
  finally{await refresh()}
 })
 const problems=[
  !live&&(fault||t('翻译服务未启动','Service offline')),
  (!p?.steamPath||!p?.gamePath)&&steps[1],
  !ready&&(p?label(p.status):steps[2]),
  !saved&&t('配置未核验','Settings unverified'),
  !o?t('主引擎未核验','Engine unverified'):!o.configured?t('主引擎尚未配置','Primary not configured'):!connection?.ok&&t('主引擎测试未通过或未执行','Primary unverified'),
  live&&service?.httpsState!=='running'&&t('本地加密通道未就绪','Local HTTPS unavailable'),
  issue
 ].filter(Boolean).join(' · ')
 const next=(to:number)=>{
   if(locked)return
   if(dirty&&!confirm(t('离开后将放弃未保存的引擎修改，继续吗？','Discard unsaved engine edits?')))return
   if(to===7){
     localStorage.setItem('setupPending',problems)
     localStorage.setItem('setup09','done')
     finish();return
   }
   if(to===1||to===2||to===3)void refresh()
   D(false);B(false);G(to)
   document.querySelector('main')?.scrollTo(0,0)
 }
 const reason=connection?.code==='test_timeout'?t('请求超时，请检查网络和超时设置','Request timed out'):connection?.code==='credentials_missing'?t('未配置密钥','Missing key'):t('测试失败，请检查接口地址、密钥或网络','Check endpoint, key and network')
 return <div className="shell wizard">
 <aside><div className="brand" data-tauri-drag-region="deep"><div className="mark"/><div><b>灵语</b><small>LINGUA</small></div></div><div className="orn"/>
 <ol>{steps.map((name,i)=><li key={i} aria-current={i===step?'step':undefined}><span>0{i+1}</span>{name}</li>)}</ol>
 <div className="grow"/><div className="sideart"/><footer><Dot ok={service?live:null}>{live?t('服务运行中','Online'):service?t('服务未运行','Offline'):t('检测中','Checking')}</Dot><small>v1.2.1</small></footer></aside>
 <div className="workspace"><header data-tauri-drag-region="deep"><h1>{steps[step]}</h1><span className="kicker">SETUP　0{step+1} / 07</span><div className="rule"/>{service&&!service.gamePortMode&&<small>{t('独立预览','Preview')}</small>}{controls}</header>
 <main><div className="content">
 {step===0?<><div className="hero welcome"><div className="frame"/><div className="mark"/><h2>{t('欢迎使用灵语','Welcome to Lingua')}</h2><p>{t('让交流跨越语言的边界。','Beyond language barriers.')}</p></div>
 <Box title={t('Deadlock 实时聊天翻译','Real-time Deadlock translation')} icon="translate">
 <p>{t('接收队友消息时显示中文，发送时把中文译成英文。接下来，我们会检查游戏环境并设置翻译引擎。','Read incoming messages in Chinese and send English translations. Check your game and choose an engine.')}</p>
 <p>{t('已有插件和设置会自动识别。只有你确认后才会修改游戏文件。','Existing settings and plugins are detected. Changes require confirmation.')}</p></Box></>:
 step===6?<div className="hero welcome"><div className="frame"/><div className="mark"/><h2>{problems?t('向导结束，仍有待办','Setup incomplete'):t('配置完成','Setup complete')}</h2>
 <p>{problems||t('静态检查和翻译测试通过，请在游戏内验证聊天。','Checks passed. Verify chat in game.')}</p>
 <p>{t('可在「软件设置」中重新运行向导。','Run setup again from Preferences.')}</p></div>:
 !online?<Box title={t('连接本地服务','Local service')} icon="signal"><p>{fault||(!service?t('正在检查…','Checking…'):t('向导需要翻译服务。可临时启动，不更改启动偏好。','Start the service for setup. Preferences stay unchanged.'))}</p><button disabled={!service||locked} onClick={()=>live?refresh():start()}>{live?t('重新检测','Retry'):t('启动服务','Start service')}</button></Box>:
 step===1||step===2?<>{step===2&&ready&&<p className="good">{t('已检测到正常安装，无需重复安装。','Already installed. No changes needed.')}</p>}<PluginPanel key={step} initial={o!} setup={step===1?'detect':'plugin'} working={B}/></>:
 step===3?<><p>{t('免费使用可选 Bing，无需密钥。使用 DeepSeek 或阿里云百炼时，请先保存再测试。','Bing is free without a key. Save DeepSeek settings before testing.')}</p><Translation config={c!} refresh={refresh} setup={edit}/></>:
 step===4?<><p>配置语音输入，让你在游戏中无需手动打字。</p><Speech config={c!} refresh={refresh}/></>:
 <Box title={t('检查配置','Verify settings')} icon="signal" extra={<button disabled={locked} onClick={check}>{t('重新检查','Recheck')}</button>}>
 <Row label={t('翻译服务','Service')}><Dot ok={live}>{live?t('运行中','Online'):fault}</Dot></Row>
 <Row label={t('本地加密通道','Local HTTPS')}><Dot ok={service?.httpsState==='running'}>{service?.httpsState==='running'?t('已连接','Connected'):service?.httpsState==='certificate_missing'?t('缺少本机证书','Missing certificate'):service?.httpsState}</Dot></Row>
 {service?.httpsState!=='running'&&<><p>{t('快速通道需要本机证书。可跳过并使用较慢的备用通道。仅在同意后写入当前用户的信任库，配置后请完全退出并重开 Steam。','Fast mode requires local trust. You may skip this step. Restart Steam after setup.')}</p>
 <button disabled={locked||service?.httpsState==='port_occupied'||service?.httpsState==='starting'} onClick={()=>run(async()=>{
  await invoke('configure_local_https');await refresh();notify(t('证书检查完成，请重新检查通道并重启 Steam。','Recheck HTTPS and restart Steam.'))
 })}>{t('配置或续期本机 HTTPS','Configure or renew local HTTPS')}</button></>}
 <Row label={t('游戏插件','Plugin')}><Dot ok={ready}>{label(p!.status)}</Dot></Row>
 <Row label={t('已保存配置','Saved settings')}><Dot ok={saved}>{saved?t('读取一致','Verified'):t('待核验','Unverified')}</Dot></Row>
 <Row label={t('主引擎','Primary')+' · '+names[o!.engine||engine!]}><Dot ok={connection?.ok}>{!o?.configured?t('未配置密钥','Missing key'):!connection?t('未测试','Untested'):connection.pending?'检测中':connection.ok?t('测试通过','Passed'):reason}</Dot></Row>
 <div className="actions"><button disabled={locked||!o?.configured||connection?.pending} onClick={test}>{busy?t('检查中…','Checking…'):t('测试主引擎','Test primary')}</button><small>{engine==='bing'?t('发送一条免费测试短句。','Send a free test.'):t('发送一条测试短句，按引擎规则可能计费。','One test message. Charges may apply.')}</small></div>
 {issue&&<p className="warn">{issue}</p>}</Box>}
 </div></main>
 <div className="wizardbar actions">{step>0&&<button disabled={locked} onClick={()=>next(step-1)}>{t('上一步','Back')}</button>}
 {step===4&&<button className="ghost" disabled={locked} onClick={()=>next(5)}>跳过此步骤</button>}
 {step<6&&step!==4&&<button className="ghost" disabled={locked} onClick={()=>next(6)}>{t('稍后设置','Set up later')}</button>}
 <button className="primary push" disabled={locked} onClick={()=>next(step+1)}>{step===6?t('进入灵语','Open Lingua'):step===2&&ready?t('跳过安装','Skip installation'):step===5&&problems?t('保留待办并继续','Continue with pending items'):step===5?t('完成','Finish'):t('下一步','Next')}<I n="arrow"/></button>
 </div></div></div>
}
