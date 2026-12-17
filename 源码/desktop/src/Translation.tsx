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
 const options=c.providers.map(x=><option key={x.id} value={x.id}>{x.id==='openai'?(/api\.deepseek\.com/.test(x.baseUrl||'')?'DeepSeek':'OpenAI')+t(' · 兼容接口',' compatible'):names[x.id]}</option>)
 const choose=(next:ProviderId)=>{if((key||clear||JSON.stringify(p)!==JSON.stringify(old))&&!confirm(t('放弃此引擎未保存的接口修改？','Discard edits to this provider?')))return false;K('');X(false);R('');select(next);return true}
 function save(reset=false){void run(async()=>{
  const {primary,fallbacks,timeoutMs,parallel,incomingLanguage,outgoingLanguage,outgoingMode,displayMode}=reset?await client.rpc('config.defaults',{}):c
  const data:ConfigPatch={primary,fallbacks,timeoutMs,parallel,incomingLanguage,outgoingLanguage,outgoingMode,displayMode}
  if(!reset&&id!=='bing'){
   if(old.hasApiKey&&!key&&!clear&&(p.baseUrl!==old.baseUrl||p.endpoint!==old.endpoint)&&!confirm(t('更改地址后，已有密钥将发往新地址。请确认你信任新地址。','Your existing key will be sent to the new endpoint. Trust it?')))return
   data.providerSettings={id,apiKey:clear?null:key||undefined,baseUrl:p.baseUrl||undefined,model:p.model??undefined,endpoint:p.endpoint||undefined,region:p.region??undefined}
  }
  const next=await client.rpc('config.save',data)
  K('');X(false);D(false);set(next);R('');if(reset)select(next.primary)
  notify(t('设置已保存并生效','Settings saved'));await refresh()
 })}
 const language=(field:'incomingLanguage'|'outgoingLanguage')=><select value={c[field]} onChange={e=>patch({[field]:e.target.value})}>{Object.entries({...languages,[c[field]]:languages[c[field]]||c[field]}).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
 return <fieldset disabled={busy}>
 {setup&&<div className="actions period"><button aria-pressed={c.primary==='bing'} onClick={()=>preset('bing')}>{t('使用免费 Bing','Free Bing')}</button>
 <button aria-pressed={c.primary==='openai'&&!!c.providers.find(x=>x.id==='openai')?.baseUrl?.startsWith('https://api.deepseek.com')} onClick={()=>preset('openai')}>{t('使用 DeepSeek','Use DeepSeek')}</button>
 <small>{t('选好后保存设置，密钥由 Windows 当前用户加密。','Save to apply. Keys are protected by Windows.')}</small></div>}
 <Box icon="translate" title={t('引擎与请求','Engines & requests')}><div className="grid form">
 <Field title={t('主翻译引擎','Primary')}><select value={c.primary} onChange={e=>{const primary=e.target.value as ProviderId;if(choose(primary))patch({primary,providers:config.providers,fallbacks:c.fallbacks.filter(x=>x!==primary)})}}>{options}</select></Field>
 <div className="field">{t("备用引擎 · 按选中顺序","Fallbacks · in selection order")}<div className="choices">{c.providers.filter(x=>x.id!==c.primary).map(x=><button key={x.id} aria-pressed={c.fallbacks.includes(x.id)} onClick={()=>patch({fallbacks:c.fallbacks.includes(x.id)?c.fallbacks.filter(v=>v!==x.id):[...c.fallbacks,x.id]})}>{c.fallbacks.includes(x.id)?c.fallbacks.indexOf(x.id)+1+' ':''}{x.id==='openai'&&x.baseUrl?.includes('api.deepseek.com')?'DeepSeek':names[x.id]}</button>)}</div></div>
 <Field title={t('超时时间（毫秒）','Timeout (ms)')}><input type="number" min="500" max="120000" value={c.timeoutMs||''} onChange={e=>patch({timeoutMs:Number(e.target.value)})}/></Field>
 <Field title={t('请求策略','Request policy')}><select value={Number(c.parallel)} onChange={e=>patch({parallel:e.target.value==='1'})}><option value="0">{t('主引擎优先，失败后回退','Sequential fallback')}</option><option value="1">{t('双引擎并行','Parallel requests')}</option></select></Field>
 </div></Box>
 <Box icon="bolt" title={t('接口配置','Provider settings')} extra={<select value={id} onChange={e=>{if(choose(e.target.value as ProviderId))set({...c,providers:config.providers})}}>{options}</select>}>
 {id==='bing'?<p>{t('Bing 可直接使用，无需密钥。','Bing requires no API key.')}</p>:<div className="grid form">
 <Field title={'API Key · '+(p.hasApiKey?t('已保存','Saved'):t('未配置','Missing'))}><div className="inline"><input autoComplete="off" disabled={clear} type="password" placeholder={p.hasApiKey?t('留空保留原密钥','Blank to keep existing key'):t('输入密钥','Enter key')} value={key} onChange={e=>{D(true);K(e.target.value);R('')}}/>{p.hasApiKey&&<button className="danger" onClick={()=>{if(clear||confirm(t('保存时清除此引擎的密钥？','Clear this key on save?'))){X(!clear);K('');D(true)}}}>{clear?t('撤销','Undo'):t('清除','Clear')}</button>}</div></Field>
 {id==='openai'&&<><Field title="Base URL"><input value={p.baseUrl||''} onChange={e=>provider({baseUrl:e.target.value})}/></Field><Field title={t('模型名称','Model')}><input value={p.model||''} onChange={e=>provider({model:e.target.value})}/></Field></>}
 {['microsoft','deepl'].includes(id)&&<Field title="Endpoint"><input value={p.endpoint||''} onChange={e=>provider({endpoint:e.target.value})}/></Field>}
 {id==='microsoft'&&<Field title={t('区域','Region')}><input value={p.region||''} onChange={e=>provider({region:e.target.value})}/></Field>}
 </div>}
 <div className="actions"><button disabled={dirty} onClick={()=>run(async()=>{R(t('正在测试…','Testing…'));try{const r=await client.rpc('config.test',{provider:id,text:'Defend mid.'});R(t('测试成功','Passed')+' · '+r.elapsedMs+' ms · '+r.translation)}catch(e){R(t('测试失败','Failed'));throw e}finally{await refresh()}})}><I n="signal"/>{t('测试连接','Test API')}</button><small>{result||(dirty?t('请先保存再测试','Save before testing'):id==='bing'?t('发送一条免费测试短句','Send one free test'):t('手动发送一次翻译请求，可能计费','One translation request. Charges may apply.'))}</small></div></Box>
 {!setup&&<Box title={t('聊天与显示','Chat & display')} icon="send"><div className="grid form">
 <Field title={t('接收消息译为','Incoming')}>{language('incomingLanguage')}</Field><Field title={t('发送消息译为','Outgoing')}>{language('outgoingLanguage')}</Field>
 <Field title={t('接收显示','Display')}><select value={c.displayMode} onChange={e=>patch({displayMode:e.target.value as Config['displayMode']})}><option value="bilingual">{t('原文与译文','Original & translation')}</option><option value="translation_only">{t('仅译文','Translation only')}</option></select></Field>
 <Field title={t('发送模式','Send mode')}><select value={c.outgoingMode} onChange={e=>patch({outgoingMode:e.target.value as Config['outgoingMode']})}><option value="off">{t('发送原文','Original')}</option><option value="translation">{t('仅发送译文','Translation')}</option><option value="bilingual">{t('原文与译文','Both')}</option></select></Field></div>
 <p>{t('队伍聊天中，仅发送英文译文时，超长中文会尝试精简，必要时分两条提交。','Team chat can compact Chinese-to-English translations into up to two messages.')}</p></Box>}
 <div className="actions bar"><button onClick={()=>{if(confirm(t('恢复默认引擎与聊天行为？已有接口地址、密钥和计价保留。','Reset engine and chat preferences? Keep credentials, endpoints and pricing.')))save(true)}}>{t('恢复默认设置','Reset preferences')}</button><button className="primary push" disabled={!dirty} onClick={()=>save()}>{busy?t('处理中…','Working…'):t('保存设置','Save')}</button></div></fieldset>
}
