use std::time::Duration;

use reqwest::{Client, Method, redirect::Policy};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{State, Url};

use crate::{LocalProfile, credential};

const PUBLICATIONS_PATH: &str = "/api/v1/publications";
const MAX_SNAPSHOT_BYTES: usize = 32 * 1024 * 1024;
const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;

pub fn client() -> Result<Client, reqwest::Error> {
    Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(45))
        .redirect(Policy::none())
        .build()
}

fn valid_key(value: &str) -> bool {
    let bytes = value.as_bytes();
    let valid_base = |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-');
    bytes.len() <= 256
        && bytes.first().is_some_and(|byte| valid_base(*byte))
        && bytes.iter().all(|byte| valid_base(*byte) || *byte == b'.')
}

fn valid_hex(value: &str, length: usize) -> bool {
    value.len() == length && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

#[derive(Deserialize, Serialize)]
struct Connection {
    origin: String,
    token: String,
}

impl Connection {
    fn new(address: &str, token: &str) -> Result<Self, String> {
        let url = Url::parse(address.trim()).map_err(|_| "Invalid publishing address")?;
        let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
        if !(url.scheme() == "https" || url.scheme() == "http" && loopback)
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.path() != "/"
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err("Invalid publishing address".into());
        }
        let token = token.trim();
        if !valid_hex(token, 64) {
            return Err("Invalid publisher token".into());
        }
        Ok(Self {
            origin: url.origin().ascii_serialization(),
            token: token.to_owned(),
        })
    }

    fn load(profile: &LocalProfile, account_id: &str) -> Result<Option<Self>, String> {
        publishing_credential(profile, "get", account_id, None)?
            .map(|value| {
                let saved: Self = serde_json::from_str(&value)
                    .map_err(|_| "Invalid stored publishing connection")?;
                Self::new(&saved.origin, &saved.token)
            })
            .transpose()
    }
}

