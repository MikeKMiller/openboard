//! The two HTTP services:
//!
//! - **App API** (`api_router`), for the OpenBoard apps, reachable only inside Pangolin. Every store
//!   method by name (`POST /api/v1/call/{method}`, the same JSON as the Windows app's C bridge),
//!   batches of them, the agent tools, and a stream of "something changed" events.
//!   It also serves the web app (`web/`, see [`crate::web`]), which uses the same API from the browser.
//! - **MCP** (`mcp_router`), for agents, the one service published outside Pangolin. It serves
//!   `/mcp` and nothing else, and only to agent tokens.
//!
//! Each runs on its own port, so a Pangolin rule that slips can't publish the app API.

use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use openboard_core::{ProjectStore, agent, api, with_acting_assignee, with_history_source};
use serde_json::{Value, json};
use tokio::sync::broadcast;
use tokio_stream::StreamExt;
use tokio_stream::wrappers::BroadcastStream;

use crate::tokens::{Scope, Token, Tokens};

/// Bumped when a route changes meaning; clients send it and the server refuses one it doesn't know.
pub const API_VERSION: u32 = 1;
/// The most calls one batch may hold.
const MAX_BATCH: usize = 50;
/// Imports send whole export files.
const API_BODY_LIMIT: usize = 64 * 1024 * 1024;
const MCP_BODY_LIMIT: usize = 1024 * 1024;
/// How long a request with a wrong token waits before its answer, to slow down guessing.
const REFUSAL_DELAY: Duration = Duration::from_millis(500);

pub struct AppState {
    pub store: Arc<ProjectStore>,
    pub tokens: Tokens,
    /// Goes up by one after every change to the store; clients reload when it moves.
    revision: AtomicU64,
    changes: broadcast::Sender<u64>,
    /// `total_changes` and `data_version` when last looked at.
    seen: Mutex<(u64, i64)>,
    /// MCP calls per token in the current minute.
    mcp_rate: Mutex<HashMap<String, (Instant, u32)>>,
    mcp_limit: u32,
}

impl AppState {
    pub fn new(store: Arc<ProjectStore>, tokens: Tokens, mcp_limit: u32) -> Arc<Self> {
        let seen = (store.total_changes(), store.data_version().unwrap_or_default());
        Arc::new(Self {
            store,
            tokens,
            revision: AtomicU64::new(1),
            changes: broadcast::channel(64).0,
            seen: Mutex::new(seen),
            mcp_rate: Mutex::new(HashMap::new()),
            mcp_limit,
        })
    }

    pub fn revision(&self) -> u64 {
        self.revision.load(Ordering::SeqCst)
    }

    /// Tells clients to reload if the store changed since last time: through this server
    /// (`total_changes`) or through another program on the same file, like the `openboard` command
    /// in the container's console (`data_version`). Called after each request and once a second.
    pub fn check_for_changes(&self) {
        let now = (self.store.total_changes(), self.store.data_version().unwrap_or_default());
        let mut seen = self.seen.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if *seen != now {
            *seen = now;
            let revision = self.revision.fetch_add(1, Ordering::SeqCst) + 1;
            let _ = self.changes.send(revision);
        }
    }

    /// The token in the `Authorization: Bearer` header, if it is live and its scope is one of
    /// `allowed`.
    async fn authorize(&self, headers: &HeaderMap, allowed: &[Scope]) -> Result<Token, Response> {
        let secret = headers
            .get(header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.strip_prefix("Bearer "))
            .map(str::trim);
        let Some(token) = secret.and_then(|secret| self.tokens.find(secret)) else {
            tokio::time::sleep(REFUSAL_DELAY).await;
            let message = if secret.is_none() { "This needs a token." } else { "That token isn't valid." };
            return Err(refusal(StatusCode::UNAUTHORIZED, message));
        };
        if !allowed.contains(&token.scope) {
            let message = format!("The token '{}' ({}) can't be used here.", token.name, token.scope.name());
            return Err(refusal(StatusCode::FORBIDDEN, &message));
        }
        Ok(token)
    }

