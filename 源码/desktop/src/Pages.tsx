import {Updates} from './Updates'
import {Trends,Period} from './Trends'
import {Management} from './Management'
import type {RangeId} from './contracts'
import {useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {client} from './client'
import type {Config,Statistics} from './contracts'
import {I,Box,Row,Modal,Field,fmt,ms,names,rate,t,lang,useJob} from './ui'
import license from '../../LICENSE?raw'
import notices from './notices.txt?raw'
export function Stats({data:d,config:c,range,select}:{data:Statistics;config:Config;range:RangeId;select:(r:RangeId)=>void}){
const [model,M]=useState(''),{busy,run}=useJob(),price=c.pricing.models[model]
const setPrice=(f:HTMLFormElement)=>run(async()=>{
 const a=new FormData(f),get=(k:string)=>Number(a.get(k))
 await client.rpc('config.save',{pricing:{currency:String(a.get('currency')),models:{...c.pricing.models,[model]:{inputPerMillion:get('in'),outputPerMillion:get('out'),cachedInputPerMillion:a.get('cache')?get('cache'):undefined}}}});M('')},t('单价已更新','Pricing saved'))
const unknown=!!d.series?.length&&d.series.every(p=>p.translations==null)&&range!=='all'
const partial=!!d.countOnly&&!d.measured
return <>
 <Period range={range} select={select}/>
 {d.range!==range?<p>{t('正在加载…','Loading…')}</p>:<>
 {d.storageError&&<p className="warn">{t('统计文件读写异常','Statistics storage error')} · {d.storageError}</p>}
 {!!(d.legacyRequests||d.countOnly||d.unknownDays)&&<p>{t('旧版只保留累计和单日次数。缺失日期为未知，趋势与明细仅含已记录数据。','Legacy dates may be unknown. Trends use recorded data only.')} {!!d.countOnly&&t('仅有次数的旧记录 · ','Count only · ')+d.countOnly} {!!d.legacyRequests&&t('旧版累计 · ','Legacy total · ')+d.legacyRequests}</p>}
 {unknown&&<p className="warn">{t('此时间段暂无可核实的每日记录。','No dated records available.')}</p>}
 <div className="metrics"><div>{t('翻译次数','Translations')}<b>{unknown?'—':fmt(d.translations)}</b></div><div>{t('成功率','Success')}<b>{rate(d.successRate)}</b></div><div>{t('平均延迟','Avg latency')}<b>{ms(d.latency.averageMs)}</b></div><div>P95<b>{ms(d.latency.p95Ms)}</b></div></div>
 {!unknown&&<Trends data={d}/>}
 {partial&&<p>{t('此范围只有旧版次数，其他指标未知。','Only legacy counts available.')}</p>}
 {!unknown&&!partial&&<><p>{t('成功','Success')} {d.successes}　·　{t('失败','Failed')} {d.failures}　·　{t('延迟样本','Latency samples')} {d.latency.samples}</p>

 <Box title={t('引擎表现','Engine performance')} icon="signal" extra={<small>{t('自 ','Since ')}{new Date(d.since).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'})}</small>}>
 <div className="engine head">{[t('引擎','Engine'),t('请求','Calls'),t('成功','Success'),t('失败','Failed'),t('成功率','Rate'),t('采用','Used'),t('近期平均','Recent avg')].map(x=><span key={x}>{x}</span>)}</div>
 {Array.from(new Set(['deepseek','bing',...Object.keys(d.engines)])).map(k=>{const key=k as keyof typeof d.engines,r=d.engines[key];return <div className="engine" key={k}><strong>{names[key]||key}</strong><span>{fmt(r?.requests??0)}</span><span>{fmt(r?.success??0)}</span><span>{fmt(r?.failure??0)}</span><span>{rate(r?.successRate)}</span><span>{fmt(r?.selected??0)}</span><span>{ms(r?.last20AverageMs)}</span></div>})}
 {Object.entries(d.engines).map(([key,e])=>e?.canceled?<small key={key}>{key} · {t('已取消','Canceled')} {e.canceled}　</small>:null)}
 {!d.translations&&<p>{t('暂无翻译记录。实际翻译后将自动统计。','No translation history yet.')}</p>}</Box>
 <div className="grid"><Box title={t('处理效率','Processing')} icon="chart"><Row label={t('备用引擎采用','Fallbacks')}>{d.fallbacks}</Row><Row label={t('缓存命中','Cache hits')}>{d.cache.hits}</Row><Row label={t('缓存命中率','Cache hit rate')}>{rate(d.cache.hitRate)}</Row><Row label={t('重复请求合并','Coalesced')}>{d.coalesced}</Row><Row label={t('长文本压缩','Compressed')}>{d.longText.compressions}</Row><Row label={t('超长拒绝','Overflow')}>{d.longText.overflowFailures}</Row></Box>
 <Box title={t('用量与费用','Usage & cost')} icon="bolt">{!d.usage.length&&<p>{t('暂无引擎返回的 Token 数据','No token usage reported.')}</p>}
 {d.usage.map(r=><div key={r.model}><Row label={r.model}><button className="ghost" onClick={()=>M(r.model)}>{t('设置单价','Pricing')}</button></Row><Row label={t('输入 / 输出 Token','Input / output tokens')}>{fmt(r.inputTokens)} / {fmt(r.outputTokens)}</Row><Row label={t('总 Token','Total tokens')}>{fmt(r.totalTokens)}</Row></div>)}
 {d.cost.estimate!=null&&<Row label={t('预估费用','Estimated cost')}>{d.cost.currency+' '+d.cost.estimate.toFixed(6)}</Row>}
 <p>{t('仅统计引擎返回的用量，费用仅覆盖已计价请求。','Reported usage only. Estimates cover priced responses only.')}</p></Box></div>
 </>} </>}
 {model&&<Modal title={model+' · '+t('每百万 Token 单价','Per million tokens')} close={()=>M('')}><form onSubmit={e=>{e.preventDefault();void setPrice(e.currentTarget)}}><Field title={t('全局币种','Currency')}><input required name="currency" pattern="[A-Z]{3}" defaultValue={c.pricing.currency} readOnly={Object.keys(c.pricing.models).length>0}/></Field>{['in','out','cache'].map((k,i)=><Field key={k} title={[t('输入','Input'),t('输出','Output'),t('缓存输入（可选）','Cached input (optional)')][i]}><input name={k} type="number" step="any" min="0" required={i<2} defaultValue={[price?.inputPerMillion,price?.outputPerMillion,price?.cachedInputPerMillion][i]}/></Field>)}<button disabled={busy} className="primary">{t('保存','Save')}</button></form></Modal>}</>
}
export function Preferences({live,setup}:{live:boolean;setup:()=>void}){
 const {busy,run,notify}=useJob(),[exit,X]=useState(localStorage.getItem('exit')==='1'),[theme,T]=useState(localStorage.getItem('theme')||'dark')
 return <><Box title={t('外观与语言','Appearance')} icon="eye">
 <Row label={t('主题','Theme')}><div className="choices">{['dark','light','system'].map((v,i)=><button key={v} aria-pressed={theme===v} onClick={()=>{T(v);localStorage.setItem('theme',v);document.documentElement.dataset.theme=v}}>{[t('墨绿','Ink'),t('羊皮纸','Parchment'),t('跟随系统','System')][i]}</button>)}</div></Row>
 <Row label={t('界面语言','Language')}><select value={lang} onChange={e=>{localStorage.setItem('language',e.target.value);location.reload()}}><option value="zh">简体中文</option><option value="en">English</option></select></Row></Box>
 <Management live={live} setup={setup}/>
 <Updates/>
 <Box title={t('窗口与托盘','Window & tray')} icon="monitor">
 <Row label={t('关闭窗口时','When closing')}><select value={exit?'1':'0'} disabled={busy} onChange={e=>{const v=e.target.value;void run(async()=>{await invoke('set_close_action',{exit:v==='1'});localStorage.setItem('exit',v);X(v==='1')},t('已保存','Saved'))}}><option value="0">{t('最小化到系统托盘','Minimize to tray')}</option><option value="1">{t('完全退出并停止服务','Quit and stop service')}</option></select></Row>
 <p>{t('单击托盘图标打开灵语，右键可完全退出。退出后游戏翻译会停止。','Click the tray icon to open Lingua. Right-click to quit and stop translation.')}</p></Box>
 <Box title={t('诊断与管理','Diagnostics')} icon="signal"><Row label={t('本地诊断报告','Local report')}><button disabled={!live||busy} onClick={()=>run(async()=>notify(t('已导出至 ','Saved to ')+await client.exportDiagnostics()))}><I n="download"/>{t('导出诊断','Export')}</button></Row>
 <p>{t('包含状态、统计和最近的错误代码。排除密钥与聊天内容，仅保存到下载目录。','Contains status, metrics and error codes. No credentials or chat text. Saved locally to Downloads.')}</p>
 <Row label={t('软件版本','Version')}>Lingua v1.0.0</Row></Box></>
}
export function About(){
 const [doc,D]=useState(''),{run}=useJob()
 return <><div className="about hero"><div className="frame"/><div className="mark"/><div><h2>灵语 Lingua</h2><span>Lingua v1.0.0　 /　WINDOWS</span><p>{t('让交流跨越语言的边界。','Beyond language barriers.')}</p></div></div>
 <Box title={t('项目与授权','Project & licensing')} icon="book"><p>{t('灵语是一款为 Deadlock 玩家打造的实时聊天翻译工具。基于 c1375rick 的 BabelTower v1.2.5 独立开发，与 Valve 及上游项目无官方隶属关系。','Real-time Deadlock chat translation, independently derived from BabelTower v1.2.5 by c1375rick. Unaffiliated with Valve or the upstream project.')}</p>
 <Row label={t('上游项目','Upstream')}><button className="ghost" onClick={()=>run(()=>invoke('open_source'))}>c1375rick / BabelTower <I n="out"/></button></Row>
 <Row label={t('开源许可证','License')}><button onClick={()=>D(license)}>GNU GPL v3</button></Row>
 <Row label={t('版权与第三方依赖','Credits & dependencies')}><button onClick={()=>D(notices)}>{t('查看声明','View notices')}</button></Row></Box>
 {doc&&<Modal title={t('许可声明','License notices')} close={()=>D('')}><pre>{doc}</pre></Modal>}</>
}
