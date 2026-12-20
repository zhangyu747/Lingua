use crate::{is_deployed, service::AppError};
use serde::Serialize;
use winreg::{RegKey, enums::*};
use std::io::{self,ErrorKind};

const RUN:&str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const ITEM:&str = "LinguaDesktop";
fn prefs() -> &'static str {
    if is_deployed() {r"Software\Lingua\Desktop11"} else {r"Software\Lingua\Preview11"}
}
fn run_path() -> &'static str {
    if is_deployed() {RUN} else {r"Software\Lingua\Preview11\Run"}
}
fn hkcu() -> RegKey {RegKey::predef(HKEY_CURRENT_USER)}
fn optional<T>(r:io::Result<T>) -> io::Result<Option<T>> {
    match r {Ok(v)=>Ok(Some(v)),Err(e) if e.kind()==ErrorKind::NotFound=>Ok(None),Err(e)=>Err(e)}
}
fn unavailable(_:io::Error)->AppError {
    AppError::new("startup_unavailable","无法读写当前用户的启动设置，请检查 Windows 权限")
}
pub fn auto_service()->io::Result<bool> {
    let value=optional(hkcu().open_subkey(prefs()).and_then(|k|k.get_value::<u32,_>("AutoService")))?;
    Ok(value.unwrap_or(1)!=0)
}
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
pub struct Startup { login:bool, auto_service:bool, conflict:bool, preview:bool }
fn command()->io::Result<String> {Ok(format!("\"{}\" --background",std::env::current_exe()?.display()))}

fn login_value(path:&str,name:&str)->io::Result<Option<String>> {
    optional(hkcu().open_subkey(path).and_then(|k|k.get_value(name)))
}
fn change_login(path:&str,name:&str,on:bool)->Result<(),AppError>{
    let desired=command().map_err(unavailable)?;
    let current=login_value(path,name).map_err(unavailable)?;
    if current.as_ref().is_some_and(|v|v!=&desired){
        return Err(AppError::new("startup_conflict","登录项属于其他程序或版本，已保留原值"));
    }
    if current.is_some()!=on {
        if on {hkcu().create_subkey(path).and_then(|(key,_)|key.set_value(name,&desired))}
        else {hkcu().open_subkey_with_flags(path,KEY_SET_VALUE).and_then(|key|key.delete_value(name))}
        .map_err(unavailable)?;
    }
    Ok(())
}
#[tauri::command]
pub fn startup_settings(login:Option<bool>,auto_service:Option<bool>)->Result<Startup,AppError>{
    if let Some(on)=login {change_login(run_path(),ITEM,on)?;}
    if let Some(on)=auto_service {
        hkcu().create_subkey(prefs()).and_then(|(k,_)|k.set_value("AutoService",&u32::from(on))).map_err(unavailable)?;
    }
    let current=login_value(run_path(),ITEM).map_err(unavailable)?;
    let enabled=current.as_ref()==Some(&command().map_err(unavailable)?);
    Ok(Startup{login:enabled,auto_service:self::auto_service().map_err(unavailable)?,
        conflict:current.is_some()&&!enabled,preview:!is_deployed()})
}
pub fn uninstall()->Result<(),AppError>{ change_login(run_path(),ITEM,false) }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn independent_preview_switches(){
        assert!(!is_deployed());
        assert!(login_value(run_path(),ITEM).unwrap().is_none());
        let initial=auto_service().unwrap();
        for login in [true,false] {
            for auto in [true,false] {
                startup_settings(Some(login),None).unwrap();
                startup_settings(None,Some(auto)).unwrap();
                let check=startup_settings(None,None).unwrap();
                assert_eq!((check.login,check.auto_service,check.preview,check.conflict),(login,auto,true,false));
            }
        }
        startup_settings(None,Some(initial)).unwrap();
    }
    #[test]
    fn own_run_entry_only(){
        let name=format!("Lingua11-test-{}",uuid::Uuid::new_v4());
        assert!(login_value(RUN,&name).unwrap().is_none());
        change_login(RUN,&name,true).unwrap();
        let check=login_value(RUN,&name);
        let repeat=change_login(RUN,&name,true);
        change_login(RUN,&name,false).unwrap();
        assert!(repeat.is_ok());
        assert_eq!(check.unwrap(),Some(command().unwrap()));
        assert!(login_value(RUN,&name).unwrap().is_none());
    }
}
