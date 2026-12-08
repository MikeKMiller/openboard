# Sync design

Status: proposal, not built. Nothing here exists in the code yet.

OpenBoard keeps everything in one local SQLite file per device. This plan lets several devices owned
by one person keep the same projects and work items, offline first, with no OpenBoard server.

## Goals and limits

- **First target:** two Windows machines. **Later:** an Android app, and possibly a web app.
- One person, a handful of devices. Not multi-user, not live co-editing.
- Every device works fully offline and catches up when it next sees the others.
- No server of our own. Changes travel through **Google Drive**: first as a folder that Google Drive
  for desktop keeps in sync on each Windows PC, later through the Google Drive API (section 12).
  Nothing in the format is tied to Google, so another synced folder (Dropbox, Syncthing) also works.
- Nothing is lost without a trace: when a merge has to pick one value, the other goes into the task's
  History.
- The rules live in the Rust core, so the Windows, Mac, and Linux apps, the `openboard` command, the
  MCP server, and later Android all get sync at once.

## The shape in one paragraph

Each device turns its own edits into small **change records** ("task X: title = ..."), stamped with a
clock that orders them across devices. It writes them to **files only it ever writes**, in a shared
folder: `devices/<its id>/`. It reads the other devices' files and applies their records. When two
devices changed the same field, the later stamp wins, field by field. Deletions leave a marker so they
spread too. After applying, a repair step fixes anything the merge left inconsistent (a task in a
lane that was deleted, two tasks numbered `WEB-13`). Because no file has two writers, the cloud drive
never has to merge a file and never makes "conflict copies" of ours.

## 1. Shared folder layout

```
OpenBoard Sync/
  sync.json                         format version, created_at (written once, by the first device)
  devices/
    <device-id>/
      device.json                   name ("Desk PC"), schema version, last seen; rewritten by its owner only
      seen.json                     what this device has applied: { "<device-id>": <seq>, ... }
      000000000001-000000000040.ops.json   immutable change files, numbered by sequence
      000000000041-000000000057.ops.json
  snapshots/
    <hlc>-<device-id>.snapshot.json.gz     full state, for new devices and for pruning old files
```

Rules:

- A device writes only inside its own `devices/<id>/` (and new files in `snapshots/`). It never edits
  a change file after writing it.
- Files are written to a temporary name and renamed when complete, so a reader never sees half a file.
  Each change file ends with its record count and a checksum; a file that fails the check is skipped
  and read again on the next pass (the cloud drive may still be downloading it).
- Unknown files are ignored, so cloud-drive leftovers (`desktop.ini`, `.tmp.drivedownload`, conflict
  copies) do no harm.

### Google Drive for desktop on Windows

- The sync folder is a folder in My Drive, for example `My Drive/OpenBoard Sync`, picked in
  Settings › Sync.
- Drive for desktop should be in **Mirror files** mode. Then the folder holds real files on the
  local disk.
  - **Stream files** mode (the default, a virtual `G:` drive) also works. But it downloads each file
    when it is first read, and doesn't always report changes to programs watching the folder. In that
    mode, either mark the folder "Available offline", or rely on the 60-second check (section 11).
- Drive for desktop uploads and downloads on its own schedule, usually within seconds, sometimes a
  minute or more. Sync can't be faster than that. With two PCs that are rarely used at the same
  moment, this is fine.
- Drive keeps deleted files in its trash for 30 days. Files that pruning removes (section 9) count
  toward storage until then, but they are small.

## 2. Change records

A change file holds one or more transactions from one device:

```json
{
  "format": 1, "device": "d-7f3a", "schema": 9, "from": 41, "to": 57,
  "ops": [
    { "hlc": "001765200000123-0000-d-7f3a", "t": "task", "id": "6b1e...", "put": { "title": "Fix header", "lane_id": "..." } },
    { "hlc": "001765200000123-0000-d-7f3a", "t": "task_label", "id": "6b1e...|9c2d...", "put": { "present": false } },
    { "hlc": "001765200004410-0000-d-7f3a", "t": "pin", "id": "a01c...", "del": true }
  ],
  "count": 3, "sha256": "..."
}
```

- `put` sets some fields of one row. A new row's first `put` carries every column.
- `del` deletes a row for good (see section 5).
- Every op from one local transaction carries the same stamp, so fields that change together (a task's
  `lane_id` and `status`) always win or lose together.

### Clock: hybrid logical clock (HLC)

