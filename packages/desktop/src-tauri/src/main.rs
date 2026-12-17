#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod updates;

use rand::{distr::Alphanumeric, Rng};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::CapabilityBuilder;
use tauri::menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_shell::{
    process::{CommandChild, CommandEvent},
    ShellExt,
};

const LOCAL: &str = "local";
const SIGN_IN_WITH_BROWSER: &str = "/desktop/sign-in-with-browser";
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const STOP_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Serialize, Deserialize, Default, Clone)]
struct Config {
    current: Option<String>,
    servers: Vec<String>,
}

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Screen {
    Choose,
    Local,
    Open { server: String },
    Waiting { server: String },
}

#[derive(Serialize)]
struct StartInfo {
    config: Config,
    screen: Screen,
}

struct LocalServer {
    child: CommandChild,
    exited: mpsc::Receiver<()>,
    port: u16,
    token: String,
}

#[derive(Default)]
struct AppState {
    config: Mutex<Config>,
    local: Mutex<Option<LocalServer>>,
    next_screen: Mutex<Option<Screen>>,
    /// The Connect screen's own URL, which differs per platform; recorded when it first loads.
    home: Mutex<Option<Url>>,
    sign_in: AtomicU64,
    draggable: Mutex<HashSet<String>>,
}

fn random(len: usize) -> String {
    rand::rng().sample_iter(&Alphanumeric).take(len).map(char::from).collect()
}

fn config_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("servers.json"))
}

