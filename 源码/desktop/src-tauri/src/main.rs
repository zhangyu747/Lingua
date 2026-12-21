#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod service;
mod updates;
mod startup;
mod protect;
mod smoke;
mod picker;
mod location;

use serde::Deserialize;
use serde_json::Value;
use service::{AppError, ServiceStatus, Supervisor};
use std::{sync::Mutex, time::Duration};
use tauri::{menu::{Menu, MenuItem}, tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, RunEvent, WindowEvent};
use tauri_plugin_opener::OpenerExt;

type State = Mutex<Supervisor>;

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Action { Status, Start, Stop, Restart }

fn unavailable() -> AppError { AppError::new("supervisor_unavailable", "桌面进程管理暂不可用") }

fn show_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn signal_change(app: &AppHandle, method: &str) {
    let _ = app.emit("lingua:change", method);
}

fn stop_owned(app: &AppHandle) {
    if let Some(state) = app.try_state::<State>() {
        if let Ok(mut state) = state.lock() { state.stop(); }
    }
}

fn quit(app: &AppHandle, code: i32) {
    stop_owned(app);
    app.exit(code);
}

#[tauri::command]
async fn service_action(app: AppHandle, action: Action) -> Result<ServiceStatus, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<State>();
        let mut supervisor = state.lock().map_err(|_| unavailable())?;
        let notify = !matches!(action, Action::Status);
        // Status queries stay passive.
        let status = match action {
            Action::Status => supervisor.status(),
            Action::Start => supervisor.start(),
            Action::Stop => supervisor.stop(),
            Action::Restart => supervisor.restart(),
        };
        if !notify { location::ready(supervisor.session().is_ok()); }
        if notify { signal_change(&app, "service"); }
        Ok(status)
    }).await.map_err(|_| unavailable())?
}

#[tauri::command]
async fn desktop_rpc(app: AppHandle, method: String, params: Value) -> Result<Value, AppError> {
    const METHODS: &[&str] = &["system.ping", "system.overview", "diagnostics.get", "config.get", "config.defaults", "config.save", "config.test", "lexicon.meta", "lexicon.list",
        "lexicon.add", "lexicon.update", "lexicon.remove", "lexicon.export", "lexicon.import", "lexicon.reset",
        "lexicon.reload", "voice.status", "voice.configure", "voice.devices", "voice.usage", "voice.test", "voice.cancel", "prices.get", "prices.quote", "stats.get", "stats.reset", "cache.status", "cache.prune", "cache.clear", "game.get", "game.discover", "game.select", "game.version",
        "plugin.status", "plugin.rescan", "plugin.version", "plugin.compatibility", "plugin.preview",
        "plugin.install", "plugin.repair", "plugin.uninstall", "plugin.progress", "plugin.result", "plugin.recover"];
    if !METHODS.contains(&method.as_str()) { return Err(AppError::new("method_not_found", "未知桌面接口")); }
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<State>();
        let session = state.lock().map_err(|_| unavailable())?.session()?;
        let timeout = Duration::from_secs(if method == "config.test" { 125 } else if method == "voice.test" { 40 } else { 12 });
        let result = session.rpc(&method, params, timeout);
        if matches!(method.as_str(), "stats.reset" | "cache.prune" | "cache.clear" | "voice.configure" | "config.save" | "config.test" | "lexicon.add" | "lexicon.update" |
            "lexicon.remove" | "lexicon.reset" | "lexicon.import" | "lexicon.reload" | "game.discover" | "game.select" |
            "plugin.install" | "plugin.repair" | "plugin.uninstall" | "plugin.recover") {
            signal_change(&app, method.as_str());
        }
        result
    }).await.map_err(|_| unavailable())?
}

fn save_diagnostics(folder: std::path::PathBuf, value: &Value) -> Result<String, AppError> {
    let failed = || AppError::new("export_failed", "无法写入下载目录");
    let path = folder
        .join(format!("Lingua-{}.json", uuid::Uuid::new_v4()));
    let file = std::fs::OpenOptions::new().write(true).create_new(true).open(&path).map_err(|_| failed())?;
    serde_json::to_writer_pretty(file, value).map_err(|_| failed())?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
async fn export_diagnostics(app: AppHandle) -> Result<String, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        let session = app.state::<State>().lock().map_err(|_| unavailable())?.session()?;
        let value = session.rpc("diagnostics.get", serde_json::json!({}), Duration::from_secs(12))?;
        save_diagnostics(app.path().download_dir().map_err(|_| AppError::new("export_failed", "无法确定下载目录"))?, &value)
    }).await.map_err(|_| unavailable())?
}


static EXIT_ON_CLOSE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
fn set_close_action(exit: bool) {
    EXIT_ON_CLOSE.store(exit, std::sync::atomic::Ordering::Relaxed);
}

#[tauri::command]
fn open_source(app: AppHandle) -> Result<(), AppError> {
    app.opener().open_url("https://github.com/c1375rick/BabelTower", None::<&str>)
        .map_err(|_| AppError::new("browser_unavailable", "无法打开默认浏览器"))
}