A stamp is `<wall-clock millis, 15 digits>-<counter, 4 digits>-<device id>`, so stamps sort as plain
strings. A device's clock never goes backwards and always moves past any stamp it has read, so:

- an edit made after seeing another device's edit always sorts after it, even if the two PCs' clocks
  disagree by minutes;
- two stamps are never equal (the device id breaks ties), so every device picks the same winner.

The clock's last value is kept in the database (`sync_meta`), so it survives restarts.

## 3. What syncs

Synced tables, each row by its existing UUID `id`:

| Table | Notes |
|---|---|
| `project` | every column except `next_number`, which each device works out (section 6) |
| `lane`, `label`, `module`, `cycle` | all columns |
| `task` | all columns |
| `task_label` | no id of its own: synced as `"<task_id>\|<label_id>"` with a `present` flag (section 5) |
| `pin` | all columns |
| `task_change` (History) | gets a UUID column first (section 8) |

Not synced: app settings (`Settings.cs` JSON, `@AppStorage`, window size), which stay per device.
Project themes and icons are in the database, so they do sync.

One list in Rust (`sync::SPEC`: table, key, columns) describes all of this. The triggers, the apply
code, and the snapshot code are all built from it. A migration that adds a column to a synced table
must add it to `SPEC` too (this becomes a rule in `AGENTS.md`).

## 4. Capturing local edits

Every write goes through `ProjectStore`, but some rows change indirectly (cascade deletes,
`set_task_order` renumbering a lane, `set_lane_status` retyping its tasks, imports). So edits are
caught by **SQLite triggers** rather than in each Rust method:

- `AFTER INSERT`: mark every column of the new row dirty.
- `AFTER UPDATE OF <col>` with `WHEN old.<col> IS NOT new.<col>`: mark that column dirty. Unchanged
  rows (most of a lane after a drag) produce nothing.
- `AFTER DELETE`: mark the row deleted. SQLite fires delete triggers for cascaded rows too, so deleting
  a project marks its lanes, tasks, labels, and pins.

Triggers write to a local table, `sync_dirty(entity, row_id, field)`. They work the same for the app,
the `openboard` command, and the MCP server, since all of them open the same file. They are generated
from `SPEC` and re-created at startup when `SPEC` changes.

### One sync pass

All inside one `BEGIN IMMEDIATE` transaction, so no other process on the machine writes during it:

1. **Flush:** turn `sync_dirty` into change records with a fresh stamp, reading each field's current
   value. Append them to `sync_outbox` with the next sequence numbers, and record their stamps in
   `sync_version`.
2. **Apply:** read the other devices' new files, then apply their records in stamp order (section 5).
3. **Repair:** fix invariants (section 7). Repairs are ordinary writes, so their triggers mark them
   dirty, and they go out on the next pass.
4. Clear `sync_dirty` of everything the apply step wrote (the flush already emptied it of local
   edits), then commit.

After the commit, records in `sync_outbox` that aren't published yet are written as a new change file,
then marked published. If the process dies before that, the next pass writes the same range to the same
file name. Readers track `(device, seq)`, so a file read twice does nothing the second time.

The apps already reload when `PRAGMA data_version` changes, so applied changes show on screen within a
second without new UI code.

## 5. Merge rules

`sync_version(entity, row_id, field, hlc)` holds the stamp of each field's current value.

- **Field edits:** an incoming `put` field is applied if its stamp is newer than the stored one. Rows
  that existed before sync was turned on have no versions yet, so any synced edit beats them.
- **Rows in order:** records are applied in stamp order. A device only creates a task in a project
  after it has seen that project, so the HLC orders the project first. Foreign keys are deferred
  (`PRAGMA defer_foreign_keys = ON`) until repair has run.
- **Deletes:** a `del` writes a tombstone `sync_tombstone(entity, row_id, hlc)` and removes the row.
  Deletion is final: later `put`s for that id are ignored. The app prefers archiving (which is just a
  field, so it merges and can be undone), so a real delete is a deliberate choice.
- **Edits to deleted parents:** a task created on device B in a project that device A deleted is
  dropped, and the pass reports it ("1 work item dropped: its project was deleted on Desk PC").
- **Labels on a task** (`task_label`): adding and removing a label repeatedly must work, so these use
  a `present` flag with last-writer-wins instead of tombstones.
- **Notes and titles:** whole-field last writer wins. If the losing device had changed the field since
  it last synced, the losing text goes into the task's History as a "Conflict" entry, which can be
  copied back. Merging text character by character isn't worth it for one person.
