import {Price,Model} from "./Speech"
import {useState,useEffect} from 'react'
import type {Config,ConfigPatch,ProviderId,ProviderSettings} from './contracts'
import {client} from './client'
import {Box,I,Field,t,names,useJob} from './ui'
const languages:Record<string,string>={'zh-Hans':'简体中文','zh-Hant':'繁體中文',en:'English',ru:'Русский',ja:'日本語',ko:'한국어',es:'Español',fr:'Français',de:'Deutsch',pt:'Português',it:'Italiano',th:'ไทย',vi:'Tiếng Việt',tr:'Türkçe',pl:'Polski',uk:'Українська',id:'Indonesia'}
export function Translation({config,refresh,setup}:{config:Config;refresh:()=>Promise<void>;setup?:(dirty:boolean,busy:boolean)=>void}){
 const [c,set]=useState(config),[id,select]=useState<ProviderId>(config.primary),[key,K]=useState(''),[clear,X]=useState(false),[result,R]=useState(''),[dirty,D]=useState(false)
 const {run,busy,notify}=useJob()
 useEffect(()=>{if(!dirty)set(config)},[config,dirty])
 useEffect(()=>setup?.(dirty,busy),[dirty,busy,setup])
 const p=c.providers.find(x=>x.id===id)!,old=config.providers.find(x=>x.id===id)!
 const patch=(v:Partial<Config>)=>{D(true);R('');set({...c,...v})}
 const provider=(v:Partial<ProviderSettings>)=>patch({providers:c.providers.map(x=>x.id===id?{...x,...v}:x)})
 function preset(id:ProviderId){
   if(!choose(id))return
   const ai=config.providers.find(p=>p.id==='openai')!
   const needsPreset=id==='openai'&&!/^https:\/\/api\.deepseek\.com(\/|$)/i.test(ai.baseUrl||'')
   if(needsPreset&&ai.hasApiKey){
     notify(t('已有其他兼容接口密钥。请在接口配置中手动切换，避免误用。','Existing credentials. Change the endpoint manually.'),true)
     return
   }
   patch({primary:id,providers:config.providers.map(p=>needsPreset&&p.id==='openai'?{...p,baseUrl:'https://api.deepseek.com',model:'deepseek-flash'}:p),
    fallbacks:c.fallbacks.filter(x=>x!==id)})
 }
 const priority=(v:ProviderId)=>c.fallbacks.includes(v)?c.fallbacks.indexOf(v):Infinity
 const options=(primary=false)=>c.providers.map(x=><option disabled={primary&&x.id!==c.primary&&x.id==='aliyun'&&!x.hasApiKey} key={x.id} value={x.id}>{x.id==='openai'?(/api\.deepseek\.com/.test(x.baseUrl||'')?'DeepSeek':'OpenAI')+t(' · 兼容接口',' compatible'):names[x.id]}</option>)
 const choose=(next:ProviderId)=>{if((key||clear||JSON.stringify(p)!==JSON.stringify(old))&&!confirm(t('放弃此引擎未保存的接口修改？','Discard edits to this provider?')))return false;K('');X(false);R('');select(next);return true}
 function save(reset=false){void run(async()=>{
  const {primary,fallbacks,timeoutMs,parallel,incomingLanguage,outgoingLanguage,outgoingMode,displayMode}=reset?await client.rpc('config.defaults',{}):c
  const data:ConfigPatch={primary,fallbacks,timeoutMs,parallel,incomingLanguage,outgoingLanguage,outgoingMode,displayMode}
  if(!reset&&id!=='bing'){
   if(old.hasApiKey&&!key&&!clear&&(p.baseUrl!==old.baseUrl||p.endpoint!==old.endpoint)&&!confirm(t('更改地址后，已有密钥将发往新地址。请确认你信任新地址。','Your existing key will be sent to the new endpoint. Trust it?')))return
   data.providerSettings={id,protocol:id==='aliyun'?'qwen-mt':undefined,apiKey:clear?null:key||undefined,baseUrl:p.baseUrl||undefined,model:p.model??undefined,endpoint:p.endpoint||undefined,region:p.region??undefined}
  }
  if(id==='aliyun'&&!reset&&old.hasApiKey&&(key||clear)){
    const voice=await client.rpc('voice.status',{})
    if(!voice.settings.independentAliyun&&!confirm('语音识别复用此密钥。继续会同步更换或清除语音凭证，确认保存？'))return
  }
  const next=await client.rpc('config.save',data)
  K('');X(false);D(false);set(next);R('');if(reset)select(next.primary)
  notify(t('设置已保存并生效','Settings saved'));await refresh()
 })}
 const language=(field:'incomingLanguage'|'outgoingLanguage')=><select value={c[field]} onChange={e=>patch({[field]:e.target.value})}>{Object.entries({...languages,[c[field]]:languages[c[field]]||c[field]}).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
 function setModel(model:string){void run(async()=>{
 const next=await client.rpc('config.save',{providerSettings:{id:'aliyun',model,protocol:'qwen-mt'}})
 set({...c,providers:next.providers});await refresh()
 },'翻译模型已保存')}
 function move(index:number,step:number){const fallbacks=[...c.fallbacks];fallbacks.splice(index+step,0,...fallbacks.splice(index,1));patch({fallbacks})}
 return <fieldset disabled={busy}>
 {setup&&<div className="actions period"><button aria-pressed={c.primary==='bing'} onClick={()=>preset('bing')}>{t('使用免费 Bing','Free Bing')}</button>
 <button aria-pressed={c.primary==='openai'&&!!c.providers.find(x=>x.id==='openai')?.baseUrl?.startsWith('https://api.deepseek.com')} onClick={()=>preset('openai')}>{t('使用 DeepSeek','Use DeepSeek')}</button>
 <button aria-pressed={c.primary==='aliyun'} onClick={()=>preset('aliyun')}>使用阿里云百炼</button>
 <small>{t('选好后保存设置，密钥由 Windows 当前用户加密。','Save to apply. Keys are protected by Windows.')}</small></div>}
 <Box icon="translate" title={t('引擎与请求','Engines & requests')}><div className="grid form">
 <Field title={t('主翻译引擎','Primary')}><select value={c.primary} onChange={e=>{const primary=e.target.value as ProviderId;if(choose(primary))patch({primary,providers:config.providers,fallbacks:c.fallbacks.filter(x=>x!==primary)})}}>{options(true)}</select></Field>
 <div style={{gridColumn:'1/-1'}}>
 <strong>备用翻译引擎 · 已启用 {c.fallbacks.length} 个</strong>
 {!c.fallbacks.length&&<p className="warn">当前没有启用备用翻译引擎，主引擎失败后不会自动切换。</p>}
 {[...c.providers].filter(x=>x.id!==c.primary).sort((a,b)=>priority(a.id)-priority(b.id)).map(x=>{
 const i=c.fallbacks.indexOf(x.id),active=i>=0,missing=x.requiresKey&&!x.hasApiKey
 return <div className="actions" key={x.id} style={{minHeight:38}}><label style={{cursor:'pointer'}}><input type="checkbox" style={{width:17,height:17,verticalAlign:'middle',accentColor:'#e6ca86',appearance:'auto'}} checked={active} disabled={missing&&!active} onChange={()=>patch({fallbacks:active?c.fallbacks.filter(v=>v!==x.id):[...c.fallbacks,x.id]})}/> {active?(i+1)+'. ':''}{x.id==='openai'&&x.baseUrl?.includes('api.deepseek.com')?'DeepSeek':names[x.id]}</label>
 <small>{missing?'尚未配置':active?'已启用':'未启用'}</small>
 {active&&<><button className="ghost push" disabled={!i} onClick={()=>move(i,-1)}>上移</button><button className="ghost" disabled={i===c.fallbacks.length-1} onClick={()=>move(i,1)}>下移</button></>}</div>})}</div>
 <Field title={t('超时时间（毫秒）','Timeout (ms)')}><input type="number" min="500" max="120000" value={c.timeoutMs||''} onChange={e=>patch({timeoutMs:Number(e.target.value)})}/></Field>
 <Field title={t('请求策略','Request policy')}><select value={Number(c.parallel)} onChange={e=>patch({parallel:e.target.value==='1'})}><option value="0">{t('主引擎优先，失败后回退','Sequential fallback')}</option><option value="1">{t('双引擎并行','Parallel requests')}</option></select></Field>
<p style={{gridColumn:"1/-1"}}>{!c.fallbacks.length?"仅请求主引擎。":c.parallel?"同时请求主引擎和第一备用，采用先返回的有效结果。两者均失败后依次尝试其余备用，可能增加 API 消耗。":"主引擎超时或失败后，按上方顺序依次尝试备用引擎。"}</p>
 </div></Box>
 <Box icon="bolt" title={t('接口配置','Provider settings')} extra={<select value={id} onChange={e=>{if(choose(e.target.value as ProviderId))set({...c,providers:config.providers})}}>{options()}</select>}>
 {id==='bing'?<p>{t('Bing 可直接使用，无需密钥。','Bing requires no API key.')}</p>:<div className="grid form">
 <Field title={'API Key · '+(p.hasApiKey?t('已保存','Saved'):t('未配置','Missing'))}><div className="inline"><input autoComplete="off" disabled={clear} type="password" placeholder={p.hasApiKey?t('留空保留原密钥','Blank to keep existing key'):t('输入密钥','Enter key')} value={key} onChange={e=>{D(true);K(e.target.value);R('')}}/>{p.hasApiKey&&<button className="danger" onClick={()=>{if(clear||confirm(t('保存时清除此引擎的密钥？','Clear this key on save?'))){X(!clear);K('');D(true)}}}>{clear?t('撤销','Undo'):t('清除','Clear')}</button>}</div></Field>
 {id==='aliyun'&&<><p>语音默认复用此密钥，可在语音设置中另设。仅支持 Qwen-MT 翻译协议。</p><Model items={p.models||[]} value={p.model||''} save={setModel}/></>}
 {id==='openai'&&<><Field title="Base URL"><input value={p.baseUrl||''} onChange={e=>provider({baseUrl:e.target.value})}/></Field><Field title={t('模型名称','Model')}><input value={p.model||''} onChange={e=>provider({model:e.target.value})}/></Field></>}
 {p.model&&<Price kind="text" provider={id==='openai'&&/^https:\/\/api\.deepseek\.com(\/|$)/i.test(p.baseUrl||'')?'deepseek':id} model={p.model}/>}
 {['microsoft','deepl'].includes(id)&&<Field title="Endpoint"><input value={p.endpoint||''} onChange={e=>provider({endpoint:e.target.value})}/></Field>}
 {id==='microsoft'&&<Field title={t('区域','Region')}><input value={p.region||''} onChange={e=>provider({region:e.target.value})}/></Field>}
 </div>}
 <div className="actions"><button disabled={dirty} onClick={()=>run(async()=>{R(t('正在测试…','Testing…'));try{const r=await client.rpc('config.test',{provider:id,text:'Defend mid.'});R(t('测试成功','Passed')+' · '+r.elapsedMs+' ms · '+r.translation)}catch(e){R(t('测试失败','Failed'));throw e}finally{await refresh()}})}><I n="signal"/>{t('测试连接','Test API')}</button><small>{result||(dirty?t('请先保存再测试','Save before testing'):id==='bing'?t('发送一条免费测试短句','Send one free test'):t('手动发送一次翻译请求，可能计费','One translation request. Charges may apply.'))}</small></div></Box>
 {!setup&&<Box title={t('聊天与显示','Chat & display')} icon="send"><div className="grid form">
 <Field title={t('接收消息译为','Incoming')}>{language('incomingLanguage')}</Field><Field title={t('发送消息译为','Outgoing')}>{language('outgoingLanguage')}</Field>
 <Field title={t('接收显示','Display')}><select value={c.displayMode} onChange={e=>patch({displayMode:e.target.value as Config['displayMode']})}><option value="bilingual">{t('原文与译文','Original & translation')}</option><option value="translation_only">{t('仅译文','Translation only')}</option></select></Field>
 <Field title={t('发送模式','Send mode')}><select value={c.outgoingMode} onChange={e=>patch({outgoingMode:e.target.value as Config['outgoingMode']})}><option value="off">{t('发送原文','Original')}</option><option value="translation">{t('仅发送译文','Translation')}</option><option value="bilingual">{t('原文与译文','Both')}</option></select></Field></div>
 <p>{t('队伍聊天中，仅发送英文译文时，超长中文会尝试精简，必要时分两条提交。','Team chat can compact Chinese-to-English translations into up to two messages.')}</p></Box>}
 <div className="actions bar" style={setup?{position:"static"}:undefined}><button onClick={()=>{if(confirm(t('恢复默认引擎与聊天行为？已有接口地址、密钥和计价保留。','Reset engine and chat preferences? Keep credentials, endpoints and pricing.')))save(true)}}>{t('恢复默认设置','Reset preferences')}</button><button className="primary push" disabled={!dirty} onClick={()=>save()}>{busy?t('处理中…','Working…'):t('保存设置','Save')}</button></div></fieldset>
}
