use axum::{
    extract::{
        FromRequest, Multipart, Path, Request, State,
        multipart::{Field, MultipartError},
    },
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use uuid::Uuid;

use crate::{
    App, Fault, JsonResult, NewReply, model::Attachment, principal, run, save_reply, team,
    visible_ticket,
};

pub const MAX_FILE_BYTES: usize = 10 * 1024 * 1024;
const MAX_FILES: usize = 5;
const MAX_REPLY_JSON: usize = 64 * 1024;
pub const MAX_UPLOAD_BODY: usize = MAX_FILE_BYTES + MAX_REPLY_JSON + 16 * 1024;

pub struct Upload {
    pub meta: Attachment,
    pub bytes: Vec<u8>,
}

fn too_large() -> Fault {
    Fault(StatusCode::PAYLOAD_TOO_LARGE, "attachments_too_large")
}

fn multipart_error(error: MultipartError) -> Fault {
    if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
        too_large()
    } else {
        Fault::invalid()
    }
}

async fn field_bytes(mut field: Field<'_>, limit: usize) -> Result<Vec<u8>, Fault> {
    let mut bytes = Vec::new();
    while let Some(chunk) = field.chunk().await.map_err(multipart_error)? {
        if chunk.len() > limit - bytes.len() {
            return Err(too_large());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub async fn upload(
    State(store): State<App>,
    headers: HeaderMap,
    Path(id): Path<u64>,
    request: Request,
) -> JsonResult {
    run(store.clone(), headers.clone(), false, move |data, user| {
        visible_ticket(data, id, &user)?;
        Ok(())
    })
    .await?;

    let mut form = Multipart::from_request(request, &store)
        .await
        .map_err(|_| Fault::invalid())?;
    let mut input: Option<NewReply> = None;
    let mut files = Vec::new();
    let mut remaining = MAX_FILE_BYTES;
    while let Some(field) = form.next_field().await.map_err(multipart_error)? {
        match field.name() {
            Some("reply") if input.is_none() => {
                let bytes = field_bytes(field, MAX_REPLY_JSON).await?;
                input = Some(serde_json::from_slice(&bytes).map_err(|_| Fault::invalid())?);
            }
            Some("file") if files.len() == MAX_FILES => return Err(too_large()),
            Some("file") => {
                let name = field.file_name().unwrap_or_default().trim();
                if name.is_empty()
                    || name.chars().count() > 255
                    || matches!(name, "." | "..")
                    || name
                        .chars()
                        .any(|ch| ch.is_control() || matches!(ch, '/' | '\\'))
                {
                    return Err(Fault::invalid());
                }
                let name = name.to_owned();
                let bytes = field_bytes(field, remaining).await?;
                if bytes.is_empty() {
                    return Err(Fault::invalid());
                }
                remaining -= bytes.len();
                files.push(Upload {
                    meta: Attachment {
                        id: Uuid::new_v4().simple().to_string(),
                        name,
                        size: bytes.len(),
                    },
                    bytes,
                });
            }
            _ => return Err(Fault::invalid()),
        }
    }
    let input = input
        .filter(|_| !files.is_empty())
        .ok_or_else(Fault::invalid)?;
    save_reply(store, headers, id, input, files).await
}

pub async fn download(
    State(store): State<App>,
    headers: HeaderMap,
    Path((ticket_id, file_id)): Path<(u64, String)>,
) -> Result<Response, Fault> {
    let identity = team::Identity::from_headers(&store, &headers)?;
    let bytes = tokio::task::spawn_blocking(move || {
        store.read_file(&file_id, |data| {
            let user = principal(&data, &identity)?;
            let ticket = visible_ticket(&data, ticket_id, &user)?;
            ticket
                .visible_replies(&user)
                .flat_map(|reply| &reply.attachments)
                .any(|file| file.id == file_id)
                .then_some(())
                .ok_or_else(Fault::missing)
        })
    })
    .await
    .map_err(Fault::database)??;
    Ok((
        [
            (header::CONTENT_TYPE, "application/octet-stream"),
            (header::CONTENT_DISPOSITION, "attachment"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        bytes,
    )
        .into_response())
}
