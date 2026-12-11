//! `openboard-server`: the OpenBoard store behind HTTP, for the apps on several devices and for
//! agents. See `core/SERVER.md` for the design and `server/README.md` for setting it up.

mod app;
mod backup;
mod tokens;
mod web;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use openboard_core::{AssigneeKind, ProjectStore};

use crate::tokens::{Scope, Tokens};

const HELP: &str = "\
openboard-server: the OpenBoard store behind HTTP, for the apps and for agents.

Commands:
  serve                              run the server
  token create <name> [--scope S] [--as A]
                                     make a token; S is app (default), agent, agent-read,
                                     or view (read-only, for a kiosk screen);
                                     A is the person or agent it acts as (its me), added if new
  token list                         list tokens (never their secrets)
  token revoke <name>                stop a token from working
  backup                             write a backup now
  healthcheck                        exit 0 when the running server answers (for Docker)
  version

Settings (option or environment variable):
  --data <dir>         OPENBOARD_DATA        data folder: OpenBoard.sqlite, tokens.json, backups/ (default /data)
  --api <addr>         OPENBOARD_API_ADDR    app API, private (default 127.0.0.1:8410; port 0 picks a free one)
  --mcp <addr|off>     OPENBOARD_MCP_ADDR    MCP for agents (default 127.0.0.1:8411)
  --mcp-rate <n>       OPENBOARD_MCP_RATE    MCP calls a minute per token (default 120)
  --backups <n>        OPENBOARD_BACKUPS     daily backups to keep; 0 turns them off (default 30)
";

struct Settings {
    data: PathBuf,
    api: String,
    mcp: Option<String>,
    mcp_rate: u32,
    backups: usize,
}

impl Settings {
    fn store_path(&self) -> String {
        self.data.join("OpenBoard.sqlite").to_string_lossy().into_owned()
    }

    fn tokens(&self) -> Tokens {
        Tokens::new(self.data.join("tokens.json"))
    }
}

fn main() {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    let code = match settings(&mut args) {
        Ok(settings) => match run(&settings, &args) {
            Ok(()) => 0,
            Err(message) => {
                eprintln!("openboard-server: {message}");
                1
            }
        },
        Err(message) => {
            eprintln!("openboard-server: {message}");
            2
        }
    };
    std::process::exit(code);
}

/// Takes the settings out of `args`, leaving the command.
fn settings(args: &mut Vec<String>) -> Result<Settings, String> {
    let mut take = |flag: &str, variable: &str, default: &str| -> Result<String, String> {
        if let Some(index) = args.iter().position(|arg| arg == flag) {
            args.remove(index);
            if index >= args.len() {
                return Err(format!("{flag} needs a value."));
            }
            return Ok(args.remove(index));
        }
        Ok(std::env::var(variable).ok().filter(|value| !value.is_empty()).unwrap_or_else(|| default.to_string()))
    };
    let data = PathBuf::from(take("--data", "OPENBOARD_DATA", "/data")?);
    let api = take("--api", "OPENBOARD_API_ADDR", "127.0.0.1:8410")?;
    let mcp = take("--mcp", "OPENBOARD_MCP_ADDR", "127.0.0.1:8411")?;
    let number = |text: String, flag: &str| text.parse::<u32>().map_err(|_| format!("{flag} takes a number."));
    let mcp_rate = number(take("--mcp-rate", "OPENBOARD_MCP_RATE", "120")?, "--mcp-rate")?;
    let backups = number(take("--backups", "OPENBOARD_BACKUPS", "30")?, "--backups")? as usize;
    Ok(Settings { data, api, mcp: (mcp != "off").then_some(mcp), mcp_rate, backups })
}

