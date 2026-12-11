# OpenBoard server design

Status: in progress.

- **Built** (in `server/`, set up as `server/README.md` describes):
  - phases 1 and 2: the server, its app API, tokens, History sources, MCP
  - the Docker image and the workflow that publishes it, from phase 7
- **Phase 3 built:** the Windows app as a client of the server, its only store.
  - The app keeps no data of its own: no local file, no local mode, no backups on the PC.
  - On first start it asks for the server's address and this PC's token. If the server can't be
    used, it offers Try Again or Change Server.
  - Store work runs on a background thread, in order.
  - A refresh loads every project's data in one batch and keeps it, so switching pages needs no
    round trip.
  - Everyday edits show at once and are sent after: saving fields, moving cards, labels,
    archiving, deleting, pins.
  - A failed edit shows why and puts the server's state back.
  - Changes elsewhere show within a second.
  - A bar says when the server can't be reached.
  - The C# tests and the Windows UI tests run against a real `openboard-server`.
- **Phase 4 built:** `openboard --server <address> --token <token>` (or `OPENBOARD_SERVER` and
  `OPENBOARD_TOKEN`) runs any command, and `openboard mcp`, on the server. The Windows builds of the
  command include it.
- **Phase 5 built:** assignees in the core (table, `task.assignee_id`, History, export version 10,
  search), the store methods (`assignees`, `create_assignee`, `update_assignee`, `delete_assignee`,
  `set_assignee_order`, `set_task_assignee`), the agent tools and command (`assignee` on
  `create_task`, `update_task`, `list_tasks`, `search_tasks`; `list_assignees`; `--assignee`,
  `--no-assignee`, `openboard assignees`), and `token create … --as <name>` on the server.
- **Phase 6 in the Windows app:** avatars on cards and List rows, the task panel's Assignee menu,
  Filters › Assignee, Settings › People, and Task › Assign To… (Ctrl+Shift+A).
- **Agents set up everything the app can:** projects (create, change, archive, restore, reorder),
  lanes, labels, and modules (add, change, reorder, delete), and people and agents (add, change,
  archive), as MCP tools and through `openboard tool <name>`. Deleting work items and projects stays
  out of reach: agents archive.
- **The web app:** `web/`, served by the server on the app API's port, with the desktop's pages and
  a kiosk view (`#kiosk=WEB`) for wall screens. `view` tokens read through the app API and nothing
  else.
- **Next Up:** settings kept in the store (`next_up_settings`, `set_next_up_settings`), the page
  worked out in the core (`next_up`), carried in whole exports (format version 11), the agent tool `next_up` and `openboard next`, and the web
  app's Next Up page and kiosk view, the Windows app's Next Up page (Ctrl+Shift+U), and the phone's
  Next Up screen.
- **Not built yet:**
  - the rest of phase 3:
    - editing turned off while the server is out of reach
    - rarer actions still wait for one round trip: creating or renaming projects, lanes, labels,
      and modules, import, export
  - the rest of phase 5: the "working now" dot (recording when each token was last used)
  - the rest of phase 6: Group by Assignee and swimlanes, the sidebar People section on Windows
  - listing in Community Applications (submitted by the repository owner at ca.unraid.net)

OpenBoard keeps everything in one SQLite file on one machine. This plan moves that file to a small
**OpenBoard server**. The Windows apps, and later an Android app, become clients of its API. The
server runs on an Unraid server and is reachable only inside a Pangolin network, except for one door
for MCP agents. Work items can be assigned to people and agents, who don't sign in but show on every
card.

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
 Windows PC 1 ─┐                               ┌──────────── Unraid server ───────────┐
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
- On Unraid the two ports are published on the server's address, where your existing Pangolin site
  (Newt) reaches them (section 6).

## 1. Server

A new crate `server/` (`openboard-server`), next to `linux/`, on the core by path.

- **HTTP:** `axum` on `tokio`. The store is synchronous, so calls run on `spawn_blocking`.
  `ProjectStore` already serializes access behind its connection mutex, which is plenty for one
  person.
- **Data:** one SQLite file (`--store`, default `/var/lib/openboard/OpenBoard.sqlite`), the same
  format and migrations as today.
- **Packaging:** a Docker image (a single static binary on a small base image), run on Unraid as a
  container beside the Newt container (section 6).
- **Admin commands** (in the container's console, from Unraid's Docker tab):
  - `openboard-server serve`
  - `openboard-server token create "Desk PC" [--scope app|agent|agent-read] [--as <assignee>]`
  - `openboard-server token list`
  - `openboard-server token revoke <name>`
  - `openboard-server backup`
- The image also carries the `openboard` command, for maintenance on the same file.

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
  - The server stores only a hash, in `tokens.json` in the data folder (name, hash, scope, created,
    revoked). It reads the file on each request, so a token made or revoked in the console works at
    once. Recording when each token was last used comes with assignees (section 5).
  - Clients send `Authorization: Bearer <token>`.
- **Scopes:**
  - `app`: every API method. For your PCs and phone.
  - `agent`: the MCP tools only (list, get, search, create, update, archive, restore; no delete, as
    today).
  - `agent-read`: the read-only MCP tools.