- **Order** (`sort_order`): last writer wins per row. If both devices reorder the same lane while
  offline, the result is a mix of both orders, the same on every device, with nothing lost. Lists
  already sort ties by id. (Later, if change files grow too much from long lanes, `sort_order` can
  become a fractional rank so a move writes one row instead of several.)

## 6. Task numbers (`WEB-12`)

This is the one real collision. `take_task_number` hands out `project.next_number` locally, so two
offline devices can both make a `WEB-13`.

**Decision: the earlier task keeps the number, the later one is renumbered, and the old id keeps
working.**

- In repair, when two tasks in a project share a number, the one with the earlier creation stamp
  (then the lower id) keeps it. The other gets the next free number.
- The renumbered task gets a History entry ("Renumbered from WEB-13: Laptop made another WEB-13 while
  offline").
- A new table `task_alias(project_id, number, task_id)` remembers the old number. `openboard show
  WEB-13`, search, and the MCP tools find the right task by its old number when that is unambiguous,
  and say it moved.
- `next_number` isn't synced. Each device keeps it above every number it has seen
  (`sync_next_number`, already there for imports).

Why not alternatives:

- Numbers reserved per device (Desk PC gets 1 to 999) give odd-looking ids.
- Draft numbers until synced change every new item's id once, instead of only rare collisions.

With sync running every minute, a collision needs both machines offline and making items in the same
project. `AGENTS.md` says ids never change; it gets one sentence on this case.

Project keys (`WEB`) can collide the same way. The project created later gets a suffix from
`unique_key` (`WEB2`), which the user can rename.

## 7. Repair after apply

Fixes are worked out from the merged state alone, so every device makes the same fix:

- A task's `status` matches its lane's type (Rust already keeps this for local edits).
- A task's lane belongs to its project. If that lane was deleted, the task moves to the first lane of
  its status, else the Backlog.
- A task's module and cycle are in the same project, or cleared.
- Each project has exactly one Backlog lane.
- Project keys are unique, and task numbers are unique within a project (section 6).
- One pin per item. If both devices pinned the same task, the pin with the lower id stays.
- `next_number` is above every number in use.

## 8. Schema changes (one migration, appended to `MIGRATIONS`)

```sql
CREATE TABLE sync_meta      (key TEXT PRIMARY KEY, value TEXT NOT NULL);       -- device_id, hlc, next_seq, folder
CREATE TABLE sync_dirty     (entity TEXT, row_id TEXT, field TEXT, PRIMARY KEY (entity, row_id, field));
CREATE TABLE sync_version   (entity TEXT, row_id TEXT, field TEXT, hlc TEXT NOT NULL,
                             PRIMARY KEY (entity, row_id, field));
CREATE TABLE sync_tombstone (entity TEXT, row_id TEXT, hlc TEXT NOT NULL, PRIMARY KEY (entity, row_id));
CREATE TABLE sync_outbox    (seq INTEGER PRIMARY KEY, hlc TEXT NOT NULL, op TEXT NOT NULL, published INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_seen      (device TEXT PRIMARY KEY, seq INTEGER NOT NULL);
CREATE TABLE task_alias     (project_id TEXT, number INTEGER, task_id TEXT, PRIMARY KEY (project_id, number));
ALTER TABLE task_change ADD COLUMN id TEXT;                 -- backfilled with UUIDs, then a unique index
```

The `sync_*` tables are local bookkeeping: they stay out of the export file, so the export `VERSION`
doesn't change. History rows get an id so that `extend_change` (folding edits within a minute) and
`delete_change` sync as ordinary edits to one row.

Triggers stay inactive until sync is turned on, so a store that never syncs pays nothing.

## 9. Turning sync on, adding a device, pruning

- **First device:** Settings › Sync › choose a folder. OpenBoard writes `sync.json`, its device
  folder, and a snapshot of everything.
- **Another device:** choose the same folder. If it already has data, it offers:
  - **Use the synced data** (recommended): back up this device's store first (the existing
    `Backups`), then load the newest snapshot and the change files after it.
  - **Merge this device's data in:** its rows become changes too. Fine for separate projects, but
    two copies of the sample data would show up twice.
- **Snapshots:** any device may write one. It holds every row, every `sync_version`, every
  tombstone, and the `(device, seq)` it covers.
- **Pruning:** a device deletes its own change files once a snapshot covers them and every active
  device's `seen.json` is past them.
  - A device unseen for 60 days no longer blocks pruning; it rejoins from a snapshot.
  - Tombstones are kept, since they are small.
