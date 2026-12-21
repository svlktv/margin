mod page;
mod store;
#[cfg(test)]
mod tests;

use std::{
    collections::{HashMap, HashSet},
    env, fs,
    net::{IpAddr, SocketAddr},
    path::PathBuf,
    sync::Arc,
};

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, FromRequestParts, Path, State},
    http::{HeaderValue, Method, StatusCode, header, request::Parts},
    response::{Html, IntoResponse, Redirect, Response},
    routing::get,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tower_http::{
    cors::{AllowOrigin, CorsLayer},
    set_header::SetResponseHeaderLayer,
};
use url::Url;
use uuid::Uuid;

use self::{
    page::Page,
    store::{Metadata, Store},
};

const MAX_SNAPSHOT_BYTES: usize = 32 * 1024 * 1024;
const PAGE_POLICY: &str = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox allow-downloads";

struct Config {
    listen: SocketAddr,
    database: PathBuf,
    origin: String,
    editors: Vec<HeaderValue>,
    publishers: HashMap<[u8; 32], String>,
}

struct App {
    config: Config,
    store: Store,
}

fn valid_key(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 256
        && !value.starts_with('.')
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

fn origin_only(value: &str) -> store::Result<String> {
    let url = Url::parse(value)?;
    let loopback = url.host_str().is_some_and(|host| {
        host == "localhost"
            || host
                .trim_matches(['[', ']'])
                .parse::<IpAddr>()
                .is_ok_and(|ip| ip.is_loopback())
    });
    if !(url.scheme() == "https" || url.scheme() == "http" && loopback)
        || !url.has_host()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Expected an HTTPS origin or a loopback HTTP origin".into());
    }
    Ok(url.origin().ascii_serialization())
}

impl Config {
    fn from_env() -> store::Result<Self> {
        let keys: HashMap<String, String> =
            serde_json::from_slice(&fs::read(env::var("MARGIN_PUBLISHERS_FILE")?)?)?;
        let mut publishers = HashMap::new();
        for (publisher, digest) in keys {
            if !valid_key(&publisher) {
                return Err("Invalid publisher name".into());
            }
            let mut hash = [0; 32];
            hex::decode_to_slice(digest, &mut hash)?;
            if publishers.insert(hash, publisher).is_some() {
                return Err("A publisher token is reused".into());
            }
        }
        if publishers.is_empty() {
            return Err("Configure at least one publisher".into());
        }
        let mut editors = Vec::new();
        for editor in env::var("MARGIN_EDITOR_ORIGINS")
            .unwrap_or_default()
            .split(',')
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            editors.push(HeaderValue::from_str(&origin_only(editor)?)?);
        }
        Ok(Self {
            listen: env::var("MARGIN_PUBLISH_LISTEN")
                .unwrap_or_else(|_| "127.0.0.1:8787".to_owned())
                .parse()?,
            database: env::var("MARGIN_PUBLISH_DATABASE")?.into(),
            origin: origin_only(&env::var("MARGIN_PUBLIC_ORIGIN")?)?,
            editors,
            publishers,
        })
    }
}

#[derive(Serialize)]
struct ErrorMessage {
    error: &'static str,
}

struct Fault(StatusCode, &'static str);

impl IntoResponse for Fault {
    fn into_response(self) -> Response {
        (self.0, Json(ErrorMessage { error: self.1 })).into_response()
    }
}

struct Publisher(String);

impl FromRequestParts<Arc<App>> for Publisher {
    type Rejection = Fault;

    async fn from_request_parts(parts: &mut Parts, app: &Arc<App>) -> Result<Self, Fault> {
        let token = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.strip_prefix("Bearer "))
            .filter(|value| value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit()))
            .ok_or(Fault(StatusCode::UNAUTHORIZED, "unauthorized"))?;
        let digest: [u8; 32] = Sha256::digest(token.as_bytes()).into();
        app.config
            .publishers
            .get(&digest)
            .cloned()
            .map(Self)
            .ok_or(Fault(StatusCode::UNAUTHORIZED, "unauthorized"))
    }
}

impl Publisher {
    fn key(&self, space: &str, object: &str) -> Result<String, Fault> {
        if !valid_key(space) || !valid_key(object) {
            return Err(Fault(StatusCode::BAD_REQUEST, "invalid_object"));
        }
        Ok(format!("{}/{space}/{object}", self.0))
    }
}

async fn run_work<T: Send + 'static>(
    task: impl FnOnce() -> store::Result<T> + Send + 'static,
) -> Result<T, Fault> {
    match tokio::task::spawn_blocking(task).await {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(error)) => {
            eprintln!("Publication storage: {error}");
            Err(Fault(StatusCode::INTERNAL_SERVER_ERROR, "storage_error"))
        }
        Err(_) => Err(Fault(StatusCode::INTERNAL_SERVER_ERROR, "storage_error")),
    }
}

#[derive(Deserialize, Serialize)]
struct Publication {
    #[serde(flatten)]
    metadata: Metadata,
    url: String,
}

impl Publication {
    fn new(metadata: Metadata, origin: &str) -> Self {
        Self {
            url: format!("{origin}/p/{}/", metadata.id),
            metadata,
        }
    }
}

async fn list(
    State(app): State<Arc<App>>,
    Publisher(publisher): Publisher,
) -> Result<Json<Vec<Publication>>, Fault> {
    let origin = app.config.origin.clone();
    let result = run_work(move || app.store.list(&publisher)).await?;
    Ok(Json(
        result
            .into_iter()
            .map(|metadata| Publication::new(metadata, &origin))
            .collect(),
    ))
}