fn run(settings: &Settings, args: &[String]) -> Result<(), String> {
    let words: Vec<&str> = args.iter().map(String::as_str).collect();
    match words.as_slice() {
        ["serve"] => serve(settings),
        ["token", "create", rest @ ..] => {
            let (name, scope, assignee) = token_arguments(rest)?;
            prepare_data(settings)?;
            let assignee = assignee.map(|wanted| tied_assignee(settings, &wanted, scope)).transpose()?;
            let (assignee_id, assignee_name) = assignee.unzip();
            let (token, secret) = settings.tokens().create_as(&name, scope, &assignee_id.unwrap_or_default())?;
            let acting = assignee_name.map(|name| format!(", acting as {name}")).unwrap_or_default();
            println!(
                "Made a {} token named '{}'{acting}. It won't be shown again:\n\n{secret}\n",
                token.scope.name(),
                token.name
            );
            Ok(())
        }
        ["token", "list"] => {
            let assignees = open_store(settings).and_then(|store| store.assignees(true).map_err(|e| e.to_string()));
            let assignees = assignees.unwrap_or_default();
            for token in settings.tokens().list()? {
                let state = if token.revoked_at.is_some() { "revoked" } else { "live" };
                let tied = assignees.iter().find(|assignee| assignee.id == token.assignee);
                let acting = match (token.assignee.is_empty(), tied) {
                    (true, _) => String::new(),
                    (false, Some(assignee)) => format!("  as {}", assignee.name),
                    (false, None) => "  as a deleted assignee".to_string(),
                };
                println!("{:<24} {:<11} {state}{acting}", token.name, token.scope.name());
            }
            Ok(())
        }
        ["token", "revoke", name] => {
            let token = settings.tokens().revoke(name)?;
            println!("Revoked '{}'.", token.name);
            Ok(())
        }
        ["backup"] => {
            let store = open_store(settings)?;
            let (database, export) = backup::back_up(&store, &settings.data.join("backups"), settings.backups.max(1))?;
            println!("Wrote {} and {}.", database.display(), export.display());
            Ok(())
        }
        ["healthcheck"] => healthcheck(&settings.api),
        ["version"] | ["--version"] => {
            println!("openboard-server {}", env!("CARGO_PKG_VERSION"));
            Ok(())
        }
        [] | ["help"] | ["--help"] | ["-h"] => {
            print!("{HELP}");
            Ok(())
        }
        _ => Err(format!("Unknown command '{}'. Run openboard-server help.", args.join(" "))),
    }
}

fn token_arguments(rest: &[&str]) -> Result<(String, Scope, Option<String>), String> {
    let mut scope = Scope::App;
    let mut assignee = None;
    let mut name = Vec::new();
    let mut words = rest.iter();
    while let Some(word) = words.next() {
        if *word == "--scope" {
            scope = Scope::parse(words.next().ok_or("--scope needs a value.")?)?;
        } else if *word == "--as" {
            assignee = Some(words.next().ok_or("--as needs the name of a person or agent.")?.to_string());
        } else {
            name.push(*word);
        }
    }
    if name.is_empty() {
        return Err("Name the token: token create \"Desk PC\" [--scope app|agent|agent-read] [--as NAME]".into());
    }
    Ok((name.join(" "), scope, assignee))
}

/// The assignee a new token acts as: the existing one with this name, or a new one (an agent for agent
/// tokens, a person for app and view tokens). Returns its id, which the token keeps, and its name.
fn tied_assignee(settings: &Settings, wanted: &str, scope: Scope) -> Result<(String, String), String> {
    let store = open_store(settings)?;
    let wanted = wanted.trim();
    if let Some(found) = store
        .assignees(true)
        .map_err(|error| error.to_string())?
        .into_iter()
        .find(|assignee| assignee.name.eq_ignore_ascii_case(wanted))
    {
        return Ok((found.id, found.name));
    }
    let kind = if matches!(scope, Scope::App | Scope::View) { AssigneeKind::Person } else { AssigneeKind::Agent };
    let made = store.create_assignee(wanted.to_string(), kind, String::new()).map_err(|error| error.to_string())?;
    println!("Added {} {} to People.", if kind == AssigneeKind::Agent { "the agent" } else { "the person" }, made.name);
    Ok((made.id, made.name))
}

fn prepare_data(settings: &Settings) -> Result<(), String> {
    std::fs::create_dir_all(&settings.data)
        .map_err(|error| format!("Can't make the data folder {}: {error}", settings.data.display()))
}

fn open_store(settings: &Settings) -> Result<Arc<ProjectStore>, String> {
    prepare_data(settings)?;
    ProjectStore::open(settings.store_path()).map_err(|error| format!("Can't open {}: {error}", settings.store_path()))
}

