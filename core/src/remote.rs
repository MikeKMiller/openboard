//! The `openboard` command pointed at an OpenBoard server (`--server`, `OPENBOARD_SERVER`) instead of a
//! store file: each tool runs on the server (`POST /api/v1/tool/{name}`), with a token
//! (`--token`, `OPENBOARD_TOKEN`) that names who made the change in History. Built only with the
//! `remote` feature, so the Mac app, which never needs it, carries no HTTP client.

use std::time::Duration;

use serde_json::Value;

use crate::error::CoreError;

/// An OpenBoard server and the token to use with it.
pub struct Server {
    base: String,
    token: String,
    agent: ureq::Agent,
}

/// What the server says about the token.
pub struct TokenInfo {
    pub name: String,
    /// `app`, `agent`, or `agent-read`.
    pub scope: String,
}

impl Server {
    /// `address` may leave out `http://`; a trailing slash doesn't matter.
    pub fn new(address: &str, token: &str) -> Result<Self, CoreError> {
        let address = address.trim().trim_end_matches('/');
        if address.is_empty() {
            return Err(CoreError::invalid("No server address: pass --server <address> or set OPENBOARD_SERVER."));
        }
        let token = token.trim();
        if token.is_empty() {
            return Err(CoreError::invalid(
                "No token: pass --token or set OPENBOARD_TOKEN. Make one on the server: openboard-server token create \"Claude\" --scope agent",
            ));
        }
        let base = if address.contains("://") { address.to_string() } else { format!("http://{address}") };
        let agent =
            ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(8)).timeout(Duration::from_secs(60)).build();
        Ok(Self { base, token: token.to_string(), agent })
    }

    /// Who the token belongs to, and what it may do.
    pub fn info(&self) -> Result<TokenInfo, CoreError> {
        let answer = self.send(self.agent.get(&format!("{}/api/v1/info", self.base)), None)?;
        let text = |key: &str| answer["token"][key].as_str().unwrap_or_default().to_string();
        Ok(TokenInfo { name: text("name"), scope: text("scope") })
    }

    /// Runs one agent tool on the server; the answer and errors read like a local call's.
    pub fn call(&self, tool: &str, args: &Value) -> Result<Value, CoreError> {
        let answer = self.send(self.agent.post(&format!("{}/api/v1/tool/{tool}", self.base)), Some(args))?;
        if let Some(error) = answer.get("error") {
            let message = error["message"].as_str().unwrap_or("The server refused the call.").to_string();
            return Err(CoreError::InvalidInput { message });
        }
        Ok(answer.get("ok").cloned().unwrap_or(Value::Null))
    }

    fn send(&self, request: ureq::Request, body: Option<&Value>) -> Result<Value, CoreError> {
        let request = request.set("Authorization", &format!("Bearer {}", self.token));
        let result = match body {
            Some(body) => request.set("Content-Type", "application/json").send_string(&body.to_string()),
            None => request.call(),
        };
        let response = match result {
            Ok(response) => response,
            // The server explains refusals (a wrong token, a scope that can't use the tool) in its body.
            Err(ureq::Error::Status(code, response)) => {
                let message = response
                    .into_string()
                    .ok()
                    .and_then(|text| serde_json::from_str::<Value>(&text).ok())
                    .and_then(|body| body["error"]["message"].as_str().map(str::to_string))
                    .unwrap_or_else(|| format!("The OpenBoard server answered {code}."));
                return Err(CoreError::InvalidInput { message });
            }
            Err(error) => {
                return Err(CoreError::Storage {
                    message: format!(
                        "Can't reach the OpenBoard server at {}: {error}. Check that Pangolin is connected.",
                        self.base
                    ),
                });
            }
        };
        let text = response.into_string().map_err(|error| CoreError::Storage { message: error.to_string() })?;
        serde_json::from_str(&text)
            .map_err(|error| CoreError::Storage { message: format!("The server's answer isn't JSON: {error}") })
    }
}
