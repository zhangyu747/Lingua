import {useState,useEffect,useRef} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {client} from './client'
import type {LexiconPage,LexiconMeta,Term} from './contracts'
import {Field,Modal,I,t,lang,useJob} from './ui'
const cats:Record<string,string>={building:'建筑',hero:'英雄',item:'装备',map:'地图',mechanic:'机制',mode:'模式',neutral:'中立生物',skill:'技能',slang:'黑话',tactic:'战术',custom:'自定义'}
const cat=(s:string)=>lang==='zh'?cats[s]||s:s
const aliases=(s:string)=>s.split(/[,，]/).map(x=>x.trim()).filter(Boolean)
export function Lexicon(){
 const [meta,M]=useState<LexiconMeta>(),[page,P]=useState<LexiconPage>(),[query,Q]=useState(''),[category,C]=useState(''),[customOnly,U]=useState(false),[offset,O]=useState(0),[rev,B]=useState(0)
 const [term,E]=useState<Term|null>(null),[mode,A]=useState<'replace'|'merge'>('merge'),file=useRef<HTMLInputElement>(null)
 const {notify,busy,run}=useJob(),size=10,edit=term?.status==='custom'
 const reload=()=>{E(null);O(0);B(n=>n+1)}
 useEffect(()=>{let ok=true;client.rpc('lexicon.meta',{}).then(x=>ok&&M(x)).catch(()=>notify(t('词库不可用','Glossary unavailable'),true));return()=>{ok=false}},[rev,notify])
 useEffect(()=>{let active=true;P(undefined);const h=setTimeout(()=>client.rpc('lexicon.list',{query,category,customOnly,offset,limit:size}).then(x=>{if(active)P(x)}).catch(()=>{if(active){P({entries:[],total:0,limit:size,offset});notify(t('查询失败','Search failed'),true)}}),160);return()=>{active=false;clearTimeout(h)}},[query,category,customOnly,offset,rev,notify])
 function save(form:HTMLFormElement){
 const data=new FormData(form),value=(k:string)=>String(data.get(k)||'').trim()
 const input={en:value('en'),zh:value('zh'),category:value('category'),aliases:{en:aliases(value('enAlias')),zh:aliases(value('zhAlias'))}}
 void run(async()=>{if(term?.id)await client.rpc('lexicon.update',{id:term.id,term:input});else await client.rpc('lexicon.add',{term:input});reload();U(true);Q('');C('')},t('词条已保存','Entry saved'))}
 return <><div className="actions"><strong>{t('共 ','Total ')}{meta?.count??'—'}　·　{t('自定义 ','Custom ')}{meta?.customCount??'—'}</strong><small>{meta?.version}</small><button className="primary push" onClick={()=>E({id:'',en:'',zh:'',category:'custom',ambiguous:true,source:[],status:'custom'})}><I n="plus"/>{t('新增词条','Add entry')}</button></div>
 <div className="box"><div className="actions filters"><div className="search"><I n="search"/><input placeholder={t('搜索英文、中文或别名','Search terms or aliases')} value={query} onChange={e=>{O(0);Q(e.target.value)}}/></div><select value={category} onChange={e=>{O(0);C(e.target.value)}}><option value="">{t('全部类别','All categories')}</option>{Object.keys(meta?.categories||{}).map(x=><option value={x} key={x}>{cat(x)}</option>)}</select>
 <button aria-pressed={customOnly} onClick={()=>{O(0);U(!customOnly)}}>{t('仅自定义','Custom only')}</button></div>
 <div className="term head"><span>{t('英文名称','English')}</span><span>{t('简体中文','Chinese')}</span><span>{t('类别','Category')}</span><span>{t('来源','Origin')}</span></div>
 {page?.entries.map(x=><button key={x.id} className="term" onClick={()=>E(x)}><span>{x.en}</span><span>{x.zh}</span><small>{cat(x.category)}</small><small>{x.status==='custom'?t('自定义','Custom'):x.status==='official'?t('官方','Official'):t('社区','Community')}</small><I n="arrow" size={14}/></button>)}
 {!page?.entries.length&&<p>{!page?t('查询中…','Searching…'):t('没有匹配的词条','No matches')}</p>}
 <div className="actions"><small>{page?.total??'—'} {t('条结果','matches')}</small><button className="push" disabled={!offset||!page} onClick={()=>O(offset-size)}>‹ {t('上一页','Back')}</button>{offset/size+1} / {Math.max(1,Math.ceil((page?.total||0)/size))}<button disabled={!page||offset+size>=page.total} onClick={()=>O(offset+size)}>{t('下一页','Next')} ›</button></div></div>
 <fieldset className="actions" disabled={busy}><select value={mode} onChange={e=>A(e.target.value as typeof mode)}><option value="merge">{t('合并导入','Merge')}</option><option value="replace">{t('替换导入','Replace')}</option></select>
 <input hidden type="file" ref={file} accept=".json" onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(!f)return;void run(async()=>{if(f.size>4*1024*1024)throw {code:"too_large",message:t("文件超过 4 MiB","File exceeds 4 MiB")};let data;try{data=JSON.parse(await f.text())}catch{throw {code:"invalid_json",message:t("请选择有效的 JSON 词库","Select a valid JSON file")}}if(mode==='replace'&&!confirm(t('替换全部自定义词条？','Replace all custom terms?')))return;await client.rpc('lexicon.import',{mode,data});reload();notify(t('导入完成','Imported'))})}}/>
 <button onClick={()=>file.current?.click()}>{t('导入','Import')}</button><button onClick={()=>run(async()=>notify(t('已导出至 ','Exported to ')+await invoke<string>('export_terms')))}>{t('导出自定义','Export custom')}</button><button onClick={()=>run(async()=>{await client.rpc('lexicon.reload',{});reload()},t('索引已更新','Index updated'))}>{t('重新加载','Reload')}</button>
 <button className="danger push" onClick={()=>{if(confirm(t('删除所有自定义词条，恢复默认词库？','Delete all custom entries?')))void run(async()=>{await client.rpc('lexicon.reset',{});reload();U(false);C('');Q('')},t('词库已恢复','Glossary reset'))}}>{t('恢复默认词库','Reset glossary')}</button></fieldset>
 {term&&<Modal title={term.id?t('词条详情','Entry'):t('新增词条','Add entry')} close={()=>E(null)}><form onSubmit={e=>{e.preventDefault();if(edit)save(e.currentTarget)}}><fieldset disabled={busy||!edit} className="grid form">
 {(['en','zh','category','enAlias','zhAlias'] as const).map((k,i)=><Field key={k} title={[t('英文','English'),t('中文','Chinese'),t('类别','Category'),t('英文别名 · 逗号分隔','English aliases, comma separated'),t('中文别名 · 逗号分隔','Chinese aliases, comma separated')][i]}><input required={i<3} name={k} defaultValue={k==='enAlias'?term.aliases?.en.join(', '):k==='zhAlias'?term.aliases?.zh.join(', '):term[k]}/></Field>)}</fieldset>
 <p>{term.notes} {term.source.join(' · ')}</p>{edit&&<div className="actions">{term.id&&<button disabled={busy} type="button" className="danger" onClick={()=>{if(confirm(t('删除这个自定义词条？','Delete this custom entry?')))void run(async()=>{await client.rpc('lexicon.remove',{id:term.id});reload()},t('已删除','Removed'))}}>{t('删除','Delete')}</button>}<button disabled={busy} className="push primary">{t('保存','Save')}</button></div>}</form></Modal>}</>
}
