use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode},
};
use serde_json::{Value, json};
use tempfile::TempDir;
use tower::ServiceExt;

use super::{Store, bootstrap, router};
use std::sync::Arc;

const ROOT: &str = "/api/service-desk/v1";
const ADMIN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

async fn request(
    app: &Router,
    method: &str,
    path: &str,
    key: &str,
    body: Value,
) -> (StatusCode, Value) {
    let builder = Request::builder().header("x-margin-desk-key", key);
    send(app, method, path, builder, body).await
}

async fn send(
    app: &Router,
    method: &str,
    path: &str,
    builder: axum::http::request::Builder,
    body: Value,
) -> (StatusCode, Value) {
    let response = app
        .clone()
        .oneshot(
            builder
                .method(method)
                .uri(format!("{ROOT}{path}"))
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.headers().get("cache-control").unwrap(), "no-store");
    let status = response.status();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap_or_default())
}

async fn user(app: &Router, name: &str, role: &str) -> (String, String) {
    let (status, value) = request(
        app,
        "POST",
        "/users",
        ADMIN,
        json!({ "name": name, "role": role }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    (
        value["data"]["user"]["id"].as_str().unwrap().to_owned(),
        value["data"]["key"].as_str().unwrap().to_owned(),
    )
}

async fn ticket(app: &Router, key: &str, title: &str) -> String {
    let (status, value) = request(
        app,
        "POST",
        "/tickets",
        key,
        json!({ "title": title, "description": "Help" }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    format!("/tickets/{}", value["data"]["id"])
}

fn app(directory: &TempDir) -> Router {
    let store = Arc::new(Store::open(&directory.path().join("desk.redb")).unwrap());
    bootstrap(&store, || Ok(ADMIN.to_owned())).unwrap();
    router(store, vec![])
}

async fn reply_upload(
    app: &Router,
    ticket: &str,
    key: &str,
    reply: Value,
    file: &[u8],
) -> (StatusCode, Value) {
    let mut body = format!(
        "--margin-test\r\nContent-Disposition: form-data; name=\"reply\"\r\n\r\n{reply}\r\n\
         --margin-test\r\nContent-Disposition: form-data; name=\"file\"; filename=\"screen.png\"\r\n\
         Content-Type: image/png\r\n\r\n"
    )
    .into_bytes();
    body.extend_from_slice(file);
    body.extend_from_slice(b"\r\n--margin-test--\r\n");
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("{ROOT}{ticket}/replies/upload"))
                .header("x-margin-desk-key", key)
                .header("content-type", "multipart/form-data; boundary=margin-test")
                .body(Body::from(body))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap())
}

async fn download_reply_file(app: &Router, path: &str, key: &str) -> (StatusCode, Vec<u8>) {
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("{ROOT}{path}"))
                .header("x-margin-desk-key", key)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    if status == StatusCode::OK {
        assert_eq!(response.headers()["content-disposition"], "attachment");
        assert_eq!(
            response.headers()["content-type"],
            "application/octet-stream"
        );
        assert_eq!(response.headers()["cache-control"], "no-store");
    }
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, bytes.to_vec())
}

