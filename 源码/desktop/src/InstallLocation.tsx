import {useEffect,useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {Box,Modal,t} from './ui'
import {client} from './client'

export function InstallLocation(){
 const [path,setPath]=useState(''),[data,setData]=useState(''),[next,setNext]=useState(''),[target,select]=useState(''),[busy,setBusy]=useState(''),[error,fail]=useState('')
 useEffect(()=>{if(!client.mock)void Promise.all([invoke<string>('install_location'),invoke<string>('data_location')]).then(([a,b])=>{setPath(a);setData(b)}).catch(e=>fail(String(e)))},[])
 const pending=useRef(false)
 async function run(status:string,fn:()=>Promise<void>){
  if(pending.current)return
  pending.current=true
  setBusy(status);fail('')
  try{await fn()}catch(e){fail(String(e))}finally{pending.current=false;setBusy('')}
 }
 const hint=t('更改安装位置时，个人配置、密钥、词库、统计和界面偏好随程序迁移。游戏插件保留在原处，完成后灵语自动重启。','Settings, keys, terms, history and preferences move with Lingua. Game plugins stay in place. Lingua restarts automatically.')
 if(client.mock)return null
 return <Box title={t('安装位置','Installation folder')} icon="box">
  <strong style={{overflowWrap:'anywhere'}}>{path}</strong>
  <p style={{overflowWrap:'anywhere'}}>{t('用户数据','User data')}　{data}</p>
  <p>{hint}</p>
  <div className="inline">
   <button disabled={!path||!!busy} onClick={()=>run(t('正在打开安装目录…','Opening folder…'),()=>invoke<void>('open_install_location'))}>{t('打开安装目录','Open folder')}</button>
   <button disabled={!path||!!busy} onClick={()=>run(t('请在目录窗口中选择文件夹或取消。','Select a folder or cancel the dialog.'),async()=>{
    const dir=await invoke<string|null>('pick_install_location')
    if(dir){setNext(await invoke<string>('data_location',{target:dir}));select(dir)}
   })}>{t('更改安装位置','Move installation')}</button>
  </div>
  {busy&&<p role="status">{busy}</p>}
  {error&&<p role="alert" className="warn">{error}</p>}
  {target&&<Modal title={t('确认迁移','Confirm move')} close={()=>select('')}>
   <p style={{overflowWrap:'anywhere'}}>{path}<br/>↓<br/>{target}</p>
   <p style={{overflowWrap:'anywhere'}}>{next===data?t('继续使用当前用户数据目录','Keep current user data folder'):t('用户数据将迁至','Move user data to')}　{next}</p>
   <p>{t('请先退出游戏，确保目标是空文件夹。','Close the game and select an empty folder.')} {hint}</p>
   <div className="inline"><button onClick={()=>select('')}>{t('取消','Cancel')}</button>
   <button className="primary" disabled={!!busy} onClick={()=>run(t('正在启动迁移程序…','Starting relocation…'),async()=>{select('');await invoke('move_install_location',{target})})}>{t('确认迁移','Move now')}</button></div>
  </Modal>}
 </Box>
}
