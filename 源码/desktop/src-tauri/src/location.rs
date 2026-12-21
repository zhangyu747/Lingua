use crate::{is_deployed, picker, updates, State};
use std::{env, os::windows::process::CommandExt, path::PathBuf, process::Command, sync::Mutex};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

#[derive(Default)]
pub struct Selection(Mutex<Option<String>>);

fn installed() -> Result<PathBuf, String> {
    let exe = env::current_exe().map_err(|_| "无法读取程序路径")?;
    let dir = exe.parent().ok_or("无法读取安装目录")?;
    if !is_deployed() && !dir.join("runtime/lab-12").is_file() {
        return Err("请从正式安装目录启动灵语".into());
    }
    Ok(dir.to_owned())
}

#[tauri::command]
pub fn install_location() -> Result<String, String> {
    Ok(installed()?.display().to_string())
}

#[tauri::command]
pub fn data_location(app: AppHandle, target: Option<String>) -> String {
    if let Some(dir) = target {
        let base = PathBuf::from(env::var_os("LOCALAPPDATA").unwrap_or_default());
        let deployed = is_deployed();
        let default = base.join("Programs").join(if deployed {"Lingua"} else {"Lingua11-Lab"});
        if dir.eq_ignore_ascii_case(&default.to_string_lossy()) {
            return base.join(if deployed {"local.lingua.desktop12"} else {"local.lingua.desktop12-lab"}).display().to_string();
        }
        return format!("{}.LinguaData",dir);
    }
    app.state::<PathBuf>().display().to_string()
}

#[tauri::command]
pub fn open_install_location(app: AppHandle) -> Result<(), String> {
    app.opener().open_path(install_location()?, None::<&str>).map_err(|_| "打开目录失败".into())
}

#[tauri::command]
pub async fn pick_install_location(app: AppHandle, window: tauri::WebviewWindow) -> Result<Option<String>, String> {
    installed()?;
    let path = picker::pick(window, "选择独立空文件夹作为灵语安装目录\0").await?;
    *app.state::<Selection>().0.lock().map_err(|_| "请选择目录")? = path.clone();
    Ok(path)
}

#[tauri::command]
pub async fn move_install_location(app: AppHandle, target: String) -> Result<(), String> {
    let root = installed()?;
    if app.state::<Selection>().0.lock().map_err(|_| "请选择目录")?.take().as_ref() != Some(&target) {
        return Err("请重新选择目录".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        updates::game_guard().map_err(|_| "请先退出 Deadlock 再迁移")?;
        let running = app.state::<State>().lock().map_err(|_| "服务忙")?.session().is_ok();
        Command::new(root.join("runtime/LinguaSupport.exe"))
            .arg("relocate").arg(target).arg(if running {"on"} else {"off"})
            .env_remove("NODE_OPTIONS").env_remove("NODE_PATH")
            .current_dir(root).creation_flags(0x08000000)
            .spawn().map_err(|_| "无法启动迁移程序")?;
        Ok::<(), &str>(())
    }).await.map_err(|_| "迁移程序异常".to_string())?.map_err(String::from)
}

pub fn start_service() -> bool {
    match env::var("LINGUA_MOVE_SERVICE").as_deref() {
        Ok("on") => true,
        Ok("off") => false,
        _ => crate::startup::auto_service().unwrap_or(false)
    }
}

// Only signal after a WebView status request, and after the original service state is restored.
pub fn ready(running: bool) {
    use windows_sys::Win32::{Foundation::CloseHandle, System::Threading::{OpenEventW, SetEvent, EVENT_MODIFY_STATE}};
    let Ok(token) = env::var("LINGUA_MOVE_ID") else { return };
    if token.len()!=32 || !token.bytes().all(|b| b.is_ascii_hexdigit()) || running!=start_service() {return;}
    let name: Vec<u16> = format!("Local\\LinguaMove-{}\0", token).encode_utf16().collect();
    unsafe {
        let handle = OpenEventW(EVENT_MODIFY_STATE, 0, name.as_ptr());
        if !handle.is_null() {
            SetEvent(handle);
            CloseHandle(handle);
        }
    }
}
