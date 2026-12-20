import {useState, useRef, createContext, useContext} from 'react'
import type {ReactNode} from 'react'
import type {AppError,ProviderId} from './contracts'
export const lang=localStorage.getItem('language')||'zh'
document.documentElement.lang=lang==='en'?'en':'zh-CN'
export const Alert=createContext('')
export const t=(zh:string,en:string)=>lang==='en'?en:zh
export const names:Record<ProviderId|'deepseek',string>={aliyun:"阿里云百炼",bing:'Bing',openai:'OpenAI',microsoft:'Microsoft',deepl:'DeepL',google:'Google',deepseek:'DeepSeek'}
export const fmt=(n?:number|null)=>n==null?'—':n.toLocaleString('en-US',{maximumFractionDigits:1})
export const rate=(n?:number|null)=>n==null?'—':fmt(n*100)+'%'
export const ms=(n?:number|null)=>n==null?'—':fmt(n)+' ms'
const paths={
home:'M3 10 12 3l9 7v11h-6v-7H9v7H3Z',translate:'M2 5h12M8 2v3M4 9q2 5 8 8M12 5Q11 13 3 17M12 22l5-13 5 13m-8-4h6',book:'M3 4q5-2 9 1 4-3 9-1v15q-5-2-9 1-4-3-9-1ZM12 5v15',chart:'M3 3v18h18M7 17v-5m6 5V5m6 12V9',box:'M3 7 12 2l9 5v10l-9 5-9-5ZM3 7l9 5 9-5m-9 5v10M7 5l10 5',gear:'M9 3l1-1h4l1 3 3 1 3 1 1 4-2 2-1 3 1 2-3 3-3-1-3 1-2 1-4-2v-3l-2-2-2-1v-4l3-2 1-3ZM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',info:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v6m0-11v1',sync:'M20 9A8.5 8.5 0 1 0 20 16M20 3v6h-6',arrow:'M4 12h16m-6-6 6 6-6 6',check:'m4 12 5 5L20 6',bolt:'M14 2 4 14h7l-1 8 10-13h-7Z',clock:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2',stop:'M5 5h14v14H5Z',play:'M6 3l15 9-15 9Z',send:'M3 3l19 9-19 9 4-9Zm4 9h15',search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',plus:'M5 12h14M12 5v14',close:'M5 5l14 14M19 5 5 19',eye:'M2 12q10-16 20 0-10 16-20 0Zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0',out:'M14 3h7v7m0-7L10 14m0-9H4v15h15v-6',signal:'M2 13h5l3-9 4 16 3-9 2 2h3',monitor:'M3 4h18v13H3ZM12 17v4m-5 0h10',folder:'M2 5h8l2 3h10v12H2Z',download:'M12 3v12m-5-5 5 5 5-5M3 16v5h18v-5'}
export type Glyph=keyof typeof paths
export function I({n,size=18}:{n:Glyph;size?:number}){return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={paths[n]}/></svg>}
export function Box({title,extra,children,icon}:{title:ReactNode;extra?:ReactNode;children:ReactNode;icon?:Glyph}){return <section className="box"><h3>{icon&&<I n={icon}/>}{title}<span className="push">{extra}</span></h3>{children}</section>}
export function Row({label,children}:{label:ReactNode;children:ReactNode}){return <div className="row"><span>{label}</span><strong>{children}</strong></div>}
export function Dot({ok,children}:{ok?:boolean|null;children:ReactNode}){return <span className={'dot '+(ok==null?'':ok?'good':'bad')}>{children}</span>}
export function Field({title,children}:{title:string;children:ReactNode}){return <label className="field">{title}{children}</label>}
export function Modal({title,close,children}:{title:string;close:()=>void;children:ReactNode}){return <dialog ref={e=>{if(e&&!e.open)e.showModal()}} onCancel={close}><h3>{title}<button aria-label="Close" className="push ghost" onClick={close}><I n="close"/></button></h3>{useContext(Alert)&&<Issue/>}{children}</dialog>}
function Issue(){return <p role="alert" className="issue">{useContext(Alert)}</p>}
export const Notice=createContext((_:string,_bad=false)=>{})
export function useJob(){
 const [busy,set]=useState(false),lock=useRef(false),notify=useContext(Notice)
 async function run(fn:()=>Promise<unknown>,msg?:string){
 if(lock.current)return;lock.current=true;set(true)
 try{await fn();if(msg)notify(msg)}
 catch(e){const err=e as AppError;notify(err?.code&&/^[a-z_0-9]+$/i.test(err.code)?err.message+' · '+err.code:t('操作未完成，请检查输入与服务状态','Check the input and service status.'),true)}
 finally{lock.current=false;set(false)}}
 return {busy,run,notify}
}
