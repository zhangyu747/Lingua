import {autoCheck} from './Updates'
import {useState,useEffect,useRef,useCallback,useContext} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {client} from './client'
import type {Overview,Statistics,ServiceStatus,ServiceAction,Config} from './contracts'
import {I,Box,Row,Dot,Alert,Notice,t,fmt,ms,names,useJob} from './ui'
import type {Glyph} from './ui'
import {Wizard} from './Wizard'
import type {RangeId} from './contracts'
import {Speech} from './Speech'
import {Translation} from './Translation'
import {Lexicon} from './Lexicon'
import {Stats,Preferences,About} from './Pages'
import {PluginPanel,label} from './PluginPanel'
import {getCurrentWindow} from '@tauri-apps/api/window'

function WindowControls(){
 const [maximized,setMaximized]=useState(false)
 const notify=useContext(Notice)
 useEffect(()=>{
   if(client.mock)return
   const win=getCurrentWindow()
   let active=true
   const sync=()=>win.isMaximized().then(value=>{if(active)setMaximized(value)})
   void sync()
   const off=win.onResized(sync)
   return ()=>{active=false;void off.then(unlisten=>unlisten())}
 },[])
 if(client.mock)return null
 const win=getCurrentWindow()
 const act=(command:()=>Promise<void>)=>void command().catch(()=>notify(t('窗口操作失败','Window action failed'),true))
 const toggle=maximized?t('还原','Restore'):t('最大化','Maximize')
 return <div className="win-controls">
   <button title={t('最小化','Minimize')} aria-label={t('最小化','Minimize')} onClick={()=>act(()=>win.minimize())}><svg viewBox="0 0 16 16"><path d="M2 8.5h12"/></svg></button>
   <button title={toggle} aria-label={toggle} onClick={()=>act(()=>win.toggleMaximize())}><svg viewBox="0 0 16 16"><path d={maximized?'M5.5 4V2.5h8v8H12M2.5 5.5h8v8h-8Z':'M2.5 2.5h11v11h-11Z'}/></svg></button>
   <button title={t('关闭','Close')} aria-label={t('关闭','Close')} onClick={()=>act(()=>win.close())}><svg viewBox="0 0 16 16"><path d="m3 3 10 10M3 13 13 3"/></svg></button>
 </div>
}
const nav:[Glyph,string,string][]=[['home','首页','Overview'],['translate','翻译设置','Translation'],['book','术语词库','Glossary'],['chart','翻译统计','Statistics'],['box','插件管理','Game plugin'],['gear','软件设置','Preferences'],['info','关于灵语','About'],['signal','语音识别','Voice input']]
export function App(){
 useEffect(autoCheck,[])
 const [notice,set]=useState<{message:string;bad:boolean}>()
 const timer=useRef(0)
 const notify=useCallback((message:string,bad=false)=>{set({message,bad});clearTimeout(timer.current);timer.current=window.setTimeout(()=>set(undefined),bad?9000:5200)},[])
 return <Notice.Provider value={notify}><Alert.Provider value={notice?.bad?notice.message:""}><Shell/></Alert.Provider>{notice&&<button role="status" className={'notice '+(notice.bad?'bad':'')} onClick={()=>set(undefined)}>{notice.message}<I n="close"/></button>}</Notice.Provider>
}
function Shell(){
 const [wizard,W]=useState(()=>localStorage.getItem('setup09')!=='done')
 const [range,R]=useState<RangeId>('today'),period=useRef(range)
 const [page,go]=useState(0),[service,S]=useState<ServiceStatus>(),[overview,O]=useState<Overview>(),[stats,T]=useState<Statistics>(),[cfg,C]=useState<Config>()
 const [fault,F]=useState(''),[loading,L]=useState(false),{busy,run,notify}=useJob()
 const synced=useRef(0), syncing=useRef(0), seq=useRef(0), last=useRef(0), pid=useRef<number|null>(null), pos=useRef(0)
 pos.current=page
 const load=useCallback(async(full=true,manual=false)=>{
  const id=++seq.current
  if(full){syncing.current=id;L(true)}
  try{
   const query=pos.current===3?{range:period.current,series:true}:{}
   const s=await client.service('status')
   if(seq.current!==id)return
   S(s)
   if(s.state!=='running'){O(undefined);C(undefined);T(undefined);pid.current=null;F(s.error?.message||'');return}
   if(full||pid.current!==s.pid||Date.now()-last.current>90000){
    const [cfg,stat,ov]=await Promise.all([client.rpc('config.get',{}),client.rpc('stats.get',query),client.rpc('system.overview',{})])
    if(seq.current!==id)return
    synced.current=id;O(ov);C(cfg);T(stat);pid.current=s.pid;last.current=Date.now()
   }else if([0,3].includes(pos.current)){const stat=await client.rpc('stats.get',query);if(seq.current===id)T(stat)}
   if(seq.current===id){F('');if(manual)notify(t('状态已刷新','Status refreshed'))}
  }catch{if(id===seq.current){F(t('无法读取服务状态，请重新检测','Status unavailable. Refresh to retry.'));pid.current=null;O(undefined);C(undefined);T(undefined)}}
  finally{if(syncing.current===id)syncing.current=0;if(id===seq.current)L(false)}
 },[])
 useEffect(()=>{
  document.documentElement.dataset.theme=localStorage.getItem('theme')||'dark'
  if(!client.mock)void invoke('set_close_action',{exit:localStorage.getItem('exit')==='1'}).catch(()=>notify(t('窗口行为同步失败','Close action unavailable'),true))
  void load()
  let timer=0
  const refresh=()=>{const observed=seq.current;clearTimeout(timer);timer=window.setTimeout(()=>{if(synced.current<=observed&&syncing.current<=observed)void load()},220)}
  const focus=()=>{if(document.visibilityState==='visible'&&Date.now()-last.current>20000)refresh()}
  let disposed=false
  const id=setInterval(async()=>{
   if(document.hidden||syncing.current)return
   const before=seq.current
   if(!client.mock){
    const win=getCurrentWindow()
    if(!await win.isVisible().catch(()=>true)||await win.isMinimized().catch(()=>false))return
   }
   if(!disposed&&before===seq.current)void load(false)
  },12000)
  const sub=client.onChange(ev=>{if(!ev.startsWith('lexicon.'))refresh()})
  window.addEventListener('focus',focus)
  return()=>{disposed=true;void sub.then(fn=>fn());clearTimeout(timer);clearInterval(id);window.removeEventListener('focus',focus)}
 },[load,notify])
 const live=service?.state==='running', plugin=overview?.plugin
 const action=(a:ServiceAction)=>run(async()=>{const next=await client.service(a);S(next);await load();if(next.error)throw next.error;notify(next.managed?t('翻译服务已启动','Service started'):t('翻译服务已停止','Service stopped'))})
 const title=nav[page],state=!service?t('检测中','Checking'):live?t('服务运行中','Online'):service.state==='stopped'?t('服务已停止','Stopped'):t('服务异常','Unavailable')
 useEffect(()=>{
   if(!live||!Object.values(overview?.connections||{}).some(x=>x?.pending))return
   const timer=setTimeout(()=>void load(),800)
   return ()=>clearTimeout(timer)
 },[overview,live,load])
 const test=(id:Config['primary'])=>{
   const result=overview?.connections?.[id], c=cfg?.providers.find(x=>x.id===id)
   if(c?.requiresKey&&!c.hasApiKey)return <Dot>尚未配置</Dot>
   if(!result)return <Dot>尚未测试</Dot>
   if(result.pending)return <Dot>检测中</Dot>
   const reason=({test_timeout:'请求超时',auth_failed:'凭证或权限错误',rate_limit:'请求限流或额度不足',credentials_missing:'缺少密钥'} as Record<string,string>)[result.code||'']||'请检查网络、密钥、模型或额度'
   return <span title={new Date(result.at).toLocaleString()}><Dot ok={result.ok}>{result.ok?'已连接 · '+result.elapsedMs+' ms':'连接失败'}</Dot> <small>{new Date(result.at).toLocaleTimeString()}</small>{!result.ok&&<div><small>{reason}</small></div>}</span>
 }
 const ai=cfg?.providers.find(x=>x.id==='openai')
 const deep=/^https:\/\/api\.deepseek\.com(\/|$)/i.test(ai?.baseUrl||'')
 const ready=plugin?.status==='ready'
 const navigate=(i:number)=>{if(i===page)return;pos.current=i;go(i);document.querySelector('main')?.scrollTo(0,0);if(i===0||i===3)T(undefined);if([0,3,4].includes(i))void load(i!==3&&Date.now()-last.current>8000)}
 if(wizard)return <Wizard service={service} overview={overview} config={cfg} fault={fault} start={()=>action('start')} refresh={load} controls={<WindowControls/>} finish={()=>{W(false);go(0);pos.current=0;void load()}}/>
 const navButton=(i:number)=><button key={i} className={page===i?'active':''} onClick={()=>navigate(i)} aria-current={page===i?'page':undefined}><I n={nav[i][0]} size={19}/>{t(nav[i][1],nav[i][2])}</button>
 return <div className="shell">
 <aside><div className="brand" data-tauri-drag-region="deep"><div className="mark"/><div><b>灵语</b><small>LINGUA</small></div></div><div className="orn"/>
 <nav>{[0,1,7,2,3,4].map(navButton)}</nav>
 <div className="grow"/><div className="sideart"/><nav>{[5,6].map(navButton)}</nav>
 <footer><Dot ok={service?live:null}>{state}</Dot><small>v{overview?.version||'1.2.1'}</small></footer></aside>
 <div className="workspace"><header data-tauri-drag-region="deep"><h1>{t(title[1],title[2])}</h1><span className="kicker">{title[2].toUpperCase()}</span><div className="rule"/>{client.mock?<b>MOCK</b>:service&&!service.gamePortMode?<small>{t('独立预览','Preview')}</small>:null}
 <button className="ghost" disabled={loading} onClick={()=>void load(true,true)}><I n="sync"/>{loading?t('检测中','Checking'):t('刷新','Refresh')}</button><WindowControls/></header><main><div className="content">
 {fault&&<p className="warn">{fault}</p>}
 {page===0?<><div className="hero"><div className="frame"/><div className="cap"><span className={'light '+(live?'on':'')}/>{t('翻译服务','TRANSLATION SERVICE')}</div>
 <h2>{live?t('翻译服务运行中','Translation online'):state}</h2>
 <div className="sub">{!live?t('启动服务后即可连接游戏','Start the service to connect'):overview?.configured?t('当前引擎','Engine')+'   '+names[overview.engine!]+'　·　'+(overview.parallel?t('双引擎并行','Parallel'):t('顺序回退','Sequential')):overview?(overview.engine?names[overview.engine]+' · ':'')+t('请配置主引擎','Configure the primary engine'):t('正在读取设置…','Reading settings…')}</div>
 <div className="actions"><button disabled={!service||busy} className="primary" onClick={()=>action(live?'stop':'start')}><I n={live?'stop':'play'} size={16}/>{live?t('停止服务','Stop'):t('启动服务','Start')}</button>
 {live&&<button disabled={busy} onClick={()=>action('restart')}><I n="sync" size={16}/>{t('重启服务','Restart')}</button>}</div></div>
 <div className="metrics"><div><I n="send"/>{t('今日翻译','Today')}<b>{fmt(stats?.today)}</b></div><div><I n="clock"/>{t('最近延迟','Last latency')}<b>{ms(stats?.latency.lastMs)}</b></div><div><I n="signal"/>{t('翻译成功率','Success rate')}<b>{stats?.successRate==null?'—':fmt(stats.successRate*100)+'%'}</b></div><button className="ghost" onClick={()=>navigate(3)}>{t('查看统计','Statistics')}<I n="arrow"/></button></div>
 <div className="grid"><Box title={t('翻译引擎','Engines')} icon="bolt" extra={<button className="ghost" onClick={()=>navigate(1)}>{t('设置','Edit')}<I n="arrow" size={15}/></button>}>
 {cfg&&[cfg.primary,...cfg.fallbacks].map((id,i)=><Row key={id} label={(i?'备用 '+i:'主引擎')+' · '+(id==='openai'&&deep?'DeepSeek':names[id])}>{test(id)}</Row>)}
 {cfg&&<><Row label="启动服务时自动测试翻译引擎"><button className="toggle" role="switch" aria-label="启动服务时自动测试翻译引擎" aria-checked={!!cfg.autoTest} disabled={busy} onClick={()=>void run(async()=>{C(await client.rpc('config.save',{autoTest:!cfg.autoTest}));await load()},'检测设置已保存')}>{cfg.autoTest?'已开启':'已关闭'}<i/></button></Row>
 <small>仅检查连通性，每个启用的引擎发送一个短句，可能计费。</small></>}
 <Row label={t('本地加密通道','Local HTTPS')}><Dot ok={live?service?.httpsState==='running':null}>{!live?'—':service?.httpsState==='running'?t('已连接','Connected'):t('未就绪','Unavailable')}</Dot></Row>
 </Box><Box title={t('游戏环境','Game environment')} icon="monitor" extra={<button className="ghost" onClick={()=>navigate(4)}>{t('管理','Manage')}<I n="arrow" size={15}/></button>}>
 <Row label="Steam"><Dot ok={plugin?!!plugin.steamPath:null}>{!plugin?'—':!plugin.steamPath?t('未找到','Not found'):plugin.steamRunning?t('运行中','Running'):t('已检测','Detected')}</Dot></Row>
 <Row label="Deadlock"><Dot ok={plugin?!!plugin.gamePath:null}>{!plugin?'—':!plugin.gamePath?t('未找到','Not found'):plugin.running==null?t('进程未知','Unknown'):plugin.running?t('运行中','Running'):t('已安装 · 未运行','Installed · Idle')}</Dot></Row>
 <Row label={t('游戏插件','Game plugin')}><Dot ok={plugin?ready:null}>{!plugin?'—':ready?t('静态检查正常','Checks passed'):label(plugin.status)}</Dot></Row></Box></div></>:
 page===5?<Preferences live={live} serviceLabel={state} setup={()=>W(true)}/>:page===6?<About/>:live&&page===3&&!stats&&!fault?<p>{t('正在读取统计…','Reading stats…')}</p>:(!live||!overview||!cfg||!stats)?<div className="box empty">{loading?t('正在加载…','Loading…'):t('服务未就绪，请返回首页检查服务','Check the service on Overview')}<button onClick={()=>navigate(0)}>{t('返回首页','Overview')}</button></div>:
 page===7?<Speech config={cfg} refresh={load}/>:page===1?<Translation config={cfg} refresh={load}/>:page===2?<Lexicon/>:page===3?<Stats data={stats} config={cfg} range={range} select={r=>{period.current=r;R(r);void load(false)}}/>:<PluginPanel key={plugin?.gamePath} initial={overview}/>}
 </div></main></div></div>
}
