#![windows_subsystem = "windows"]

use std::{fs, path::PathBuf, time::Duration};
use tauri::{
    Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    menu::{Menu, MenuItem},
    webview::NewWindowResponse,
};

const INVALID: &str = "Укажите домен команды или ссылку приглашения HTTPS.";
const OFFLINE: &str = "Не удалось открыть Margin. Проверьте адрес и подключение к сети.";
const LOCAL_ERROR: &str = "Не удалось сохранить адрес на этом компьютере.";

fn preference(window: &WebviewWindow) -> Result<PathBuf, &'static str> {
    let dir = window.path().app_config_dir().map_err(|_| LOCAL_ERROR)?;
    fs::create_dir_all(&dir).map_err(|_| LOCAL_ERROR)?;
    Ok(dir.join("server.txt"))
}

fn team_url(input: &str) -> Result<Url, &'static str> {
    let input = input.trim();
    let url = if input.contains("://") {
        Url::parse(input)
    } else {
        Url::parse(&format!("https://{input}"))
    };
    let mut url = url.map_err(|_| INVALID)?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url
            .host_str()
            .is_none_or(|host| host == "tauri.localhost" || host == "ipc.localhost")
    {
        return Err(INVALID);
    }
    url.set_fragment(None);
    if url.path() != "/team/join" {
        url.set_path("/");
        url.set_query(None);
    }
    Ok(url)
}

#[tauri::command]
fn previous(window: WebviewWindow) -> Result<String, &'static str> {
    if window.label() != "setup" {
        return Err(INVALID);
    }
    Ok(fs::read_to_string(preference(&window)?).unwrap_or_default())
}

#[tauri::command]
async fn connect(window: WebviewWindow, address: String) -> Result<(), &'static str> {
    if window.label() != "setup" {
        return Err(INVALID);
    }
    let url = team_url(&address)?;
    let origin = url.origin();
    let manifest = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| OFFLINE)?
        .get(url.join("/margin.webmanifest").map_err(|_| INVALID)?)
        .send()
        .await
        .map_err(|_| OFFLINE)?
        .error_for_status()
        .map_err(|_| OFFLINE)?
        .json::<serde_json::Value>()
        .await
        .map_err(|_| OFFLINE)?;
    if manifest["name"] != "Margin" {
        return Err(OFFLINE);
    }

    let app = window.app_handle();
    let account = MenuItem::with_id(app, "account", "Аккаунт и пароль", true, None::<&str>)
        .map_err(|_| LOCAL_ERROR)?;
    let switch = MenuItem::with_id(app, "switch", "Сменить сервер…", true, None::<&str>)
        .map_err(|_| LOCAL_ERROR)?;
    let menu = Menu::with_items(app, &[&account, &switch]).map_err(|_| LOCAL_ERROR)?;
    let account_url = url.join("/team/account").map_err(|_| INVALID)?;
    // Only persist the origin. Invitation URLs are private and expire when rotated.
    fs::write(preference(&window)?, origin.ascii_serialization()).map_err(|_| LOCAL_ERROR)?;
    let team = WebviewWindowBuilder::new(app, "team", WebviewUrl::External(url))
        .title("Margin")
        .inner_size(1240., 820.)
        .min_inner_size(480., 460.)
        .disable_drag_drop_handler()
        .menu(menu)
        .on_navigation(move |next| next.origin() == origin)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_menu_event(move |current, event| match event.id().as_ref() {
            "account" => {
                if let Some(view) = current.get_webview_window("team") {
                    let _ = view.navigate(account_url.clone());
                }
            }
            "switch" => {
                if let Ok(setup) = setup_window(current.app_handle(), false) {
                    let _ = setup.set_focus();
                    let _ = current.destroy();
                }
            }
            _ => {}
        })
        .build()
        .map_err(|_| OFFLINE)?;
    let _ = team.set_focus();
    let _ = window.destroy();
    Ok(())
}

fn setup_window(app: &tauri::AppHandle, auto: bool) -> tauri::Result<WebviewWindow> {
    let builder = WebviewWindowBuilder::new(app, "setup", WebviewUrl::App("index.html".into()))
        .title("Подключение к Margin")
        .inner_size(600., 520.)
        .min_inner_size(380., 410.)
        .center()
        .on_navigation(|url| url.host_str() == Some("tauri.localhost") || url.scheme() == "tauri");
    if auto {
        builder
            .initialization_script("window.autoConnect = true;")
            .build()
    } else {
        builder.build()
    }
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![previous, connect])
        .setup(|app| {
            setup_window(app.handle(), true)?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Margin");
}
