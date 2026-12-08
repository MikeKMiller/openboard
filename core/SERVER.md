# OpenBoard server design

Status: proposal, not built. Nothing here exists in the code yet.

OpenBoard keeps everything in one SQLite file on one machine. This plan moves that file to a small
**OpenBoard server**. The Windows apps, and later an Android app, become clients of its API. The
server is reachable only inside a Pangolin network, except for one door for MCP agents.

## Goals and limits

- **First target:** two Windows PCs. **Later:** Android. One person.
- **Online only.** No offline editing and no merging: the server holds the only copy of the data,
  so every client always sees the same board.
- **Private:** the server's API is reachable only through Pangolin. The one exception is the MCP
  endpoint for agents, which is public but token-protected, and can't reach anything else.
- **Reuse the core:** the server is the existing Rust core behind HTTP. The rules, validation, and
  History stay in `openboard-core`, unchanged.
- **Keep local mode.** The apps can still use a local file (today's behavior, and what the tests use).
  Server mode is a setting.

## The shape

```
 Windows PC 1 ─┐                               ┌──────────── server host ─────────────┐
 Windows PC 2 ─┼─ Pangolin client (private) ──▶│ Newt ─▶ openboard-server :8410  /api  │
 Android      ─┘                               │                          ▲            │
                                               │          OpenBoard.sqlite (only copy) │
 MCP agents ── https://mcp.<domain>/mcp ──────▶│ Newt ─▶ openboard-server :8411  /mcp  │
   (Pangolin public resource: only /mcp)       └──────────────────────────────────────┘
```

- **One server program,** `openboard-server`, with two listeners:
  - **:8410, the app API.** Reachable only as a Pangolin **private** resource.
  - **:8411, MCP only.** Published as a Pangolin **public** resource. This port serves `/mcp` and
    nothing else, so even a Pangolin misconfiguration can't expose the app API through it.
- Both listeners bind to the address Newt reaches (`127.0.0.1` when Newt runs on the same host),
  never to a public interface.

## 1. Server

A new crate `server/` (`openboard-server`), next to `linux/`, on the core by path.

- **HTTP:** `axum` on `tokio`. The store is synchronous, so calls run on `spawn_blocking`.
  `ProjectStore` already serializes access behind its connection mutex, which is plenty for one
  person.
- **Data:** one SQLite file (`--store`, default `/var/lib/openboard/OpenBoard.sqlite`), the same
  format and migrations as today.
- **Packaging:** a single static binary plus a Docker image. It runs on the server host next to
  Newt, or as a container beside the Newt container.
- **Admin commands** (on the server host):
  - `openboard-server serve`
  - `openboard-server token create "Desk PC" [--scope app|agent|agent-read]`
  - `openboard-server token list`
  - `openboard-server token revoke <name>`
  - `openboard-server backup`
- The existing `openboard` command also works on the server host against the same file, for
  maintenance.

### App API (:8410, private)

The Windows app already talks to the core through one JSON entry point: `ffi::call(store, method,
args)` in `core/src/ffi.rs`, a method name and JSON arguments in, `{"ok": …}` or `{"error": {kind,
message}}` out. The API is that function over HTTP:

| Route | Purpose |
|---|---|
| `POST /api/v1/call/{method}` | Body: the method's JSON arguments. Reply: exactly what `ffi::call` returns. Every method the Windows app uses today works unchanged. |
| `POST /api/v1/batch` | Several calls in one round trip, for loading a page (projects, lanes, labels, tasks, modules, pins). |
| `GET /api/v1/events` | Server-sent events: `{"version": n}` after every write. Replaces the app's 1-second `PRAGMA data_version` poll. |
| `GET /api/v1/info` | Server version, API version, core version. |
| `GET /health` | For monitoring; no token needed. |

- **Shared code:** a small refactor makes `ffi.rs`'s `dispatch` shared code (`core/src/api.rs`),
  used by both the C bridge and the server. A new store method then needs one line, and it works
  over both.
- **Write notifications:** the server learns of a write either from its own calls, or by watching
  `PRAGMA data_version` once a second for writes from the `openboard` command on the host. Each
  write sends an event.
- **Methods that only make sense locally** (`default_store_path`, adopting old data, the Settings
  file) stay off the API. Export and Import work, with files sent in the request and reply bodies.

### Sign-in: tokens

Pangolin already decides who can reach the server. The server still checks a token on every request,
so a lost laptop or a leaked MCP token can be shut off on its own.

- **Tokens:**
  - Made with `openboard-server token create`, which shows the token once.
  - The server stores only a hash, in its own table (`api_token`: name, hash, scope, created, last
    used, revoked).
  - Clients send `Authorization: Bearer <token>`.
- **Scopes:**
  - `app`: every API method. For your PCs and phone.
  - `agent`: the MCP tools only (list, get, search, create, update, archive, restore; no delete, as
    today).
  - `agent-read`: the read-only MCP tools.
- **Where each device keeps its token:** Windows Credential Manager; later the Android Keystore.
- **Who made a change:** History gets a `source` column (new migration), filled with the token's
  name ("Desk PC", "Claude agent"). The task's History tab then shows where each change came from.

## 2. MCP for agents (:8411, the public exception)

The core already speaks MCP: `agent::handle_mcp(store, message)` takes one JSON-RPC message and
returns the reply, which is what `openboard mcp` uses on stdio today. The server serves it over MCP's
**Streamable HTTP** transport:

- **Requests:** `POST /mcp` with a JSON-RPC message. The reply is plain JSON. The current tools need
  no streaming, so the server returns `405` to `GET /mcp`, which the spec allows.
- **Sign-in:** every request needs an `agent` or `agent-read` token. A missing or wrong token gets
  `401`, and repeated failures from one address are slowed down.
- **Protecting your work:**
  - No delete tool (agents archive, which you can undo).
  - No export or import.
  - A request body limit (1 MB).
  - A rate limit per token (for example 120 calls a minute).
  - Every change recorded in History with the token's name.
- **Connecting agents:**
  - **Claude Code and the Agent SDK:** `claude mcp add --transport http openboard
    https://mcp.<domain>/mcp --header "Authorization: Bearer <token>"`.
  - **Clients that can't send a header, such as claude.ai custom connectors:** these expect an
    OAuth sign-in. Supporting them means adding a small OAuth flow on the MCP port that hands out
    these same tokens. That is a later phase, needed only if you want those clients.
  - **Agents on your own PCs:** these are inside Pangolin anyway. They can use the same URL, or keep
    `openboard mcp` on stdio with `--server` (section 4).

### Pangolin setup

- **Site:** Newt on the server host, connected to your Pangolin.
- **Private resource, the app API:**
  - Target `127.0.0.1:8410`.
  - Grant access to your user or a role, and run the Pangolin client on each Windows PC (and later
    the phone).
  - The apps then use the private address, for example `http://openboard.internal:8410`. WireGuard
    encrypts the traffic, so plain HTTP inside the tunnel is fine. HTTPS can be added if you prefer.
- **Public resource, MCP:**
  - `https://mcp.<domain>` to `127.0.0.1:8411`. Pangolin handles the certificate.
  - Rules, in priority order:
    1. Path `/mcp`: **allow without Pangolin sign-in**. Agents can't do Pangolin's browser login,
       and the server checks their token instead.
    2. Everything else: **deny**.
  - Pangolin's own rules page describes both actions.
- **Pangolin version:** use 1.22.0 or later. Earlier versions have a published sign-in bypass
  through share links (CVE-2026-72001).

## 3. Windows app

Today every store call goes through one function, `ProjectStore.Call<T>` in
`windows/src/OpenBoard.Core/ProjectStore.cs`, which calls the Rust library in-process.

- **Two stores behind one interface:**
  - `IStore` holds the 43 typed methods, unchanged.
  - `LocalStore` is today's class.
  - `RemoteStore` is new: its `Call<T>` sends the same method name and JSON to `POST
    /api/v1/call/{method}` and reads the same reply shape. The typed methods and models don't
    change.
- **No freezing:**
  - Calls now take 20 to 100 ms over the VPN instead of microseconds, so `AppModel` runs them off
    the UI thread. `Attempt` becomes `AttemptAsync`, and actions become `async`.
  - Drags, reorders, and checkbox toggles update the model on screen first, then send the call. If
    the call fails, the next reload puts the server's state back.
  - The title and notes fields already save after a pause, which suits a network.
- **Loading:** `Reload` fetches a page's data in one `batch` call instead of five.
- **Live updates:** `/api/v1/events` replaces the `data_version` poll. When an event arrives, the
  app reloads as it does today, with the same rules: not while dragging, renaming, or drafting. If
  the stream drops, the app polls `/info` every 5 s until it is back.
- **No connection:**
  - A bar at the top says "Can't reach the OpenBoard server", and editing is off.
  - The last loaded page stays visible.
  - The app reconnects on its own.
- **Settings › Data, where to keep data:**
  - **This PC** (today's file).
  - **OpenBoard server:** URL and token, with a **Test connection** button.
  - **Copy this PC's data to the server**, once, when you switch. It uses the existing export and
    import, after a backup.
- **Tests:**
  - The C# core tests run against `RemoteStore` too, using a server started on a temp store.
  - The UI test gets a run in server mode.

## 4. The `openboard` command and stdio MCP

- `openboard --server <url>` (or `OPENBOARD_SERVER`) plus `OPENBOARD_TOKEN` sends every command to
  the server instead of a local file. This includes `openboard mcp`, so a local agent set up
  with `claude mcp add openboard -- openboard mcp` keeps working, now on the shared data.
- The agent tools (`agent::call`) move behind the same "local or remote" switch. On the server
  they run in-process, so tool behavior is defined once.
- `AGENTS.md` gets the server options and the HTTP MCP setup.

## 5. Running the server

- **Host:** any always-on machine that is a Pangolin site. A home server, NAS, or small VPS all
  work. It needs very little: about 10 MB of memory idle, and a few hundred MB of disk at most.
- **Service:** a systemd unit or Docker `restart: unless-stopped`. Logs go to stdout.
- **Backups:**
  - Nightly `openboard-server backup` writes a consistent copy (`VACUUM INTO`) plus a JSON export.
  - It keeps 30 days.
  - For a copy off the machine, point `rclone` at your Google Drive.
  - Restoring is stopping the service and putting the copy back.
- **Updates:** the server checks its schema migrations at start, as the app does now.
  - Clients send their API version, and the server refuses one it doesn't support, with a clear
    message ("Update OpenBoard on this PC").
  - The API path carries a major version (`/api/v1`).
- **Monitoring:** `/health` for an uptime check. Pangolin's dashboard shows whether the site is
  connected.

## 6. Android later

- **The app:** Kotlin and Compose, using the same `/api/v1` calls, events, and token scopes, over
  the Pangolin client on Android.
- **No Rust on the phone,** since the server runs the core.
- **API description:** the API's JSON shapes come from the core's `serde` models. An OpenAPI file
  generated from them keeps the Kotlin client in step.
- **Mostly UI work:** the server needs nothing new for Android.

## 7. Plan and estimates

| Phase | Work | Estimate |
|---|---|---|
| 1. Server | `server/` crate, shared `api.rs` dispatch, `/api/v1` routes, batch, events, tokens and scopes, History `source` | 1 to 1.5 weeks |
| 2. MCP | Streamable HTTP on its own port, agent scopes, rate and size limits, Pangolin public resource and rules | 0.5 week |
| 3. Windows app | `IStore`, `RemoteStore`, async calls and changes shown before the server answers, events, offline bar, Settings › Data, copy data to server | 1.5 to 2 weeks |
| 4. Command | `--server` for every command and stdio MCP, `AGENTS.md` | 0.5 week |
| 5. Running it | Docker image, systemd unit, backups, docs for Pangolin setup, tests against a real server | 0.5 week |
| **Two Windows PCs plus agents** | | **about 4 to 5 weeks** |
| Later: OAuth for MCP | For clients that can't send a token header, such as claude.ai connectors | about 1 week |
| Later: Android | Compose app on the API | 4 to 8 weeks, mostly UI |
| Later: Mac and Linux apps | The same remote store in Swift and GTK | about 1 week each |

## Why not sync between devices

An earlier version of this plan kept a full copy on every device, synced through Google Drive. It
worked offline but needed per-field merge rules, deletion markers, a repair step, and task-number
renumbering, and it would have taken about 6 weeks before any phone work. You don't need offline,
so a server removes all of that. Every device sees the same data, task numbers are handed out in one
place, and Android is only a UI.

## Decisions to confirm

1. **Host:** which machine runs `openboard-server` (and Newt).
2. **Tokens:** one per device and one per agent, checked even inside Pangolin.
3. **MCP:** public only at `/mcp` on its own port, with no delete tool; OAuth for claude.ai
   connectors left for later.
4. **Offline:** the apps show the last loaded page read-only when the server can't be reached.
5. **Local mode stays** in the apps as an option.
