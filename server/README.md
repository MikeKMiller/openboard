# OpenBoard server

`openboard-server` keeps one OpenBoard store and serves it to the apps on your devices and to agents.
The design, and what is still to come, is in [`core/SERVER.md`](../core/SERVER.md).

- **App API** (port 8410): every store method the apps use, for devices with an `app` token, and the
  web app at `/`. Keep it private: on Unraid, only reachable through Pangolin. A `view` token can
  only read through it, for a kiosk screen.
- **MCP** (port 8411): `/mcp` for agents with an `agent` or `agent-read` token. It is the one part
  meant to be published, and it serves nothing else.

## Install on Unraid

OpenBoard is an Unraid app: one container, set up from its template
([`templates/openboard-server.xml`](../templates/openboard-server.xml)). The image is public on
GitHub's registry (`ghcr.io/mikekmiller/openboard-server`), so there is nothing to log in to.

1. **Install.**
   - **Apps tab** (once OpenBoard is listed in Community Applications): search for OpenBoard and
     click Install.
   - **Until then:** in Unraid's terminal, fetch the template once, then add it from the Docker tab:

     ```
     wget -O /boot/config/plugins/dockerMan/templates-user/my-OpenBoard.xml \
       https://raw.githubusercontent.com/MikeKMiller/openboard/main/templates/openboard-server.xml
     ```

     Docker tab › Add Container › Template: **OpenBoard**.
2. **Settings.** The defaults work:
   - **Data:** `/mnt/user/appdata/openboard` holds the projects, the tokens, and daily backups.
   - **App API:** port 8410, for the OpenBoard apps.
   - **MCP for agents:** port 8411.
   - Under "Show more settings": MCP calls a minute (120) and backups kept (30).
3. **First token.** Click Apply, then open the app's **Logs**. On its first start the server makes a
   token named "First PC" and prints it there, once. Enter it in OpenBoard on your first PC.
4. **More tokens.** Open the app's **Console** and make one per device and one per agent:

   ```
   openboard-server token create "Laptop"
   openboard-server token create "Hall screen" --scope view
   openboard-server token create "Claude" --scope agent --as Claude
   openboard-server token list
   openboard-server token revoke "Laptop"
   ```

   - The server keeps only a hash of each token, in `tokens.json`.
   - Changes made with a token show its name in the work item's History.
   - `--as Claude` ties the token to the assignee Claude (added to People if new): the agent can then
     take work with `assignee: "me"` and list its own with `list_tasks` and `assignee: "me"`.

Updates come like any Unraid app's: Docker tab › Check for Updates. The server applies its own data
migrations when it starts.

## Pangolin

Your Pangolin site (Newt) on the network reaches the app at the Unraid server's address. In these
examples the server is `192.168.1.10`.

- **App API, private.** Make a private resource targeting `192.168.1.10:8410` on that site. Give
  your user access, and run the Pangolin client on each PC. The apps then use that resource's address.
- **MCP, public.** Make an HTTP resource, for example `mcp.example.com`, targeting
  `192.168.1.10:8411`. Then add rules, in this order:
  1. Path `/mcp`: allow without Pangolin sign-in. Agents can't do Pangolin's browser login, and the
     server checks their token.
  2. Path `/*`: deny.
- **Version.** Use Pangolin 1.22.0 or later. Earlier versions have a sign-in bypass through share
  links (CVE-2026-72001).
- **Your network.** The two ports are open to your LAN, like any Unraid app's. Every request still
  needs a token. To keep them off the LAN too, set the template's Network to a custom Docker network
  that your Newt container is on, remove the two ports, and target `OpenBoard:8410` and
  `OpenBoard:8411` instead.

## Listing in Community Applications

The repository holds what Community Applications needs: `ca_profile.xml` at the root, the template
and its icon in `templates/`, and the MIT `LICENSE`. To list it:

1. Go to [ca.unraid.net/submit/new](https://ca.unraid.net/submit/new) and sign in with your Unraid
   account.
2. Add the repository `https://github.com/MikeKMiller/openboard`.
3. Run **Validate** and **Scan**, fix anything they report, then submit for review.

## Connect the Windows app

The Windows app keeps no data of its own; the server is its only store.

1. Make a token for the PC in the container's console: `openboard-server token create "Desk PC"`.
2. Connect the Pangolin client and start OpenBoard. On first start it asks for the server address
   (for example `http://openboard.internal:8410`) and the token, and checks them. The token goes
   to Windows Credential Manager.
3. To bring in projects from elsewhere, use Settings › Data › Import with an OpenBoard export file.

Settings › Data changes the address or token; **Reconnect** restarts the app with them. If the server
can't be reached at start, the app offers **Try Again** or **Change Server**.

## Use it in a browser

The server serves the web app on the app API's port. Open that address in a browser inside Pangolin
(for example `http://openboard.internal:8410`) and enter a token made for that browser
(`openboard-server token create "Browser"`). For a wall screen, open `…:8410/#kiosk=WEB` with a
`--scope view` token, which can read the projects and nothing else.

## Connect an agent

```
claude mcp add --transport http openboard https://mcp.example.com/mcp \
  --header "Authorization: Bearer obt_..."
```

Or, on a PC inside Pangolin, the `openboard` command that comes with the Windows app runs any command
on the server, and serves MCP over stdio from there:

```
set OPENBOARD_SERVER=http://openboard.internal:8410
set OPENBOARD_TOKEN=obt_...
openboard tasks WEB
openboard mcp
```

(`--server` and `--token` work too.)

What agents can do:
- **`agent` tokens:** list, read, search, create, change, archive, and restore work items. There is
  no delete tool.
- **`agent-read` tokens:** only read.
- **Rate limit:** 120 calls a minute per token (`OPENBOARD_MCP_RATE`).

## Settings

| Variable | Default in the image | Meaning |
|---|---|---|
| `OPENBOARD_DATA` | `/data` | Holds `OpenBoard.sqlite`, `tokens.json`, `backups/` |
| `OPENBOARD_API_ADDR` | `0.0.0.0:8410` | App API |
| `OPENBOARD_MCP_ADDR` | `0.0.0.0:8411` | MCP; `off` turns it off |
| `OPENBOARD_MCP_RATE` | `120` | MCP calls a minute per token |
| `OPENBOARD_BACKUPS` | `30` | Backups to keep; `0` turns them off |

Run outside Docker, the addresses default to `127.0.0.1`.

## Backups

- **When:** at start, then every 24 hours.
- **What:** a consistent copy of the database and a JSON export, in `/data/backups`, keeping the
  newest 30 of each. Unraid's Appdata Backup plugin then includes them.
- **Now:** run `openboard-server backup` in the console.
- **Restore:** stop the container, replace `OpenBoard.sqlite` with a backup copy (delete
  `OpenBoard.sqlite-wal` and `-shm`), and start it.

## Maintenance

The image also has the `openboard` command, already pointed at `/data/OpenBoard.sqlite`:

```
openboard tasks WEB
openboard show WEB-12
```

Its changes reach connected apps within a second.

## API

All routes but `/health` need `Authorization: Bearer <token>`.

| Route | Token | |
|---|---|---|
| `GET /health` | none | `ok` |
| `GET /api/v1/info` | any | server and API version, the token's name and scope |
| `POST /api/v1/call/{method}` | app | one store method; body is its JSON arguments; answers `{"ok": …}` or `{"error": {"kind", "message"}}` |
| `POST /api/v1/batch` | app | `{"calls": [{"method", "args"}, …]}` (at most 50) answers `{"results": […]}` |
| `POST /api/v1/tool/{name}` | app, agent, agent-read | one agent tool (`list_tasks`, `update_task`, …), as the `openboard` command names them |
| `GET /api/v1/events` | app | server-sent events: `changed` with `{"revision": n}` on connect and after every change |
| `POST /mcp` (port 8411) | agent, agent-read | MCP, Streamable HTTP, JSON answers |

The store methods and their arguments are those in `core/src/api.rs`.

## Develop

```
cd server
cargo test
cargo clippy --all-targets -- -D warnings
cargo run -- --data /tmp/ob token create "Me"
cargo run -- --data /tmp/ob serve
```
