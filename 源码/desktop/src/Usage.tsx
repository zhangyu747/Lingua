import {useEffect,useState} from 'react'
import {Box,Row} from './ui'
import {client} from './client'
import type {SpeechRpc} from './Speech'
type Charge={name:string,kind:string,provider:string,model:string,calls:number,input:number,output:number,cachedInput:number,durationMs:number,cny:number|null}
type Group={models:Charge[],input:number,output:number,translations:number}
export type Estimates=Record<'today'|'total',Group>
function cost(rows:Charge[]){
 const known=rows.filter(r=>r.cny!=null)
 return known.length?'¥'+known.reduce((a,r)=>a+r.cny!,0).toFixed(6):'—'
}
export function Usage({data}:{data?:Estimates}){
 const [voice,V]=useState<SpeechRpc['voice.usage'][1]>()
 useEffect(()=>{client.rpc('voice.usage',{}).then(V).catch(()=>V(undefined))},[data])
 if(!data)return null
 return <><div className="grid">{(['today','total'] as const).map(k=>{
 const v=voice?.[k],g=data[k]
 return <Box key={k} icon="chart" title={(k==='today'?'今日':'累计')+'用量与估算'}>
 <Row label={'文字翻译 · '+g.translations+' 次'}>{cost(g.models.filter(m=>m.kind==='text'))}</Row>
 <Row label="输入 / 输出 Token">{g.input} / {g.output}</Row>
 <Row label={'语音识别 · '+(v?.count??'—')+' 次'}>{cost(g.models.filter(m=>m.kind==='voice'))}</Row>
 {v&&<><Row label="录音时长 / 平均识别延迟">{(v.durationMs/1000).toFixed(1)} 秒 / {v.averageLatencyMs??'—'} ms</Row>
 <Row label="识别成功率 · 不含取消">{v.success+v.failed?(100*v.success/(v.success+v.failed)).toFixed(1)+'%':'—'}</Row></>}
 {g.models.map(m=><Row key={m.name} label={m.provider+' · '+m.model}><span>{m.calls} 次 · {m.kind==='text'?m.input+'/'+m.output+' Token · 缓存 '+m.cachedInput:(m.durationMs/1000).toFixed(1)+' 秒'} · {cost([m])}</span></Row>)}
 </Box>})}</div><p>仅汇总有用量和单价的请求，缺失显示 — 。参考价格，仅用于费用估算，不代表服务商实际账单。</p></>
}
