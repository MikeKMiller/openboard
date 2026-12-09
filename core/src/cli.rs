//! The `openboard` command: read and change OpenBoard work items from a shell or an agent.
//! The app ships it as a link to its own executable, which calls [`run`] when started under that
//! name; `src/bin/openboard.rs` is the same command for `cargo run` and tests.

use std::io::{BufRead, Write};
use std::path::PathBuf;

use serde_json::Value;

use crate::ProjectStore;
use crate::agent::{self, Command};

/// Runs one command line (the arguments after the program name) and returns its exit status.
/// With a server (`--server`, or `OPENBOARD_SERVER`) every tool runs there, with its token
/// (`--token`, or `OPENBOARD_TOKEN`); otherwise on the store file.
pub fn run(mut args: Vec<String>) -> i32 {
    let server = take_option(&mut args, "--server").or_else(|| variable("OPENBOARD_SERVER"));
    let token = take_option(&mut args, "--token").or_else(|| variable("OPENBOARD_TOKEN"));
    let store_path = take_store_option(&mut args)
        .or_else(|| std::env::var("OPENBOARD_STORE").ok().filter(|path| !path.is_empty()))
        .unwrap_or_else(default_store);

    let command = match agent::parse_command(&args) {
        Ok(command) => command,
        Err(error) => return fail(&error.to_string()),
    };
    match command {
        Command::Help => {
            println!("{}", agent::guide());
            return 0;
        }
        Command::Refused(message) => return fail(&message),
        _ => {}
    }
    if let Some(server) = server {
        return run_on_server(&server, &token.unwrap_or_default(), command);
    }
    // The app creates the store; an agent pointed at a missing file is most likely a typo.
    if !std::path::Path::new(&store_path).exists() {
        return fail(&format!("No OpenBoard data at {store_path}. Open the app once, or pass --store <path>."));
    }
    let store = match ProjectStore::open(store_path) {
        Ok(store) => store,
        Err(error) => return fail(&error.to_string()),
    };
    // On a file, "me" is whoever OPENBOARD_ASSIGNEE names; on a server, the token decides.
    let me = variable("OPENBOARD_ASSIGNEE").unwrap_or_default();
    crate::with_acting_assignee(&me, || match command {
        Command::Mcp => serve_mcp(&store),
        Command::Tool(tool, arguments) => print_answer(agent::call(&store, tool, &arguments)),
        Command::Help | Command::Refused(_) => 0,
    })
}

#[cfg(feature = "remote")]
fn run_on_server(address: &str, token: &str, command: Command) -> i32 {
    let server = match crate::remote::Server::new(address, token) {
        Ok(server) => server,
        Err(error) => return fail(&error.to_string()),
    };
    match command {
        Command::Mcp => {
            // An agent-read token gets the read-only tools, as on the server's own MCP endpoint.
            let info = match server.info() {
                Ok(info) => info,
                Err(error) => return fail(&error.to_string()),
            };
            serve_mcp_with(info.scope == "agent-read", &|tool, args| server.call(tool, args))
        }
        Command::Tool(tool, arguments) => print_answer(server.call(tool, &arguments)),
        Command::Help | Command::Refused(_) => 0,
    }
}

#[cfg(not(feature = "remote"))]
fn run_on_server(_address: &str, _token: &str, _command: Command) -> i32 {
    fail("This openboard works only on a store file. The one that comes with OpenBoard for Windows reaches a server.")
}

fn print_answer(answer: Result<Value, crate::CoreError>) -> i32 {
    match answer {
        Ok(value) => {
            println!("{}", serde_json::to_string_pretty(&value).unwrap_or_default());
            0
        }
        Err(error) => fail(&error.to_string()),
    }
}

/// MCP over stdio: one JSON-RPC message per line in, one per line out.
fn serve_mcp(store: &std::sync::Arc<ProjectStore>) -> i32 {
    serve_mcp_with(false, &|tool, args| agent::call(store, tool, args))
}

fn serve_mcp_with(read_only: bool, run: &dyn Fn(&str, &Value) -> Result<Value, crate::CoreError>) -> i32 {
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let answer = match serde_json::from_str::<Value>(&line) {
            Ok(message) => agent::answer_mcp(&message, read_only, run),
            Err(error) => Some(serde_json::json!({
                "jsonrpc": "2.0", "id": null,
                "error": { "code": -32700, "message": format!("Parse error: {error}") }
            })),
        };
        if let Some(answer) = answer
            && writeln!(stdout, "{answer}").and_then(|_| stdout.flush()).is_err()
        {
            break;
        }
    }
    0
}

fn take_store_option(args: &mut Vec<String>) -> Option<String> {
    take_option(args, "--store")
}

/// Takes `--flag value` out of the arguments, wherever it is.
fn take_option(args: &mut Vec<String>, flag: &str) -> Option<String> {
    let index = args.iter().position(|arg| arg == flag)?;
    args.remove(index);
    (index < args.len()).then(|| args.remove(index))
}

fn variable(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|value| !value.trim().is_empty())
}

/// The store the app and the command share when no other path is given.
pub fn default_store() -> String {
    let path = default_store_path();
    // Data kept under the app's previous name comes along the first time.
    let _ = crate::previous::adopt_data(&path);
    path.to_string_lossy().into_owned()
}

/// Where the app keeps its data on this platform, and so where the command looks by default:
/// `~/Library/Application Support/OpenBoard` on macOS, `%APPDATA%\OpenBoard` on Windows, and the XDG
/// data folder elsewhere.
pub fn default_store_path() -> PathBuf {
    data_folder().join("OpenBoard").join("OpenBoard.sqlite")
}

fn data_folder() -> PathBuf {
    let variable = |name: &str| std::env::var_os(name).filter(|value| !value.is_empty()).map(PathBuf::from);
    if cfg!(target_os = "macos") {
        variable("HOME").unwrap_or_default().join("Library/Application Support")
    } else if cfg!(windows) {
        variable("APPDATA")
            .or_else(|| variable("USERPROFILE").map(|home| home.join("AppData").join("Roaming")))
            .unwrap_or_default()
    } else {
        variable("XDG_DATA_HOME")
            .filter(|path| path.is_absolute())
            .or_else(|| variable("HOME").map(|home| home.join(".local").join("share")))
            .unwrap_or_default()
    }
}

fn fail(message: &str) -> i32 {
    eprintln!("openboard: {message}");
    1
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_default_store_is_in_the_platform_data_folder() {
        let path = super::default_store_path();
        assert!(path.ends_with("OpenBoard/OpenBoard.sqlite"), "{}", path.display());
        if cfg!(windows) {
            assert!(path.to_string_lossy().contains("AppData") || std::env::var_os("APPDATA").is_some());
        }
    }
}