fn load_config(app: &AppHandle) -> Config {
    config_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn update_config(app: &AppHandle, change: impl FnOnce(&mut Config)) -> Config {
    let state = app.state::<AppState>();
    let config = {
        let mut config = state.config.lock().unwrap();
        change(&mut config);
        config.clone()
    };
    if let Some(path) = config_path(app) {
        let _ = std::fs::create_dir_all(path.parent().unwrap());
        let _ = std::fs::write(&path, serde_json::to_string_pretty(&config).unwrap());
    }
    if let Ok(menu) = build_menu(app, &config) {
        let _ = app.set_menu(menu);
    }
    config
}

fn origin_of(address: &str) -> Result<String, String> {
    let url = Url::parse(address).map_err(|_| format!("{address} isn't a web address"))?;
    if url.scheme() != "https" && url.scheme() != "http" {
        return Err(format!("{address} isn't a web address"));
    }
    Ok(url.origin().ascii_serialization())
}

fn host_of(origin: &str) -> String {
    Url::parse(origin).ok().and_then(|u| u.host_str().map(str::to_owned)).unwrap_or_else(|| origin.to_owned())
}

fn window(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window("main").ok_or_else(|| "The ATAC window is closed".to_owned())
}

/// Pages from an ATAC server get no Tauri APIs, except that on the Mac, where the window has no title bar,
/// dragging their empty top strip moves the window and double-clicking it zooms, as a title bar would.
fn allow_window_drag(app: &AppHandle, url: &Url) {
    if !cfg!(target_os = "macos") {
        return;
    }
    let origin = url.origin().ascii_serialization();
    if !app.state::<AppState>().draggable.lock().unwrap().insert(origin.clone()) {
        return;
    }
    let capability = CapabilityBuilder::new(format!("drag:{origin}"))
        .remote(format!("{origin}/*"))
        .window("main")
        .permission("core:window:allow-start-dragging")
        .permission("core:window:allow-internal-toggle-maximize");
    let _ = app.add_capability(capability);
}

fn go(app: &AppHandle, url: &str, title: &str) -> Result<(), String> {
    let win = window(app)?;
    win.navigate(Url::parse(url).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    let _ = win.set_title(title);
    Ok(())
}

fn go_home(app: &AppHandle, screen: Screen) {
    let state = app.state::<AppState>();
    *state.next_screen.lock().unwrap() = Some(screen);
    let home = state.home.lock().unwrap().clone();
    if let (Some(home), Ok(win)) = (home, window(app)) {
        let _ = win.navigate(home);
        let _ = win.set_title("ATAC");
    }
}

fn build_menu(app: &AppHandle, config: &Config) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    // The first menu is the app's own (ATAC on the Mac); Check for Updates… goes right under About.
    if let Some(first) = menu.items()?.first().and_then(|item| item.as_submenu().cloned()) {
        first.insert(&MenuItem::with_id(app, updates::CHECK_FOR_UPDATES, "Check for Updates…", true, None::<&str>)?, 1)?;
        first.insert(&PredefinedMenuItem::separator(app)?, 2)?;
        first.insert(&MenuItem::with_id(app, SETTINGS, "Settings…", true, Some("CmdOrCtrl+,"))?, 3)?;
    }
    let submenu = |name: &str| menu.items().ok()?.into_iter().filter_map(|item| item.as_submenu().cloned()).find(|s| s.text().is_ok_and(|t| t == name));
    let view = match submenu("View") {
        Some(view) => view,
        None => {
            let view = Submenu::new(app, "View", true)?;
            menu.append(&view)?;
            view
        }
    };
    view.insert(&MenuItem::with_id(app, RELOAD, "Reload", true, Some("CmdOrCtrl+R"))?, 0)?;
    view.insert(&PredefinedMenuItem::separator(app)?, 1)?;
    let server = Submenu::new(app, "Server", true)?;
    let current = config.current.as_deref();
    server.append(&CheckMenuItem::with_id(app, LOCAL, "This computer", true, current == Some(LOCAL), None::<&str>)?)?;
    for origin in &config.servers {
        let id = format!("server:{origin}");
        server.append(&CheckMenuItem::with_id(app, id, host_of(origin), true, current == Some(origin.as_str()), None::<&str>)?)?;
    }
    server.append(&PredefinedMenuItem::separator(app)?)?;
    server.append(&MenuItem::with_id(app, "choose", "Connect to Another Server…", true, Some("CmdOrCtrl+Shift+O"))?)?;
    menu.append(&server)?;
    let help = match submenu("Help") {
        Some(help) => help,
        None => {
            let help = Submenu::new(app, "Help", true)?;
            menu.append(&help)?;
            help
        }
    };
    help.append(&MenuItem::with_id(app, REPORT_ISSUE, "Report an Issue…", true, None::<&str>)?)?;
    Ok(menu)
}

const REPORT_ISSUE: &str = "report-issue";
const SETTINGS: &str = "settings";
const RELOAD: &str = "reload";

fn report_issue(app: &AppHandle) {
    let info = app.package_info();
    let body = format!(
        "**What happened, and what were you doing?**\n\n\n\n**Details**\n\n```\nATAC {} desktop app\n{} {}\n```\n",
        info.version,
        std::env::consts::OS,
        std::env::consts::ARCH
    );
    if let Ok(url) = Url::parse_with_params("https://github.com/jeffreyvr/atac/issues/new", &[("body", body)]) {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

fn on_menu(app: &AppHandle, event: MenuEvent) {
    let id = event.id().as_ref();
    if id == updates::CHECK_FOR_UPDATES {
        return updates::check_from_menu(app);
    }
    if id == REPORT_ISSUE {
        return report_issue(app);
    }
    if id == RELOAD || id == SETTINGS {
        let script = if id == RELOAD { "location.reload()" } else { "window.__ATAC_MENU__?.settings()" };
        if let Ok(win) = window(app) {
            let _ = win.eval(script);
        }
        return;
    }
    let screen = if id == LOCAL {
        Screen::Local
    } else if let Some(origin) = id.strip_prefix("server:") {
        Screen::Open { server: origin.to_owned() }
    } else if id == "choose" {
        Screen::Choose
    } else {
        return;
    };
    app.state::<AppState>().sign_in.fetch_add(1, Ordering::SeqCst);
    go_home(app, screen);
    // A check item ticks itself when clicked; put the ticks back until the switch actually happens.
    let config = app.state::<AppState>().config.lock().unwrap().clone();
    if let Ok(menu) = build_menu(app, &config) {
        let _ = app.set_menu(menu);
    }
}

#[tauri::command]
fn start(window: WebviewWindow, state: tauri::State<'_, AppState>) -> StartInfo {
    if let Ok(url) = window.url() {
        state.home.lock().unwrap().get_or_insert(url);
    }
    let config = state.config.lock().unwrap().clone();
    let screen = state.next_screen.lock().unwrap().take().unwrap_or_else(|| match config.current.as_deref() {
        None => Screen::Choose,
        Some(LOCAL) => Screen::Local,
        Some(origin) => Screen::Open { server: origin.to_owned() },
    });
    StartInfo { config, screen }
}

fn wait_for(port: u16) -> bool {
    let deadline = Instant::now() + Duration::from_secs(20);
    while Instant::now() < deadline {
        if TcpStream::connect(("127.0.0.1", port)).is_ok() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    false
}

fn ensure_local(app: &AppHandle) -> Result<(u16, String), String> {
    let state = app.state::<AppState>();
    let mut local = state.local.lock().unwrap();
    if let Some(l) = local.as_ref() {
        return Ok((l.port, l.token.clone()));
    }
    let port = TcpListener::bind("127.0.0.1:0").and_then(|l| l.local_addr()).map_err(|e| e.to_string())?.port();
    let token = random(48);
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let web_dir = app.path().resource_dir().map_err(|e| e.to_string())?.join("web");
    let (mut events, child) = app
        .shell()
        .sidecar("atac")
        .map_err(|e| e.to_string())?
        .args(["serve", "--port", &port.to_string()])
        .env("ATAC_DATA_DIR", data_dir)
        .env("ATAC_WEB_DIR", web_dir)
        .env("ATAC_LOCAL_TOKEN", &token)
        .env("ATAC_DESKTOP", "1")
        .spawn()
        .map_err(|e| format!("ATAC couldn't start its server: {e}"))?;
    let (exited_tx, exited) = mpsc::channel();
    tauri::async_runtime::spawn(async move {
        while let Some(event) = events.recv().await {
            if let CommandEvent::Terminated(_) = event {
                let _ = exited_tx.send(());
            }
        }
    });
    if !wait_for(port) {
        let _ = child.kill();
        return Err("ATAC's server on this computer didn't start".to_owned());
    }
    *local = Some(LocalServer { child, exited, port, token: token.clone() });
    Ok((port, token))
}

/// Asks the server on this computer to shut down with SIGTERM, which it handles by stopping cleanly,
/// and kills it if it hasn't exited after a few seconds.
fn stop_local(app: &AppHandle) {
    let Some(local) = app.state::<AppState>().local.lock().unwrap().take() else { return };
    if local.exited.try_recv().is_ok() {
        return;
    }
    #[cfg(unix)]
    {
        // SAFETY: kill(2) only sends a signal, and the server hasn't exited, so the pid is still its own.
        unsafe { libc::kill(local.child.pid() as libc::pid_t, libc::SIGTERM) };
        if local.exited.recv_timeout(STOP_TIMEOUT).is_ok() {
            return;
        }
    }
    let _ = local.child.kill();
}

#[tauri::command]
async fn use_local(app: AppHandle) -> Result<(), String> {
    let handle = app.clone();
    let (port, token) = tauri::async_runtime::spawn_blocking(move || ensure_local(&handle)).await.map_err(|e| e.to_string())??;
    update_config(&app, |c| c.current = Some(LOCAL.to_owned()));
    go(&app, &format!("http://127.0.0.1:{port}/auth/local?token={token}"), "ATAC")
}

#[tauri::command]
fn open_server(app: AppHandle, server: String) -> Result<(), String> {
    let origin = origin_of(&server)?;
    update_config(&app, |c| {
        if !c.servers.contains(&origin) {
            c.servers.push(origin.clone());
        }
        c.current = Some(origin.clone());
    });
    go(&app, &format!("{origin}/"), &format!("ATAC — {}", host_of(&origin)))
}

#[tauri::command]
fn sign_in(app: AppHandle, server: String) -> Result<(), String> {
    begin_sign_in(&app, &origin_of(&server)?)
}

#[tauri::command]
fn cancel_sign_in(state: tauri::State<'_, AppState>) {
    state.sign_in.fetch_add(1, Ordering::SeqCst);
}

#[tauri::command]
fn forget_server(app: AppHandle, server: String) -> Config {
    update_config(&app, |c| {
        c.servers.retain(|s| *s != server);
        if c.current.as_deref() == Some(server.as_str()) {
            c.current = None;
        }
    })
}

fn begin_sign_in(app: &AppHandle, origin: &str) -> Result<(), String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let state_token = random(32);
    let verifier = random(64);
    let challenge: String = Sha256::digest(verifier.as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
    let generation = app.state::<AppState>().sign_in.fetch_add(1, Ordering::SeqCst) + 1;

    let mut url = Url::parse(&format!("{origin}/desktop/sign-in")).map_err(|e| e.to_string())?;
    url.query_pairs_mut()
        .append_pair("port", &port.to_string())
        .append_pair("state", &state_token)
        .append_pair("challenge", &challenge);
    app.opener().open_url(url.as_str(), None::<&str>).map_err(|e| format!("ATAC couldn't open your browser: {e}"))?;

    let (app, origin) = (app.clone(), origin.to_owned());
    std::thread::spawn(move || {
        if let Some(code) = wait_for_code(&app, listener, generation, &state_token) {
            finish_sign_in(&app, &origin, &code, &verifier);
        }
    });
    Ok(())
}

fn wait_for_code(app: &AppHandle, listener: TcpListener, generation: u64, state_token: &str) -> Option<String> {
    listener.set_nonblocking(true).ok()?;
    let deadline = Instant::now() + SIGN_IN_TIMEOUT;
    while Instant::now() < deadline && app.state::<AppState>().sign_in.load(Ordering::SeqCst) == generation {
        match listener.accept() {
            Ok((stream, _)) => {
                if let Some(code) = answer(stream, state_token) {
                    return Some(code);
                }
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(100)),
            Err(_) => return None,
        }
    }
    None
}

fn answer(mut stream: TcpStream, state_token: &str) -> Option<String> {
    stream.set_nonblocking(false).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut buf = Vec::new();
    let mut chunk = [0u8; 2048];
    while !buf.windows(4).any(|w| w == b"\r\n\r\n") && buf.len() < 16 * 1024 {
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
        }
    }
    let request = String::from_utf8_lossy(&buf);
    let target = request.lines().next().and_then(|line| line.split(' ').nth(1)).unwrap_or("");
    let url = Url::parse(&format!("http://127.0.0.1{target}")).ok();
    let param = |name: &str| url.as_ref().and_then(|u| u.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned()));

    let (status, message, code) = match url.as_ref().map(|u| u.path()) {
        Some("/callback") if param("state").as_deref() == Some(state_token) && param("code").is_some() => {
            ("200 OK", "The ATAC app is signed in. You can close this tab.", param("code"))
        }
        Some("/callback") => ("400 Bad Request", "This sign-in isn't the one the ATAC app started. Start again from the app.", None),
        _ => ("404 Not Found", "Not found", None),
    };
    let body = format!(
        "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'><title>ATAC</title>\
         <body style='font:16px system-ui;display:grid;place-items:center;height:90vh;color:#444'><p>{message}</p>"
    );
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    code
}

fn finish_sign_in(app: &AppHandle, origin: &str, code: &str, verifier: &str) {
    let Ok(mut url) = Url::parse(&format!("{origin}/auth/desktop")) else { return };
    url.query_pairs_mut().append_pair("code", code).append_pair("verifier", verifier);
    update_config(app, |c| {
        if !c.servers.iter().any(|s| s == origin) {
            c.servers.push(origin.to_owned());
        }
        c.current = Some(origin.to_owned());
    });
    let _ = go(app, url.as_str(), &format!("ATAC — {}", host_of(origin)));
    if let Ok(win) = window(app) {
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(AppState::default())
        .manage(updates::Updates::default())
        .invoke_handler(tauri::generate_handler![start, use_local, open_server, sign_in, cancel_sign_in, forget_server])
        .on_menu_event(on_menu)
        .setup(|app| {
            let handle = app.handle().clone();
            let config = load_config(&handle);
            *app.state::<AppState>().config.lock().unwrap() = config.clone();
            app.set_menu(build_menu(&handle, &config)?)?;

            let nav = handle.clone();
            let links = handle.clone();
            let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("ATAC")
                .inner_size(1280.0, 820.0)
                .initialization_script(if cfg!(target_os = "macos") {
                    "window.__ATAC_DESKTOP__ = true; window.__ATAC_TITLEBAR__ = 'overlay';"
                } else {
                    "window.__ATAC_DESKTOP__ = true;"
                });
            // The traffic lights line up with the web app's sidebar header: 44px tall, 16px left padding.
            #[cfg(target_os = "macos")]
            let builder = builder
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .traffic_light_position(tauri::LogicalPosition::new(16.0, 16.0));
            builder
                // Tauri's native drag-drop handler swallows file drops, so the page's own drop zones never see them.
                .disable_drag_drop_handler()
                // Links that ask for a new window, like a release's download, belong in the browser.
                .on_new_window(move |url, _| {
                    if matches!(url.scheme(), "http" | "https") {
                        let _ = links.opener().open_url(url.as_str(), None::<&str>);
                    }
                    NewWindowResponse::Deny
                })
                .on_navigation(move |url| {
                    if url.path() != SIGN_IN_WITH_BROWSER {
                        // Every page the window shows, since a server's page can move on to another address, like atac.localhost.
                        if matches!(url.scheme(), "http" | "https") {
                            allow_window_drag(&nav, url);
                        }
                        return true;
                    }
                    let origin = url.origin().ascii_serialization();
                    let known = nav.state::<AppState>().config.lock().unwrap().servers.contains(&origin);
                    if known {
                        // Navigating from inside this callback can deadlock the webview, so the switch happens after it returns.
                        let app = nav.clone();
                        std::thread::spawn(move || go_home(&app, Screen::Waiting { server: origin }));
                    }
                    false
                })
                .build()?;
            updates::watch(&handle);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build ATAC");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            stop_local(handle);
            updates::install_on_exit(handle);
        }
    });
}