fn serve(settings: &Settings) -> Result<(), String> {
    let store = open_store(settings)?;
    let state = app::AppState::new(store, settings.tokens(), settings.mcp_rate);
    let runtime = tokio::runtime::Runtime::new().map_err(|error| error.to_string())?;
    runtime.block_on(async move {
        let api = listen(&settings.api).await?;
        // The real address: with port 0 the system picks a free one, which tests read from this line.
        eprintln!("openboard-server {}: app API on {}", env!("CARGO_PKG_VERSION"), bound(&api, &settings.api));
        let mcp = match &settings.mcp {
            Some(address) => {
                let listener = listen(address).await?;
                eprintln!("openboard-server: MCP on {}/mcp", bound(&listener, address));
                Some(listener)
            }
            None => None,
        };
        if let Some(secret) = tokens::first_token(&settings.tokens())? {
            // Shown once, in the container's log (Unraid: the app's Logs), so the first PC can connect
            // without a console. More tokens: openboard-server token create "Laptop".
            eprintln!(
                "openboard-server: made a token for your first PC, named \"First PC\". Enter it in OpenBoard \
                 when it asks for the server. It won't be shown again:\n\n    {secret}\n\n\
                 Make more in the container's console: openboard-server token create \"Laptop\" \
                 (agents: --scope agent). Revoke with: openboard-server token revoke \"First PC\""
            );
        }

        // Writes from other programs on the same file (the `openboard` command in the console).
        let watcher = state.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(1));
            loop {
                tick.tick().await;
                let state = watcher.clone();
                let _ = tokio::task::spawn_blocking(move || state.check_for_changes()).await;
            }
        });

        if settings.backups > 0 {
            let state = state.clone();
            let folder = settings.data.join("backups");
            let keep = settings.backups;
            tokio::spawn(async move {
                let mut day = tokio::time::interval(Duration::from_secs(24 * 60 * 60));
                loop {
                    day.tick().await;
                    let store = state.store.clone();
                    let folder = folder.clone();
                    match tokio::task::spawn_blocking(move || backup::back_up(&store, &folder, keep)).await {
                        Ok(Ok((database, _))) => eprintln!("openboard-server: backed up to {}", database.display()),
                        Ok(Err(message)) => eprintln!("openboard-server: {message}"),
                        Err(error) => eprintln!("openboard-server: backup stopped: {error}"),
                    }
                }
            });
        }

        let api = axum::serve(api, app::api_router(state.clone())).with_graceful_shutdown(stopped());
        match mcp {
            Some(mcp) => {
                let mcp = axum::serve(mcp, app::mcp_router(state)).with_graceful_shutdown(stopped());
                tokio::try_join!(api, mcp).map(|_| ())
            }
            None => api.await,
        }
        .map_err(|error| error.to_string())?;
        eprintln!("openboard-server: stopped");
        Ok(())
    })
}

fn bound(listener: &tokio::net::TcpListener, asked: &str) -> String {
    listener.local_addr().map(|address| address.to_string()).unwrap_or_else(|_| asked.to_string())
}

async fn listen(address: &str) -> Result<tokio::net::TcpListener, String> {
    tokio::net::TcpListener::bind(address).await.map_err(|error| format!("Can't listen on {address}: {error}"))
}

/// Ctrl-C, or the SIGTERM `docker stop` sends.
async fn stopped() {
    let interrupt = tokio::signal::ctrl_c();
    #[cfg(unix)]
    {
        let mut terminate =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).expect("signal handler");
        tokio::select! {
            _ = interrupt => {}
            _ = terminate.recv() => {}
        }
    }
    #[cfg(not(unix))]
    let _ = interrupt.await;
}

/// Asks the local app API for `/health`. The image has no curl, so Docker's health check runs this.
fn healthcheck(api: &str) -> Result<(), String> {
    use std::io::{Read, Write};
    let mut address: SocketAddr = api.parse().map_err(|_| format!("'{api}' is not an address."))?;
    if address.ip().is_unspecified() {
        address.set_ip([127, 0, 0, 1].into());
    }
    let mut stream = std::net::TcpStream::connect_timeout(&address, Duration::from_secs(3))
        .map_err(|error| format!("No answer on {address}: {error}"))?;
    stream.set_read_timeout(Some(Duration::from_secs(3))).map_err(|error| error.to_string())?;
    stream
        .write_all(b"GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
        .map_err(|error| error.to_string())?;
    let mut answer = String::new();
    let _ = stream.read_to_string(&mut answer);
    if answer.starts_with("HTTP/1.1 200") { Ok(()) } else { Err("The server answered, but not with 200.".into()) }
}
