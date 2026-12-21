use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use serde_json::{Value, json};
use tower::ServiceExt;

use super::*;

const ORIGIN: &str = "https://notes.example.org";
const API: &str = "/api/v1/publications/team.network/report";
const ALICE: &str = concat!(
    "11111111111111111111111111111111",
    "11111111111111111111111111111111"
);
const BOB: &str = concat!(
    "22222222222222222222222222222222",
    "22222222222222222222222222222222"
);

fn app(directory: &std::path::Path) -> Router {
    let database = directory.join("test.redb");
    let store = Store::open(&database).unwrap();
    router(Arc::new(App {
        config: Config {
            listen: "127.0.0.1:0".parse().unwrap(),
            database,
            origin: ORIGIN.to_owned(),
            editors: vec![HeaderValue::from_static("https://editor.example.org")],
            publishers: [(ALICE, "alice"), (BOB, "bob")]
                .into_iter()
                .map(|(value, name)| (Sha256::digest(value.as_bytes()).into(), name.to_owned()))
                .collect(),
        },
        store,
    }))
}

async fn request(
    app: &Router,
    path: &str,
    method: Method,
    token: Option<&str>,
    body: Option<Value>,
) -> Response {
    let mut request = Request::builder().method(method).uri(path);
    if let Some(token) = token {
        request = request.header(header::AUTHORIZATION, format!("Bearer {token}"));
    }
    if body.is_some() {
        request = request.header(header::CONTENT_TYPE, "application/json");
    }
    app.clone()
        .oneshot(
            request
                .body(body.map_or_else(Body::empty, |json| Body::from(json.to_string())))
                .unwrap(),
        )
        .await
        .unwrap()
}

async fn text(response: Response) -> String {
    String::from_utf8(
        to_bytes(response.into_body(), 65536)
            .await
            .unwrap()
            .to_vec(),
    )
    .unwrap()
}

fn snapshot(revision: Option<&str>, text: &str) -> Value {
    json!({"revision": revision, "pages": [{ "file": "index.html", "title": "Report", "language": "en", "body": text }]})
}

#[tokio::test]
async fn published_snapshot_is_writable_only_by_its_publisher() {
    let directory = tempfile::tempdir().unwrap();
    let app = app(directory.path());
    assert_eq!(
        request(&app, API, Method::GET, Some(ALICE), None)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    let child_file = "page-bafyreiprojectchild.html";
    let content = format!(
        "<main><h1>First version</h1><a href=\"{child_file}\">Child page</a><form><input type=\"text\"></form></main>"
    );
    assert_eq!(
        request(&app, API, Method::PUT, None, Some(snapshot(None, &content)))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let mut site = snapshot(None, &content);
    site["pages"].as_array_mut().unwrap().push(json!({
        "file": child_file, "title": "Child page", "language": "en", "body": "<main>Child content</main>"
    }));
    let created = request(&app, API, Method::PUT, Some(ALICE), Some(site)).await;
    assert_eq!(created.status(), StatusCode::OK);
    let created: Publication = serde_json::from_str(&text(created).await).unwrap();
    let url = created.url.strip_prefix(ORIGIN).unwrap();
    assert_eq!(
        request(&app, API, Method::GET, Some(BOB), None)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        request(
            &app,
            API,
            Method::DELETE,
            Some(BOB),
            Some(json!({"revision":created.metadata.revision}))
        )
        .await
        .status(),
        StatusCode::CONFLICT
    );

    let page = request(&app, url, Method::GET, None, None).await;
    assert_eq!(page.status(), StatusCode::OK);
    assert_eq!(page.headers()[header::CACHE_CONTROL], "no-store");
    assert!(
        page.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap()
            .contains("sandbox")
    );
    let body = text(page).await;
    assert!(body.contains("<h1>First version</h1>"));
    assert!(!body.contains("<form"));
    assert!(body.contains(child_file));
    let child_url = format!("{url}{child_file}");
    assert!(
        text(request(&app, &child_url, Method::GET, None, None).await)
            .await
            .contains("Child content")
    );

    assert_eq!(
        request(
            &app,
            API,
            Method::PUT,
            Some(ALICE),
            Some(snapshot(None, "<h1>Stale write</h1>"))
        )
        .await
        .status(),
        StatusCode::CONFLICT
    );
    let updated = request(
        &app,
        API,
        Method::PUT,
        Some(ALICE),
        Some(snapshot(
            Some(&created.metadata.revision),
            "<h1>Updated version</h1>",
        )),
    )
    .await;
    let updated: Publication = serde_json::from_str(&text(updated).await).unwrap();
    assert_eq!(created.url, updated.url);
    assert_ne!(created.metadata.revision, updated.metadata.revision);
    assert_eq!(
        request(&app, &child_url, Method::GET, None, None)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    assert!(
        text(request(&app, url, Method::GET, None, None).await)
            .await
            .contains("Updated version")
    );
    assert_eq!(
        request(
            &app,
            API,
            Method::DELETE,
            Some(ALICE),
            Some(json!({"revision":created.metadata.revision}))
        )
        .await
        .status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        request(
            &app,
            API,
            Method::DELETE,
            Some(ALICE),
            Some(json!({"revision":updated.metadata.revision}))
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        request(&app, url, Method::GET, None, None).await.status(),
        StatusCode::NOT_FOUND
    );
}
