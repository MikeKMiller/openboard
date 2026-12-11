//! Tokens: who may use the server, and for what. Each device and each agent gets its own, made with
//! `openboard-server token create`. The file keeps only a SHA-256 hash of each token, so reading it
//! doesn't give anyone access; the token itself is shown once, when it is made.
//!
//! The file is `tokens.json` in the data folder. The running server reads it on every request (it
//! holds a handful of lines), so a token made or revoked from the container's console works at once.

use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// What a token may do.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Scope {
    /// Every store method, through the private API. For your own PCs and phone.
    App,
    /// The agent tools (no delete), through MCP or the private API.
    Agent,
    /// The agent tools that only read.
    AgentRead,
    /// Reading the projects through the private API, and its change events: for a kiosk screen.
    View,
}

impl Scope {
    pub fn parse(text: &str) -> Result<Self, String> {
        match text {
            "app" => Ok(Self::App),
            "agent" => Ok(Self::Agent),
            "agent-read" => Ok(Self::AgentRead),
            "view" => Ok(Self::View),
            other => Err(format!("Unknown scope '{other}'. Use app, agent, agent-read, or view.")),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::App => "app",
            Self::Agent => "agent",
            Self::AgentRead => "agent-read",
            Self::View => "view",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Token {
    pub name: String,
    /// SHA-256 of the token, in hex.
    pub hash: String,
    pub scope: Scope,
    pub created_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revoked_at: Option<i64>,
    /// The id of the assignee this token acts as ("me" for its agent), if tied to one. An id, so a
    /// rename keeps the tie.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub assignee: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct TokenFile {
    tokens: Vec<Token>,
}

/// The tokens file.
pub struct Tokens {
    path: PathBuf,
}

/// Every token starts with this, so one pasted in the wrong place is easy to recognize.
const PREFIX: &str = "obt_";

impl Tokens {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    /// The token `secret` belongs to, unless it is unknown or revoked.
    pub fn find(&self, secret: &str) -> Option<Token> {
        if !secret.starts_with(PREFIX) {
            return None;
        }
        let hash = hash(secret);
        let tokens = read(&self.path).map(|file| file.tokens).unwrap_or_default();
        tokens.into_iter().find(|token| token.hash == hash && token.revoked_at.is_none())
    }

    /// Makes a token and returns it with its secret, the only time the secret is seen.
    pub fn create(&self, name: &str, scope: Scope) -> Result<(Token, String), String> {
        self.create_as(name, scope, "")
    }

    /// Makes a token that acts as the assignee with id `assignee` ("me" in its agent's calls).
    pub fn create_as(&self, name: &str, scope: Scope, assignee: &str) -> Result<(Token, String), String> {
        let name = name.trim();
        if name.is_empty() {
            return Err("A token needs a name, like \"Desk PC\" or \"Claude\".".into());
        }
        let mut file = read(&self.path)?;
        if file.tokens.iter().any(|token| token.revoked_at.is_none() && token.name.eq_ignore_ascii_case(name)) {
            return Err(format!("A token named '{name}' already exists. Revoke it first, or pick another name."));
        }
        let mut bytes = [0u8; 32];
        getrandom::fill(&mut bytes).map_err(|error| format!("No random numbers: {error}"))?;
        let secret = format!("{PREFIX}{}", hex(&bytes));
        let token = Token {
            name: name.to_string(),
            hash: hash(&secret),
            scope,
            created_at: now_millis(),
            revoked_at: None,
            assignee: assignee.trim().to_string(),
        };
        file.tokens.push(token.clone());
        write(&self.path, &file)?;
        Ok((token, secret))
    }

    pub fn list(&self) -> Result<Vec<Token>, String> {
        Ok(read(&self.path)?.tokens)
    }

    /// Revokes the live token called `name`. It stays in the file, so its name still explains old
    /// History entries.
    pub fn revoke(&self, name: &str) -> Result<Token, String> {
        let mut file = read(&self.path)?;
        let token = file
            .tokens
            .iter_mut()
            .find(|token| token.revoked_at.is_none() && token.name.eq_ignore_ascii_case(name.trim()))
            .ok_or_else(|| format!("No live token named '{}'.", name.trim()))?;
        token.revoked_at = Some(now_millis());
        let revoked = token.clone();
        write(&self.path, &file)?;
        Ok(revoked)
    }
}

/// On a first start, when no token has ever been made, makes an app token named "First PC" and returns
/// its secret, so the first device can connect without a console. Returns nothing once any token exists,
/// revoked ones included, so revoking every token doesn't bring this back.
pub fn first_token(tokens: &Tokens) -> Result<Option<String>, String> {
    if !tokens.list()?.is_empty() {
        return Ok(None);
    }
    tokens.create("First PC", Scope::App).map(|(_, secret)| Some(secret))
}

fn read(path: &Path) -> Result<TokenFile, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => {
            serde_json::from_str(&text).map_err(|error| format!("{} is not a tokens file: {error}", path.display()))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(TokenFile::default()),
        Err(error) => Err(format!("Can't read {}: {error}", path.display())),
    }
}

/// Writes through a temporary file and a rename, so the server never reads half a file.
fn write(path: &Path, file: &TokenFile) -> Result<(), String> {
    let text = serde_json::to_string_pretty(file).map_err(|error| error.to_string())?;
    let temporary = path.with_extension("json.tmp");
    std::fs::write(&temporary, text + "\n")
        .and_then(|_| std::fs::rename(&temporary, path))
        .map_err(|error| format!("Can't write {}: {error}", path.display()))
}

fn hash(secret: &str) -> String {
    hex(&Sha256::digest(secret.as_bytes()))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub fn now_millis() -> i64 {
    SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or_default()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub fn temp_folder() -> PathBuf {
        let mut bytes = [0u8; 8];
        getrandom::fill(&mut bytes).unwrap();
        let folder = std::env::temp_dir().join(format!("openboard-server-test-{}", hex(&bytes)));
        std::fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[test]
    fn tokens_are_made_found_and_revoked() {
        let folder = temp_folder();
        let tokens = Tokens::new(folder.join("tokens.json"));
        let (token, secret) = tokens.create("Desk PC", Scope::App).unwrap();
        assert!(secret.starts_with(PREFIX));
        assert_eq!(tokens.find(&secret), Some(token.clone()));
        assert_eq!(tokens.find("obt_wrong"), None);
        assert_eq!(tokens.find("not-a-token"), None);

        let text = std::fs::read_to_string(folder.join("tokens.json")).unwrap();
        assert!(!text.contains(&secret), "the file keeps only the hash");

        assert!(tokens.create("desk pc", Scope::Agent).is_err(), "names are unique");
        assert!(tokens.create("  ", Scope::Agent).is_err());

        // Another process (the console) revokes it; the running server notices.
        Tokens::new(folder.join("tokens.json")).revoke("Desk PC").unwrap();
        assert_eq!(tokens.find(&secret), None);
        assert!(tokens.create("Desk PC", Scope::App).is_ok(), "a revoked name can be used again");
        assert_eq!(tokens.list().unwrap().len(), 2);
        let _ = std::fs::remove_dir_all(folder);
    }

    #[test]
    fn the_first_start_makes_one_token() {
        let folder = temp_folder();
        let tokens = Tokens::new(folder.join("tokens.json"));
        let secret = first_token(&tokens).unwrap().expect("a token on the first start");
        assert_eq!(tokens.find(&secret).unwrap().name, "First PC");
        assert_eq!(first_token(&tokens).unwrap(), None, "only once");
        tokens.revoke("First PC").unwrap();
        assert_eq!(first_token(&tokens).unwrap(), None, "not again after revoking");
        let _ = std::fs::remove_dir_all(folder);
    }

    #[test]
    fn scopes_parse_by_name() {
        for scope in [Scope::App, Scope::Agent, Scope::AgentRead, Scope::View] {
            assert_eq!(Scope::parse(scope.name()), Ok(scope));
        }
        assert!(Scope::parse("admin").is_err());
    }
}