    /// Counts one MCP call for `token`; false once it is over the limit for this minute.
    fn take_mcp_call(&self, token: &str) -> bool {
        let mut rate = self.mcp_rate.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let now = Instant::now();
        let entry = rate.entry(token.to_string()).or_insert((now, 0));
        if now.duration_since(entry.0) >= Duration::from_secs(60) {
            *entry = (now, 0);
        }
        entry.1 += 1;
        entry.1 <= self.mcp_limit
    }
}

fn refusal(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({ "error": { "kind": "unauthorized", "message": message } }))).into_response()
}

/// Runs store work off the async threads, marking History with the token's name and acting as its
/// assignee ("me"), then tells clients
/// if it changed anything.
async fn run<T: Send + 'static>(
    state: &Arc<AppState>,
    token: &Token,
    work: impl FnOnce(&Arc<ProjectStore>) -> T + Send + 'static,
) -> T {
    let state_for_work = state.clone();
    let source = token.name.clone();
    let assignee = token.assignee.clone();
    let result = tokio::task::spawn_blocking(move || {
        with_history_source(&source, || with_acting_assignee(&assignee, || work(&state_for_work.store)))
    })
    .await
    .expect("store work panicked");
    state.check_for_changes();
    result
}

/// Request bodies may be empty for methods without arguments.
fn json_body(body: &Bytes) -> Result<Value, Response> {
    if body.iter().all(u8::is_ascii_whitespace) {
        return Ok(Value::Null);
    }
    serde_json::from_slice(body).map_err(|error| {
        let message = format!("The body is not JSON: {error}");
        (StatusCode::BAD_REQUEST, Json(json!({ "error": { "kind": "bad_call", "message": message } }))).into_response()
    })
}

// MARK: App API

pub fn api_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/api/v1/info", get(info))
        .route("/api/v1/call/{method}", post(call))
        .route("/api/v1/batch", post(batch))
        .route("/api/v1/tool/{name}", post(tool))
        .route("/api/v1/events", get(events))
        .merge(crate::web::router())
        .layer(DefaultBodyLimit::max(API_BODY_LIMIT))
        .with_state(state)
}

async fn info(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    match state.authorize(&headers, &[Scope::App, Scope::Agent, Scope::AgentRead, Scope::View]).await {
        Ok(token) => Json(json!({
            "server": env!("CARGO_PKG_VERSION"),
            "api": API_VERSION,
            "revision": state.revision(),
            "token": { "name": token.name, "scope": token.scope.name() },
        }))
        .into_response(),
        Err(refused) => refused,
    }
}

/// Whether `token` may run the store method: app tokens all of them, view tokens (kiosk screens)
/// the ones that only read, except whole exports.
fn may_call(token: &Token, method: &str) -> bool {
    match token.scope {
        Scope::App => true,
        Scope::View => api::READ_ONLY_METHODS.contains(&method) && !method.starts_with("export"),
        Scope::Agent | Scope::AgentRead => false,
    }
}

fn refuse_method(token: &Token, method: &str) -> Response {
    let message = format!("The token '{}' ({}) can only read; it can't use {method}.", token.name, token.scope.name());
    refusal(StatusCode::FORBIDDEN, &message)
}

/// One store method. The answer is exactly what the Windows app's C bridge returns, so its
/// `ProjectStore` reads it the same way: `{"ok": …}` or `{"error": {"kind", "message"}}`.
async fn call(
    State(state): State<Arc<AppState>>,
    Path(method): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let token = match state.authorize(&headers, &[Scope::App, Scope::View]).await {
        Ok(token) => token,
        Err(refused) => return refused,
    };
    if !may_call(&token, &method) {
        return refuse_method(&token, &method);
    }
    let args = match json_body(&body) {
        Ok(args) => args,
        Err(bad) => return bad,
    };
    Json(run(&state, &token, move |store| api::call(store, &method, &args)).await).into_response()
}

