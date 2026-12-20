import {useState,useEffect} from 'react'
import {Box,Row,Field,Modal,useJob} from './ui'
import {client} from './client'
import type {Config} from './contracts'
type Rate={currency:string,unit:string,input?:number,output?:number,cached?:number,price?:number,source?:string,verified?:string}
export type Options={models?:Record<string,Rate>,usdCny?:number,fxDate?:string}
type Settings={enabled:boolean,provider:string,hotkey:string,device:string,presets:string[],aliyunModel:string,customModel:string,baseUrl:string,deepseekModel:string,independentAliyun:boolean,hasVoiceKey:boolean,hasCustomKey:boolean,hasAliyunKey:boolean}
type State={settings:Settings,phase:string,durationMs:number,taskId:string|null,hotkeyActive:boolean}
type Usage={count:number,success:number,failed:number,cancelled:number,durationMs:number,averageLatencyMs:number|null}
type Device={id:string,name:string}
type Cache={entries:number,expired:number,bytes:number}
export interface SpeechRpc{
 'voice.status':[{},State]
 'voice.configure':[Record<string,unknown>,State]
 'voice.usage':[{},Record<'today'|'total',Usage>]
 'voice.devices':[{},Device[]]
 'voice.test':[{confirmUpload:true},{ok:boolean,code:string,latencyMs:number}]
 'voice.cancel':[{taskId:string},{cancelled:boolean}]
 'cache.status':[{},Cache]
 'cache.prune':[{confirmed:true},{cleared:number}]
 'prices.get':[{}, {options:Options}]
 'prices.quote':[{kind:string,provider:string,model:string},{rate:Rate|null}]
}
export function Price({provider,kind,model}:{provider:string,kind:string,model:string}){
 const [rate,R]=useState<Rate|null>(),[open,O]=useState(false),[rev,V]=useState(0),{busy,run,notify}=useJob()
 const name=[provider,kind,model].join('/')
 useEffect(()=>{let active=true;R(undefined);O(false)
 client.rpc('prices.quote',{provider,kind,model}).then(x=>{if(active)R(x.rate)}).catch(()=>{if(active)notify('读取参考价失败',true)})
 return ()=>{active=false}},[name,rev])
 function save(form?:HTMLFormElement){void run(async()=>{
 const {options}=await client.rpc('prices.get',{}),models={...options.models}
 if(!form)delete models[name]
 else{
 const data=new FormData(form),val=(k:string)=>Number(data.get(k))
 models[name]={unit:tokens?'millionTokens':'second',currency:'CNY',...(tokens?{input:val('input'),output:val('output'),cached:data.get('cached')?val('cached'):undefined}:{price:val('price')})}
 }
 await client.rpc('config.save',{reference:{...options,models}});V(v=>v+1)
 },'参考价已更新')}
 const tokens=rate?rate.unit==='millionTokens':kind==='text'
 return <div style={{gridColumn:'1/-1',overflowWrap:'anywhere'}}>
 <div className="actions"><strong>{model}</strong> {rate?rate.currency+' '+(tokens?'每百万 Token · 输入 '+rate.input+' / 输出 '+rate.output+(rate.cached!=null?' / 缓存 '+rate.cached:''):rate.price+' / '+(rate.unit==='hour'?'小时':'秒')):rate===null?'暂无参考价格':'读取中…'}
 <button disabled={busy||rate===undefined} onClick={()=>O(true)}>修改单价</button>{rate?.source==='manual'&&<button disabled={busy} onClick={()=>save()}>恢复参考价</button>}</div>
 <small>{rate&&(rate.source==='manual'?'手动设置':rate.source+' · '+rate.verified)}　参考价格，仅用于费用估算，不代表服务商实际账单。</small>
 {open&&<Modal title={model+' · 人民币 / '+(tokens?'百万 Token':'秒')} close={()=>O(false)}><form onSubmit={e=>{e.preventDefault();save(e.currentTarget)}}>
 {(tokens?['input','output','cached']:['price']).map((k,i)=><Field key={k} title={tokens?['输入','输出','缓存输入（可选）'][i]:'每秒价格'}><input required={i<2} name={k} type="number" min="0" step="any" defaultValue={tokens?(rate?.[k as 'input'|'output'|'cached']):rate?.price!=null?rate.price/(rate.unit==='hour'?3600:1):undefined}/></Field>)}
 <button disabled={busy} className="primary">保存单价</button></form></Modal>}</div>
}
export function Model({value,items,save}:{value:string,items:string[],save:(id:string)=>void}){
 const [draft,D]=useState(value)
 useEffect(()=>D(value),[value])
 return <><Field title="推荐预设"><select value={items.includes(value)?value:''} onChange={e=>save(e.target.value)}><option disabled value="">自定义</option>{items.map(x=><option key={x}>{x}</option>)}</select></Field>
 <Field title="模型 ID · 失焦保存"><input value={draft} onChange={e=>D(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}} onBlur={()=>{const v=draft.trim();D(value);if(v&&v!==value)save(v)}}/></Field></>
}
function Hotkey({value,save}:{value:string,save:(key:string)=>void}){
 const [listening,L]=useState(false),[candidate,C]=useState(''),[warning,W]=useState('')
 useEffect(()=>{
   if(!listening)return
   function capture(e:KeyboardEvent|MouseEvent){
     const keyboard=e instanceof KeyboardEvent
     if(!keyboard&&e.button!==3&&e.button!==4)return
     e.preventDefault();e.stopPropagation()
     if(keyboard&&(e.repeat||/^(Control|Alt|Shift|Meta)/.test(e.code)))return
     if(keyboard&&e.code==='Escape'){L(false);return}
     const k=keyboard?e.code.replace(/^(Key|Digit)/,''):e.button===3?'Mouse4':'Mouse5'
     if(!/^([A-Z0-9]|F([1-9]|1\d|2[0-4])|Space|Mouse[45])$/.test(k)||k==='F12'){
       W('不支持此键或系统保留，请换一个按键');return
     }
     const next=[e.ctrlKey&&'Ctrl',e.altKey&&'Alt',e.shiftKey&&'Shift',e.metaKey&&'Win',k].filter(Boolean).join('+')
     if(/^(Alt\+F4|Win\+([LDER]|Space)|Ctrl\+Space)$/.test(next)){W('系统快捷键，请重新选择');return}
     C(next);W('');L(false)
   }
   const stop=()=>L(false)
   window.addEventListener('blur',stop)
   window.addEventListener('keydown',capture,true);window.addEventListener('mousedown',capture,true)
   return ()=>{window.removeEventListener('blur',stop);window.removeEventListener('keydown',capture,true);window.removeEventListener('mousedown',capture,true)}
 },[listening])
 return <><Row label="录音快捷键">{value}</Row><div className="actions">
 <button onClick={()=>{L(!listening);W('');C('')}}>{listening?'取消绑定':'重新绑定'}</button>
 {listening&&<strong>请按下你想使用的按键</strong>}
 {candidate&&<><strong>{candidate}</strong><button className="primary" onClick={()=>{save(candidate);C('')}}>确认保存</button><button onClick={()=>C('')}>取消</button></>}
</div>
 {warning&&<p role="alert">{warning}</p>}
 <small>游戏聊天框为空时，轻按保留原按键功能，按住约 0.25 秒开始录音。使用组合键时，请在松开主键前保持修饰键。F12 为系统保留键。</small></>
}
export function Speech({config,refresh}:{config:Config,refresh:()=>Promise<void>}){
 const [state,S]=useState<State>(),[devices,D]=useState<Device[]>([]),[probe,P]=useState(''),[testing,T]=useState(false),[key,K]=useState(''),{run,busy,notify}=useJob()
 const o=state?.settings
 function devicesList(){client.rpc('voice.devices',{}).then(D).catch(()=>notify('无法读取麦克风，请检查设备和权限',true))}
 useEffect(()=>{let active=true;let timer:number
 async function poll(){try{const r=await client.rpc('voice.status',{});if(active)S(r)}catch{if(active)notify('无法读取语音状态',true)}
 if(active)timer=window.setTimeout(poll,500)}
 if(!busy)void poll()
 return ()=>{active=false;clearTimeout(timer)}},[busy])
 useEffect(()=>{if(o?.enabled)devicesList()},[o?.enabled])
 function change(v:Record<string,unknown>){void run(async()=>{S(await client.rpc('voice.configure',v));P('');if('voiceAliyunKey' in v||'independentAliyun' in v||'aliyunKey' in v||'customKey' in v||'provider' in v||'baseUrl' in v)K('');if('aliyunKey' in v)await refresh()},'语音设置已保存')}
 if(!o||!state)return <p>正在读取语音设置…</p>
 const ali=o.provider==='aliyun',custom=o.provider==='custom',has=ali?(o.independentAliyun?o.hasVoiceKey:o.hasAliyunKey):custom?o.hasCustomKey:config.providers.some(p=>p.id==='openai'&&p.hasApiKey&&/^https:\/\/api\.deepseek\.com(\/|$)/i.test(p.baseUrl||''))
 const model=ali?o.aliyunModel:custom?o.customModel:o.deepseekModel
 const field=ali?(o.independentAliyun?'voiceAliyunKey':'aliyunKey'):'customKey'
 async function test(){if(!confirm('将录制最多 5 秒并上传至当前服务商，可能产生费用。继续？'))return
 T(true);P('正在连接并测试…')
 try{const r=await client.rpc('voice.test',{confirmUpload:true});P(r.ok?'连接成功 · 识别延迟 '+r.latencyMs+' ms':'测试未完成 · '+r.code)}catch{P('连接失败，请检查麦克风、密钥、协议和模型')}finally{T(false)}}
 return <fieldset disabled={busy}>
 <Box icon="signal" title="语音识别" extra={<button role="switch" aria-checked={o.enabled} className="toggle" onClick={()=>change({enabled:!o.enabled})}>{o.enabled?'已开启':'已关闭'}<i/></button>}>
 <Row label={model||'未设置模型'}>{!o.enabled?'已关闭':state.taskId?(state.phase==='recording'?'录音中':'识别中')+' · '+(state.durationMs/1000).toFixed(1)+' 秒':state.hotkeyActive?'快捷键已就绪':'待机 · 等待游戏聊天框'}</Row>
 <p>按住录音，松开识别。仅在游戏聊天框或主动测试时上传音频。{!o.enabled?'':probe||'连接按需建立 · 尚未测试'}</p>
 <div className="actions"><button disabled={!o.enabled||testing||!!state.taskId} onClick={test}>麦克风测试</button>
 {state.taskId&&<button onClick={()=>void run(async()=>{await client.rpc('voice.cancel',{taskId:state.taskId!})})}>取消录音</button>}</div></Box>
 <Box icon="gear" title="录音设置"><div className="grid form">
 <Field title="麦克风"><select disabled={!o.enabled} value={o.device} onChange={e=>change({device:e.target.value})}><option value="">系统默认麦克风</option>{o.device&&!devices.some(d=>d.id===o.device)&&<option value={o.device}>设备不可用</option>}{devices.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
 <button disabled={!o.enabled} onClick={devicesList}>刷新设备</button>
 </div><Hotkey value={o.hotkey} save={hotkey=>change({hotkey})}/></Box>
 <Box icon="bolt" title={<>识别服务 <small style={{fontSize:12,fontWeight:400,opacity:.72,letterSpacing:0,whiteSpace:'normal'}}>阿里云预设采用流式识别。DeepSeek 录完后上传，通常较慢。自定义模型请核对接口。</small></>} extra={<select value={o.provider} onChange={e=>change({provider:e.target.value})}><option value="aliyun">阿里云百炼</option><option value="deepseek">DeepSeek</option><option value="custom">自定义 API</option></select>}>
 {ali&&<Field title="阿里云语音密钥"><select value={o.independentAliyun?'own':'shared'} onChange={e=>change({independentAliyun:e.target.value==='own'})}><option value="shared">{o.hasAliyunKey?'复用已保存的翻译密钥':'与文字翻译共用密钥'}</option><option value="own">独立语音密钥</option></select></Field>}
 <p>{ali?'仅支持 DashScope 双向流协议，请确认密钥具有语音模型权限':custom?'OpenAI 音频转录协议 · 更换地址会清除旧密钥':'复用翻译设置中的 DeepSeek 密钥 · tools/asr'} · {has?'密钥已保存':'未配置密钥'}</p>
 <div className="grid form">
 {ali&&<Model items={o.presets} value={o.aliyunModel} save={aliyunModel=>change({aliyunModel,aliyunProtocol:'dashscope-duplex'})}/>}
 {custom&&(['baseUrl','customModel'] as const).map(k=><Field key={k} title={k==='baseUrl'?'Base URL':'模型 ID'}><input key={o[k]} defaultValue={o[k]} onBlur={e=>{const value=e.target.value.trim();e.target.value=o[k];if(value!==o[k])change({[k]:value})}}/></Field>)}
 {((ali&&(o.independentAliyun||!o.hasAliyunKey))||custom)&&<Field title={field==='aliyunKey'?'API Key · 保存后与文字翻译共用':'API Key'}><div className="inline"><input type="password" autoComplete="off" placeholder={has?'已保存 · 输入新密钥替换':'请输入密钥'} value={key} onChange={e=>K(e.target.value)}/><button disabled={!key.trim()} onClick={()=>change({[field]:key.trim()})}>保存密钥</button>{has&&<button onClick={()=>{if(confirm('清除密钥？使用此密钥的功能将停止工作。'))change({[field]:null})}}>清除</button>}</div></Field>}
 {model&&<Price provider={o.provider} kind="voice" model={model}/>}</div></Box></fieldset>
}

