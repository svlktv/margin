mod attachments;
mod model;
mod queues;
mod store;
mod team;
#[cfg(test)]
mod tests;

use std::{collections::BTreeSet, env, fs, path::PathBuf, sync::Arc};

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tower_http::{
    cors::{AllowOrigin, CorsLayer},
    set_header::SetResponseHeaderLayer,
};
use uuid::Uuid;

use model::{
    Account, Data, Document, Event, NoticeKind, Priority, Reply, Role, Status, Ticket, User, now,
};
use store::Store;

const KEY_HEADER: &str = "x-margin-desk-key";
const MAX_PAGE: usize = 100;
type App = Arc<Store>;
type JsonResult = Result<Json<Value>, Fault>;

#[derive(Debug)]
struct Fault(StatusCode, &'static str);

impl Fault {
    fn database(error: impl std::fmt::Display) -> Self {
        eprintln!("Service Desk storage: {error}");
        Self(StatusCode::INTERNAL_SERVER_ERROR, "storage")
    }

    fn invalid() -> Self {
        Self(StatusCode::UNPROCESSABLE_ENTITY, "invalid")
    }
    fn missing() -> Self {
        Self(StatusCode::NOT_FOUND, "not_found")
    }
    fn forbidden() -> Self {
        Self(StatusCode::FORBIDDEN, "forbidden")
    }
    fn conflict() -> Self {
        Self(StatusCode::CONFLICT, "conflict")
    }
}

impl IntoResponse for Fault {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": { "code": self.1 } }))).into_response()
    }
}

fn digest(key: &str) -> Option<String> {
    (key.len() == 64 && key.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .then(|| hex::encode(Sha256::digest(key.as_bytes())))
}

fn random_key() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

fn cleaned(value: String, max: usize) -> Result<String, Fault> {
    let value = value.trim();
    if value.is_empty() || value.chars().count() > max {
        return Err(Fault::invalid());
    }
    Ok(value.to_owned())
}

fn public_user(user: &User) -> Value {
    json!({ "id": user.id, "name": user.name })
}

fn principal(data: &Data, identity: &team::Identity) -> Result<User, Fault> {
    data.accounts
        .values()
        .find(|account| account.user.active && identity.matches(account))
        .map(|account| account.user.clone())
        .ok_or(Fault(StatusCode::UNAUTHORIZED, "unauthorized"))
}

async fn run<T: Send + 'static>(
    store: App,
    headers: HeaderMap,
    write: bool,
    action: impl FnOnce(&mut Data, User) -> Result<T, Fault> + Send + 'static,
) -> Result<T, Fault> {
    let identity = team::Identity::from_headers(&store, &headers)?;
    tokio::task::spawn_blocking(move || {
        if write {
            store.write(|data| {
                let user = principal(data, &identity)?;
                action(data, user)
            })
        } else {
            store.read_owned(|mut data| {
                let user = principal(&data, &identity)?;
                action(&mut data, user)
            })
        }
    })
    .await
    .map_err(Fault::database)?
}

fn ok(data: Value) -> JsonResult {
    Ok(Json(json!({ "data": data })))
}

fn admin(user: &User) -> Result<(), Fault> {
    if user.role != Role::Admin {
        return Err(Fault::forbidden());
    }
    Ok(())
}

async fn me(State(store): State<App>, headers: HeaderMap) -> JsonResult {
    run(store, headers, false, |data, user| {
        team::profile(data, &user)
    })
    .await
}

#[derive(Deserialize)]
struct TicketQuery {
    queue: Option<String>,
    before: Option<u64>,
    limit: Option<usize>,
    status: Option<Status>,
    mine: Option<bool>,
    unassigned: Option<bool>,
    done: Option<bool>,
    open: Option<bool>,
    q: Option<String>,
}