- **Import with Replace** on a synced device spreads to the others (it is a large set of deletes and
  inserts). The import dialog says so.

## 10. Versions

Each change file carries the writer's schema version.

- When a newer version adds a field, older versions can't apply its files. They pause sync and say
  "Update OpenBoard on this PC to keep syncing" instead of dropping data.
- Records already applied are never rewritten for an old version.

## 11. Where it runs

- **Core:** a new `core/src/sync/` module:
  - `spec.rs`: the `SPEC` list and trigger SQL
  - `hlc.rs`
  - `engine.rs`: flush, apply, repair
  - `transport.rs`
  - `snapshot.rs`
- **Store API:** `ProjectStore` gets:
  - `sync_enable(folder, device_name, mode)`
  - `sync_now() -> SyncReport`
  - `sync_status()`
  - `sync_disable()`

  It exposes these through UniFFI (Swift, later Kotlin) and through `ffi.rs` (C#).
- **Transport:** a small trait that a cloud drive's API can also implement:

  ```rust
  trait Transport {
      fn list(&self, dir: &str) -> Result<Vec<FileInfo>>;   // name, size, modified
      fn read(&self, path: &str) -> Result<Vec<u8>>;
      fn put_new(&self, path: &str, bytes: &[u8]) -> Result<()>;  // create only, never overwrite
      fn replace_own(&self, path: &str, bytes: &[u8]) -> Result<()>; // device.json, seen.json
      fn delete_own(&self, path: &str) -> Result<()>;
  }
  ```

  The first implementation is a plain folder.
- **When the apps sync:**
  - at start
  - 5 s after a local change
  - every 60 s
  - when the window gets focus
  - when something changes in the sync folder (`ReadDirectoryChangesW` on Windows through the `notify`
    crate). Drive for desktop in Stream mode may not report changes, so the 60 s check is what counts
    there.
  - on quit
- **Command:** `openboard sync` runs one pass, and `openboard sync --status` reports. The MCP server
  doesn't sync on its own. Its edits are caught by the triggers and go out on the app's next pass.
- **One pass at a time:** a lock file beside the store keeps two processes on one machine from
  syncing at once. `BEGIN IMMEDIATE` already keeps their database writes apart.
- **Windows UI** (Settings › Sync):
  - folder, device name, last synced, Sync Now
  - the list of devices
  - a short log of dropped or renumbered items
  - a small status dot in the sidebar's bottom bar

## 12. Android later, and the web

The design is the same on every platform. Only the transport changes:

- **Android:** the Rust core already uses UniFFI, which makes Kotlin bindings as it does Swift ones.
  Built with `cargo-ndk`, the same core runs on Android, with SQLite bundled. The app would be a
  Kotlin/Compose UI on top.
  - The Google Drive app on Android doesn't keep a folder in sync on the phone's storage, so Android
    reaches the files through the **Google Drive API** instead. The layout is just files, so
    `Transport` maps straight onto the API's list, download, and upload calls (see below).
- **Web app:** Rust compiles to WebAssembly, so the same core can run inside a browser page.
  - rusqlite can be built for `wasm32-unknown-unknown` with its bundled SQLite. The data would live
    in the browser's private file storage (OPFS).
  - A browser can't read a local folder, so a web client uses the Google Drive API too, with the
    user's own Google sign-in.
  - Or the core can run on a small server (Rust, for example `axum`) that serves a web UI and
    syncs like any other device. That is a server to host and secure, which this plan otherwise
    avoids.
  - Either way, the web is one more device writing its own change files.

### The Google Drive API, and the catch with Android

The API decides what an app may see by the **scope** it signs in with:

- **`drive.file`:** the app sees only the files *it* created. Google treats this as a low-risk
  permission: no review is needed, and sign-ins last.
- **`drive`:** the app sees everything in the user's Drive. Google treats this as a restricted
  permission. A public app needs Google's verification and a paid security assessment first.
  - A private app can skip that by staying in "Testing" with you as its only user. But then each
    sign-in expires after 7 days and has to be redone.

Files written by **Drive for desktop** count as created by Google's own app, not by OpenBoard. So
an Android app signed in with `drive.file` **cannot see** the files the Windows PCs wrote through
their folders. Mixing "folder on Windows" with "API on Android" would need the restricted `drive`
scope.

**Decision:**

1. **Now, two Windows PCs:** the Drive for desktop folder. There is no Google Cloud project, no
   sign-in code, and nothing to set up beyond picking the folder.
2. **When Android (or the web) comes:** every device moves to the **Drive API with `drive.file`**,
   Windows included, all under one OpenBoard Google Cloud project. Files any OpenBoard device creates
   are then visible to all of them.
   - Settings › Sync gets **Move sync to Google account**. It signs in, writes a fresh snapshot
     through the API into a new `OpenBoard Sync` folder, and the other devices join that.
   - The folder layout, change files, and merge rules don't change, so this is a one-time switch,
     not a rewrite.
   - Hiding the files in the app's private `appDataFolder` (scope `drive.appdata`, also
     low-risk) would stop them being deleted by accident in Drive. But you could no longer see or
     back them up there. A visible folder is the better default for one person.