/// Several store methods in one round trip, run in order: `{"calls": [{"method", "args"}, …]}`
/// answers `{"results": [<answer>, …]}`. Loading a page takes one of these instead of five calls.
async fn batch(State(state): State<Arc<AppState>>, headers: HeaderMap, body: Bytes) -> Response {
    let token = match state.authorize(&headers, &[Scope::App, Scope::View]).await {
        Ok(token) => token,
        Err(refused) => return refused,
    };
    let calls = match json_body(&body) {
        Ok(body) => body.get("calls").and_then(Value::as_array).cloned().unwrap_or_default(),
        Err(bad) => return bad,
    };
    if calls.len() > MAX_BATCH {
        let message = format!("A batch holds at most {MAX_BATCH} calls.");
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": { "kind": "bad_call", "message": message } })))
            .into_response();
    }
    let mut methods = calls.iter().map(|call| call.get("method").and_then(Value::as_str).unwrap_or_default());
    if let Some(refused) = methods.find(|method| !may_call(&token, method)) {
        return refuse_method(&token, refused);
    }
    let results = run(&state, &token, move |store| {
        calls
            .iter()
            .map(|call| {
                let method = call.get("method").and_then(Value::as_str).unwrap_or_default();
                api::call(store, method, call.get("args").unwrap_or(&Value::Null))
            })
            .collect::<Vec<_>>()
    })
    .await;
    Json(json!({ "results": results })).into_response()
}

/// One agent tool (`list_tasks`, `update_task`, …), the way `openboard` and MCP name things. For the
/// `openboard` command pointed at the server. Agent tokens get the tools MCP offers them; only app
/// tokens may delete.
async fn tool(
    State(state): State<Arc<AppState>>,
    Path(name): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let token = match state.authorize(&headers, &[Scope::App, Scope::Agent, Scope::AgentRead]).await {
        Ok(token) => token,
        Err(refused) => return refused,
    };
    let allowed = match token.scope {
        Scope::App => true,
        Scope::Agent => name != "delete_task",
        Scope::AgentRead => agent::READ_ONLY_TOOLS.contains(&name.as_str()),
        Scope::View => false,
    };
    if !allowed {
        let message = format!("The token '{}' ({}) can't use {name}.", token.name, token.scope.name());
        return refusal(StatusCode::FORBIDDEN, &message);
    }
    let args = match json_body(&body) {
        Ok(Value::Null) => json!({}),
        Ok(args) => args,
        Err(bad) => return bad,
    };
    let answer = run(&state, &token, move |store| agent::call(store, &name, &args)).await;
    Json(match answer {
        Ok(value) => json!({ "ok": value }),
        Err(error) => json!({ "error": { "kind": "invalid_input", "message": error.to_string() } }),
    })
    .into_response()
}

/// Server-sent events: `event: changed` with `{"revision": n}` once on connecting and after every
/// change. The apps reload when it arrives, as they do today when `data_version` moves.
async fn events(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    if let Err(refused) = state.authorize(&headers, &[Scope::App, Scope::View]).await {
        return refused;
    }
    let event = |revision: u64| Event::default().event("changed").data(json!({ "revision": revision }).to_string());
    let first = tokio_stream::once(Ok::<_, Infallible>(event(state.revision())));
    // A client that falls behind skips to the next revision; it only needs to know to reload.
    let rest = BroadcastStream::new(state.changes.subscribe())
        .filter_map(|revision| revision.ok())
        .map(move |revision| Ok::<_, Infallible>(event(revision)));
    Sse::new(first.chain(rest)).keep_alive(KeepAlive::new().interval(Duration::from_secs(15))).into_response()
}

// MARK: MCP

pub fn mcp_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/mcp", post(mcp).get(no_stream).delete(no_stream))
        .layer(DefaultBodyLimit::max(MCP_BODY_LIMIT))
        .with_state(state)
}

