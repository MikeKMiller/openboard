//! The web app: the files in `web/` at the repository root, built into the binary so the image needs
//! nothing beside it. It is served on the app API's port, so it is as private as the API, and it talks
//! to that API from the browser with the token the person enters (kept in the browser's storage).
//!
//! `/` is the app; `/#kiosk=WEB` shows one project's lanes on a wall screen (see `web/js/kiosk.js`).

use axum::Router;
use axum::extract::Path;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;

/// Every file of the web app: its path under `web/`, and its bytes.
const FILES: &[(&str, &[u8])] = &[
    ("index.html", include_bytes!("../../web/index.html")),
    ("app.css", include_bytes!("../../web/app.css")),
    ("icon.svg", include_bytes!("../../web/icon.svg")),
    ("js/main.js", include_bytes!("../../web/js/main.js")),
    ("js/api.js", include_bytes!("../../web/js/api.js")),
    ("js/board.js", include_bytes!("../../web/js/board.js")),
    ("js/ui.js", include_bytes!("../../web/js/ui.js")),
    ("js/markdown.js", include_bytes!("../../web/js/markdown.js")),
    ("js/pages.js", include_bytes!("../../web/js/pages.js")),
    ("js/panel.js", include_bytes!("../../web/js/panel.js")),
    ("js/dialogs.js", include_bytes!("../../web/js/dialogs.js")),
    ("js/kiosk.js", include_bytes!("../../web/js/kiosk.js")),
    ("js/nextup.js", include_bytes!("../../web/js/nextup.js")),
];

pub fn router<S: Clone + Send + Sync + 'static>() -> Router<S> {
    Router::new()
        .route("/", get(|| async { file("index.html") }))
        .route("/{*path}", get(|Path(path): Path<String>| async move { file(&path) }))
}

fn file(path: &str) -> Response {
    let Some((name, bytes)) = FILES.iter().find(|(name, _)| *name == path) else {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    };
    let kind = match name.rsplit('.').next() {
        Some("html") => "text/html; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("js") => "text/javascript; charset=utf-8",
        Some("svg") => "image/svg+xml",
        _ => "application/octet-stream",
    };
    (
        [
            (header::CONTENT_TYPE, kind),
            // Small files: the browser asks again each time, so an updated server shows at once.
            (header::CACHE_CONTROL, "no-cache"),
            (
                header::CONTENT_SECURITY_POLICY,
                "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'",
            ),
            (header::REFERRER_POLICY, "no-referrer"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        *bytes,
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;

    use super::*;

    #[tokio::test]
    async fn serves_the_app_and_nothing_else() {
        let get = |uri: &'static str| async move {
            let response = router::<()>().oneshot(Request::get(uri).body(Body::empty()).unwrap()).await.unwrap();
            (response.status(), response.headers().get(header::CONTENT_TYPE).cloned())
        };
        let (status, kind) = get("/").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(kind.unwrap(), "text/html; charset=utf-8");
        assert_eq!(get("/js/main.js").await.1.unwrap(), "text/javascript; charset=utf-8");
        assert_eq!(get("/app.css").await.0, StatusCode::OK);
        assert_eq!(get("/../Cargo.toml").await.0, StatusCode::NOT_FOUND);
        assert_eq!(get("/tokens.json").await.0, StatusCode::NOT_FOUND);
    }

    #[test]
    fn every_file_in_web_is_served() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../web");
        let mut found = Vec::new();
        for folder in [root.clone(), root.join("js")] {
            for entry in std::fs::read_dir(&folder).unwrap() {
                let path = entry.unwrap().path();
                if path.is_file() {
                    found.push(path.strip_prefix(&root).unwrap().to_string_lossy().replace('\\', "/"));
                }
            }
        }
        for name in &found {
            assert!(FILES.iter().any(|(served, _)| served == name), "web/{name} isn't in web::FILES");
        }
    }
}
