use std::{os::windows::process::CommandExt, process::Command, sync::Mutex, time::Duration};
use tauri::{AppHandle, Manager, ipc::Channel};
use tauri_plugin_updater::{UpdaterExt, Update, Error};
use tokio::sync::oneshot;

#[derive(Default)]
pub struct Pending {
    offer: tokio::sync::Mutex<Option<Update>>,
    cancel: Mutex<Option<oneshot::Sender<()>>>,
}

pub(crate) fn game_guard() -> Result<(), &'static str> {
    let system = std::env::var_os("SystemRoot").ok_or("game_unknown")?;
    let output = Command::new(std::path::PathBuf::from(system).join("System32/tasklist.exe"))
        .args(["/FI","IMAGENAME eq deadlock.exe","/FO","CSV","/NH"])
        .creation_flags(0x08000000).output().map_err(|_| "game_unknown")?;
    if !output.status.success() { return Err("game_unknown"); }
    if String::from_utf8_lossy(&output.stdout).to_ascii_lowercase().contains("\"deadlock.exe\",") {
        return Err("game");
    }
    Ok(())
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<serde_json::Value,&'static str> {
    let state=app.state::<Pending>();
    let mut offer=state.offer.try_lock().map_err(|_|"busy")?;
    *offer=None;
    let mut builder=app.updater_builder().timeout(Duration::from_secs(12))
        .configure_client(|client|client.https_only(true));
    if !super::is_deployed() { builder=builder.installer_arg("/LAB"); }
    let updater=builder.build().map_err(|e|match e {Error::EmptyEndpoints=>"disabled",_=>"config"})?;
    match updater.check().await.map_err(|e|match e {
        Error::Reqwest(e) if e.is_decode()=>"metadata",
        Error::Reqwest(_) | Error::Network(_)=>"network",_=>"metadata"
    })? {
        None=>Ok(serde_json::Value::Null),
        Some(mut found)=>{
            if found.download_url.scheme()!="https" || found.signature.is_empty() { return Err("metadata"); }
            found.timeout=Some(Duration::from_secs(300));
            let info=serde_json::json!({"version":found.version,"notes":found.body});
            *offer=Some(found);
            Ok(info)
        }
    }
}

#[tauri::command]
pub fn cancel_update(state:tauri::State<Pending>) {
    if let Some(tx)=state.cancel.lock().unwrap().take(){let _=tx.send(());}
}

#[tauri::command]
pub async fn install_update(app:AppHandle,version:String,progress:Channel<(u64,Option<u64>)>) -> Result<(),&'static str> {
    let state=app.state::<Pending>();
    let offer=state.offer.try_lock().map_err(|_|"busy")?;
    let update=offer.as_ref().filter(|u|u.version==version).ok_or("metadata")?;
    game_guard()?;
    let _status=app.state::<super::State>().lock().map_err(|_|"service")?.status();
    let (tx,rx)=oneshot::channel();
    *state.cancel.lock().unwrap()=Some(tx);
    let mut count=0u64;
    let mut last=0;
    let result=tokio::select! {
        biased;
        _=rx=>Err("cancelled"),
        data=update.download(|chunk,total|{
            count+=chunk as u64;
            if last==0 || count-last>=131072 || total==Some(count){
                last=count;
                let _=progress.send((count,total));
            }
        },||{})=>data.map_err(|e|match e {
            Error::Reqwest(_) | Error::Network(_)=>"download",_=>"signature"
        })
    };
    if state.cancel.lock().unwrap().take().is_none(){return Err("cancelled");}
    let bytes=result?;
    game_guard()?;
    let was_running={
        let managed=app.state::<super::State>();
        let mut service=managed.lock().map_err(|_|"service")?;
        let session=service.session().ok();
        if let Some(active)=&session {
            active.rpc("internal.prepareUpdate",serde_json::json!({}),Duration::from_secs(9)).map_err(|_|"service")?;
        }
        service.stop();
        session.is_some()
    };
    if update.install(bytes).is_err(){
        if was_running { if let Ok(mut service)=app.state::<super::State>().lock(){ service.start(); } }
        return Err("install");
    }
    Ok(())
}