- **Where each device keeps its token:** Windows Credential Manager; the Android Keystore.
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

- **Site:** your existing Newt, which reaches the Unraid server's address.
- **Private resource, the app API:**
  - Target `<unraid-ip>:8410`.
  - Grant access to your user or a role, and run the Pangolin client on each Windows PC (and later
    the phone).
  - The apps then use the private address, for example `http://openboard.internal:8410`. WireGuard
    encrypts the traffic, so plain HTTP inside the tunnel is fine. HTTPS can be added if you prefer.
- **Public resource, MCP:**
  - `https://mcp.<domain>` to `<unraid-ip>:8411`. Pangolin handles the certificate.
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

## 5. Assignees: people and agents

Work items can be assigned to a person or an agent. Assignees are names, not accounts: they never
sign in, and nothing about them needs a password or an email. This reverses the "no members" rule
in `AGENTS.md`, which gets updated.

### Data (core, so it works in local mode too)

- **New table `assignee`**, a migration appended to `MIGRATIONS`:
  - `id`, `name` (unique, case-insensitive)
  - `kind`: `person` or `agent`
  - `color`
  - `icon`: optional emoji. Without one, a person shows initials and an agent shows a small robot
    symbol.
  - `archived`, `sort_order`
- Assignees are shared by **all projects**, so "Dana" or "Claude" is one entry everywhere.
- **New column `task.assignee_id`,** nullable, `ON DELETE SET NULL`. **One assignee per work item.**
  One owner keeps "who is doing this" unambiguous on a card. Several people on one item can be
  added later as a join table if needed.
- **History:** changing the assignee is recorded like any other field ("Assignee: none → Claude").
- **Only through `set_task_assignee`:** `update_task` keeps the saved assignee, so an app that
  doesn't know the field yet (an older Windows or Android build) can't clear it by saving an item.
  Together with the `source` column (section 1), History tells apart "assigned to Claude" from
  "changed by Claude".
- **Export:** the format gets assignees and `assignee_id`. `VERSION` goes from 9 to 10, and older
  files still import. `samples/sample-data.json` gets a couple of assignees.
- **Search:** ⌘K / Ctrl K matches assignee names, so typing "Dana" finds Dana's items.

### Agents as assignees

- An agent token can be **tied to an assignee** (`token create "Claude" --scope agent --as
  Claude`). Then:
  - The agent's changes show in History as made by Claude.
  - The agent can ask for its own work: `list_tasks` takes `assignee: "me"`.
  - Each card can show **whether the agent is working right now**: a green dot on the agent's
    avatar when its token was used in the last 5 minutes and the item is In Progress.
- **MCP and command fields:**
  - `create_task` and `update_task` take `assignee` (a name, `"me"`, or empty to clear).
  - `list_tasks` and `search_tasks` take an `assignee` filter.
  - A new tool, `list_assignees`.
  - On the command line: `--assignee "Dana"`, `--no-assignee`, `openboard tasks WEB --assignee
    me`.
- **Agents add people and agents only on purpose,** with `create_assignee`: naming an unknown
  assignee anywhere else is refused with the list of real ones, so a typo can't create a new "person".
- **People never get a token** unless you choose to tie one to them later, the same way as agents.

### Seeing who is doing what (Windows app)

- **Cards:** a small round avatar (color, plus initials, emoji, or the robot symbol) in the card's
  bottom row, next to the priority and due date.
  - An agent's avatar gets a thin accent ring, so agents and people are told apart at a glance.
  - An item In Progress shows its avatar larger, so "who is working on what now" is visible from
    across the board.
- **Task panel:** an **Assignee** property chip with a menu: people, then agents, then "Unassigned",
  then "Manage People and Agents…".
- **Filters menu:** filter by assignee, including "Unassigned".
- **Display menu:** a **Group by Assignee** option for List view, and swimlanes by assignee on the
  Kanban board.
- **Sidebar:** a **People** section, folding like Modules and Labels, listing each assignee with
  their count of open items. A click filters the board to them.
- **Settings › People:**
  - Add, rename, color, icon, kind, archive, and reorder.
  - Archived assignees keep their old items but leave the menus.
- **Shortcut:** Ctrl+Shift+A opens the assignee menu for the selected item (`Commands.cs`). The Mac
  app later uses ⇧⌘A.

## 6. Running the server on Unraid

- **An Unraid app:** one container from the template `templates/openboard-server.xml`, with its icon
  beside it and `ca_profile.xml` at the repository root for a Community Applications listing.
  Installed from the Apps tab once listed; until then, from the Docker tab after fetching the
  template once. Setup steps are in `server/README.md`.
- **The image:** `ghcr.io/mikekmiller/openboard-server`, public (the repository is public), so
  Unraid pulls it with no login. CI builds it for `linux/amd64` on every change to `main` and on
  version tags. It is Debian slim, so the app's Console button opens a shell for token commands.
- **Template settings:**
  - `/data` on `/mnt/user/appdata/openboard`.
  - Ports 8410 (app API) and 8411 (MCP) published on the Unraid server's address.
  - Under advanced settings: MCP calls a minute and backups kept.
