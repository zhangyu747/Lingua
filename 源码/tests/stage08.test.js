const {test}=require("node:test"),a=require("node:assert/strict")
const fs=require("fs"),path=require("path"),os=require("os")
const {setImmediate:turn}=require("timers/promises")
const {createAdmin}=require("../core/desktop/admin")
const {Settings}=require("../core/voice/settings")
const w=require("../core/voice/windows")
function temp(){return fs.mkdtempSync(path.join(os.tmpdir(),"lingua08-"))}
test("auto checks only selected engines once, nonblocking; errors remain independent",async()=>{
 const dir=temp(),calls=[]
 const cfg={provider:'bing',fallbackProviders:['openai','aliyun','openai','microsoft'],defaults:{},ui:{},openai:{apiKey:'test'},aliyun:{apiKey:'test'},desktop:{}}
 const config={configPath:()=>path.join(dir,'config.json'),mask:()=>({}),load:()=>cfg,speech:{settings:{options:{},view:()=>({hasAliyunKey:true})}}}
 let release
 const start=()=>createAdmin({config,token:'test',translateTest:async(c,id,text)=>{
   calls.push(id)
   if(id==='bing')return new Promise(r=>{release=()=>r({translation:'好'})})
   throw Object.assign(Error('sample'),{status:id==='openai'?504:401})
 }})
 const read=async api=>(await api.call({method:'system.overview'})).body.data.connections
 start();await turn();a.deepEqual(calls,[])
 cfg.desktop.autoTest=true
 const api=start();await turn()
 a.deepEqual(calls,['bing','openai','aliyun'])
 const x=await read(api)
 a.equal(x.bing.pending,true);a.equal(x.openai.code,'test_timeout');a.equal(x.aliyun.code,'auth_failed');a.equal(x.microsoft.code,'credentials_missing')
 release();await turn()
 a.equal((await read(api)).bing.ok,true);a.equal(calls.length,3)
 start();await turn();a.equal(calls.length,6);release()
})
test("legacy encrypted key reuse, separate credentials, restart",()=>{
 const dir=temp(),load=()=>new Settings(dir,path.join(dir,'config.json'))
 let s=load()
 s.save({enabled:true,aliyunKey:'sample-translate',hotkey:'F9'})
 s=load();a.equal(s.options.hotkey,'F9');a.equal(s.recognition().key,'sample-translate')
 s.save({independentAliyun:true,voiceAliyunKey:'sample-voice',hotkey:'Ctrl+Shift+K'})
 s.save({translationModel:'future-mt',translationProtocol:'qwen-mt',aliyunKey:'sample-new'})
 s=load();a.equal(s.recognition().key,'sample-voice');a.equal(s.translation().key,'sample-new')
 a.equal(s.options.hotkey,'Ctrl+Shift+K')
 a.doesNotMatch(fs.readFileSync(s.file,'utf8')+JSON.stringify(s.view()),/sample-/)
 s.save({voiceAliyunKey:null,independentAliyun:false});a.equal(load().recognition().key,'sample-new')
})
test("Windows register, duplicate conflict and release",async()=>{
 for(const k of ['A','7','F1','F24','Ctrl+V','Alt+Q','Shift+Space','Ctrl+Shift+K','Ctrl+F9','Mouse4','Mouse5']){
   const bind=()=>w.bind(k,()=>{},()=>{},false)
   const b=await bind().catch(e=>{if(e.message!=='shortcut_in_use')throw e;console.log('occupied',k)})
   if(!b)continue
   console.log('registered',k)
   try{if(!k.startsWith('Mouse'))await a.rejects(bind(),/shortcut_in_use/)}
   finally{await b.dispose()}
 }
 a.deepEqual(w.parseShortcut('Win+Shift+K'),['12','75'])
 for(const k of ['Alt+F4','Win+L','F12','Ctrl+Ctrl+X'])a.throws(()=>w.parseShortcut(k))
})