/// MCP's Streamable HTTP transport, the plain-JSON way: one JSON-RPC message in, its answer out. The
/// tools answer at once, so there is no event stream to open (`GET` answers 405, as the spec
/// allows).
async fn mcp(State(state): State<Arc<AppState>>, headers: HeaderMap, body: Bytes) -> Response {
    let token = match state.authorize(&headers, &[Scope::Agent, Scope::AgentRead]).await {
        Ok(token) => token,
        Err(refused) => return refused,
    };
    if !state.take_mcp_call(&token.name) {
        let message = format!("Too many calls: at most {} a minute.", state.mcp_limit);
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": { "kind": "rate_limited", "message": message } })),
        )
            .into_response();
    }
    let message = match serde_json::from_slice::<Value>(&body) {
        Ok(message) if message.is_object() => message,
        Ok(_) | Err(_) => {
            let error = json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "Parse error" } });
            return (StatusCode::BAD_REQUEST, Json(error)).into_response();
        }
    };
    let read_only = token.scope == Scope::AgentRead;
    match run(&state, &token, move |store| agent::handle_mcp_with(store, &message, read_only)).await {
        Some(answer) => Json(answer).into_response(),
        // Notifications and responses get no answer.
        None => StatusCode::ACCEPTED.into_response(),
    }
}