#[tauri::command]
async fn export_terms(app: AppHandle) -> Result<String, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        let session = app.state::<State>().lock().map_err(|_| unavailable())?.session()?;
        let value = session.rpc("lexicon.export", serde_json::json!({}), Duration::from_secs(12))?;
        save_diagnostics(app.path().download_dir().map_err(|_| unavailable())?, &value)
    }).await.map_err(|_| unavailable())?
}

fn is_deployed() -> bool {
    std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.join("runtime/deployed-12")))
        .is_some_and(|marker| marker.is_file())
}

#[tauri::command]
async fn configure_local_https(app: AppHandle) -> Result<(),AppError> {
    if !is_deployed() { return Err(AppError::new("read_only","独立预览不写 Windows 信任库")); }
    tauri::async_runtime::spawn_blocking(move || {
        match service::cert_tool("setup"){
            Some(0)=>{},
            Some(14)=>return Err(AppError::new("declined","已取消，保留备用通道")),
            _=>return Err(AppError::new("trust_failed","未能配置本机信任，请检查 Windows 提示或使用备用通道"))
        }
        let state=app.state::<State>();
        let mut s=state.lock().map_err(|_|unavailable())?;
        if s.session().is_ok(){s.restart();}
        signal_change(&app,"service");
        Ok(())
    }).await.map_err(|_|unavailable())?
}

fn main() {
    std::env::remove_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS");
    if let Some(mode)=std::env::args().nth(1).filter(|a|a=="--seal"||a=="--unseal") {
        std::process::exit(if protect::pipe(mode=="--seal").is_some(){0}else{1});
    }
    if std::env::args().any(|a| a=="--cleanup-startup") {
        std::process::exit(if startup::uninstall().is_ok(){0}else{1});
    }
    let Some(data) = service::data_root() else {
        let message: Vec<u16> = "个人数据目录不可用，请检查数据所在磁盘和权限。为避免覆盖已有配置，灵语未启动。\0".encode_utf16().collect();
        unsafe { windows_sys::Win32::UI::WindowsAndMessaging::MessageBoxW(std::ptr::null_mut(),message.as_ptr(),std::ptr::null(),16); }
        return;
    };
    std::env::set_var("WEBVIEW2_USER_DATA_FOLDER",data.join("EBWebView"));
    let mut context=tauri::generate_context!("tauri.conf.json");
    if !is_deployed(){context.config_mut().identifier.push_str(".preview");}
    tauri::Builder::default()
        .plugin(tauri::plugin::Builder::<tauri::Wry, ()>::new("local-navigation")
            .on_navigation(|_, url| matches!((url.scheme(),url.host_str()),("http" | "https",Some("tauri.localhost"))) ||
                (cfg!(debug_assertions) && url.scheme()=="http" && url.host_str()==Some("127.0.0.1") && url.port()==Some(1459)))
            .build())
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if args.iter().any(|arg| arg == "--quit-lingua") { quit(app, 0); } else { show_window(app); }
        }))
        .manage(location::Selection::default())
        .manage(updates::Pending::default())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            let title = concat!("灵语 Lingua v",env!("CARGO_PKG_VERSION"));
            if let Some(window) = app.get_webview_window("main") {
                window.set_title(title)?;
                if std::env::args().any(|arg| arg == "--background") { window.hide()?; }
            }
            app.manage(data.clone());
            let supervisor = Supervisor::new(data).map_err(|error| std::io::Error::other(error.message))?;
            app.manage(Mutex::new(supervisor));
            let show = MenuItem::with_id(app, "show", "打开灵语 Lingua", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "完全退出", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit_item])?;
            let mut tray = TrayIconBuilder::with_id("lingua12")
                .menu(&menu).tooltip(title).show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_window(app),
                    "quit" => quit(app, 0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                        show_window(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() { tray = tray.icon(icon.clone()); }
            tray.build(app)?;
            let handle = app.handle().clone();
            if let Some(path) = std::env::var_os("BABEL_DESKTOP_SMOKE_REPORT").filter(|_| !is_deployed()) {
                tauri::async_runtime::spawn_blocking(move || smoke::run(handle, path.into()));
            } else if location::start_service() {
                tauri::async_runtime::spawn_blocking(move || {
                    let state = handle.state::<State>();
                    if let Ok(mut supervisor) = state.lock() { supervisor.start(); }
                    signal_change(&handle,"service");
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if EXIT_ON_CLOSE.load(std::sync::atomic::Ordering::Relaxed) { quit(window.app_handle(), 0); }
                else { let _ = window.hide(); }
            }
        })
        .invoke_handler(tauri::generate_handler![updates::check_update,updates::install_update,updates::cancel_update,configure_local_https, startup::startup_settings, open_source, set_close_action, export_terms, service_action, desktop_rpc, export_diagnostics, picker::choose_game_directory,location::install_location,location::data_location,location::open_install_location,location::pick_install_location,location::move_install_location])
        .build(context)
        .expect("无法启动灵语 Lingua")
        .run(|app, event| { if let RunEvent::Exit = event { stop_owned(app); } });
}