async fn tickets(
    State(store): State<App>,
    headers: HeaderMap,
    Query(query): Query<TicketQuery>,
) -> JsonResult {
    run(store, headers, false, move |data, user| {
        let text = query.q.unwrap_or_default().trim().to_lowercase();
        let limit = query.limit.unwrap_or(35).clamp(1, MAX_PAGE);
        let before = query.before.unwrap_or(u64::MAX);
        let mut tickets = data
            .tickets
            .range(..before)
            .rev()
            .map(|(_, ticket)| ticket)
            .filter(|ticket| ticket.readable(&user))
            .filter(|ticket| {
                query
                    .queue
                    .as_deref()
                    .is_none_or(|id| ticket.queue_id.as_deref().unwrap_or("general") == id)
            })
            .filter(|ticket| {
                !query.unassigned.unwrap_or_default()
                    || (ticket.assignee.is_none()
                        && !matches!(ticket.status, Status::Done | Status::Closed))
            })
            .filter(|ticket| query.status.is_none_or(|status| ticket.status == status))
            .filter(|ticket| {
                !query.mine.unwrap_or_default()
                    || ticket.assignee.as_deref() == Some(user.id.as_str())
            })
            .filter(|ticket| {
                !query.open.unwrap_or_default()
                    || !matches!(ticket.status, Status::Done | Status::Closed)
            })
            .filter(|ticket| {
                !query.done.unwrap_or_default()
                    || matches!(ticket.status, Status::Done | Status::Closed)
            })
            .filter(|ticket| {
                text.is_empty()
                    || ticket.title.to_lowercase().contains(&text)
                    || ticket.description.to_lowercase().contains(&text)
                    || ticket.replies.iter().any(|reply| {
                        (!reply.internal || user.role.staff())
                            && reply.body.to_lowercase().contains(&text)
                    })
                    || format!("sd-{}", ticket.id).contains(&text)
                    || (user.role.staff() && ticket.author.name.to_lowercase().contains(&text))
            })
            .take(limit + 1)
            .collect::<Vec<_>>();
        let more = tickets.len() > limit;
        if more {
            tickets.pop();
        }
        let cursor = tickets.last().filter(|_| more).map(|ticket| ticket.id);
        let items = tickets
            .into_iter()
            .map(|ticket| ticket.summary(&user))
            .collect::<Vec<_>>();
        Ok(Json(json!({ "data": items, "next": cursor })))
    })
    .await
}

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct NewTicket {
    #[serde(rename = "requestId")]
    request_id: Option<String>,
    #[serde(rename = "queueId")]
    queue_id: Option<String>,
    title: String,
    description: String,
    #[serde(default)]
    documents: Vec<Document>,
    #[serde(default)]
    parts: Vec<model::ContentPart>,
    #[serde(default)]
    priority: Priority,
}

// Keep receipts in the same transaction as the ticket and its notifications.
// A retry returns today's authorized view, never a cached response with stale permissions.
struct Submission {
    id: Uuid,
    fingerprint: String,
}

impl Submission {
    fn parse(id: Option<&str>, payload: &impl serde::Serialize) -> Result<Option<Self>, Fault> {
        let Some(id) = id else { return Ok(None) };
        let id = Uuid::parse_str(id).map_err(|_| Fault::invalid())?;
        let bytes = serde_json::to_vec(payload).map_err(Fault::database)?;
        Ok(Some(Self {
            id,
            fingerprint: format!("{:x}", Sha256::digest(bytes)),
        }))
    }

    fn record(
        self,
        data: &mut Data,
        user: &User,
        target: Option<u64>,
        id: u64,
    ) -> Result<Option<u64>, Fault> {
        let key = format!("{}:{}:{}", user.id, target.unwrap_or_default(), self.id);
        if let Some((prior, fingerprint)) = data.submissions.get(&key) {
            if self.fingerprint != *fingerprint {
                return Err(Fault::conflict());
            }
            return Ok(Some(*prior));
        }
        data.submissions.insert(key, (id, self.fingerprint));
        Ok(None)
    }
}

