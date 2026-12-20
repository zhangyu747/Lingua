import type {Day,RangeId,Statistics} from './contracts'
import {t,fmt,ms,rate,Box} from './ui'
const ranges: [RangeId,string][]=[['today',t('今日','Today')],['yesterday',t('昨日','Yesterday')],['7d',t('近 7 天','7 days')],['30d',t('近 30 天','30 days')],['all',t('累计','All time')]]
type Metric='translations'|'averageMs'|'successRate'|'tokens'
const metrics:[Metric,string][]=[['translations',t('翻译次数','Translations')],['successRate',t('成功率','Success')],['averageMs',t('平均延迟','Avg latency')],['tokens',t('Token 消耗','Tokens')]]
const format=(k:Metric,v:number|null)=>v==null?'—':k==='successRate'?rate(v):k==='averageMs'?ms(v):fmt(v)
function Plot({days,k,title}:{days:Day[];k:Metric;title:string}){
 const bars=k==='tokens'||k==='translations'
 const max=k==='successRate'?1:days.reduce((n,d)=>Math.max(n,d[k]||0),1)
 const count=days.length, w=Math.max(320,count*11), dx=w/count
 const x=(i:number)=>(i+.5)*dx,y=(v:number)=>78-v*67/max
 const latest=days.at(-1)
 return <figure><figcaption>{title}<strong>{latest?.date.slice(5)}　{latest&&format(k,latest[k])}</strong></figcaption>
 <div className="plot">{days.every(d=>d[k]==null)?<small>{t('暂无数据','No data')}</small>:
 <svg style={{minWidth:count*10}} width="100%" viewBox={'0 0 '+w+' 85'} preserveAspectRatio="none" role="img" aria-label={title}>
 {[11,44,78].map(i=><path key={i} d={'M0 '+i+'H'+w} stroke="var(--faint)"/>)}
 {days.map((d,i)=>{
   const v=d[k],prev=days[i-1]?.[k]
   return <g key={d.date} fill={bars?'var(--gold)':'var(--ok)'}>
   {v!=null&&(bars?<rect x={x(i)-Math.min(dx*.29,18)} y={y(v)} width={Math.min(dx*.58,36)} height={78-y(v)}/>:<>
   {prev!=null&&<line x1={x(i-1)} y1={y(prev)} x2={x(i)} y2={y(v)} stroke="var(--ok)" strokeWidth="1.7"/>}
   <circle cx={x(i)} cy={y(v)} r="3"/></>)}
   <rect x={dx*i} width={dx} height="84" fill="transparent"><title>{d.date+' · '+format(k,v)}</title></rect></g>
 })}</svg>}</div>
 <small>{days[0]?.date}<span>{count>1?latest?.date:''}</span></small></figure>
}
export function Period({range,select}:{range:RangeId;select:(id:RangeId)=>void}){
 return <div className="actions period">{ranges.map(([id,title])=><button key={id} aria-pressed={range===id} onClick={()=>select(id)}>{title}</button>)}<small className="push">{t('北京时间','Beijing')} · UTC+8</small></div>
}
export function Trends({data:d}:{data:Statistics}){
 const days=d.series||[]
 if(!days.length)return null
 if(days.length===1)return <Box icon="chart" title={days[0].date+' · '+t('当日详情','Daily details')}>
 <div className="actions">{metrics.map(([k,title])=><span key={k}>{title}　<strong>{format(k,days[0][k])}</strong></span>)}</div>
 <p>{t('选择近 7 天、近 30 天或累计，查看每日趋势。','Choose 7 days, 30 days or all time to view trends.')}</p></Box>
 return <Box icon="chart" title={t('每日趋势','Daily trends')}>
 <div className="grid trends">{metrics.map(([k,title])=><Plot key={k} days={days} k={k} title={title}/>)}</div>
 <details><summary>{t('每日明细','Daily values')}</summary><div className="daylist"><div><b>{t("日期","Date")}</b>{metrics.map(([k,title])=><span key={k}>{title}</span>)}</div>
 {days.slice().reverse().map(day=><div key={day.date}><b>{day.date}</b>{metrics.map(([k,title])=><span key={k} title={title}>{format(k,day[k])}</span>)}</div>)}</div></details>
 </Box>
}
