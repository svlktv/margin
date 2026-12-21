use std::{
    io,
    path::{Path, PathBuf},
    time::Duration,
};

use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use percent_encoding::percent_decode_str;
use serde_json::{Value, json};
use tokio::{fs, net::TcpListener};
use uuid::Uuid;

const MAX_FILE_BYTES: usize = 32 * 1024 * 1024;
const FILE_LIFETIME: Duration = Duration::from_secs(60 * 60);

#[tokio::main]
async fn main() -> io::Result<()> {
    let staging = PathBuf::from("/tmp/margin-uploads");
    fs::create_dir_all(&staging).await?;
    let sweep_path = staging.clone();
    tokio::spawn(async move {
        let mut timer = tokio::time::interval(Duration::from_secs(600));
        loop {
            timer.tick().await;
            if let Err(error) = remove_expired_uploads(&sweep_path).await {
                eprintln!("Upload cleanup: {}", error.kind());
            }
        }
    });

    let app = Router::new()
        .route("/api/web-upload", post(upload))
        .layer(DefaultBodyLimit::max(MAX_FILE_BYTES))
        .with_state(staging);
    let listener = TcpListener::bind("0.0.0.0:8789").await?;
    axum::serve(listener, app).await
}

async fn upload(
    State(staging): State<PathBuf>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, StatusCode> {
    let filename = headers
        .get("x-margin-filename")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| percent_decode_str(value).decode_utf8().ok())
        .filter(|value| valid_filename(value))
        .ok_or(StatusCode::BAD_REQUEST)?;

    let directory = staging.join(Uuid::new_v4().to_string());
    fs::create_dir(&directory)
        .await
        .map_err(|_| StatusCode::INSUFFICIENT_STORAGE)?;
    let path = directory.join(filename.as_ref());
    if fs::write(&path, body).await.is_err() {
        let _ = fs::remove_dir_all(&directory).await;
        return Err(StatusCode::INSUFFICIENT_STORAGE);
    }
    Ok(Json(json!({ "path": path })))
}

fn valid_filename(filename: &str) -> bool {
    !filename.trim().is_empty()
        && filename.len() <= 240
        && filename != "."
        && filename != ".."
        && !filename.contains(['/', '\\'])
        && !filename.chars().any(char::is_control)
}

async fn remove_expired_uploads(staging: &Path) -> io::Result<()> {
    let mut entries = fs::read_dir(staging).await?;
    while let Some(entry) = entries.next_entry().await? {
        if !entry.file_type().await?.is_dir()
            || Uuid::parse_str(&entry.file_name().to_string_lossy()).is_err()
        {
            continue;
        }
        let age = entry.metadata().await?.modified()?.elapsed();
        if age.is_ok_and(|age| age > FILE_LIFETIME) {
            let _ = fs::remove_dir_all(entry.path()).await;
        }
    }
    Ok(())
}
