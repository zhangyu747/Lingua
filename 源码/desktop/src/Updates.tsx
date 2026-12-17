import {useSyncExternalStore} from 'react'
import {Channel,invoke,isTauri} from '@tauri-apps/api/core'
import {Box,Row,t} from './ui'

type Offer={version:string;notes?:string}
type Status={auto:boolean;last:string;message:string;offer?:Offer;busy?:'check'|'download';bytes?:number;total?:number}
const errors:Record<string,string>={
 disabled:'尚未配置正式更新源',config:'更新源配置无效',network:'无法连接更新源，请检查网络后重试',
 metadata:'更新信息无效或缺少签名',game:'请先退出 Deadlock 后再更新',game_unknown:'无法确认游戏状态，请稍后重试',
 service:'翻译服务状态不可用',download:'下载中断，请重试',signature:'签名或版本验证失败，已拒绝安装',
 cancelled:'已取消下载',install:'安装器启动失败，请重试或手动安装',busy:'已有更新任务正在运行'
}
let state:Status={auto:localStorage.getItem('update.auto')!=='0',last:localStorage.getItem('update.last')||'',message:localStorage.getItem('update.result')||'尚未检查'}
const watchers=new Set<()=>void>()
function subscribe(fn:()=>void){watchers.add(fn);return ()=>{watchers.delete(fn)}}
function change(p:Partial<Status>){state={...state,...p};watchers.forEach(fn=>fn())}
let started=false
export function autoCheck(){
 if(started||!isTauri())return
 started=true
 if(state.auto)void check()
}
async function check(){
 if(state.busy)return
 change({busy:'check',offer:undefined,message:'正在检查更新…'})
 try{
  const offer=await invoke<Offer|null>('check_update')
  change({offer:offer||undefined,message:offer?'发现新版本':'当前已是最新版本'})
 }catch(e){change({message:errors[String(e)]||'检查失败，请稍后重试'})}
 finally{
  const last=new Date().toLocaleString()
  change({busy:undefined,last})
  localStorage.setItem('update.last',last)
  localStorage.setItem('update.result',state.message)
 }
}
async function install(){
 if(state.busy||!state.offer||!confirm('确认下载并安装 Lingua v'+state.offer.version+'？安装时翻译将暂停，完成后灵语会重新启动。'))return
 const version=state.offer.version
 change({busy:'download',message:'正在下载并验证…',bytes:0,total:undefined})
 const progress=new Channel<[number,number|null]>()
 progress.onmessage=([bytes,total])=>change({bytes,total:total||undefined})
 try{await invoke('install_update',{version,progress})}
 catch(e){change({busy:undefined,message:errors[String(e)]||'更新失败，请重试或手动安装'})}
}
const size=(n:number)=>n.toLocaleString()+' B'
export function Updates(){
 const {auto,last,message,busy,offer,bytes=0,total}=useSyncExternalStore(subscribe,()=>state)
 return <Box title={t('软件更新','Software updates')} icon="download">
 <Row label="Lingua v1.1.0"><button disabled={!!busy} onClick={check}>{t('检查更新','Check for updates')}</button></Row>
 <Row label={t('启动时自动检查更新','Check at startup')}><input type="checkbox" checked={auto} onChange={e=>{localStorage.setItem('update.auto',e.target.checked?'1':'0');change({auto:e.target.checked})}}/></Row>
 <p role="status">{message} · {t('最近检查','Last check')} {last||'—'}</p>
 {offer&&<><Row label={t('最新版本','Latest')}>v{offer.version}</Row>
 <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:180,overflowY:'auto'}}>{offer.notes||'未提供更新日志'}</p>
 {busy==='download'?<><progress max={total} value={total?bytes:undefined}/><p>{size(bytes)}{total?' / '+size(total):''}</p>
 <button onClick={()=>invoke('cancel_update')}>取消下载</button></>:<div className="inline">
 <button onClick={install}>立即更新</button><button onClick={()=>change({offer:undefined,message:'已暂缓更新'})}>暂不更新</button></div>}</>}
 </Box>
}