async fn create_ticket(
    State(store): State<App>,
    headers: HeaderMap,
    Json(input): Json<NewTicket>,
) -> Result<Response, Fault> {
    let submission = Submission::parse(input.request_id.as_deref(), &input)?;
    let title = cleaned(input.title, 160)?;
    validate_content(&input.documents, &input.parts, &input.description)?;
    let description = cleaned(input.description, 6_000)?;
    run(store, headers, true, move |data, user| {
        let id = data.tickets.last_key_value().map_or(1, |(id, _)| id + 1);
        if let Some(submission) = submission {
            if let Some(prior) = submission.record(data, &user, None, id)? {
                return Ok(ok(visible_ticket(data, prior, &user)?.view(&user))?.into_response());
            }
        }
        let created_at = now();
        let assignee = match &input.queue_id {
            None => None,
            Some(key) => data
                .queues
                .get(key)
                .filter(|q| q.active)
                .ok_or_else(Fault::invalid)?
                .assignee
                .clone(),
        };
        let ticket = Ticket {
            queue_id: input.queue_id,
            id,
            revision: 1,
            title,
            description,
            documents: input.documents,
            parts: input.parts,
            priority: input.priority,
            status: Status::WaitingSupport,
            author: user.clone(),
            assignee: assignee.clone(),
            created_at,
            updated_at: created_at,
            participants: BTreeSet::new(),
            linked: BTreeSet::new(),
            replies: Vec::new(),
            events: Vec::new(),
        };
        let view = ticket.view(&user);
        data.tickets.insert(id, ticket);
        match assignee {
            Some(target) if target != user.id => data.notify(id, [target], NoticeKind::Assigned),
            None => data.notify(id, data.team(&user.id), NoticeKind::NewTicket),
            _ => {}
        }
        Ok((
            StatusCode::CREATED,
            [(
                header::LOCATION,
                format!("/api/service-desk/v1/tickets/{id}"),
            )],
            Json(json!({ "data": view })),
        )
            .into_response())
    })
    .await
}

fn visible_ticket<'a>(data: &'a Data, id: u64, user: &User) -> Result<&'a Ticket, Fault> {
    data.tickets
        .get(&id)
        .filter(|ticket| ticket.readable(user))
        .ok_or_else(Fault::missing)
}

fn links_for(data: &Data, id: u64, user: &User) -> JsonResult {
    let ticket = visible_ticket(data, id, user)?;
    let links = ticket
        .linked
        .iter()
        .filter_map(|other| visible_ticket(data, *other, user).ok())
        .map(|other| other.summary(user))
        .collect::<Vec<_>>();
    ok(json!(links))
}

