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
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(format!("{ROOT}{path}"))
                .header("x-margin-desk-key", key)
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
async fn workflow_and_account_changes_apply_to_live_keys_and_survive_restart() {
    let directory = TempDir::new().unwrap();
    let app = app(&directory);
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
    assert_eq!(
        request(
            &app,
            "PATCH",
            &private,
            &staff,
            json!({ "revision": 2, "status": "waiting_response" })
        )
        .await
        .0,
        StatusCode::OK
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
    assert_eq!(
        request(
            &app,
            "PATCH",
            &private,
            &staff,
            json!({ "revision": 4, "status": "done" })
        )
        .await
        .0,
        StatusCode::OK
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
        StatusCode::OK
    );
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
    assert_eq!(value["data"]["replies"][0]["body"], "Details supplied");
    assert_eq!(value["data"]["assignee"], Value::Null);
}
