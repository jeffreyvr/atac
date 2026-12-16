//! Keeps the app, and with it the bundled server and web files, on the newest release.
//!
//! Everything here is native: the prompt is a system dialog, so it never touches the page in the
//! window, whether that page comes from this computer's server or a remote one.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::{Update, UpdaterExt};

pub const CHECK_FOR_UPDATES: &str = "check-for-updates";
const FIRST_CHECK_AFTER: Duration = Duration::from_secs(10);
const CHECK_EVERY: Duration = Duration::from_secs(6 * 3600);

struct Ready {
    update: Update,
    bytes: Vec<u8>,
}

#[derive(Default)]
pub struct Updates {
    checking: AtomicBool,
    /// A downloaded, verified update the user hasn't relaunched for yet. It installs when ATAC quits.
    ready: Mutex<Option<Ready>>,
}

/// Checks a little after launch and then every few hours. Development builds only check from the menu.
pub fn watch(app: &AppHandle) {
    if cfg!(debug_assertions) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(FIRST_CHECK_AFTER);
        loop {
            check(&app, false);
            std::thread::sleep(CHECK_EVERY);
        }
    });
}

/// Check for Updates… in the menu: says so when there's nothing new or the check fails.
pub fn check_from_menu(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || check(&app, true));
}

/// Runs on its own thread, since the dialogs block until answered.
fn check(app: &AppHandle, manual: bool) {
    let updates = app.state::<Updates>();
    if updates.checking.swap(true, Ordering::SeqCst) {
        if manual {
            app.dialog().message("ATAC is already checking for updates, and asks you once it has one.").title("Check for Updates").blocking_show();
        }
        return;
    }
    let result = find_and_offer(app, manual);
    updates.checking.store(false, Ordering::SeqCst);
    if let Err(e) = result {
        eprintln!("ATAC update check failed: {e}");
        if manual {
            app.dialog()
                .message(format!("ATAC couldn't check for updates. {e}"))
                .title("Check for Updates")
                .kind(MessageDialogKind::Error)
                .blocking_show();
        }
    }
}

fn find_and_offer(app: &AppHandle, manual: bool) -> Result<(), String> {
    let updates = app.state::<Updates>();
    let found = tauri::async_runtime::block_on(async { app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string()) })?;
    let Some(update) = found else {
        if manual {
            app.dialog()
                .message(format!("ATAC {} is the newest version.", app.package_info().version))
                .title("ATAC is up to date")
                .blocking_show();
        }
        return Ok(());
    };

    let already = updates.ready.lock().unwrap().as_ref().map(|r| r.update.version.clone());
    if already.as_deref() == Some(update.version.as_str()) {
        // Downloaded earlier and the user chose Later; only ask again when they ask.
        if !manual {
            return Ok(());
        }
    } else {
        // The server keeps running while this downloads, so nothing stops until the user says so.
        let bytes = tauri::async_runtime::block_on(update.download(|_, _| {}, || {})).map_err(|e| e.to_string())?;
        *updates.ready.lock().unwrap() = Some(Ready { update, bytes });
    }
    offer(app)
}

fn offer(app: &AppHandle) -> Result<(), String> {
    let version = match app.state::<Updates>().ready.lock().unwrap().as_ref() {
        Some(ready) => ready.update.version.clone(),
        None => return Ok(()),
    };
    let local = app.state::<crate::AppState>().local.lock().unwrap().is_some();
    let mut message = format!("ATAC {version} is ready to install. You have {}.\n\n", app.package_info().version);
    if local {
        message.push_str("Relaunching stops the ATAC server on this computer, along with any agent turn it's running. ");
    }
    message.push_str("If you choose Later, the update installs the next time you quit ATAC.");
    let relaunch = app
        .dialog()
        .message(message)
        .title(format!("Update to ATAC {version}"))
        .buttons(MessageDialogButtons::OkCancelCustom("Relaunch Now".into(), "Later".into()))
        .blocking_show();
    if !relaunch {
        return Ok(());
    }
    install(app)?;
    crate::stop_local(app);
    app.restart();
}

/// Swaps the new app into place. The running app and server keep working from the old files until they exit.
fn install(app: &AppHandle) -> Result<(), String> {
    let Some(ready) = app.state::<Updates>().ready.lock().unwrap().take() else { return Ok(()) };
    ready.update.install(&ready.bytes).map_err(|e| format!("ATAC couldn't install the update. {e}"))
}

/// Installs an update the user put off, as ATAC quits.
pub fn install_on_exit(app: &AppHandle) {
    if let Err(e) = install(app) {
        eprintln!("{e}");
    }
}
