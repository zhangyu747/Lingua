use serde::Serialize;
use serde_json::{json, Value};
use std::{
    env, fs,
    net::{Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppError {
    pub code: String,
    pub message: String,
    pub status: Option<u16>,
}

impl AppError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self { code: code.to_owned(), message: message.into(), status: None }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceStatus {
    state: &'static str,
    http_port: u16,
    https_port: u16,
    https_state: &'static str,
    managed: bool,
    pid: Option<u32>,
    game_port_mode: bool,
    error: Option<AppError>,
}

#[derive(Clone)]
pub struct Session {
    port: u16,
    token: String,
}

impl Session {
    pub fn rpc(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, AppError> {
        let client = ureq::AgentBuilder::new().timeout(timeout).redirects(0).build();
        let url = format!("http://127.0.0.1:{}/desktop/v1/rpc", self.port);
        let response = client.post(&url)
            .set("x-babel-desktop-token", &self.token)
            .send_json(json!({ "method": method, "params": params }));
        let (status, body) = match response {
            Ok(response) => (response.status(), response),
            Err(ureq::Error::Status(status, response)) => (status, response),
            Err(_) => return Err(AppError::new("bridge_unreachable", "桌面翻译桥无响应")),
        };
        let envelope: Value = body.into_json()
            .map_err(|_| AppError::new("bridge_protocol", "桌面翻译桥返回了无效响应"))?;
        if envelope["ok"] == true {
            return Ok(envelope["data"].clone());
        }
        let payload = &envelope["error"];
        Err(AppError { code: payload["code"].as_str().unwrap_or("bridge_error").to_owned(),
            message: payload["message"].as_str().unwrap_or("桌面接口请求失败").to_owned(), status: Some(status) })
    }
}

pub struct Supervisor {
    root: PathBuf,
    profile: PathBuf,
    cert: Option<PathBuf>,
    port: u16,
    https_port: u16,
    http: Option<Child>,
    https: Option<Child>,
    session: Option<Session>,
    error: Option<AppError>,
}

pub fn data_root() -> Option<PathBuf> {
    let runtime = env::current_exe().ok()?.parent()?.join("runtime");
    let mode = if runtime.join("deployed-12").is_file() { "live" }
        else if runtime.join("lab-12").is_file() { "lab" }
        else { return Some(runtime.join("development")); };
    let result = Command::new(runtime.join("LinguaSupport.exe")).args(["data-root",mode])
        .creation_flags(CREATE_NO_WINDOW).output().ok()?;
    let dir = PathBuf::from(String::from_utf8(result.stdout).ok()?);
    (result.status.success() && dir.is_absolute()).then_some(dir)
}

pub fn cert_tool(action:&str)->Option<i32>{
    let tool=env::current_exe().ok()?.parent()?.join("runtime/LinguaSupport.exe");
    Command::new(tool).arg(action).creation_flags(CREATE_NO_WINDOW).status().ok()?.code()
}

fn port_taken(port: u16) -> bool {
    [SocketAddr::from((Ipv4Addr::LOCALHOST, port)), SocketAddr::from((Ipv6Addr::LOCALHOST, port))]
        .iter().any(|address| TcpStream::connect_timeout(address, Duration::from_millis(100)).is_ok())
}

fn stop_child(child: &mut Option<Child>) {
    if let Some(mut child) = child.take() {
        if !matches!(child.try_wait(), Ok(Some(_))) { let _ = child.kill(); }
        let _ = child.wait();
    }
}

impl Supervisor {
    pub fn new(app_data: PathBuf) -> Result<Self, AppError> {
        let root = env::current_exe().ok().and_then(|p| p.parent().map(|dir| dir.join("runtime")))
            .ok_or_else(|| AppError::new("runtime_missing", "无法确定灵语程序目录"))?;
        let game = root.join("deployed-12").is_file();
        let profile = app_data.join("profile");
        let cert = None;
        let (port, https_port) = if game { (8791, 8792) } else { (19201, 19202) };
        Ok(Self { root, profile, cert, port, https_port, http: None, https: None, session: None, error: None })
    }

    pub fn simulate_exit_in_preview(&mut self) -> bool {
        if self.port != 19201 { return false; }
        self.http.as_mut().is_some_and(|child| child.kill().is_ok() && child.wait().is_ok())
    }

    pub fn status(&mut self) -> ServiceStatus {
        if let Some(child) = self.http.as_mut() {
            if let Ok(Some(exit)) = child.try_wait() {
                self.http = None;
                self.session = None;
                stop_child(&mut self.https);
                self.error = Some(AppError::new("bridge_exited", format!("HTTP 翻译桥已退出（{}）", exit)));
            }
        }
        if self.https.as_mut().is_some_and(|child| matches!(child.try_wait(), Ok(Some(_)))) { self.https = None; }
        let owned = self.http.is_some();
        let occupied = !owned && port_taken(self.port);
        let tls_port_taken = port_taken(self.https_port);
        let tls_state = if self.https.is_some() && tls_port_taken { "running" }
            else if self.https.is_some() { "starting" }
            else if tls_port_taken { "port_occupied" }
            else if !self.cert.as_ref().is_some_and(|p| p.is_file()) { "certificate_missing" }
            else if owned { "unavailable" } else { "stopped" };
        let error = if occupied { Some(AppError::new("port_occupied", format!("HTTP 端口 {} 被其他程序占用", self.port))) }
            else { self.error.clone() };
        ServiceStatus { state: if owned { "running" } else if occupied { "port_occupied" } else if error.is_some() { "failed" } else { "stopped" },
            http_port: self.port, https_port: self.https_port, https_state: tls_state, managed: owned,
            pid: self.http.as_ref().map(Child::id),
            game_port_mode: self.port == 8791 && self.https_port == 8792, error }
    }


    pub fn session(&mut self) -> Result<Session, AppError> {
        let state = self.status();
        self.session.clone().ok_or_else(|| state.error.unwrap_or_else(|| AppError::new("service_stopped", "请先启动桌面翻译桥")))
    }

    fn spawn(&self, node: &Path, script: &Path, token: &str) -> Result<Child, AppError> {
        let mut cmd = Command::new(node);
        cmd.arg(script).current_dir(&self.root).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW).env("BABEL_TOWER_HTTP_PORT", self.port.to_string())
            .env("BABEL_TOWER_HTTPS_PORT", self.https_port.to_string()).env("BABEL_TOWER_HTTP_HOST", "127.0.0.1")
            .env("BABEL_TOWER_CONFIG_DIR", self.profile.join("config")).env("BABEL_TOWER_DESKTOP_TOKEN", token)
            .env("LINGUA_VAULT",self.root.parent().unwrap().join("lingua-desktop-12.exe"))
            .env_remove("NODE_OPTIONS").env_remove("BABEL_TOWER_IMPORT_CONFIG")
            .env("LINGUA_MODE", if self.port == 8791 { "live" } else { "read-only" })
            .env("TEMP", self.profile.join("temp")).env("TMP", self.profile.join("temp"));
        for k in ["NODE_TLS_REJECT_UNAUTHORIZED","NODE_EXTRA_CA_CERTS","NODE_PATH","BABEL_TOWER_CERT_PASS","BABEL_TOWER_CERT_PFX","SSL_CERT_FILE","SSL_CERT_DIR"] { cmd.env_remove(k); }
        if let Some(path) = &self.cert { cmd.env("BABEL_TOWER_CERT_PFX", path); }
        cmd.spawn().map_err(|_| AppError::new("spawn_failed", "无法启动本地 Node 翻译桥"))
    }

    fn launch(&mut self) -> Result<(), AppError> {
        let node = self.root.join("portable-node/node.exe");
        let launcher = self.root.join("core/desktop/launcher.js");
        if !node.is_file() || !launcher.is_file() {
            return Err(AppError::new("runtime_missing", "缺少随桌面程序提供的 Node 运行目录"));
        }
        fs::create_dir_all(self.profile.join("temp")).map_err(|_| AppError::new("profile_unavailable", "无法创建桌面配置目录"))?;
        self.cert = match cert_tool("status") {
            Some(0) => Some(self.profile.join("tls/localhost.sealed")),
            Some(11) => env::var_os("LOCALAPPDATA").map(|base|PathBuf::from(base).join("BabelTower/cert/bridge.pfx")),
            _ => None
        };
        let session = Session { port: self.port, token: uuid::Uuid::new_v4().to_string() };
        self.http = Some(self.spawn(&node, &launcher, &session.token)?);
        let until = Instant::now() + Duration::from_secs(10);
        while Instant::now() < until {
            if let Some(child) = self.http.as_mut() {
                if let Ok(Some(exit)) = child.try_wait() {
                    if exit.code() == Some(78) { return Err(AppError::new("config_unreadable", "配置损坏或不可读，已保留原文件")); }
                    return Err(AppError::new("bridge_exited", format!("HTTP 翻译桥启动失败（{}）", exit)));
                }
            }
            if session.rpc("system.ping", json!({}), Duration::from_millis(350)).is_ok() {
                if self.cert.as_ref().is_some_and(|p| p.is_file()) && !port_taken(self.https_port) {
                    let script = self.root.join("core/bridge_https.js");
                    self.https = self.spawn(&node, &script, &session.token).ok();
                }
                self.session = Some(session);
                return Ok(());
            }
            thread::sleep(Duration::from_millis(110));
        }
        Err(AppError::new("bridge_start_timeout", "十秒内未收到桌面翻译桥的启动应答"))
    }

    pub fn start(&mut self) -> ServiceStatus {
        let state = self.status();
        if state.managed || state.state == "port_occupied" { return state; }
        self.error = None;
        if let Err(error) = self.launch() {
            self.stop();
            self.error = Some(error);
        }
        self.status()
    }

    pub fn stop(&mut self) -> ServiceStatus {
        if let Some(session) = self.session.take() {
            let _ = session.rpc("internal.flush", json!({}), Duration::from_millis(900));
        }
        stop_child(&mut self.https);
        stop_child(&mut self.http);
        self.error = None;
        self.status()
    }

    pub fn restart(&mut self) -> ServiceStatus {
        self.stop();
        self.start()
    }
}

impl Drop for Supervisor {
    fn drop(&mut self) {
        stop_child(&mut self.https);
        stop_child(&mut self.http);
    }
}
