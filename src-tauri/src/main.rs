#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod heart;
mod publisher;

use std::{io, path::PathBuf};

use heart::{Connection, Heart};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tauri::webview::NewWindowResponse;
use tauri::{Manager, RunEvent, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

struct LocalProfile {
    credential_service: String,
}

#[tauri::command]
fn desktop_connection(heart: State<'_, Heart>) -> Connection {
    heart.connection()
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct OpenOptions {
    title: Option<String>,
    properties: Vec<String>,
    filters: Vec<OpenFilter>,
}

#[derive(Deserialize)]
struct OpenFilter {
    name: String,
    extensions: Vec<String>,
}

#[tauri::command]
async fn desktop_pick_files(
    app: tauri::AppHandle,
    options: OpenOptions,
) -> Result<Vec<PathBuf>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut picker = app.dialog().file();
        if let Some(title) = options.title {
            picker = picker.set_title(title);
        }
        for filter in &options.filters {
            let extensions: Vec<&str> = filter.extensions.iter().map(String::as_str).collect();
            if !extensions.is_empty() {
                picker = picker.add_filter(&filter.name, &extensions);
            }
        }

        let multiple = options
            .properties
            .iter()
            .any(|value| value == "multiSelections");
        let folder = options
            .properties
            .iter()
            .any(|value| value == "openDirectory");
        let paths = match (folder, multiple) {
            (true, true) => picker.blocking_pick_folders().unwrap_or_default(),
            (true, false) => picker.blocking_pick_folder().into_iter().collect(),
            (false, true) => picker.blocking_pick_files().unwrap_or_default(),
            (false, false) => picker.blocking_pick_file().into_iter().collect(),
        };
        paths
            .into_iter()
            .map(|path| path.into_path().map_err(|error| error.to_string()))
            .collect()
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
fn desktop_open_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let url = Url::parse(&url).map_err(|_| "Invalid link")?;
    if !matches!(url.scheme(), "http" | "https" | "mailto" | "tel") {
        return Err("Unsupported link".into());
    }
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn desktop_window(window: WebviewWindow, action: String) -> Result<(), String> {
    let outcome = match action.as_str() {
        "minimize" => window.minimize(),
        "maximize" => window.is_maximized().and_then(|maximized| {
            if maximized {
                window.unmaximize()
            } else {
                window.maximize()
            }
        }),
        "toggleFullScreen" => window
            .is_fullscreen()
            .and_then(|full| window.set_fullscreen(!full)),
        "focusWindow" => window.set_focus(),
        "close" | "exit" | "shutdown" => window.close(),
        _ => return Err("Unknown window action".into()),
    };
    outcome.map_err(|error| error.to_string())
}

#[tauri::command]
fn desktop_credential(
    profile: State<'_, LocalProfile>,
    action: String,
    key: String,
    value: Option<String>,
) -> Result<Option<String>, String> {
    if key.is_empty() || key.len() > 160 || key.chars().any(char::is_control) {
        return Err("Invalid credential name".into());
    }
    credential(&profile.credential_service, &action, &key, value.as_deref())
}

#[cfg(windows)]
fn credential(
    service: &str,
    action: &str,
    key: &str,
    value: Option<&str>,
) -> Result<Option<String>, String> {
    let entry =
        keyring::Entry::new(service, key).map_err(|_| "Credential Manager is unavailable")?;
    let result = match action {
        "get" => entry.get_password().map(Some),
        "set" => entry
            .set_password(value.ok_or("Missing credential")?)
            .map(|()| None),
        "delete" => entry.delete_credential().map(|()| None),
        _ => return Err("Unknown credential action".into()),
    };
    match result {
        Err(keyring::Error::NoEntry) => Ok(None),
        other => other.map_err(|_| "Credential Manager request failed".into()),
    }
}

#[cfg(not(windows))]
fn credential(
    _service: &str,
    _action: &str,
    _key: &str,
    _value: Option<&str>,
) -> Result<Option<String>, String> {
    Err("Desktop credential storage is supported on Windows".into())
}

fn app_origin(url: &Url) -> bool {
    matches!(
        (url.scheme(), url.host_str(), url.port()),
        ("http", Some("tauri.localhost"), None) | ("tauri", Some("localhost"), None)
    )
}

fn main() -> tauri::Result<()> {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            desktop_connection,
            desktop_pick_files,
            desktop_open_url,
            desktop_window,
            desktop_credential,
            publisher::desktop_publisher_connect,
            publisher::desktop_publisher_origin,
            publisher::desktop_publisher_request
        ])
        .setup(|app| {
            let profile = std::env::var_os("MARGIN_DESKTOP_PROFILE")
                .map(PathBuf::from)
                .unwrap_or(app.path().app_local_data_dir()?);
            if !profile.is_absolute() {
                return Err(io::Error::other("The desktop profile path must be absolute").into());
            }
            std::fs::create_dir_all(&profile)?;
            let profile_identity = profile.canonicalize()?;
            let webview_data = profile.join("webview");
            std::fs::create_dir_all(&webview_data)?;
            let binary = std::env::current_exe()?.with_file_name(if cfg!(windows) {
                "anytypeHelper.exe"
            } else {
                "anytypeHelper"
            });
            app.manage(Heart::start(&binary, &profile)?);
            app.manage(publisher::client()?);
            app.manage(LocalProfile {
                credential_service: format!(
                    "org.svlktv.margin:{:x}",
                    Sha256::digest(profile_identity.to_string_lossy().as_bytes())
                ),
            });

            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Margin")
                .inner_size(1400.0, 900.0)
                .min_inner_size(760.0, 540.0)
                .data_directory(webview_data)
                .on_navigation(app_origin)
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .build()?;
            Ok(())
        })
        .build(tauri::generate_context!())?;
    app.run(|handle, event| {
        if matches!(event, RunEvent::Exit) {
            handle.state::<Heart>().stop();
        }
    });
    Ok(())
}
