use crate::{quit, show_window, State};
use serde_json::{json, Value};
use std::{fs::OpenOptions, net::TcpListener, path::PathBuf, thread, time::{Duration, Instant}};
use tauri::{AppHandle, Manager, Listener};

fn wait_for(check: impl Fn() -> bool) -> bool {
    let until = Instant::now() + Duration::from_secs(5);
    while Instant::now() < until {
        if check() { return true; }
        thread::sleep(Duration::from_millis(70));
    }
    false
}

fn check(app: &AppHandle) -> Result<Value, String> {
    let window = app.get_webview_window("main").ok_or("main_window_missing")?;
    let visible = wait_for(|| window.is_visible().unwrap_or(false));
    let tray_registered = app.tray_by_id("lingua12").is_some();
    window.close().map_err(|_| "close_event_failed")?;
    let hidden = wait_for(|| matches!(window.is_visible(), Ok(false)));
    show_window(app);
    let restored = wait_for(|| window.is_visible().unwrap_or(false));

    let state = app.state::<State>();
    let mut supervisor = state.lock().map_err(|_| "supervisor_locked")?;
    let started = serde_json::to_value(supervisor.start()).map_err(|_| "start_status_failed")?;
    if started["managed"] != true { return Err(format!("bridge_did_not_start: {}", started["error"])); }
    let repeated = serde_json::to_value(supervisor.start()).map_err(|_| "repeat_status_failed")?;
    let same_pid = started["pid"] == repeated["pid"];
    let session = supervisor.session().map_err(|error| error.code)?;
    let api = |method| session.rpc(method, json!({}), Duration::from_secs(8)).map_err(|error| error.code);
    let config = api("config.get")?;
    let terms = api("lexicon.meta")?;
    let stats = api("stats.get")?;
    let overview = api("system.overview")?;
    let diagnostics = api("diagnostics.get")?;
    let folder = std::env::temp_dir();
    let file = crate::save_diagnostics(folder, &diagnostics).map_err(|e| e.code)?;
    let saved = std::fs::read(file).map_err(|_| "diagnostics_read")?;
    let export_ok = serde_json::from_slice::<Value>(&saved).ok().as_ref() == Some(&diagnostics);
    let (tx, rx) = std::sync::mpsc::channel();
    let id = app.listen("lingua:change", move |event| { let _ = tx.send(event.payload().to_owned()); });
    crate::signal_change(app, "service");
    let event_ok = rx.recv_timeout(Duration::from_secs(1)).is_ok_and(|v| v == "\"service\"");
    app.unlisten(id);
    let interface_ok = event_ok && export_ok && overview["version"] == "1.2.0" && diagnostics["statistics"]["translations"] == 0 &&
        diagnostics["plugin"].get("gamePath").is_none() && overview["connection"].is_null();
    let game = api("game.get")?;
    let plugin = api("plugin.rescan")?;
    let version = api("plugin.version")?;
    let readonly_guard = session.rpc("plugin.install", json!({"confirmed":true}), Duration::from_secs(5))
        .is_err_and(|error| error.code == "read_only");
    let restarted = serde_json::to_value(supervisor.restart()).map_err(|_| "restart_status_failed")?;
    let restart_pid_changed = restarted["managed"] == true && started["pid"] != restarted["pid"];
    let stopped = serde_json::to_value(supervisor.stop()).map_err(|_| "stop_status_failed")?;
    let port = started["httpPort"].as_u64().ok_or("http_port_missing")? as u16;
    let foreign = TcpListener::bind(("127.0.0.1", port)).map_err(|_| "test_port_not_free")?;
    let occupied = serde_json::to_value(supervisor.start()).map_err(|_| "occupied_status_failed")?;
    drop(foreign);
    let exit_test = supervisor.start();
    let exited = supervisor.simulate_exit_in_preview();
    let failure = serde_json::to_value(supervisor.status()).map_err(|_| "failure_status")?;
    let exit_ok = exited && failure["state"] == "failed" && failure["error"]["code"] == "bridge_exited";
    drop(exit_test);
    let final_start = serde_json::to_value(supervisor.start()).map_err(|_| "final_start_status_failed")?;
    let config_reads = config.get("providers").is_some();
    let lexicon_reads = terms["count"].as_u64().is_some_and(|count| count > 0);
    let success = exit_ok && interface_ok && visible && tray_registered && hidden && restored && same_pid && stopped["state"] == "stopped" &&
        occupied["state"] == "port_occupied" && restart_pid_changed && final_start["managed"] == true &&
        readonly_guard && plugin["mode"] == "read-only" && plugin["assetOk"] == true && config_reads && lexicon_reads && stats["translations"] == 0;
    Ok(json!({ "ok": success, "exitSync": exit_ok, "interface": interface_ok, "event": event_ok, "export": export_ok, "windowVisible": visible, "trayRegistered": tray_registered,
        "closeHidesWindow": hidden, "restoredFromTrayAction": restored, "duplicateStartUsesSamePid": same_pid,
        "stopClearsOwnedService": stopped["state"] == "stopped", "portOccupiedDetected": occupied["state"] == "port_occupied",
        "restartChangesPid": restart_pid_changed, "configReads": config_reads,
        "lexiconCount": terms["count"], "initialTranslations": stats["translations"],
        "gameDetected": game["gamePath"].is_string(), "httpPort": port, "httpsPort": started["httpsPort"],
        "build":plugin["build"], "client":plugin["clientVersion"], "compatibility":plugin["compatibility"],
        "userVerified":plugin["verifiedInGame"], "pluginState":plugin["status"], "version":version, "readonlyGuard":readonly_guard, "pidBeforeQuit": final_start["pid"], "httpsStateOnStart": final_start["httpsState"] }))
}

pub fn run(app: AppHandle, report: PathBuf) {
    let result = check(&app).unwrap_or_else(|error| json!({ "ok": false, "error": error }));
    let wrote = OpenOptions::new().write(true).create_new(true).open(report)
        .ok().is_some_and(|file| serde_json::to_writer_pretty(file, &result).is_ok());
    quit(&app, if wrote && result["ok"] == true { 0 } else { 2 });
}
