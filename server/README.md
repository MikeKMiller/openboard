# OpenBoard server

`openboard-server` keeps one OpenBoard store and serves it to the apps on your devices and to agents.
The design, and what is still to come, is in [`core/SERVER.md`](../core/SERVER.md).

- **App API** (port 8410): every store method the apps use, for devices with an `app` token. Keep it
  private: on Unraid, only reachable through Pangolin.
- **MCP** (port 8411): `/mcp` for agents with an `agent` or `agent-read` token. It is the one part
  meant to be published, and it serves nothing else.

## Run it on Unraid

1. **Image.** CI publishes `ghcr.io/<owner>/openboard-server` (`.github/workflows/server.yml`).
   - The repository is private, so the image is too. On Unraid, log in once with a GitHub token that
     can read packages:

     ```
     docker login ghcr.io
     ```

   - Or build it on Unraid from a checkout:

     ```
     docker build -f server/Dockerfile -t openboard-server .
     ```

2. **Network.** Make a private Docker network for OpenBoard and Newt:

   ```
   docker network create openboard-net
   ```

3. **Container** (Docker tab › Add Container, or Compose Manager):
   - Name `openboard`, image as above, network `openboard-net`.
   - Path `/data` → `/mnt/user/appdata/openboard`.
   - **No ports.** Newt is the only way in.

   ```yaml
   services:
     openboard:
       image: ghcr.io/<owner>/openboard-server:latest
       container_name: openboard
       restart: unless-stopped
       volumes:
         - /mnt/user/appdata/openboard:/data
       networks: [openboard-net]
   networks:
     openboard-net:
       external: true
   ```

4. **Newt.** Run Pangolin's Newt container on `openboard-net` too (or connect your existing one to
   it), so it reaches `openboard:8410` and `openboard:8411`.

5. **Tokens.** Open the container's console (Docker tab › openboard › Console) and make one per
   device and one per agent:

   ```
   openboard-server token create "Desk PC"
   openboard-server token create "Laptop"
   openboard-server token create "Claude" --scope agent
   openboard-server token list
   openboard-server token revoke "Laptop"
   ```

   - Each token is shown once. The server keeps only a hash, in `/data/tokens.json`.
   - Changes made with a token show its name in the task's History.

## Pangolin

- **App API, private.** Make a private resource for host `openboard`, port 8410, on the Newt site.
  Give your user access, and run the Pangolin client on each PC.
- **MCP, public.** Make an HTTP resource, for example `mcp.example.com`, targeting `openboard:8411`.
  Then add rules, in this order:
  1. Path `/mcp`: allow without Pangolin sign-in. Agents can't do Pangolin's browser login, and the
     server checks their token.
  2. Path `/*`: deny.
- **Version.** Use Pangolin 1.22.0 or later. Earlier versions have a sign-in bypass through share
  links (CVE-2026-72001).

## Connect the Windows app

1. Make a token for the PC in the container's console: `openboard-server token create "Desk PC"`.
2. With the Pangolin client connected, open OpenBoard › Settings › Data and set **Keep data on** to
   **OpenBoard server**.
3. Enter the server address (for example `http://openboard.internal:8410`) and the token. The
   token goes to Windows Credential Manager.
4. Click **Test Connection**. On the first PC, click **Copy This PC's Data…** to move your projects
   up.
5. Click **Restart Now**. The app now opens the server's data, and changes from other devices or
   agents show within a second.

If the server can't be reached at start, the app offers **Try Again** or **Use This PC's Data**.

## Connect an agent

```
claude mcp add --transport http openboard https://mcp.example.com/mcp \
  --header "Authorization: Bearer obt_..."
```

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