- **Pangolin:** your existing Newt reaches the app at the Unraid server's address, so the
  resources target `<unraid-ip>:8410` and `:8411`.
  - The ports are open to the LAN, like any Unraid app's. Every request still needs a token.
  - To keep the app off the LAN, put it on a custom Docker network shared with Newt and remove the
    ports.
- **First token:** on its first start the server makes an app token named "First PC" and prints it
  once in the container's log (the app's Logs on Unraid), so the first PC connects without the
  console.
- **Resources:** about 10 MB of memory idle and a few hundred MB of disk at most. Keep `appdata` on
  the cache pool (SSD), as Unraid does by default. SQLite on the array works, but is slower.
- **Backups:**
  - At start and then every 24 hours, the container writes a consistent copy (`VACUUM INTO`) and a
    JSON export to `/data/backups`, keeping the newest 30.
  - Unraid's Appdata Backup plugin then picks the folder up with the rest of `appdata`.
  - For a copy off the server, the rclone plugin can push `/data/backups` to your Google Drive.
  - Restoring is stopping the container and putting a copy back as `OpenBoard.sqlite`.
- **Updates:** Check for Updates in the Docker tab, like any Unraid app. The server runs its schema
  migrations at start.
  - Clients send their API version, and the server refuses one it doesn't support, with a clear
    message ("Update OpenBoard on this PC").
  - The API path carries a major version (`/api/v1`).
- **Monitoring:** `/health` for an uptime check, for example from Uptime Kuma if you run it.
  Pangolin's dashboard shows whether the Newt site is connected.

## 7. Android

Built: `android/`, Kotlin and Jetpack Compose (Material 3), using the same `/api/v1` calls, batch,
events, and app-scope tokens, over the Pangolin client on Android.

- **No Rust on the phone,** since the server runs the core. `Models.kt` mirrors the core's `serde`
  models (snake_case JSON, unknown fields ignored, so a newer server's extra fields don't break it).
- **The same client rules as Windows** (`Board.kt`): store work in order on one worker, everything
  loaded in one batch, edits shown before the server answers, stale refreshes dropped, and a refresh
  on each newer revision from the event stream and on reconnect.
- **Token** in the Android Keystore (`Credentials.kt`).
- **Not yet on the phone:** creating projects, lanes, labels, and modules (done on a PC), and
  assignees, which come with phases 5 and 6.

## 8. Plan and estimates

| Phase | Work | Estimate |
|---|---|---|
| 1. Server | `server/` crate, shared `api.rs` dispatch, `/api/v1` routes, batch, events, tokens and scopes, History `source` | 1 to 1.5 weeks |
| 2. MCP | Streamable HTTP on its own port, agent scopes, rate and size limits, Pangolin public resource and rules | 0.5 week |
| 3. Windows app | `IStore`, `RemoteStore`, async calls and changes shown before the server answers, events, offline bar, Settings › Data, copy data to server | 1.5 to 2 weeks |
| 4. Command | `--server` for every command and stdio MCP, `AGENTS.md` | 0.5 week |
| 5. Assignees | Migration, export v9, store methods, agent and command fields, `"me"` for tied tokens, "working now" dot | 0.5 week |
| 6. Assignees in the Windows app | Card avatars, Assignee chip, filters, grouping and swimlanes, sidebar People, Settings › People | 1 week |
| 7. Running it | Dockerfile, CI image to the GitHub registry, Unraid template, backups, Pangolin setup docs, tests against a real server | 0.5 week |
| **Two Windows PCs, agents, and assignees** | | **about 5.5 to 6.5 weeks** |
| Later: OAuth for MCP | For clients that can't send a token header, such as claude.ai connectors | about 1 week |
| Android | Compose app on the API: projects, boards, work items, search, live updates | done |
| Later: Mac and Linux apps | The same remote store and assignee UI in Swift and GTK | about 1.5 weeks each |

## Why not sync between devices

An earlier version of this plan kept a full copy on every device, synced through Google Drive. It
worked offline but needed per-field merge rules, deletion markers, a repair step, and task-number
renumbering, and it would have taken about 6 weeks before any phone work. You don't need offline,
so a server removes all of that. Every device sees the same data, task numbers are handed out in one
place, and Android is only a UI.

## Decisions to confirm

1. **Host (decided):** Unraid, as an Unraid app from its template, with ports 8410 and 8411 on the
   server's address for your existing Newt.
2. **Tokens:** one per device and one per agent, checked even inside Pangolin.
3. **MCP:** public only at `/mcp` on its own port, with no delete tool; OAuth for claude.ai
   connectors left for later.
4. **Offline:** the apps show the last loaded page read-only when the server can't be reached.
5. **No local mode (decided):** the server is the only store. The Windows app keeps no data of its
   own.
6. **Assignees:** names only, shared by all projects, one per work item. Agents can be tied to
   their token, which shows who made each change and when an agent is working right now.
7. **"No members" rule:** dropped from `AGENTS.md` in favor of sign-in-free assignees.