async fn status(
    State(app): State<Arc<App>>,
    publisher: Publisher,
    Path((space, object)): Path<(String, String)>,
) -> Result<Json<Publication>, Fault> {
    let key = publisher.key(&space, &object)?;
    let origin = app.config.origin.clone();
    run_work(move || app.store.get(&key))
        .await?
        .map(|metadata| Json(Publication::new(metadata, &origin)))
        .ok_or(Fault(StatusCode::NOT_FOUND, "not_published"))
}

#[derive(Deserialize)]
struct Snapshot {
    revision: Option<String>,
    pages: Vec<Page>,
}

async fn publish(
    State(app): State<Arc<App>>,
    publisher: Publisher,
    Path((space, object)): Path<(String, String)>,
    Json(snapshot): Json<Snapshot>,
) -> Result<Json<Publication>, Fault> {
    let key = publisher.key(&space, &object)?;
    let mut files = HashSet::new();
    let mut title = None;
    for page in &snapshot.pages {
        if !page::valid_file(&page.file)
            || !files.insert(&page.file)
            || page.title.trim().is_empty()
            || page.title.len() > 4096
        {
            return Err(Fault(StatusCode::BAD_REQUEST, "invalid_snapshot"));
        }
        if page.file == "index.html" {
            title = Some(page.title.clone());
        }
    }
    let title = title.ok_or(Fault(StatusCode::BAD_REQUEST, "invalid_snapshot"))?;
    let origin = app.config.origin.clone();
    let metadata = Metadata {
        id: Uuid::new_v4().simple().to_string(),
        title,
        revision: String::new(),
        space_id: space,
        object_id: object,
        updated_at: 0,
        files: Vec::new(),
    };
    run_work(move || {
        let pages = snapshot
            .pages
            .iter()
            .map(|document| (document.file.clone(), page::render(document)))
            .collect();
        app.store
            .publish(&key, snapshot.revision.as_deref(), metadata, pages)
    })
    .await?
    .map(|metadata| Json(Publication::new(metadata, &origin)))
    .ok_or(Fault(StatusCode::CONFLICT, "revision_changed"))
}

#[derive(Deserialize)]
struct Revision {
    revision: String,
}

async fn remove(
    State(app): State<Arc<App>>,
    publisher: Publisher,
    Path((space, object)): Path<(String, String)>,
    Json(expected): Json<Revision>,
) -> Result<StatusCode, Fault> {
    let key = publisher.key(&space, &object)?;
    if !run_work(move || app.store.remove(&key, &expected.revision)).await? {
        return Err(Fault(StatusCode::CONFLICT, "revision_changed"));
    }
    Ok(StatusCode::NO_CONTENT)
}

fn missing() -> Response {
    (StatusCode::NOT_FOUND, Html("<!doctype html><meta charset=utf-8><title>Страница недоступна · Margin</title><h1>Страница недоступна</h1>")).into_response()
}

async fn public_page(app: Arc<App>, id: String, file: String) -> Result<Response, Fault> {
    if id.len() != 32
        || !id.bytes().all(|byte| byte.is_ascii_hexdigit())
        || !page::valid_file(&file)
    {
        return Ok(missing());
    }
    Ok(run_work(move || app.store.page(&id, &file))
        .await?
        .map_or_else(missing, |document| Html(document).into_response()))
}

fn router(app: Arc<App>) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::list(app.config.editors.clone()))
        .allow_methods([Method::GET, Method::PUT, Method::DELETE])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE]);
    let api = Router::new()
        .route("/api/v1/publications", get(list))
        .route(
            "/api/v1/publications/{space}/{object}",
            get(status).put(publish).delete(remove),
        )
        .layer(DefaultBodyLimit::max(MAX_SNAPSHOT_BYTES))
        .layer(cors);
    let pages = Router::new()
        .route(
            "/p/{id}",
            get(|Path(id): Path<String>| async move {
                if valid_key(&id) {
                    Redirect::temporary(&format!("/p/{id}/")).into_response()
                } else {
                    missing()
                }
            }),
        )
        .route(
            "/p/{id}/",
            get(|State(app): State<Arc<App>>, Path(id): Path<String>| {
                public_page(app, id, "index.html".to_owned())
            }),
        )
        .route(
            "/p/{id}/{file}",
            get(
                |State(app): State<Arc<App>>, Path((id, file)): Path<(String, String)>| {
                    public_page(app, id, file)
                },
            ),
        )
        .layer(SetResponseHeaderLayer::overriding(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(PAGE_POLICY),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::REFERRER_POLICY,
            HeaderValue::from_static("no-referrer"),
        ));
    api.merge(pages)
        .layer(SetResponseHeaderLayer::overriding(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-store"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .with_state(app)
}

#[tokio::main]
async fn main() -> store::Result<()> {
    if env::args().nth(1).as_deref() == Some("token") {
        let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        println!(
            "{}",
            serde_json::json!({"token": token, "sha256": hex::encode(Sha256::digest(token.as_bytes()))})
        );
        return Ok(());
    }
    let config = Config::from_env()?;
    let store = Store::open(&config.database)?;
    let listener = tokio::net::TcpListener::bind(config.listen).await?;
    println!("Margin Publisher listening on {}", listener.local_addr()?);
    axum::serve(listener, router(Arc::new(App { config, store })))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}