fn publishing_credential(
    profile: &LocalProfile,
    action: &str,
    account_id: &str,
    value: Option<&str>,
) -> Result<Option<String>, String> {
    if !valid_key(account_id) {
        return Err("Invalid publishing account".into());
    }
    let service = format!("{}:publisher", profile.credential_service);
    credential(&service, action, account_id, value)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Target {
    space_id: String,
    object_id: String,
}

impl Target {
    fn path(&self) -> Result<String, String> {
        if !valid_key(&self.space_id) || !valid_key(&self.object_id) {
            return Err("Invalid publication target".into());
        }
        Ok(format!(
            "{PUBLICATIONS_PATH}/{}/{}",
            self.space_id, self.object_id
        ))
    }
}

#[derive(Deserialize, Serialize)]
pub(super) struct Page {
    file: String,
    title: String,
    language: String,
    body: String,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub(super) enum Command {
    List,
    Status {
        #[serde(flatten)]
        target: Target,
    },
    Publish {
        #[serde(flatten)]
        target: Target,
        revision: Option<String>,
        pages: Vec<Page>,
    },
    Remove {
        #[serde(flatten)]
        target: Target,
        revision: String,
    },
}

#[derive(Serialize)]
struct Snapshot {
    revision: Option<String>,
    pages: Vec<Page>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Publication {
    id: String,
    revision: String,
    title: String,
    url: String,
    space_id: String,
    object_id: String,
    updated_at: u64,
}

impl Publication {
    fn verify(&self, origin: &str) -> Result<(), String> {
        if !valid_hex(&self.id, 32)
            || !valid_hex(&self.revision, 32)
            || self.url != format!("{origin}/p/{}/", self.id)
            || !valid_key(&self.space_id)
            || !valid_key(&self.object_id)
        {
            return Err("Invalid publication response".into());
        }
        Ok(())
    }
}

#[derive(Serialize, Default)]
pub struct Reply {
    status: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    publication: Option<Publication>,
    #[serde(skip_serializing_if = "Option::is_none")]
    publications: Option<Vec<Publication>>,
}

async fn request(
    client: &Client,
    connection: &Connection,
    command: Command,
) -> Result<Reply, String> {
    let list = matches!(command, Command::List);
    let (method, path, body) = match command {
        Command::List => (Method::GET, PUBLICATIONS_PATH.to_owned(), None),
        Command::Status { target } => (Method::GET, target.path()?, None),
        Command::Publish {
            target,
            revision,
            pages,
        } => (
            Method::PUT,
            target.path()?,
            Some(
                serde_json::to_vec(&Snapshot { revision, pages })
                    .map_err(|_| "Invalid snapshot")?,
            ),
        ),
        Command::Remove { target, revision } => (
            Method::DELETE,
            target.path()?,
            Some(
                serde_json::to_vec(&json!({ "revision": revision }))
                    .map_err(|_| "Invalid revision")?,
            ),
        ),
    };
    let mut request = client
        .request(method, format!("{}{path}", connection.origin))
        .bearer_auth(&connection.token)
        .header("Cache-Control", "no-store");
    if let Some(bytes) = body {
        if bytes.len() > MAX_SNAPSHOT_BYTES {
            return Ok(Reply {
                status: 413,
                ..Reply::default()
            });
        }
        request = request
            .header("Content-Type", "application/json")
            .body(bytes);
    }

    let mut response = request
        .send()
        .await
        .map_err(|_| "Publishing request failed")?;
    let status = response.status();
    let mut reply = Reply {
        status: status.as_u16(),
        ..Reply::default()
    };
    if !status.is_success() || reply.status == 204 {
        return Ok(reply);
    }

    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Publishing response failed")?
    {
        if bytes.len() + chunk.len() > MAX_RESPONSE_BYTES {
            return Err("Publishing response is too large".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    if list {
        let publications: Vec<Publication> =
            serde_json::from_slice(&bytes).map_err(|_| "Invalid publication list")?;
        for item in &publications {
            item.verify(&connection.origin)?;
        }
        reply.publications = Some(publications);
    } else {
        let publication: Publication =
            serde_json::from_slice(&bytes).map_err(|_| "Invalid publication response")?;
        publication.verify(&connection.origin)?;
        reply.publication = Some(publication);
    }
    Ok(reply)
}

#[tauri::command]
pub async fn desktop_publisher_connect(
    profile: State<'_, LocalProfile>,
    client: State<'_, Client>,
    account_id: String,
    address: String,
    token: String,
) -> Result<Reply, String> {
    if !valid_key(&account_id) {
        return Err("Invalid publishing account".into());
    }
    let connection = Connection::new(&address, &token)?;
    let reply = request(&client, &connection, Command::List).await?;
    if reply.status == 200 {
        let value =
            serde_json::to_string(&connection).map_err(|_| "Invalid publishing connection")?;
        publishing_credential(&profile, "set", &account_id, Some(&value))?;
    }
    Ok(reply)
}

#[tauri::command]
pub fn desktop_publisher_origin(
    profile: State<'_, LocalProfile>,
    account_id: String,
) -> Result<String, String> {
    Ok(Connection::load(&profile, &account_id)?.map_or_else(String::new, |value| value.origin))
}

#[tauri::command]
pub async fn desktop_publisher_request(
    profile: State<'_, LocalProfile>,
    client: State<'_, Client>,
    account_id: String,
    command: Command,
) -> Result<Reply, String> {
    match Connection::load(&profile, &account_id)? {
        Some(connection) => request(&client, &connection, command).await,
        None => Ok(Reply {
            status: 401,
            ..Reply::default()
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn connection_accepts_https_and_loopback_http_origins_only() {
        let token = "1".repeat(64);
        for origin in [
            "https://notes.example.org",
            "http://127.0.0.1:8787",
            "http://[::1]:8787",
        ] {
            assert_eq!(Connection::new(origin, &token).unwrap().origin, origin);
        }
        for invalid in [
            "http://notes.example.org",
            "https://someone:password@notes.example.org",
            "https://notes.example.org/publications",
            "https://notes.example.org/?",
            "https://notes.example.org/#",
        ] {
            assert!(Connection::new(invalid, &token).is_err());
        }
        assert!(Connection::new("https://notes.example.org", "wrong key").is_err());
    }

    #[test]
    fn publication_keys_keep_requests_on_the_selected_endpoint() {
        let target = |object_id: &str| Target {
            space_id: "team.network".into(),
            object_id: object_id.into(),
        };
        assert_eq!(
            target("branch-a").path().unwrap(),
            "/api/v1/publications/team.network/branch-a"
        );
        for invalid in ["", "..", "../project", "x%2fother", "x?other"] {
            assert!(target(invalid).path().is_err());
        }
    }
}
