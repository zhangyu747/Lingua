import {useEffect,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {client} from './client'
import type {Startup} from './contracts'
import {Box,Row,Modal,t,useJob} from './ui'
export function Management({live,serviceLabel,setup}:{live:boolean;serviceLabel:string;setup:()=>void}){
 const [status,S]=useState<Startup>(),[action,A]=useState<'cache'|'stats'|'prune'>(),{busy,run,notify}=useJob()
 const update=(patch:Partial<Startup>={})=>run(async()=>{
  if(!client.mock) S(await invoke<Startup>('startup_settings',patch))
  else S({...{login:false,autoService:true,preview:true,conflict:false},...status,...patch})
 },Object.keys(patch).length?t('启动设置已保存','Startup settings saved'):undefined)
 useEffect(()=>{void update()},[])
 const toggle=(key:'login'|'autoService')=><button type="button" role="switch" className="toggle" aria-checked={!!status?.[key]} disabled={busy||!status||(key==='login'&&status.conflict)} onClick={()=>void update({[key]:!status?.[key]})}>{status?(status[key]?t('已开启','On'):t('已关闭','Off')):'—'}<i/></button>
 const [cache,B]=useState<{entries:number,bytes:number,expired:number}>()
 useEffect(()=>{if(live&&!action)client.rpc('cache.status',{}).then(B).catch(()=>B(undefined))},[live,action])
 const reset=action==='stats'
 const label=action==='prune'?'清理临时数据':reset?t('重置翻译统计','Reset statistics'):t('清除翻译缓存','Clear cache')
 const confirm=()=>run(async()=>{
  if(reset){await client.rpc('stats.reset',{confirmed:true});notify(t('已重置全部翻译统计','Statistics reset'))}
  else{const r=await client.rpc(action==='prune'?'cache.prune':'cache.clear',{confirmed:true});notify(t('已清除缓存条数 · ','Entries cleared · ')+r.cleared)}
  A(undefined)
 })
 return <>
 <Box title={t('启动管理','Startup')} icon="play">
 <Row label={t('开机自动启动灵语','Start Lingua on sign-in')}>{toggle('login')}</Row>
 <p>{t('登录 Windows 后自动在托盘运行。','Start in the tray after Windows sign-in.')}</p>
 {status?.conflict&&<p className="warn">{t('登录项已被其他版本占用，未修改。','Another version owns the entry.')}</p>}
 {status?.preview&&<p>{t('预览环境使用独立测试项，不影响正式登录启动。','Preview uses an isolated test key.')}</p>}
 <Row label={t('自动启动翻译服务','Start translation service')}>{toggle('autoService')}</Row>
 <p>{t('下次打开灵语时生效，不改变当前服务状态。','Applies next launch. Current service is unaffected.')}</p>
 {!status&&!busy&&<button onClick={()=>update()}>{t('重试','Retry')}</button>}
 <p>{t('证书缺失或到期时，可重新运行向导，在「运行测试」中配置或续期。','For certificate setup or renewal, reopen the wizard and go to Checks.')}</p>
 <Row label={t('首次启动向导','Setup assistant')}><button onClick={setup}>{t('重新运行向导','Run setup again')}</button></Row>
 {localStorage.getItem('setupPending')&&<details><summary>{t('上次向导记录','Previous setup')}</summary><p>{t('上次有项目未完成核验。可重新运行向导查看当前结果。','Some checks were incomplete. Run setup again to check them now.')}</p></details>}
 </Box>
 <Box title={t('数据管理','Data management')} icon="gear">
 <p>{serviceLabel} · {live&&cache?cache.entries+' 条翻译缓存 · 约 '+cache.bytes+' 字节 · 已过期 '+cache.expired+' 条':'缓存占用未知'}</p>
 <Row label="临时数据 · 仅过期缓存"><button disabled={!live||busy} onClick={()=>A('prune')}>清理临时数据</button></Row>
 <Row label={t('本次运行的翻译缓存','In-memory translations')}><button disabled={!live||busy} onClick={()=>A('cache')}>{t('清除翻译缓存','Clear cache')}</button></Row>
 <p>{t('释放本地缓存占用的内存，保留历史统计。','Release memory without affecting statistics.')}</p>
 <Row label={t('全部日期与累计数据','All daily and lifetime data')}><button className="danger" disabled={!live||busy} onClick={()=>A('stats')}>{t('重置翻译统计','Reset statistics')}</button></Row>
 <p>{live?t('以上操作均保留配置、词库与游戏插件。','Settings, glossary and plugin are retained.'):t('请先在首页启动翻译服务。','Start the service first.')}</p></Box>
 {action&&<Modal title={label} close={()=>{if(!busy)A(undefined)}}>
 <p className={reset?'warn':''}>{action==='prune'?'只移除已过期的翻译缓存。统计、密钥、配置和词库均保留。':reset?t('全部每日和累计翻译统计将被清除，重置后无法恢复。已有翻译缓存会保留。','All statistics will be erased permanently. Cache is retained.'):t('确定清除内存中的翻译缓存？下次翻译相同内容时可能重新调用 API。历史统计不变。','Clear translations from memory? Future requests may use the API again. Statistics stay intact.')}</p>
 <div className="actions"><button autoFocus disabled={busy} onClick={()=>A(undefined)}>{t('取消','Cancel')}</button><button className="danger push" disabled={busy||!live} onClick={confirm}>{t('确认','Confirm ')}{label}</button></div></Modal>}
 </>
}