What the API transport needs, in the Rust core so that Windows and Android share it:

- **Sign-in:** OAuth with PKCE, through the system browser and a loopback redirect on Windows, or
  Google Sign-In on Android.
  - The refresh token is kept in Windows Credential Manager, or the Android Keystore, never in the
    database.
- **Requests:** HTTP through `reqwest` with `rustls`. A web build makes the same five calls with
  the browser's `fetch`.
- **Paths:** Drive works by file ids, not paths. The transport looks up `devices/<id>` once and
  caches the folder ids.
- **Duplicate names:** Drive allows two files with the same name in one folder. `put_new` checks
  first, and readers treat two files of the same name as one, since a device always writes the same
  content under a given name.
- **Limits:** a pass is a few list calls plus one download per new file, far below Drive's request
  limits.

Doing the API from day one on Windows would skip the later switch, but it adds about 1.5 weeks now
(Cloud project, sign-in, token storage) for no gain until a phone or browser joins.

## 13. Privacy

Change files are plain JSON in your own Google Drive, readable by anyone or anything with access to
that account.

- An optional later step encrypts each file with a key derived from a passphrase (Argon2 plus
  XChaCha20-Poly1305).
- Each device asks for the passphrase once and keeps the key in the system keychain.
- Encrypted files show up in Drive as unreadable data.

## 14. Testing

- **Rust unit tests for each rule:**
  - HLC ordering and clock skew
  - field-level last-writer-wins
  - tombstones, `task_label` presence
  - each repair, number collisions and aliases
  - file checksums and partial files
- **Simulation test:** three in-memory stores make random edits (create, edit, move, label,
  pin, archive, delete, reorder). They exchange files in random order with random splits and
  delays, then every store must end identical and pass the invariants. Run many seeds in CI.
- **Two-store test through a temp folder** with the real folder transport, using `--store` copies
  in `/tmp`.
- **Windows:** the UI test starts two app instances on separate `APP_STORE`s that share a sync folder
  in `%TEMP%`, makes an edit in one, and checks it through `openboard.exe` on the other.
- **Soak:** both Windows machines on a real Google Drive for desktop folder (one in Mirror, one in
  Stream mode) for a week before calling it done.

## 15. Plan and estimates

| Phase | Work | Estimate |
|---|---|---|
| 1. Groundwork | Migration, `SPEC`, triggers, HLC, `task_change` ids, tie-break ordering | 1 week |
| 2. Engine | Flush, apply, merge rules, repair, task numbers and aliases, folder transport | 2 weeks |
| 3. Devices | Enable and join, snapshots, pruning, version checks, `openboard sync`, `ffi.rs` calls | 1 week |
| 4. Windows app | Settings › Sync, timers and folder watching, status dot, report log | 1 week |
| 5. Hardening | Simulation tests, two-machine soak, fixes | 1 week |
| **Two Windows machines** | | **about 6 weeks** |
| Later: Mac and Linux | The same calls in Swift and GTK UI | under 1 week |
| Later: Drive API | Cloud project, sign-in, token storage, API transport, Move sync to Google account | 1.5 to 2 weeks |
| Later: Android | Kotlin bindings, Compose app (on the Drive API transport) | 6 to 10 weeks, mostly UI |
| Later: web | WebAssembly build or small server (on the Drive API) | 4 to 8 weeks, mostly UI |

## Decisions to confirm

1. **Google Drive:** a My Drive folder kept in sync by Drive for desktop is the first transport, and
   there is no OpenBoard server. All devices move to the Drive API (`drive.file`) when Android or
   the web joins.
2. **Deletes:** a real delete is final; an item created at the same time inside the deleted
   project is dropped and reported.
3. **Task numbers:** on a collision the later item is renumbered, and its old id keeps resolving.
4. **Notes:** a concurrent notes edit keeps the later text and puts the other in History.
5. **Joining:** a device with its own data starts from the synced data, after an automatic backup.
