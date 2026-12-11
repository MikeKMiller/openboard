<p align="center">
  <img src="templates/openboard.png" alt="" width="96" height="96">
</p>

<h1 align="center">OpenBoard</h1>

<p align="center"><b>Plan. Organize. Execute.</b><br>
A self-hosted project manager for one person: your projects live on your own server, every device
shows the same board, and your AI agents work on it too.</p>

<p align="center">
  <a href="#the-server-on-unraid">Server (Unraid app)</a> ·
  <a href="#the-windows-app">Windows app</a> ·
  <a href="#the-android-app">Android app</a> ·
  <a href="#the-web-app">Web app</a> ·
  <a href="#agents">Agents</a> ·
  <a href="#build-from-source">Build from source</a>
</p>

<p align="center"><img src="site/shared/shots/readme-board.webp" alt="OpenBoard: a project's board in Kanban, with its modules and labels in the sidebar on a lavender theme." width="900"></p>

No accounts and no cloud service: the data is one SQLite file on your server, reachable only through
your own VPN ([Pangolin](https://github.com/fosrl/pangolin)). Each device and each agent has its own
token, and every change records who made it.

## How it fits together

```text
 Windows PCs ─── Pangolin (private) ───▶  OpenBoard server  ◀─── Pangolin (public, /mcp only) ─── agents
 Android phone ──┤                         Unraid app, :8410 app API and web app
 Browsers ───────┘                         :8411 MCP for agents
                                           one SQLite file, daily backups
```

- **The server** holds every project. It is an Unraid app: one container, set up from its template.
- **The Windows, Android, and web apps** keep no data of their own. Each connects to the server, shows
  changes from other devices and agents within a second, and shows your edits at once while it sends
  them. The web app is served by the server itself, on the app API's port.
- **Agents** (Claude, Codex, any MCP client) use the server's MCP endpoint with their own token.
  They can do what you can in the app: work items, projects, lanes, labels, modules, and people.
  They archive instead of deleting work items and projects, and each change they make is named in
  the work item's history.

## Features

- **Kanban or List.** Backlog as the first column, your own lanes after it. Drag a card and the
  lane makes room; keyboard shortcuts move it a lane or mark it done.
- **Work items** with ids like `WEB-12`, four types, five priorities, colored labels, due dates,
  modules, and Markdown notes.
- **Assignees**: give a work item to a person or an agent. Nobody signs in; they're names with a
  color and an avatar on the card, and an agent's token can act as its own assignee ("me").
- **History** on every work item: each change, what it was and what it became, when, and which
  device or agent made it.
- **Projects as spaces.** The sidebar shows one project at a time: Overview, Board, Modules, and
  Labels, then pins and folding sections. Each project has its own theme and icon.
- **Home**: what's overdue, due this week, and in progress across every project.
- **Next Up**: one page with the next work items of every project, from the lanes you choose (In
  Progress and To Do unless you pick others), for the people you choose. Its settings live on the
  server, so every device shows the same page; agents read it too (`next_up`). In the Windows app
  (View › Next Up, Ctrl+Shift+U), on the phone, and in the web app.
- **Search** across every project (titles, ids, notes, labels, modules, assignees), plus a command bar.
- **Archive** work items: off the board and out of search, history kept, back in a click.
- **Your data**: import and export everything or one project as JSON; the server keeps 30 daily
  backups.
- **Keyboard first**: every action has a menu item and a shortcut.

## The server on Unraid

1. **Install** OpenBoard from the Apps tab (once it's listed in Community Applications). Until then,
   fetch the template once in Unraid's terminal and add it from the Docker tab:

   ```bash
   wget -O /boot/config/plugins/dockerMan/templates-user/my-OpenBoard.xml \
     https://raw.githubusercontent.com/MikeKMiller/openboard/main/templates/openboard-server.xml
   ```

   Then Docker › Add Container › Template: **OpenBoard**.
2. **Apply** with the defaults: data in `/mnt/user/appdata/openboard`, the app API on port 8410, MCP
   on port 8411. The image (`ghcr.io/mikekmiller/openboard-server`) is public, so there's nothing to
   log in to.
3. **First token:** open the app's **Logs**. On its first start the server prints a token named
   "First PC", once. Make more in the app's **Console**:

   ```bash
   openboard-server token create "Laptop"
   openboard-server token create "Claude" --scope agent
   ```

4. **Pangolin:** point a private resource at the Unraid server's address, port 8410, for your PCs.
   If agents outside your network need it, publish port 8411 with a rule that allows only `/mcp`.

Everything else (settings, backups and restores, the API) is in [server/README.md](server/README.md).

## The Windows app

On first start the app asks for the server's address inside Pangolin (for example
`http://openboard.internal:8410`) and the PC's token, checks them, and opens your board. The token
is kept in Windows Credential Manager. Settings › Data changes the address or token.

- **Install:** run the `Setup.exe` from the [latest release](https://github.com/MikeKMiller/openboard/releases/latest).
  It installs for your user (no admin prompt) into `%LocalAppData%\OpenBoard` and adds Start menu and
  desktop shortcuts. Windows 10 version 2004 or later (Windows 11 for Mica). Everything it needs is
  included except the [Microsoft Visual C++ Redistributable](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist).
  The installer isn't code-signed yet, so SmartScreen asks once: More info › Run anyway.
- **Updates:** the installed app checks for a new release at start and every six hours, downloads it in
  the background, and offers to restart; otherwise it installs when you quit. Settings › General ›
  Updates checks now or turns automatic checks off.
- **ARM64:** the release has `OpenBoard-windows-arm64.zip` (unzip and run `OpenBoard.exe`), without
  automatic updates for now.
- **Releasing:** push a version tag (`git tag v1.0.0 && git push origin v1.0.0`). The release workflow
  builds the installer and update files and publishes them. Each build on `main` also leaves zips under
  Actions › Windows › the run's artifacts.
- **Shortcuts** use Ctrl where the Mac uses ⌘: Ctrl K search and commands, Ctrl N new work item,
  Ctrl 0 Home, Ctrl S sidebar, Alt 1 to 9 switch projects.

## The Android app

The phone app manages your projects as the desktop does:

- **Projects:** create, edit (name, key, emoji, color, notes), reorder, archive, restore, and delete.
- **Project settings:** lanes (add, rename, status, reorder, delete with a lane for their items),
  labels, and modules.
- **People and agents:** add, edit, reorder, archive, and delete.
- **Boards:** one lane at a time (swipe between lanes), with Filters (type, priority, labels,
  module, assignee) and the project's archived items.
- **Work items:** title, notes, status, assignee, priority, type, due date, labels, module, history,
  archive, and delete.
- **Next Up** across projects (the list button at the top of Projects), with Customize.
- **Search** across every project. Changes from your PCs and agents show within a second.

- **Connect:** turn on the Pangolin client on the phone, make a token for it on the server
  (`openboard-server token create "Phone"` in the container's Console), and enter the server's
  address and the token on the app's first screen. The token is encrypted with a key kept in the
  Android Keystore. ⋮ › Change Server… forgets it.
- **Get it:** each build on `main` uploads a debug APK (Actions › Android › the run's artifacts).
  Each release has `OpenBoard-android.apk`. With the signing secrets in the repository
  (`ANDROID_KEYSTORE`, base64 of a `.jks`, plus `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`,
  `ANDROID_KEY_PASSWORD`) it is signed with your key, and each version installs over the last; keep
  that key. Without them it is signed with a throwaway key: it installs, but the next version needs
  the old app uninstalled first.
- **Needs** Android 8 or later. Material You colors, light and dark as the phone is.

## The web app

Open the server's app API address in a browser (for example `http://openboard.internal:8410`, inside
Pangolin) and enter a token for that browser. It does what the desktop app does:

- **Home**, **Next Up**, and each project's **Overview, Board, List, Modules, and Labels**. Drag cards between
  lanes; open one for every field, Markdown notes (tick checklists in place), and its history.
- **Projects:** create, edit, reorder, archive, restore, and delete; **Project Settings** for lanes,
  labels, and modules. **People and agents**, **archived items**, **Filters**, and **Ctrl K** search
  and commands.
- **Settings:** light, dark, or the system's look; export everything or one project, and import.
- **Kiosk:** `http://…:8410/#kiosk=WEB` shows one project's lanes on a wall screen, big and with
  nothing to click, and follows changes within a second. `#kiosk=WEB,HOME` takes turns every 30
  seconds (`&every=60` to change it), `&backlog=1` adds the Backlog lane, and `#kiosk=next` shows
  Next Up. Give the screen a token
  that can only read: `openboard-server token create "Hall screen" --scope view`. The first visit can
  carry it once (`#kiosk=WEB&token=obt_…`); it is kept in the browser and taken out of the address.

The token stays in the browser's storage; Settings › Use Another Token forgets it.

## Agents

Make an agent token on the server, then connect any MCP client to the server's MCP endpoint:

```bash
claude mcp add --transport http openboard https://mcp.example.com/mcp \
  --header "Authorization: Bearer obt_..."
```

Agents on a PC can also use the `openboard` command that comes with the Windows app
(`bin\openboard.exe`), pointed at the server:

```powershell
$env:OPENBOARD_SERVER = "http://openboard.internal:8410"
$env:OPENBOARD_TOKEN = "obt_..."
openboard tasks WEB
claude mcp add openboard -- openboard mcp      # MCP over stdio, on the server
```

Agents use the same names and rules as the app (`WEB-12`, lane and label names) and archive instead
of delete. `agent-read` tokens can only read. The guide agents receive is the first half of
[AGENTS.md](AGENTS.md).

## Build from source

The server (Rust):

```bash
cd server
cargo test
cargo run -- --data /tmp/openboard token create "Me"
cargo run -- --data /tmp/openboard serve
docker build -f server/Dockerfile -t openboard-server .   # the image, from the repository root
```

The web app is plain HTML, CSS, and JavaScript in `web/`, with no build step; the server builds it
into its binary. Its end-to-end checks drive it in Chromium against a real server (Node 22 and
Playwright):

```bash
(cd server && cargo build --release)
node web/tests/run.mjs        # screenshots of every screen in web/tests/screenshots
```

The Windows app (C#, WinUI 3), from a Developer PowerShell at the repository root with Rust, the
.NET 8 SDK, and Visual Studio 2022 Build Tools (Desktop development with C++, Windows SDK):

```powershell
Push-Location core
cargo build --release --locked --lib --bin openboard
Pop-Location
dotnet publish windows/src/OpenBoard.App -c Release -r win-x64 -p:Platform=x64 `
  -o dist/OpenBoard-windows-x64
```

The C# tests run anywhere with .NET 8 and start a real server, so build `server/` first:
`dotnet test windows/tests/OpenBoard.Core.Tests`.

The Android app (Kotlin, Jetpack Compose), with JDK 17 or later and the Android SDK (platform 37.1).
Its tests start a real server too, so build `server/` with `cargo build --release` first:

```bash
cd android
./gradlew testDebugUnitTest assembleDebug   # screenshots of every screen in app/build/screenshots
```

## How it's built

```text
Windows app (windows/, C#, WinUI 3) ─┐
Android app (android/, Kotlin)  ─────┼ HTTP ──▶ OpenBoard server (server/, Rust, axum)
Web app (web/, served by the server) ┘
                                                   │
                                     Rust core (core/): models, rules, SQLite,
                                     export and import, the agent tools and MCP
```

- `core/` holds every rule; the server serves it over HTTP and MCP.
- `server/` is the server, its Dockerfile, and its docs; `templates/` the Unraid template.
- `windows/` is the Windows app and its tests; `android/` the Android app and its tests; `web/` the
  web app and its tests.
- The design and what's still planned: [core/SERVER.md](core/SERVER.md). The map of the code and its
  rules, for people and agents changing it: the second half of [AGENTS.md](AGENTS.md).

The repository also still holds the original Mac app (`Sources/`, SwiftUI) and Linux app (`linux/`,
GTK 4). They keep their data in a local file and don't connect to the server yet, so CI and releases
don't build them for now; they will move to the server later.

## Origins

OpenBoard began as a fork of [igorsyrbu/openboard](https://github.com/igorsyrbu/openboard), a
native Mac project manager with local data. This version has since become a server-based system,
with a Windows client and agents on the same data.

## License

[MIT](LICENSE)