#[tokio::test]
async fn reply_files_follow_ticket_and_internal_note_permissions() {
    let directory = TempDir::new().unwrap();
    let desk = app(&directory);
    let (_, owner) = user(&desk, "Author", "employee").await;
    let (_, other) = user(&desk, "Other employee", "employee").await;
    let (_, staff) = user(&desk, "Specialist", "specialist").await;
    let issue = ticket(&desk, &owner, "A ticket").await;
    let another_issue = ticket(&desk, &other, "Another ticket").await;
    // This exceeds the ordinary JSON limit and exercises the upload route's larger body limit.
    let image = vec![3; 128 * 1024];
    let reply = json!({"body":"", "requestId": uuid::Uuid::new_v4().to_string()});
    let (status, value) = reply_upload(&desk, &issue, &owner, reply.clone(), &image).await;
    assert_eq!(status, StatusCode::OK);
    let file = &value["data"]["replies"][0]["attachments"][0];
    assert_eq!(file["name"], "screen.png");
    assert_eq!(file["size"], image.len());
    let id = file["id"].as_str().unwrap();
    let path = format!("{issue}/files/{id}");
    for key in [&owner, &staff] {
        assert_eq!(
            download_reply_file(&desk, &path, key).await,
            (StatusCode::OK, image.clone())
        );
    }
    assert_eq!(
        download_reply_file(&desk, &path, &other).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        download_reply_file(&desk, &format!("{another_issue}/files/{id}"), &other)
            .await
            .0,
        StatusCode::NOT_FOUND
    );

    let (status, repeated) = reply_upload(&desk, &issue, &owner, reply.clone(), &image).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(repeated["data"]["replies"], value["data"]["replies"]);
    assert_eq!(
        reply_upload(&desk, &issue, &owner, reply, b"different bytes")
            .await
            .0,
        StatusCode::CONFLICT
    );

    let note = json!({"body":"Internal note", "internal": true});
    assert_eq!(
        reply_upload(&desk, &issue, &owner, note.clone(), b"private")
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    let (status, value) = reply_upload(&desk, &issue, &staff, note, b"private").await;
    assert_eq!(status, StatusCode::OK);
    let id = value["data"]["replies"][1]["attachments"][0]["id"]
        .as_str()
        .unwrap();
    let path = format!("{issue}/files/{id}");
    assert_eq!(
        download_reply_file(&desk, &path, &staff).await,
        (StatusCode::OK, b"private".to_vec())
    );
    assert_eq!(
        download_reply_file(&desk, &path, &owner).await.0,
        StatusCode::NOT_FOUND
    );
    let (_, owner_view) = request(&desk, "GET", &issue, &owner, Value::Null).await;
    assert_eq!(owner_view["data"]["replies"].as_array().unwrap().len(), 1);

    drop(desk);
    let reopened = app(&directory);
    assert_eq!(
        download_reply_file(&reopened, &path, &staff).await,
        (StatusCode::OK, b"private".to_vec())
    );
}

#[tokio::test]
async fn oversized_reply_file_leaves_no_message() {
    let directory = TempDir::new().unwrap();
    let desk = app(&directory);
    let (_, owner) = user(&desk, "Author", "employee").await;
    let issue = ticket(&desk, &owner, "A ticket").await;
    let file = vec![0; super::attachments::MAX_FILE_BYTES + 1];
    let (status, _) = reply_upload(&desk, &issue, &owner, json!({"body":"Too large"}), &file).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    let (_, view) = request(&desk, "GET", &issue, &owner, Value::Null).await;
    assert_eq!(view["data"]["replies"], json!([]));
}

#[tokio::test]
async fn privacy_covers_search_details_updates_and_notifications() {
    let directory = TempDir::new().unwrap();
    let app = app(&directory);
    let (_, owner) = user(&app, "Author", "employee").await;
    let (_, other) = user(&app, "Other employee", "employee").await;
    let (staff_id, staff) = user(&app, "Technician", "specialist").await;
    let private = ticket(&app, &owner, "Private title").await;
    let _ = ticket(&app, &other, "Other title").await;
    let (_, value) = request(&app, "GET", "/tickets?q=private", &other, Value::Null).await;
    assert_eq!(value["data"], json!([]));
    let (_, value) = request(&app, "GET", "/tickets", &staff, Value::Null).await;
    assert_eq!(value["data"].as_array().unwrap().len(), 2);
    for (method, url, body) in [
        ("GET", private.clone(), Value::Null),
        ("PATCH", private.clone(), json!({ "status": "in_progress" })),
        (
            "POST",
            format!("{private}/replies"),
            json!({ "body": "A reply" }),
        ),
    ] {
        assert_eq!(
            request(&app, method, &url, &other, body).await.0,
            StatusCode::NOT_FOUND
        );
    }
    assert_eq!(
        request(&app, "GET", "/users", &staff, Value::Null).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        request(&app, "GET", "/me", "", Value::Null).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        request(
            &app,
            "PATCH",
            &private,
            &owner,
            json!({ "assignee": staff_id })
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );
    let internal = format!("{private}/replies");
    let (_, before) = request(&app, "GET", &private, &owner, Value::Null).await;
    assert_eq!(
        request(
            &app,
            "POST",
            &internal,
            &staff,
            json!({ "body": "Private note", "internal": true })
        )
        .await
        .0,
        StatusCode::OK
    );
    let (_, after) = request(&app, "GET", &private, &owner, Value::Null).await;
    assert_eq!(before, after);
    let (_, notes) = request(&app, "GET", "/notifications", &owner, Value::Null).await;
    assert_eq!(notes["unread"], 0);
    assert_eq!(request(&app, "POST", &internal, &staff, json!({
        "body": "Here is the instruction", "documents": [{ "id": "bafy-doc", "spaceId": "bafy.space" }]
    })).await.0, StatusCode::OK);
    let (_, value) = request(&app, "GET", &private, &owner, Value::Null).await;
    assert_eq!(value["data"]["replies"].as_array().unwrap().len(), 1);
    assert_eq!(
        value["data"]["replies"][0]["documents"][0]["id"],
        "bafy-doc"
    );
    let (_, notices) = request(&app, "GET", "/notifications", &owner, Value::Null).await;
    let notice = format!("/notifications/{}", notices["data"][0]["id"]);
    assert_eq!(
        request(&app, "PATCH", &notice, &other, Value::Null).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        request(&app, "PATCH", &notice, &owner, Value::Null).await.0,
        StatusCode::NO_CONTENT
    );
}

#[tokio::test]
async fn internal_notices_follow_current_roles_and_ticket_read_boundary() {
    let directory = TempDir::new().unwrap();
    let app = app(&directory);
    let (id, key) = user(&app, "Specialist", "specialist").await;
    let path = ticket(&app, &key, "Check access").await;
    let replies = format!("{path}/replies");
    let note = json!({"body":"Internal discussion", "internal":true});
    for _ in 0..2 {
        assert_eq!(
            request(&app, "POST", &replies, ADMIN, note.clone()).await.0,
            StatusCode::OK
        );
    }
    let (_, notices) = request(&app, "GET", "/notifications", &key, Value::Null).await;
    assert_eq!(notices["data"][0]["kind"], "internal_note");
    assert_eq!(notices["data"][0]["title"], "Check access");
    let (_, detail) = request(&app, "GET", &path, &key, Value::Null).await;
    let last = &detail["data"]["lastUnreadNotice"];
    assert_eq!(last, &notices["data"][0]["id"]);
    request(&app, "POST", &replies, ADMIN, note).await;
    let read = format!("/notifications/{last}?through=true");
    assert_eq!(
        request(&app, "PATCH", &read, &key, Value::Null).await.0,
        StatusCode::NO_CONTENT
    );
    let (_, notices) = request(&app, "GET", "/notifications", &key, Value::Null).await;
    assert_eq!(notices["unread"], 1);
    let role = format!("/users/{id}");
    assert_eq!(
        request(&app, "PATCH", &role, ADMIN, json!({"role":"employee"}))
            .await
            .0,
        StatusCode::OK
    );
    let (_, notices) = request(&app, "GET", "/notifications", &key, Value::Null).await;
    assert_eq!(notices["data"], json!([]));
    assert_eq!(
        request(&app, "PATCH", &read, &key, Value::Null).await.0,
        StatusCode::NOT_FOUND
    );
    let (_, detail) = request(&app, "GET", &path, &key, Value::Null).await;
    assert_eq!(detail["data"]["replies"], json!([]));
    assert!(detail["data"].get("lastUnreadNotice").is_none());
}

#[tokio::test]
async fn workflow_and_account_changes_apply_to_live_keys_and_survive_restart() {
    let directory = TempDir::new().unwrap();
    let store = Arc::new(Store::open(&directory.path().join("desk.redb")).unwrap());
    bootstrap(&store, || Ok(ADMIN.to_owned())).unwrap();
    let app = router(store.clone(), vec![]);
    let (_, owner) = user(&app, "Author", "employee").await;
    let (staff_id, staff) = user(&app, "Technician", "specialist").await;
    let private = ticket(&app, &owner, "Order form").await;
    let queue = "/tickets?unassigned=true";
    let (_, available) = request(&app, "GET", queue, &staff, Value::Null).await;
    assert_eq!(available["data"].as_array().unwrap().len(), 1);
    assert_eq!(
        request(
            &app,
            "PATCH",
            &private,
            &staff,
            json!({ "revision": 1, "status": "closed" })
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        request(
            &app,
            "PATCH",
            &private,
            &staff,
            json!({ "revision": 1, "status": "in_progress", "assignee": staff_id })
        )
        .await
        .0,
        StatusCode::OK
    );
    let (_, available) = request(&app, "GET", queue, &staff, Value::Null).await;
    assert_eq!(available["data"], json!([]));
    let (_, mine) = request(&app, "GET", "/tickets?mine=true", &staff, Value::Null).await;
    assert_eq!(mine["data"][0]["title"], "Order form");
    assert_eq!(
        request(
            &app,
            "PATCH",
            &private,
            &staff,
            json!({ "revision": 1, "status": "done" })
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    let (_, colleague) = user(&app, "Colleague", "specialist").await;
    let attempt = json!({"revision": 2, "status": "done"});
    assert_eq!(
        request(&app, "PATCH", &private, &colleague, attempt)
            .await
            .0,
        StatusCode::CONFLICT
    );
    let response = json!({"body":"Public message", "revision": 2, "status":"waiting_response"});
    let (code, result) = request(
        &app,
        "POST",
        &format!("{private}/replies"),
        &staff,
        response.clone(),
    )
    .await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(result["data"]["status"], "waiting_response");
    let (_, alerts) = request(&app, "GET", "/notifications", &owner, Value::Null).await;
    assert_eq!(alerts["needsReply"][0]["title"], "Order form");
    assert_eq!(alerts["data"][0]["urgent"], true);
    assert_eq!(alerts["data"][1]["urgent"], false);
    assert_eq!(
        request(
            &app,
            "POST",
            &format!("{private}/replies"),
            &staff,
            response
        )
        .await
        .0,
        StatusCode::CONFLICT
    );

    let (_, value) = request(
        &app,
        "POST",
        &format!("{private}/replies"),
        &owner,
        json!({ "body": "Details supplied" }),
    )
    .await;
    assert_eq!(value["data"]["status"], "in_progress");
    let (_, alerts) = request(&app, "GET", "/notifications", &owner, Value::Null).await;
    assert_eq!(alerts["needsReply"], json!([]));
    assert_eq!(alerts["data"][0]["status"], "in_progress");
    let response = json!({"body":"Public message", "revision": 4, "status":"done"});
    let (code, result) = request(
        &app,
        "POST",
        &format!("{private}/replies"),
        &staff,
        response.clone(),
    )
    .await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(result["data"]["status"], "done");
    assert_eq!(
        request(
            &app,
            "POST",
            &format!("{private}/replies"),
            &staff,
            response
        )
        .await
        .0,
        StatusCode::CONFLICT
    );

    assert_eq!(
        request(
            &app,
            "PATCH",
            &private,
            &owner,
            json!({ "status": "closed" })
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    let deadline = result["data"]["closesAt"].as_u64().unwrap();
    assert_eq!(
        deadline - result["data"]["updatedAt"].as_u64().unwrap(),
        172_800_000
    );
    store.expire(deadline - 1).unwrap();
    let (_, before) = request(&app, "GET", &private, &owner, Value::Null).await;
    assert_eq!(before["data"]["status"], "done");
    store.expire(deadline).unwrap();
    store.expire(deadline + 1).unwrap();
    let (_, alerts) = request(&app, "GET", "/notifications", &owner, Value::Null).await;
    assert_eq!(alerts["data"][0]["status"], "closed");
    assert_eq!(alerts["data"][0]["urgent"], false);
    assert_eq!(alerts["data"][1]["status"], "done");
    for key in [&staff, &owner] {
        let (_, closed) = request(&app, "GET", &private, key, Value::Null).await;
        assert_eq!(closed["data"]["allowedStatuses"], json!([]));
        let attempt = json!({"revision":closed["data"]["revision"],"status":"waiting_support"});
        assert_eq!(
            request(&app, "PATCH", &private, key, attempt).await.0,
            StatusCode::CONFLICT
        );
    }
    drop(store);
    let user_path = format!("/users/{staff_id}");
    assert_eq!(
        request(
            &app,
            "PATCH",
            &user_path,
            ADMIN,
            json!({ "role": "employee", "active": true })
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        request(&app, "GET", &private, &staff, Value::Null).await.0,
        StatusCode::NOT_FOUND
    );
    let (_, rotated) = request(
        &app,
        "POST",
        &format!("{user_path}/access-key"),
        ADMIN,
        Value::Null,
    )
    .await;
    let replacement = rotated["data"]["key"].as_str().unwrap();
    assert_eq!(
        request(&app, "GET", "/me", &staff, Value::Null).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        request(&app, "GET", "/me", replacement, Value::Null)
            .await
            .0,
        StatusCode::OK
    );
    drop(app);
    let restart = self::app(&directory);
    let (_, value) = request(&restart, "GET", &private, &owner, Value::Null).await;
    assert_eq!(value["data"]["status"], "closed");
    assert_eq!(value["data"]["replies"].as_array().unwrap().len(), 3);
    assert_eq!(value["data"]["replies"][1]["body"], "Details supplied");
    assert_eq!(value["data"]["assignee"], Value::Null);
}

#[tokio::test]
async fn account_changes_keep_independent_fields_and_update_live_permissions() {
    let directory = TempDir::new().unwrap();
    let app = app(&directory);
    let (_, root) = request(&app, "GET", "/me", ADMIN, Value::Null).await;
    let root_path = format!("/users/{}", root["data"]["id"].as_str().unwrap());
    for change in [json!({"active": false}), json!({"role": "employee"})] {
        assert_eq!(
            request(&app, "PATCH", &root_path, ADMIN, change).await.0,
            StatusCode::CONFLICT
        );
    }
    let (_, second) = user(&app, "Backup", "admin").await;
    let (_, author) = user(&app, "Author", "employee").await;
    let (id, member) = user(&app, "Member", "employee").await;
    let path = format!("/users/{id}");
    let task = ticket(&app, &author, "New task").await;
    for role in ["employee", "specialist"] {
        let (_, changed) = request(&app, "PATCH", &path, ADMIN, json!({"role": role})).await;
        assert_eq!(changed["data"]["role"], role);
        assert_eq!(changed["data"]["active"], true);
        for (method, url, data) in [
            ("GET", "/users", Value::Null),
            ("POST", "/users", json!({"name": "New", "role": "employee"})),
            ("PATCH", path.as_str(), json!({"active": false})),
            ("POST", &format!("{path}/access-key"), Value::Null),
        ] {
            assert_eq!(
                request(&app, method, url, &member, data).await.0,
                StatusCode::FORBIDDEN
            );
        }
        let (_, list) = request(&app, "GET", "/tickets", &member, Value::Null).await;
        assert_eq!(
            list["data"].as_array().unwrap().len(),
            usize::from(role == "specialist")
        );
    }
    let claim = json!({"revision": 1, "assignee": id, "status":"in_progress"});
    assert_eq!(
        request(&app, "PATCH", &task, &member, claim).await.0,
        StatusCode::OK
    );
    let (_, disabled) = request(&app, "PATCH", &path, ADMIN, json!({"active": false})).await;
    assert_eq!(disabled["data"]["role"], "specialist");
    let (_, queue) = request(
        &app,
        "GET",
        "/tickets?unassigned=true",
        &second,
        Value::Null,
    )
    .await;
    assert_eq!(queue["data"][0]["title"], "New task");
    let (_, notices) = request(&app, "GET", "/notifications", &second, Value::Null).await;
    assert_eq!(notices["data"][0]["kind"], "unassigned");
    let (_, changed) = request(&app, "PATCH", &path, &second, json!({"role": "employee"})).await;
    assert_eq!(changed["data"]["active"], false);
    assert_eq!(
        request(&app, "GET", "/me", &member, Value::Null).await.0,
        StatusCode::UNAUTHORIZED
    );
    let (_, active) = request(&app, "PATCH", &path, ADMIN, json!({"active": true})).await;
    assert_eq!(active["data"]["role"], "employee");
    assert_eq!(
        request(&app, "GET", &task, &member, Value::Null).await.0,
        StatusCode::NOT_FOUND
    );
}

async fn member(
    app: &Router,
    login: &str,
    method: &str,
    path: &str,
    body: Value,
    status: u16,
) -> Value {
    let builder = Request::builder()
        .header("x-margin-member", login)
        .header("x-margin-account", format!("profile-{login}"));
    let (actual, result) = send(app, method, path, builder, body).await;
    assert_eq!(actual.as_u16(), status, "{login} {method} {path} {result}");
    result["data"].clone()
}

#[tokio::test]
async fn margin_accounts_and_participants() {
    let directory = TempDir::new().unwrap();
    let open = || {
        let mut store = Store::open(&directory.path().join("team.redb")).unwrap();
        super::team::configure(&mut store, "member1".into(), None).unwrap();
        router(Arc::new(store), vec![])
    };
    let app = open();
    assert_eq!(request(&app, "GET", "/me", ADMIN, Value::Null).await.0, 401);
    let join = json!({"name":""});
    member(&app, "invalid.login", "POST", "/session", join.clone(), 401).await;
    let admin = member(&app, "member1", "POST", "/session", join.clone(), 200).await;
    assert_eq!(admin["role"], "admin");
    let wrong = Request::builder()
        .header("x-margin-member", "member1")
        .header("x-margin-account", "other");
    assert_eq!(
        send(&app, "POST", "/session", wrong, join.clone()).await.0,
        403
    );
    let employee = member(&app, "member2", "POST", "/session", join.clone(), 200).await;
    assert_eq!(employee["role"], "employee");
    let guest = member(&app, "member125", "POST", "/session", join.clone(), 200).await;
    let user_path = format!("/users/{}", guest["id"].as_str().unwrap());
    member(
        &app,
        "member2",
        "PATCH",
        &user_path,
        json!({"role":"admin"}),
        403,
    )
    .await;
    member(
        &app,
        "member2",
        "POST",
        "/tickets",
        json!({"title":"Printer","description":"Help","documents":[{"spaceId":"private","id":"task"}]}),
        201,
    )
    .await;
    member(&app, "member125", "GET", "/tickets/1", Value::Null, 404).await;
    member(
        &app,
        "member1",
        "PATCH",
        "/library",
        json!({"spaceId":"shared"}),
        200,
    )
    .await;
    member(
        &app,
        "member2",
        "PATCH",
        "/library",
        json!({"spaceId":"other"}),
        403,
    )
    .await;
    member(
        &app,
        "member1",
        "POST",
        "/tickets/1/replies",
        json!({"body":"Note","internal":true}),
        200,
    )
    .await;
    for (space, status) in [("bad space", 422), ("personal", 200), ("shared", 200)] {
        member(
            &app,
            "member1",
            "POST",
            "/tickets/1/replies",
            json!({"body":"Guide","documents":[{"spaceId":space,"id":"page"}]}),
            status,
        )
        .await;
    }
    let participants = "/tickets/1/participants";
    member(
        &app,
        "member2",
        "PATCH",
        participants,
        json!({"userId":guest["id"],"add":true}),
        200,
    )
    .await;
    let ticket = member(&app, "member125", "GET", "/tickets/1", Value::Null, 200).await;
    assert_eq!(
        ticket["documents"],
        json!([{"spaceId":"private","id":"task"}])
    );
    assert_eq!(ticket["replies"].as_array().unwrap().len(), 2);
    assert_eq!(
        ticket["replies"][0]["documents"],
        json!([{"spaceId":"personal","id":"page"}])
    );
    assert_eq!(ticket["allowedStatuses"], json!([]));
    member(
        &app,
        "member125",
        "POST",
        "/tickets/1/replies",
        json!({"body":"Thanks"}),
        200,
    )
    .await;
    let current = member(&app, "member1", "GET", "/tickets/1", Value::Null, 200).await;
    let claimed = member(
        &app,
        "member1",
        "PATCH",
        "/tickets/1",
        json!({
            "revision":current["revision"],"assignee":admin["id"],"status":"in_progress"
        }),
        200,
    )
    .await;
    member(
        &app,
        "member1",
        "POST",
        "/tickets/1/replies",
        json!({
            "revision":claimed["revision"],"body":"Resolved","status":"done"
        }),
        200,
    )
    .await;
    for login in ["member2", "member125"] {
        let notices = member(&app, login, "GET", "/notifications", Value::Null, 200).await;
        assert_eq!(notices[0]["status"], "done");
        assert_eq!(notices[1]["status"], "in_progress");
    }
    let remove = json!({"userId":guest["id"],"add":false});
    member(
        &app,
        "member125",
        "PATCH",
        participants,
        remove.clone(),
        403,
    )
    .await;
    member(&app, "member2", "PATCH", participants, remove, 200).await;
    member(&app, "member125", "GET", "/tickets/1", Value::Null, 404).await;
    assert_eq!(
        member(&app, "member125", "GET", "/notifications", Value::Null, 200).await,
        json!([])
    );
    member(
        &app,
        "member1",
        "PATCH",
        &user_path,
        json!({"role":"specialist"}),
        200,
    )
    .await;
    member(&app, "member125", "GET", "/tickets/1", Value::Null, 200).await;
    member(
        &app,
        "member1",
        "PATCH",
        &user_path,
        json!({"active":false}),
        200,
    )
    .await;
    drop(app);
    let app = open();
    member(&app, "member125", "POST", "/session", join.clone(), 403).await;
    assert_eq!(
        member(&app, "member2", "POST", "/session", join, 200).await["id"],
        employee["id"]
    );
}

#[tokio::test]
async fn common_space_is_shared_before_desk_onboarding_and_survives_restart() {
    let directory = TempDir::new().unwrap();
    let open = || {
        let mut store = Store::open(&directory.path().join("team.redb")).unwrap();
        super::team::configure(&mut store, "member1".into(), None).unwrap();
        router(Arc::new(store), vec![])
    };
    let app = open();
    let path = "/common-space";
    let space = json!({"spaceId":"team","inviteCid":"cid","inviteKey":"test"});
    member(&app, "member2", "POST", path, space.clone(), 403).await;
    member(&app, "member1", "POST", path, space.clone(), 200).await;
    let mut other = space.clone();
    other["spaceId"] = json!("other");
    member(&app, "member1", "POST", path, other.clone(), 409).await;
    member(
        &app,
        "member2",
        "POST",
        "/common-spaces",
        other.clone(),
        403,
    )
    .await;
    member(
        &app,
        "member1",
        "POST",
        "/common-spaces",
        space.clone(),
        409,
    )
    .await;
    member(
        &app,
        "member1",
        "POST",
        "/common-spaces",
        other.clone(),
        200,
    )
    .await;
    other["inviteCid"] = json!("rotated");
    member(
        &app,
        "member1",
        "POST",
        "/common-spaces",
        other.clone(),
        200,
    )
    .await;
    drop(app);
    let app = open();
    let result = member(&app, "member125", "GET", path, Value::Null, 200).await;
    assert_eq!(
        result,
        json!({"owner":false,"space":space,"additional":[other]})
    );
    let user = member(
        &app,
        "member2",
        "POST",
        "/session",
        json!({"name":"Pat"}),
        200,
    )
    .await;
    assert_eq!(user["librarySpaceId"], "team");
    member(
        &app,
        "member1",
        "POST",
        "/session",
        json!({"name":"Owner"}),
        200,
    )
    .await;
    let role_path = format!("/users/{}", user["id"].as_str().unwrap());
    member(
        &app,
        "member1",
        "PATCH",
        &role_path,
        json!({"role":"specialist"}),
        200,
    )
    .await;
    let path = "/common-spaces";
    member(&app, "member2", "POST", path, other.clone(), 403).await;
    let extra = json!({"spaceId":"support","inviteCid":"another","inviteKey":"key"});
    member(&app, "member2", "POST", path, extra.clone(), 200).await;
    let list = member(&app, "member125", "GET", "/common-space", Value::Null, 200).await;
    assert_eq!(list["additional"].as_array().unwrap().len(), 2);
    member(&app, "member1", "POST", path, extra.clone(), 403).await;
    let remove = json!({"spaceId":"support","inviteCid":"another"});
    member(&app, "member125", "PATCH", path, remove.clone(), 403).await;
    member(
        &app,
        "member1",
        "PATCH",
        &role_path,
        json!({"role":"employee"}),
        200,
    )
    .await;
    let transfer =
        json!({"spaceId":"support","inviteCid":"another","newOwnerProfile":"profile-member1"});
    member(&app, "member125", "PATCH", path, transfer.clone(), 403).await;
    member(&app, "member2", "PATCH", path, transfer, 200).await;
    member(&app, "member2", "PATCH", path, remove.clone(), 403).await;
    member(&app, "member1", "POST", path, extra.clone(), 200).await;
    member(&app, "member1", "PATCH", path, remove, 200).await;
    member(&app, "member2", "POST", path, extra, 403).await;
    member(&app, "member2", "GET", "/team-directory", Value::Null, 403).await;
    let directory = member(&app, "member1", "GET", "/team-directory", Value::Null, 200).await;
    assert_eq!(
        directory["profile-member2"],
        json!({"name":"Pat","login":"member2"})
    );
}

#[test]
fn inline_document_ranges_use_utf16_and_valid_targets() {
    let documents = [super::Document {
        id: "page".into(),
        space_id: "space".into(),
    }];
    let text = "📝\u{fffc}";
    let mut parts: Vec<super::model::ContentPart> = serde_json::from_value(json!([{
        "type": "text", "style": 0, "text": text,
        "marks": [{"type": 8, "param": "0", "range": {"from": 2, "to": 3}}]
    }]))
    .unwrap();
    assert!(super::validate_content(&documents, &parts, text).is_ok());
    assert!(super::validate_content(&[], &parts, text).is_err());
    assert!(super::validate_content(&documents, &parts, "other").is_err());
    parts[0].marks[0].range.to = 4;
    assert!(super::validate_content(&documents, &parts, text).is_err());
}

#[tokio::test]
async fn routing_preserves_ticket_visibility_and_survives_staff_changes() {
    let dir = TempDir::new().unwrap();
    let service = app(&dir);
    let (staff, agent) = user(&service, "Support", "specialist").await;
    let (customer, employee) = user(&service, "Employee", "employee").await;
    let (_, other) = user(&service, "Another", "employee").await;
    let input = json!({"name":"IT","active":true,"assignee":staff});
    assert_eq!(
        request(&service, "POST", "/queues", &agent, input.clone())
            .await
            .0,
        403
    );
    let mut invalid = input.clone();
    invalid["assignee"] = json!(customer);
    assert_eq!(
        request(&service, "POST", "/queues", ADMIN, invalid).await.0,
        422
    );
    let (_, result) = request(&service, "POST", "/queues", ADMIN, input.clone()).await;
    let mut queue = result["data"].clone();
    let id = queue["id"].as_str().unwrap().to_string();
    assert_eq!(
        request(&service, "POST", "/queues", ADMIN, input).await.0,
        409
    );
    let body = json!({"title":"VPN","description":"Help","queueId":id});
    let (status, ticket) = request(&service, "POST", "/tickets", &employee, body.clone()).await;
    assert_eq!(status, 201);
    assert_eq!(ticket["data"]["assignee"], staff);
    let path = format!("/tickets?queue={id}");
    for (key, count) in [(&other, 0), (&agent, 1), (&employee, 1)] {
        assert_eq!(
            request(&service, "GET", &path, key, Value::Null).await.1["data"]
                .as_array()
                .unwrap()
                .len(),
            count
        );
    }
    assert!(
        request(&service, "GET", "/queues", &employee, Value::Null)
            .await
            .1["data"][0]
            .get("assignee")
            .is_none()
    );
    assert_eq!(
        request(
            &service,
            "PATCH",
            &format!("/users/{staff}"),
            ADMIN,
            json!({"role":"employee"})
        )
        .await
        .0,
        200
    );
    assert!(
        request(&service, "POST", "/tickets", &employee, body.clone())
            .await
            .1["data"]["assignee"]
            .is_null()
    );
    assert_eq!(
        request(&service, "POST", "/queues", ADMIN, queue).await.0,
        409
    );
    queue = request(&service, "GET", "/queues", ADMIN, Value::Null)
        .await
        .1["data"][0]
        .clone();
    queue["active"] = json!(false);
    assert_eq!(
        request(&service, "POST", "/queues", ADMIN, queue).await.0,
        200
    );
    drop(service);
    let service = app(&dir);
    assert_eq!(
        request(&service, "POST", "/tickets", &employee, body)
            .await
            .0,
        422
    );
    assert_eq!(
        request(&service, "GET", &path, &employee, Value::Null)
            .await
            .1["data"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[tokio::test]
async fn retries_survive_restart_and_search_respects_internal_notes() {
    let directory = TempDir::new().unwrap();
    let first = app(&directory);
    let (_, employee) = user(&first, "Reader", "employee").await;
    let ticket = json!({"requestId":uuid::Uuid::new_v4().to_string(), "title":"Connection", "description":"Help"});
    assert_eq!(
        request(&first, "POST", "/tickets", &employee, ticket.clone())
            .await
            .0,
        StatusCode::CREATED
    );
    drop(first);
    let second = app(&directory);
    let (_, value) = request(&second, "POST", "/tickets", &employee, ticket).await;
    assert_eq!(value["data"]["id"], 1);
    for internal in [true, false] {
        let text = if internal { "secretword" } else { "publicword" };
        let reply =
            json!({"requestId":uuid::Uuid::new_v4().to_string(), "body":text, "internal":internal});
        for _ in 0..2 {
            assert_eq!(
                request(&second, "POST", "/tickets/1/replies", ADMIN, reply.clone())
                    .await
                    .0,
                StatusCode::OK
            );
        }
        for key in [ADMIN, employee.as_str()] {
            let (_, result) = request(
                &second,
                "GET",
                &format!("/tickets?q={text}"),
                key,
                Value::Null,
            )
            .await;
            assert_eq!(
                result["data"].as_array().unwrap().len(),
                usize::from(!internal || key == ADMIN)
            );
        }
    }
    let (_, view) = request(&second, "GET", "/tickets/1", ADMIN, Value::Null).await;
    assert_eq!(view["data"]["replies"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn ticket_links_are_symmetric_and_respect_visibility() {
    let directory = TempDir::new().unwrap();
    let app = app(&directory);
    let (_, alice) = user(&app, "Alice", "employee").await;
    let (_, bob) = user(&app, "Bob", "employee").await;
    let first = ticket(&app, &alice, "First").await + "/links";
    let second = ticket(&app, &bob, "Second").await + "/links";
    let link = json!({"ticketId":2,"add":true});
    assert_eq!(
        request(&app, "PATCH", &first, &alice, link.clone()).await.0,
        StatusCode::NOT_FOUND
    );
    for _ in 0..2 {
        let (_, links) = request(&app, "PATCH", &first, ADMIN, link.clone()).await;
        assert_eq!(links["data"].as_array().unwrap().len(), 1);
        assert_eq!(links["data"][0]["title"], "Second");
    }
    let (_, hidden) = request(&app, "GET", &first, &alice, Value::Null).await;
    assert_eq!(hidden["data"], json!([]));
    let (_, reverse) = request(&app, "GET", &second, ADMIN, Value::Null).await;
    assert_eq!(reverse["data"][0]["title"], "First");
    request(
        &app,
        "PATCH",
        &second,
        ADMIN,
        json!({"ticketId":1,"add":false}),
    )
    .await;
    let (_, empty) = request(&app, "GET", &first, ADMIN, Value::Null).await;
    assert_eq!(empty["data"], json!([]));
}