async fn ticket_links(
    State(store): State<App>,
    headers: HeaderMap,
    Path(id): Path<u64>,
) -> JsonResult {
    run(store, headers, false, move |data, user| {
        links_for(data, id, &user)
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LinkChange {
    ticket_id: u64,
    add: bool,
}

async fn change_link(
    State(store): State<App>,
    headers: HeaderMap,
    Path(id): Path<u64>,
    Json(input): Json<LinkChange>,
) -> JsonResult {
    run(store, headers, true, move |data, user| {
        let other = input.ticket_id;
        if id == other {
            return Err(Fault::invalid());
        }
        for target in [id, other] {
            let ticket = visible_ticket(data, target, &user)?;
            if !user.role.staff() && user.id != ticket.author.id {
                return Err(Fault::forbidden());
            }
        }
        // Both directions commit together. Linking never grants access to either ticket.
        for (from, to) in [(id, other), (other, id)] {
            let ticket = data.tickets.get_mut(&from).expect("authorized ticket");
            if input.add {
                ticket.linked.insert(to);
            } else {
                ticket.linked.remove(&to);
            }
        }
        links_for(data, id, &user)
    })
    .await
}

async fn get_ticket(
    State(store): State<App>,
    headers: HeaderMap,
    Path(id): Path<u64>,
) -> JsonResult {
    run(store, headers, false, move |data, user| {
        let mut view = visible_ticket(data, id, &user)?.view(&user);
        if let Some(notice) = data.notices.iter().rev().find(|notice| {
            !notice.read && notice.ticket_id == id && notice.visible_to(&user, &data.tickets)
        }) {
            view["lastUnreadNotice"] = json!(notice.id);
        }
        ok(view)
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TicketChange {
    revision: Option<u64>,
    status: Option<Status>,
    // Omit to keep the assignee, use an empty string to unassign.
    assignee: Option<String>,
    priority: Option<Priority>,
}

async fn patch_ticket(
    State(store): State<App>,
    headers: HeaderMap,
    Path(id): Path<u64>,
    Json(input): Json<TicketChange>,
) -> JsonResult {
    run(store, headers, true, move |data, user| {
        let ticket = visible_ticket(data, id, &user)?;
        let staff = user.role.staff();
        if !staff && (input.assignee.is_some() || input.priority.is_some()) {
            return Err(Fault::forbidden());
        }
        if staff && input.revision != Some(ticket.revision) {
            return Err(Fault::conflict());
        }
        if ticket.status == Status::Closed {
            return Err(Fault::conflict());
        }
        let status = input.status.filter(|status| *status != ticket.status);
        if status.is_some_and(|status| !ticket.allowed_statuses(&user).contains(&status)) {
            return Err(Fault::conflict());
        }
        let assignee = input
            .assignee
            .map(|id| if id.is_empty() { None } else { Some(id) })
            .filter(|assignee| assignee != &ticket.assignee);
        if let Some(Some(id)) = &assignee {
            if !data
                .accounts
                .get(id)
                .is_some_and(|account| account.user.active && account.user.role.staff())
            {
                return Err(Fault::invalid());
            }
        }
        let priority = input
            .priority
            .filter(|priority| *priority != ticket.priority);
        if status.is_none() && assignee.is_none() && priority.is_none() {
            return ok(ticket.view(&user));
        }
        let ticket = data.tickets.get_mut(&id).expect("authorized ticket");
        let time = now();
        if let Some(status) = status {
            ticket.status = status;
        }
        if let Some(assignee) = &assignee {
            ticket.assignee = assignee.clone();
        }
        if let Some(priority) = priority {
            ticket.priority = priority;
        }
        ticket.revision += 1;
        ticket.updated_at = time;
        ticket.events.push(Event {
            actor: user.clone(),
            created_at: time,
            status,
            assignee: assignee.clone().map(Option::unwrap_or_default),
            priority,
        });
        let view = ticket.view(&user);
        let participants = ticket.participants.clone();
        let author = ticket.author.id.clone();
        let current_assignee = ticket.assignee.clone();
        if status.is_some() {
            let recipients = [Some(author.clone()), current_assignee]
                .into_iter()
                .flatten()
                .chain(participants)
                .filter(|id| id != &user.id || id == &author)
                .collect::<BTreeSet<_>>();
            data.notify(id, recipients, NoticeKind::StatusChanged);
        }
        if let Some(Some(assignee)) =
            assignee.filter(|assignee| assignee.as_deref() != Some(user.id.as_str()))
        {
            data.notify(id, [assignee], NoticeKind::Assigned);
        }
        ok(view)
    })
    .await
}

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct NewReply {
    #[serde(rename = "requestId")]
    request_id: Option<String>,
    status: Option<Status>,
    revision: Option<u64>,
    body: String,
    #[serde(default)]
    internal: bool,
    #[serde(default)]
    documents: Vec<Document>,
    #[serde(default)]
    parts: Vec<model::ContentPart>,
}

fn document_key(value: &str) -> bool {
    (1..=200).contains(&value.len())
        && value
            .bytes()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, b'.' | b'-' | b'_'))
}

fn validate_content(
    documents: &[Document],
    parts: &[model::ContentPart],
    text: &str,
) -> Result<(), Fault> {
    if documents.len() > 10
        || documents
            .iter()
            .any(|doc| !document_key(&doc.id) || !document_key(&doc.space_id))
    {
        return Err(Fault::invalid());
    }
    if parts.is_empty() {
        return Ok(());
    }
    if text.chars().count() > 6_000
        || parts
            .iter()
            .map(|part| part.text.as_str())
            .collect::<Vec<_>>()
            .join("\n")
            != text
    {
        return Err(Fault::invalid());
    }
    for part in parts {
        if part.r#type != "text" || !matches!(part.style, 0..=3 | 5 | 6 | 8..=11 | 14..=16) {
            return Err(Fault::invalid());
        }
        // Editor offsets count UTF-16 units. Mention marks reference the document
        // array by index so neither the title nor a cached preview is transmitted.
        let units: Vec<_> = part.text.encode_utf16().collect();
        let len = units.len();
        for mark in &part.marks {
            if mark.range.from >= mark.range.to || mark.range.to > len || mark.r#type > 9 {
                return Err(Fault::invalid());
            }
            if mark.r#type == 8
                && (mark.range.to - mark.range.from != 1
                    || units[mark.range.from] != 0xfffc
                    || mark
                        .param
                        .parse::<usize>()
                        .ok()
                        .is_none_or(|i| i >= documents.len()))
            {
                return Err(Fault::invalid());
            }
        }
    }
    Ok(())
}

async fn reply(
    State(store): State<App>,
    headers: HeaderMap,
    Path(id): Path<u64>,
    Json(input): Json<NewReply>,
) -> JsonResult {
    save_reply(store, headers, id, input, Vec::new()).await
}

async fn save_reply(
    store: App,
    headers: HeaderMap,
    id: u64,
    input: NewReply,
    files: Vec<attachments::Upload>,
) -> JsonResult {
    validate_content(&input.documents, &input.parts, &input.body)?;
    let identity = team::Identity::from_headers(&store, &headers)?;
    let view = tokio::task::spawn_blocking(move || {
        let submission = if files.is_empty() {
            Submission::parse(input.request_id.as_deref(), &input)?
        } else {
            let descriptors: Vec<_> = files
                .iter()
                .map(|file| (&file.meta.name, hex::encode(Sha256::digest(&file.bytes))))
                .collect();
            Submission::parse(input.request_id.as_deref(), &(&input, descriptors))?
        };
        store.write_with_files(move |data| {
            let user = principal(data, &identity)?;
            commit_reply(data, user, id, input, submission, files)
        })
    })
    .await
    .map_err(Fault::database)??;
    ok(view)
}

fn commit_reply(
    data: &mut Data,
    user: User,
    id: u64,
    input: NewReply,
    submission: Option<Submission>,
    files: Vec<attachments::Upload>,
) -> Result<(Value, Vec<attachments::Upload>), Fault> {
    let body = if (input.documents.is_empty() && files.is_empty()) || !input.body.trim().is_empty()
    {
        cleaned(input.body, 6_000)?
    } else {
        String::new()
    };
    if input.internal && !user.role.staff() {
        return Err(Fault::forbidden());
    }
    if let Some(submission) = submission {
        if submission.record(data, &user, Some(id), id)?.is_some() {
            return Ok((visible_ticket(data, id, &user)?.view(&user), Vec::new()));
        }
    }
    let ticket = visible_ticket(data, id, &user)?;
    if ticket.status == Status::Closed {
        return Err(Fault::conflict());
    }
    let ticket = data.tickets.get_mut(&id).expect("authorized ticket");
    let time = now();
    let is_author = ticket.author.id == user.id;
    let next = if let Some(status) = input.status {
        if !user.role.staff() {
            return Err(Fault::forbidden());
        }
        if input.internal
            || body.is_empty()
            || !matches!(status, Status::WaitingResponse | Status::Done)
        {
            return Err(Fault::invalid());
        }
        if input.revision != Some(ticket.revision)
            || !ticket.allowed_statuses(&user).contains(&status)
        {
            return Err(Fault::conflict());
        }
        Some(status)
    } else if (is_author || !user.role.staff())
        && !input.internal
        && ticket.status == Status::WaitingResponse
    {
        Some(Status::InProgress)
    } else {
        None
    };
    if let Some(status) = next {
        ticket.status = status;
        ticket.events.push(Event {
            actor: user.clone(),
            created_at: time,
            status: Some(status),
            assignee: None,
            priority: None,
        });
    }
    ticket.replies.push(Reply {
        author: user.clone(),
        body,
        internal: input.internal,
        documents: input.documents,
        parts: input.parts,
        attachments: files.iter().map(|file| file.meta.clone()).collect(),
        created_at: time,
    });
    ticket.revision += 1;
    ticket.updated_at = time;
    let view = ticket.view(&user);
    let author = ticket.author.id.clone();
    let assignee = ticket.assignee.clone();
    if input.internal {
        let recipients = match assignee {
            Some(id) if id == user.id => Vec::new(),
            Some(id) => vec![id],
            None => data.team(&user.id),
        };
        data.notify(id, recipients, NoticeKind::InternalNote);
        return Ok((view, files));
    }
    let mut recipients = ticket.participants.clone();
    recipients.remove(&user.id);
    if !is_author {
        recipients.insert(author.clone());
    }
    if let Some(assignee) = assignee.filter(|id| id != &user.id) {
        recipients.insert(assignee);
    } else if is_author || !user.role.staff() {
        recipients.extend(data.team(&user.id));
    }
    if next.is_some() {
        recipients.insert(author);
        data.notify(id, recipients, NoticeKind::StatusChanged);
    } else {
        data.notify(id, recipients, NoticeKind::Reply);
    }
    Ok((view, files))
}

async fn staff(State(store): State<App>, headers: HeaderMap) -> JsonResult {
    run(store, headers, false, |data, _| {
        ok(json!(
            data.accounts
                .values()
                .filter(|account| account.user.role.staff() && account.user.active)
                .map(|account| public_user(&account.user))
                .collect::<Vec<_>>()
        ))
    })
    .await
}

async fn users(State(store): State<App>, headers: HeaderMap) -> JsonResult {
    run(store, headers, false, |data, user| {
        admin(&user)?;
        ok(json!(
            data.accounts
                .values()
                .map(|account| {
                    let mut user = json!(account.user);
                    user["login"] = json!(account.login);
                    user
                })
                .collect::<Vec<_>>()
        ))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewUser {
    name: String,
    role: Role,
}

async fn create_user(
    State(store): State<App>,
    headers: HeaderMap,
    Json(input): Json<NewUser>,
) -> Result<Response, Fault> {
    let name = cleaned(input.name, 100)?;
    run(store, headers, true, move |data, user| {
        admin(&user)?;
        let id = Uuid::new_v4().to_string();
        let account_user = User {
            id: id.clone(),
            name,
            role: input.role,
            active: true,
        };
        let key = random_key();
        data.accounts.insert(
            id.clone(),
            Account {
                user: account_user.clone(),
                login: None,
                profile: None,
                digest: digest(&key).expect("generated key"),
            },
        );
        Ok((
            StatusCode::CREATED,
            [(header::LOCATION, format!("/api/service-desk/v1/users/{id}"))],
            Json(json!({ "data": { "user": account_user, "key": key } })),
        )
            .into_response())
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UserChange {
    role: Option<Role>,
    active: Option<bool>,
}

async fn patch_user(
    State(store): State<App>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<UserChange>,
) -> JsonResult {
    let team = store.team_admin.is_some();
    run(store, headers, true, move |data, user| {
        admin(&user)?;
        let account = data.accounts.get(&id).ok_or_else(Fault::missing)?;
        let role = input.role.unwrap_or(account.user.role);
        let active = input.active.unwrap_or(account.user.active);
        if team && active && account.login.is_none() {
            return Err(Fault::invalid());
        }
        if account.user.role == Role::Admin
            && account.user.active
            && (role != Role::Admin || !active)
            && !data.accounts.values().any(|other| {
                other.user.id != id && other.user.active && other.user.role == Role::Admin
            })
        {
            return Err(Fault::conflict());
        }
        let account = data.accounts.get_mut(&id).expect("known account");
        account.user.role = role;
        account.user.active = active;
        let updated = account.user.clone();
        if !active || !role.staff() {
            for queue in data
                .queues
                .values_mut()
                .filter(|q| q.assignee.as_ref() == Some(&id))
            {
                queue.assignee = None;
                queue.revision += 1;
            }
            let mut available = Vec::new();
            for ticket in data
                .tickets
                .values_mut()
                .filter(|ticket| ticket.assignee.as_deref() == Some(id.as_str()))
            {
                ticket.assignee = None;
                if !matches!(ticket.status, Status::Done | Status::Closed) {
                    available.push(ticket.id);
                }
                ticket.revision += 1;
                ticket.updated_at = now();
                ticket.events.push(Event {
                    actor: user.clone(),
                    created_at: ticket.updated_at,
                    status: None,
                    assignee: Some(String::new()),
                    priority: None,
                });
            }
            for ticket_id in available {
                data.notify(ticket_id, data.team(&user.id), NoticeKind::Unassigned);
            }
        }
        let mut result = json!(updated);
        result["login"] = json!(data.accounts[&id].login);
        ok(result)
    })
    .await
}

async fn rotate_key(
    State(store): State<App>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> JsonResult {
    run(store, headers, true, move |data, user| {
        admin(&user)?;
        let account = data.accounts.get_mut(&id).ok_or_else(Fault::missing)?;
        let key = random_key();
        account.digest = digest(&key).expect("generated key");
        ok(json!({ "user": account.user, "key": key }))
    })
    .await
}

#[derive(Deserialize)]
struct NoticeQuery {
    before: Option<u64>,
}

async fn notifications(
    State(store): State<App>,
    headers: HeaderMap,
    Query(query): Query<NoticeQuery>,
) -> JsonResult {
    run(store, headers, false, move |data, user| {
        let visible = |notice: &&model::Notice| notice.visible_to(&user, &data.tickets);
        let unread = data
            .notices
            .iter()
            .filter(visible)
            .filter(|notice| !notice.read)
            .count();
        let mut items = data
            .notices
            .iter()
            .rev()
            .filter(visible)
            .filter(|notice| query.before.is_none_or(|before| notice.id < before))
            .take(MAX_PAGE + 1)
            .collect::<Vec<_>>();
        let next = if items.len() > MAX_PAGE {
            items.pop();
            items.last().map(|notice| notice.id)
        } else {
            None
        };
        let mut needs_reply = data
            .tickets
            .values()
            .filter(|t| t.author.id == user.id && t.status == Status::WaitingResponse)
            .collect::<Vec<_>>();
        needs_reply.sort_by_key(|t| t.updated_at);
        let needs_reply = needs_reply
            .into_iter()
            .map(|t| json!({"id":t.id, "title":t.title}))
            .collect::<Vec<_>>();
        let items: Vec<_> = items
            .into_iter()
            .map(|notice| {
                let mut item = json!(notice);
                let ticket = &data.tickets[&notice.ticket_id];
                item["title"] = json!(ticket.title);
                item["urgent"] = json!(
                    notice.status == Some(Status::WaitingResponse)
                        && ticket.author.id == user.id
                        && ticket.status == Status::WaitingResponse
                        && ticket
                            .events
                            .iter()
                            .rev()
                            .find(|event| event.status.is_some())
                            .is_some_and(|event| event.created_at <= notice.created_at)
                );
                item
            })
            .collect();
        Ok(Json(
            json!({ "data": items, "unread": unread, "next": next, "needsReply": needs_reply }),
        ))
    })
    .await
}

#[derive(Deserialize)]
struct ReadQuery {
    through: Option<bool>,
}

async fn mark_notice(
    Query(query): Query<ReadQuery>,
    State(store): State<App>,
    headers: HeaderMap,
    Path(id): Path<u64>,
) -> Result<StatusCode, Fault> {
    run(store, headers, true, move |data, user| {
        let notice = data
            .notices
            .iter_mut()
            .find(|notice| notice.id == id && notice.visible_to(&user, &data.tickets))
            .ok_or_else(Fault::missing)?;
        notice.read = true;
        if query.through.unwrap_or_default() {
            // Only acknowledge events present when this ticket was fetched.
            let ticket_id = notice.ticket_id;
            for item in &mut data.notices {
                if item.id < id
                    && item.ticket_id == ticket_id
                    && item.visible_to(&user, &data.tickets)
                {
                    item.read = true;
                }
            }
        }
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

fn router(store: App, origins: Vec<HeaderValue>) -> Router {
    let accounts = if store.team_admin.is_some() {
        Router::new()
            .route("/session", post(team::start))
            .route(
                "/common-space",
                get(team::common_space).post(team::register_space),
            )
            .route("/team-directory", get(team::directory))
            .route(
                "/common-spaces",
                post(team::register_space).patch(team::unpublish),
            )
            .route("/users", get(users))
    } else {
        Router::new()
            .route("/users", get(users).post(create_user))
            .route("/users/{id}/access-key", post(rotate_key))
    };
    let api = accounts
        .route("/queues", get(queues::list).post(queues::save))
        .route("/library", patch(team::library))
        .route("/members", get(team::members))
        .route("/tickets/{id}/links", get(ticket_links).patch(change_link))
        .route("/tickets/{id}/participants", patch(team::participant))
        .route("/me", get(me))
        .route("/tickets", get(tickets).post(create_ticket))
        .route("/tickets/{id}", get(get_ticket).patch(patch_ticket))
        .route("/tickets/{id}/replies", post(reply))
        .route(
            "/tickets/{id}/replies/upload",
            post(attachments::upload).layer(DefaultBodyLimit::max(attachments::MAX_UPLOAD_BODY)),
        )
        .route("/tickets/{id}/files/{file_id}", get(attachments::download))
        .route("/staff", get(staff))
        .route("/users/{id}", patch(patch_user))
        .route("/notifications", get(notifications))
        .route("/notifications/{id}", patch(mark_notice))
        .layer(DefaultBodyLimit::max(64 * 1024));
    Router::new()
        .nest("/api/service-desk/v1", api)
        .with_state(store)
        .layer(
            CorsLayer::new()
                .allow_origin(AllowOrigin::list(origins))
                .allow_methods([Method::GET, Method::POST, Method::PATCH])
                .allow_headers([
                    header::CONTENT_TYPE,
                    axum::http::HeaderName::from_static(KEY_HEADER),
                ]),
        )
        .layer(SetResponseHeaderLayer::overriding(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-store"),
        ))
}

fn bootstrap(store: &Store, read_key: impl FnOnce() -> Result<String, Fault>) -> Result<(), Fault> {
    store.write(|data| {
        if data.accounts.is_empty() {
            let key = read_key()?;
            let digest = digest(key.trim()).ok_or_else(Fault::invalid)?;
            let id = Uuid::new_v4().to_string();
            let user = User {
                id: id.clone(),
                name: "Service Desk Admin".into(),
                role: Role::Admin,
                active: true,
            };
            data.accounts.insert(
                id,
                Account {
                    user,
                    digest,
                    login: None,
                    profile: None,
                },
            );
        }
        Ok(())
    })
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let path: PathBuf = env::var("MARGIN_DESK_DATABASE")?.into();
    let mut store = Store::open(&path)?;
    if let Ok(login) = env::var("MARGIN_DESK_TEAM_ADMIN") {
        team::configure(&mut store, login, env::var("MARGIN_DESK_LINKS").ok())?;
    } else {
        bootstrap(&store, || {
            env::var("MARGIN_DESK_ADMIN_KEY_FILE")
                .map_err(Fault::database)
                .and_then(|path| fs::read_to_string(path).map_err(Fault::database))
        })
        .map_err(|fault| format!("Service Desk initialization failed: {}", fault.1))?;
    }
    store
        .expire(now())
        .map_err(|fault| format!("Cannot close expired tickets: {}", fault.1))?;
    let store = Arc::new(store);
    let timer_store = store.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(15)).await;
            let db = timer_store.clone();
            if !matches!(
                tokio::task::spawn_blocking(move || db.expire(now())).await,
                Ok(Ok(()))
            ) {
                eprintln!("Service Desk: failed to close expired tickets, retrying");
            }
        }
    });
    let origins = env::var("MARGIN_DESK_ORIGINS").unwrap_or_default();
    let mut parsed = Vec::new();
    for origin in origins
        .split(',')
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        if !(origin.starts_with("https://")
            || origin.starts_with("http://127.0.0.1:")
            || origin.starts_with("http://localhost:")
            || origin == "http://tauri.localhost")
        {
            return Err("Invalid MARGIN_DESK_ORIGINS entry".into());
        }
        parsed.push(HeaderValue::from_str(origin)?);
    }
    let listener = tokio::net::TcpListener::bind(
        env::var("MARGIN_DESK_LISTEN").unwrap_or_else(|_| "127.0.0.1:8790".into()),
    )
    .await?;
    eprintln!(
        "Margin Service Desk listening on {}",
        listener.local_addr()?
    );
    axum::serve(listener, router(store, parsed))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}