async fn no_stream() -> StatusCode {
    StatusCode::METHOD_NOT_ALLOWED
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use super::*;
    use crate::tokens::tests::temp_folder;

    struct Setup {
        state: Arc<AppState>,
        app: String,
        agent: String,
        reader: String,
        folder: std::path::PathBuf,
    }

    impl Drop for Setup {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.folder);
        }
    }

    fn setup() -> Setup {
        let folder = temp_folder();
        let tokens = Tokens::new(folder.join("tokens.json"));
        let app = tokens.create("Desk PC", Scope::App).unwrap().1;
        let agent = tokens.create("Claude", Scope::Agent).unwrap().1;
        let reader = tokens.create("Reader", Scope::AgentRead).unwrap().1;
        let store = ProjectStore::open(folder.join("OpenBoard.sqlite").to_string_lossy().into_owned()).unwrap();
        Setup { state: AppState::new(store, tokens, 3), app, agent, reader, folder }
    }

    async fn send(router: Router, method: &str, uri: &str, token: Option<&str>, body: Value) -> (StatusCode, Value) {
        let mut request = Request::builder().method(method).uri(uri);
        if let Some(token) = token {
            request = request.header(header::AUTHORIZATION, format!("Bearer {token}"));
        }
        let body = if body.is_null() { Body::empty() } else { Body::from(body.to_string()) };
        let response = router.oneshot(request.body(body).unwrap()).await.unwrap();
        let status = response.status();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    #[tokio::test]
    async fn the_api_needs_an_app_token() {
        let setup = setup();
        let api = || api_router(setup.state.clone());
        assert_eq!(send(api(), "GET", "/health", None, Value::Null).await.0, StatusCode::OK);
        assert_eq!(send(api(), "POST", "/api/v1/call/projects", None, Value::Null).await.0, StatusCode::UNAUTHORIZED);
        let wrong = "obt_0000";
        assert_eq!(
            send(api(), "POST", "/api/v1/call/projects", Some(wrong), Value::Null).await.0,
            StatusCode::UNAUTHORIZED
        );
        let (status, _) = send(api(), "POST", "/api/v1/call/projects", Some(&setup.agent), Value::Null).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "agent tokens can't call store methods");

        let (status, info) = send(api(), "GET", "/api/v1/info", Some(&setup.app), Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(info["api"], API_VERSION);
        assert_eq!(info["token"]["name"], "Desk PC");
    }

    #[tokio::test]
    async fn store_methods_answer_like_the_c_bridge_and_name_the_token_in_history() {
        let setup = setup();
        let api = || api_router(setup.state.clone());
        let token = Some(setup.app.as_str());
        let revision = setup.state.revision();

        let (_, project) =
            send(api(), "POST", "/api/v1/call/create_project", token, json!({ "name": "Website" })).await;
        let project = &project["ok"];
        assert_eq!(project["key"], "WEB");
        assert!(setup.state.revision() > revision, "a write tells clients to reload");

        let revision = setup.state.revision();
        let (_, lanes) = send(api(), "POST", "/api/v1/call/lanes", token, json!({ "project_id": project["id"] })).await;
        assert_eq!(setup.state.revision(), revision, "a read doesn't");
        let todo = &lanes["ok"][1]["id"];
        let args = json!({ "lane_id": todo, "title": "Fix header", "at_top": false });
        let (_, task) = send(api(), "POST", "/api/v1/call/create_task", token, args).await;
        let (_, history) =
            send(api(), "POST", "/api/v1/call/task_history", token, json!({ "task_id": task["ok"]["id"] })).await;
        assert_eq!(history["ok"][0]["source"], "Desk PC");

        let (_, answer) = send(api(), "POST", "/api/v1/call/drop_everything", token, Value::Null).await;
        assert_eq!(answer["error"]["kind"], "bad_call");
        let (_, answer) = send(api(), "POST", "/api/v1/call/delete_task", token, json!({ "id": "missing" })).await;
        assert_eq!(answer["error"]["kind"], "not_found");
    }

    #[tokio::test]
    async fn batches_run_in_order() {
        let setup = setup();
        let calls = json!({ "calls": [
            { "method": "create_project", "args": { "name": "Website" } },
            { "method": "projects", "args": { "include_archived": false } },
            { "method": "nope" },
        ] });
        let (status, answer) =
            send(api_router(setup.state.clone()), "POST", "/api/v1/batch", Some(&setup.app), calls).await;
        assert_eq!(status, StatusCode::OK);
        let results = answer["results"].as_array().unwrap();
        assert_eq!(results[1]["ok"][0]["key"], "WEB");
        assert_eq!(results[2]["error"]["kind"], "bad_call");

        let too_many = json!({ "calls": vec![json!({ "method": "projects" }); MAX_BATCH + 1] });
        let (status, _) =
            send(api_router(setup.state.clone()), "POST", "/api/v1/batch", Some(&setup.app), too_many).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn view_tokens_only_read() {
        let setup = setup();
        let view = setup.state.tokens.create("Wall", Scope::View).unwrap().1;
        let api = || api_router(setup.state.clone());
        send(api(), "POST", "/api/v1/call/create_project", Some(&setup.app), json!({ "name": "Website" })).await;

        let (status, info) = send(api(), "GET", "/api/v1/info", Some(&view), Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(info["token"]["scope"], "view");
        let (_, projects) =
            send(api(), "POST", "/api/v1/call/projects", Some(&view), json!({ "include_archived": false })).await;
        assert_eq!(projects["ok"][0]["key"], "WEB");
        let reads = json!({ "calls": [{ "method": "projects", "args": { "include_archived": false } }] });
        assert_eq!(send(api(), "POST", "/api/v1/batch", Some(&view), reads).await.0, StatusCode::OK);

        let revision = setup.state.revision();
        let (status, _) =
            send(api(), "POST", "/api/v1/call/create_project", Some(&view), json!({ "name": "Nope" })).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        let mixed = json!({ "calls": [
            { "method": "projects", "args": { "include_archived": false } },
            { "method": "create_project", "args": { "name": "Nope" } },
        ] });
        assert_eq!(send(api(), "POST", "/api/v1/batch", Some(&view), mixed).await.0, StatusCode::FORBIDDEN);
        assert_eq!(setup.state.revision(), revision, "nothing ran");
        let (status, _) = send(api(), "POST", "/api/v1/call/export_json", Some(&view), Value::Null).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "no whole exports");
        let (status, _) = send(api(), "POST", "/api/v1/tool/list_projects", Some(&view), Value::Null).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        let ping = json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" });
        let (status, _) = send(mcp_router(setup.state.clone()), "POST", "/mcp", Some(&view), ping).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn the_web_app_is_on_the_api_port() {
        let setup = setup();
        let response =
            api_router(setup.state.clone()).oneshot(Request::get("/").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let response =
            mcp_router(setup.state.clone()).oneshot(Request::get("/").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "the public MCP port serves only /mcp");
    }

    #[tokio::test]
    async fn agent_tools_follow_the_token_scope() {
        let setup = setup();
        let api = || api_router(setup.state.clone());
        send(api(), "POST", "/api/v1/call/create_project", Some(&setup.app), json!({ "name": "Website" })).await;

        let args = json!({ "project": "WEB", "title": "From an agent" });
        let (_, created) = send(api(), "POST", "/api/v1/tool/create_task", Some(&setup.agent), args.clone()).await;
        assert_eq!(created["ok"]["id"], "WEB-1");
        let (status, _) = send(api(), "POST", "/api/v1/tool/create_task", Some(&setup.reader), args).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        let (status, _) =
            send(api(), "POST", "/api/v1/tool/delete_task", Some(&setup.agent), json!({ "id": "WEB-1" })).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "agents archive instead");
        let (status, listed) =
            send(api(), "POST", "/api/v1/tool/list_projects", Some(&setup.reader), Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(listed["ok"][0]["key"], "WEB");
    }

    #[tokio::test]
    async fn a_token_tied_to_an_assignee_is_me() {
        let setup = setup();
        let made = setup
            .state
            .store
            .create_assignee("Codex".into(), openboard_core::AssigneeKind::Agent, String::new())
            .unwrap();
        let codex = setup.state.tokens.create_as("Codex", Scope::Agent, &made.id).unwrap().1;
        let api = || api_router(setup.state.clone());
        send(api(), "POST", "/api/v1/call/create_project", Some(&setup.app), json!({ "name": "Website" })).await;

        let args = json!({ "project": "WEB", "title": "Mine", "assignee": "me" });
        let (_, created) = send(api(), "POST", "/api/v1/tool/create_task", Some(&codex), args.clone()).await;
        assert_eq!(created["ok"]["assignee"], "Codex");
        let (_, refused) = send(api(), "POST", "/api/v1/tool/create_task", Some(&setup.agent), args).await;
        assert!(refused["error"]["message"].as_str().unwrap().contains("'me' needs a token tied"), "{refused}");

        let (_, mine) =
            send(api(), "POST", "/api/v1/tool/list_tasks", Some(&codex), json!({ "project": "WEB", "assignee": "me" }))
                .await;
        assert_eq!(mine["ok"][0]["id"], "WEB-1");
        // Tied by id: a rename keeps the tie.
        setup.state.store.update_assignee(openboard_core::Assignee { name: "Codex 2".into(), ..made.clone() }).unwrap();
        let (_, mine) =
            send(api(), "POST", "/api/v1/tool/list_tasks", Some(&codex), json!({ "project": "WEB", "assignee": "me" }))
                .await;
        assert_eq!(mine["ok"][0]["assignee"], "Codex 2");
        let (status, people) =
            send(api(), "POST", "/api/v1/tool/list_assignees", Some(&setup.reader), Value::Null).await;
        assert_eq!(status, StatusCode::OK, "reading people is reading");
        assert_eq!(people["ok"][0]["open_tasks"], 1);
    }

    #[tokio::test]
    async fn mcp_serves_agents_only() {
        let setup = setup();
        let mcp = || mcp_router(setup.state.clone());
        let initialize =
            json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-06-18" } });

        assert_eq!(send(mcp(), "POST", "/mcp", None, initialize.clone()).await.0, StatusCode::UNAUTHORIZED);
        let (status, _) = send(mcp(), "POST", "/mcp", Some(&setup.app), initialize.clone()).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "device tokens stay off the public door");

        let (status, answer) = send(mcp(), "POST", "/mcp", Some(&setup.agent), initialize).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(answer["result"]["serverInfo"]["name"], "openboard");
        let notification = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
        assert_eq!(send(mcp(), "POST", "/mcp", Some(&setup.agent), notification).await.0, StatusCode::ACCEPTED);

        let list = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" });
        let (_, answer) = send(mcp(), "POST", "/mcp", Some(&setup.reader), list).await;
        assert_eq!(answer["result"]["tools"].as_array().unwrap().len(), agent::READ_ONLY_TOOLS.len());

        assert_eq!(send(mcp(), "GET", "/mcp", Some(&setup.agent), Value::Null).await.0, StatusCode::METHOD_NOT_ALLOWED);
        assert_eq!(
            send(mcp(), "POST", "/api/v1/call/projects", Some(&setup.app), Value::Null).await.0,
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            send(mcp(), "POST", "/mcp", Some(&setup.reader), json!("not an object")).await.0,
            StatusCode::BAD_REQUEST
        );
    }

    #[tokio::test]
    async fn mcp_calls_are_rate_limited_per_token() {
        let setup = setup();
        let ping = json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" });
        for _ in 0..3 {
            let (status, _) =
                send(mcp_router(setup.state.clone()), "POST", "/mcp", Some(&setup.agent), ping.clone()).await;
            assert_eq!(status, StatusCode::OK);
        }
        let (status, _) = send(mcp_router(setup.state.clone()), "POST", "/mcp", Some(&setup.agent), ping.clone()).await;
        assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
        let (status, _) = send(mcp_router(setup.state.clone()), "POST", "/mcp", Some(&setup.reader), ping).await;
        assert_eq!(status, StatusCode::OK, "each token has its own count");
    }

    /// The `openboard` command pointed at a running server (`--server`): its tools and its MCP mode run
    /// there, named by the token, with the token's scope.
    #[tokio::test(flavor = "multi_thread")]
    async fn the_command_runs_its_tools_on_the_server() {
        let setup = setup();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap().to_string();
        tokio::spawn(axum::serve(listener, api_router(setup.state.clone())).into_future());
        let (agent, reader, store) = (setup.agent.clone(), setup.reader.clone(), setup.state.store.clone());
        store.create_project("Website".into()).unwrap();

        tokio::task::spawn_blocking(move || {
            use openboard_core::remote::Server;
            let claude = Server::new(&address, &agent).unwrap();
            assert_eq!(claude.info().unwrap().scope, "agent");
            let created =
                claude.call("create_task", &json!({ "project": "WEB", "title": "From the command" })).unwrap();
            assert_eq!(created["id"], "WEB-1");
            let refused = claude.call("delete_task", &json!({ "id": "WEB-1" })).unwrap_err();
            assert!(refused.to_string().contains("can't use delete_task"), "{refused}");
            let unknown = claude.call("update_task", &json!({ "id": "WEB-99", "title": "x" })).unwrap_err();
            assert!(unknown.to_string().contains("WEB-99"), "{unknown}");

            let task = store.tasks(store.projects(false).unwrap()[0].id.clone()).unwrap()[0].clone();
            assert_eq!(store.task_history(task.id).unwrap()[0].source, "Claude");

            // MCP through the command: tools/list follows the token's scope.
            let viewer = Server::new(&format!("http://{address}/"), &reader).unwrap();
            let list = openboard_core::agent::answer_mcp(
                &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }),
                viewer.info().unwrap().scope == "agent-read",
                &|tool, args| viewer.call(tool, args),
            )
            .unwrap();
            assert_eq!(list["result"]["tools"].as_array().unwrap().len(), agent::READ_ONLY_TOOLS.len());
            let call = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call",
                               "params": { "name": "get_task", "arguments": { "id": "WEB-1" } } });
            let answer = openboard_core::agent::answer_mcp(&call, true, &|tool, args| viewer.call(tool, args)).unwrap();
            assert_eq!(answer["result"]["isError"], false);

            assert!(Server::new(&address, "obt_wrong").unwrap().info().is_err());
            assert!(Server::new("", &agent).is_err());
            assert!(Server::new(&address, " ").is_err());
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn writes_from_another_program_are_noticed() {
        let setup = setup();
        let mut changes = setup.state.changes.subscribe();
        let other = ProjectStore::open(setup.folder.join("OpenBoard.sqlite").to_string_lossy().into_owned()).unwrap();
        other.create_project("Written by the console".into()).unwrap();
        setup.state.check_for_changes();
        assert_eq!(changes.try_recv().unwrap(), setup.state.revision());
        setup.state.check_for_changes();
        assert!(changes.try_recv().is_err(), "nothing new, no event");
    }
}
