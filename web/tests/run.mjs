// End-to-end checks for the web app, in a real browser against a real openboard-server:
//
//   cd server && cargo build --release && cd ..
//   node web/tests/run.mjs            (OPENBOARD_SERVER_BIN picks another server binary)
//
// It starts a server on a free port with its data in a temporary folder, imports the sample data,
// works the app like a person would, checks the server's data after each step, and saves a
// screenshot of every screen in light and dark to web/tests/screenshots/.

import { spawn, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../..");
const shots = join(here, "screenshots");
mkdirSync(shots, { recursive: true });

const binary =
  process.env.OPENBOARD_SERVER_BIN ??
  [join(repo, "server/target/release/openboard-server"), join(repo, "server/target/debug/openboard-server")].find(existsSync);
if (!binary) throw new Error("Build the server first: cd server && cargo build --release");

const data = mkdtempSync(join(tmpdir(), "openboard-web-"));
const token = (name, scope) =>
  execFileSync(binary, ["--data", data, "token", "create", name, "--scope", scope], { encoding: "utf8" }).match(/obt_\S+/)[0];
const appToken = token("Browser", "app");
const otherToken = token("Laptop", "app");
const viewToken = token("Wall", "view");

const server = spawn(binary, ["--data", data, "--api", "127.0.0.1:0", "--mcp", "off", "--backups", "0", "serve"]);
const base = await new Promise((resolve, reject) => {
  let log = "";
  server.stderr.on("data", (chunk) => {
    log += chunk;
    const found = log.match(/app API on (\S+)/);
    if (found) resolve(`http://${found[1]}`);
  });
  server.on("exit", () => reject(new Error(`The server stopped:\n${log}`)));
});

async function call(method, args = {}, secret = appToken) {
  const response = await fetch(`${base}/api/v1/call/${method}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  return response.json();
}

async function ok(method, args) {
  const answer = await call(method, args);
  if (answer.error) throw new Error(`${method}: ${answer.error.message}`);
  return answer.ok;
}

/** Waits until `check()` holds: edits reach the server just after they show. */
async function eventually(what, check, timeout = 5000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await check();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Never happened: ${what} (last: ${last})`);
}

async function projectByKey(key) {
  return (await ok("projects", { include_archived: false })).find((project) => project.key === key);
}

async function taskOf(key, number) {
  const project = await projectByKey(key);
  return (await ok("tasks", { project_id: project.id })).find((task) => task.number === number);
}

let passed = 0;
async function step(name, work) {
  process.stdout.write(`- ${name} … `);
  await work();
  passed += 1;
  console.log("ok");
}

await ok("import_json", { json: readFileSync(join(repo, "samples/sample-data.json"), "utf8"), mode: "replace" });

const browser = await chromium.launch();
const errors = [];
const watch = (page, name) => {
  page.on("pageerror", (error) => errors.push(`${name}: ${error.message}`));
  // The wrong token tried on purpose shows as a 401 in the console.
  page.on("console", (message) => {
    const text = message.text();
    // A 401 from the wrong token tried on purpose, and the request the outage step blocks.
    if (message.type() === "error" && !text.includes("401") && !text.includes("ERR_FAILED")) errors.push(`${name}: ${text}`);
  });
};

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  watch(page, "app");

  await step("connects with a token", async () => {
    await page.goto(base);
    await page.fill("#token", "obt_wrong");
    await page.click("button[type=submit]");
    await page.waitForSelector(".error-text:not(:empty)");
    await page.fill("#token", appToken);
    await page.click("button[type=submit]");
    await page.waitForSelector("#home-greeting");
  });

  await step("opens a project's board", async () => {
    await page.click(".sidebar .nav-row:has-text('OpenBoard App')");
    await page.waitForSelector("#board .task-card");
  });

  await step("drags a card to another lane", async () => {
    const card = page.locator(".task-card", { hasText: "Command palette" });
    const target = page.locator(".lane[aria-label='In Progress'] .task-card").first();
    await card.dragTo(target, { targetPosition: { x: 40, y: 5 } });
    await eventually("OB-1 is in progress at the top", async () => {
      const task = await taskOf("OB", 1);
      const lane = (await ok("lanes", { project_id: task.project_id })).find((item) => item.id === task.lane_id);
      const first = (await ok("tasks", { project_id: task.project_id })).filter((item) => item.lane_id === task.lane_id).sort((a, b) => a.sort_order - b.sort_order)[0];
      return lane.name === "In Progress" && first.id === task.id;
    });
  });

  await step("edits a work item in the panel", async () => {
    await page.click(".task-card:has-text('Command palette')");
    await page.waitForSelector("#panel-title");
    await page.fill("#panel-title", "Command palette everywhere");
    await page.press("#panel-title", "Enter");
    await eventually("the title saved", async () => (await taskOf("OB", 1)).title === "Command palette everywhere");

    // Enter that confirms an input method's text doesn't save and leave the title.
    await page.focus("#panel-title");
    await page.evaluate(() => document.getElementById("panel-title").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true })));
    if (!(await page.evaluate(() => document.activeElement?.id === "panel-title"))) throw new Error("A composing Enter left the title");
    await page.selectOption("#panel-priority", "urgent");
    await page.selectOption("#panel-type", "bug");
    const claude = (await ok("assignees", { include_archived: true })).find((person) => person.name === "Claude");
    await page.selectOption("#panel-assignee", claude.id);
    await page.fill("#panel-due", "2027-01-15");
    await page.click("#panel-labels");
    await page.click(".menu-item:has-text('Rust')");
    await page.keyboard.press("Escape");
    await eventually("the fields saved", async () => {
      const task = await taskOf("OB", 1);
      const project = await projectByKey("OB");
      const rust = (await ok("labels", { project_id: project.id })).find((label) => label.name === "Rust");
      return task.priority === "urgent" && task.kind === "bug" && task.assignee_id === claude.id && task.due_date === "2027-01-15" && task.label_ids.includes(rust.id);
    });
  });

  await step("writes notes in Markdown and ticks a checklist", async () => {
    await page.click("#panel-notes-view");
    await page.fill("#panel-notes", "## Plan\n- [ ] first step\n- [ ] second step\n\nSee [the source](https://example.com/blob/main/__init__.py).");
    await page.click("#panel-identifier");
    await eventually("the notes saved", async () => (await taskOf("OB", 1)).notes.includes("first step"));
    await page.waitForSelector("#panel-notes-view h2");
    const href = await page.getAttribute("#panel-notes-view a", "href");
    if (href !== "https://example.com/blob/main/__init__.py") throw new Error(`The link points to ${href}`);
    await page.click("#panel-notes-view input[data-line='1']");
    await eventually("the box is ticked", async () => (await taskOf("OB", 1)).notes.includes("- [x] first step"));
    // Ctrl B in the editor saves after the pause, with the editor still open.
    await page.click("#panel-notes-view h2");
    await page.waitForSelector("#panel-notes:focus");
    await page.evaluate(() => { const editor = document.getElementById("panel-notes"); editor.setSelectionRange(3, 7); });
    await page.keyboard.press("Control+b");
    await eventually("the bold saved", async () => (await taskOf("OB", 1)).notes.startsWith("## **Plan**"));
    if (!(await page.evaluate(() => document.activeElement?.id === "panel-notes"))) throw new Error("The editor lost focus");
    await page.click("#panel-identifier");
  });

  await step("typing isn't lost when the page closes before the pause", async () => {
    // A slow change is still on its way when the page closes; the typing must not wait behind it.
    const slow = async (route) => { await new Promise((resolve) => setTimeout(resolve, 1500)); await route.continue().catch(() => {}); };
    await page.route("**/api/v1/call/*pin_item", slow);
    await page.click(".panel-head button[title$='the sidebar']");
    page.once("dialog", (dialog) => dialog.accept());
    await page.fill("#panel-title", "Typed, then reloaded");
    await page.reload();
    await page.unroute("**/api/v1/call/*pin_item", slow);
    await eventually("the title saved", async () => (await taskOf("OB", 1)).title === "Typed, then reloaded");
    await page.waitForSelector("#panel-title");
  });

  await step("leaving the page doesn't race a fresher copy past an older one", async () => {
    // A save of this item is on its way (slowly) when the page closes: the typing then waits its
    // turn, so the older save can't land after it and put the old text back.
    const slow = async (route) => { await new Promise((resolve) => setTimeout(resolve, 1500)); await route.continue().catch(() => {}); };
    await page.route("**/api/v1/call/update_task", slow);
    let sent = 0;
    const count = (request) => { if (request.url().endsWith("/update_task")) sent += 1; };
    page.on("request", count);
    await page.selectOption("#panel-type", "feature");
    page.once("dialog", (dialog) => dialog.accept());
    await page.fill("#panel-title", "Typed while a save was on its way");
    await page.reload();
    page.off("request", count);
    await page.unroute("**/api/v1/call/update_task", slow);
    if (sent !== 1) throw new Error(`${sent} copies of the item were sent`);
    await eventually("the earlier save landed", async () => (await taskOf("OB", 1)).kind === "feature");
    await page.waitForSelector("#panel-title");
  });

  await step("shows the history, naming the token", async () => {
    // One click leaves the notes editor and opens History.
    await page.click("#panel-notes-view");
    await page.waitForSelector("#panel-notes:focus");
    await page.click("#panel-tab-history");
    await page.waitForSelector("#panel-history .history-row");
    const text = await page.textContent("#panel-history");
    if (!text.includes("Browser") || !text.includes("Priority")) throw new Error(`History reads: ${text}`);
    await page.click("#panel-tab-details");
  });

  const other = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const second = await other.newPage();
  watch(second, "second");
  await step("a second browser sees changes within a second", async () => {
    await second.goto(`${base}/#token=${otherToken}`);
    await second.waitForSelector("#home-greeting");
    await second.goto(`${base}/#/p/OB/board`);
    await second.waitForSelector("#board .task-card");
    await page.fill("#panel-title", "Command palette, live");
    await page.press("#panel-title", "Enter");
    await second.waitForSelector(".task-card:has-text('Command palette, live')", { timeout: 3000 });
  });

  await step("creates a work item", async () => {
    await page.click("#board");
    await page.keyboard.press("Escape");
    await page.keyboard.press("c");
    await page.fill("#new-title", "Try the web app");
    // Escape that cancels an input method's composition leaves the dialog open.
    await page.evaluate(() => document.getElementById("new-title").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true })));
    if (!(await page.$("#new-title"))) throw new Error("A composing Escape closed the dialog");
    await page.selectOption("#new-priority", "high");
    // The labels picker opens over the form, which stays with its draft.
    await page.click("#new-labels");
    await page.click(".menu-item:has-text('Docs')");
    await page.keyboard.press("Escape");
    if ((await page.inputValue("#new-title")) !== "Try the web app") throw new Error("The form lost its draft");
    await page.click("button[type=submit]:has-text('Create')");
    await page.waitForSelector("#panel-title");
    if ((await page.inputValue("#panel-title")) !== "Try the web app") throw new Error("The new item isn't open");
    const project = await projectByKey("OB");
    const docs = (await ok("labels", { project_id: project.id })).find((label) => label.name === "Docs");
    await eventually("it's on the server", async () => (await ok("tasks", { project_id: project.id })).some((task) => task.title === "Try the web app" && task.priority === "high" && task.label_ids.includes(docs.id)));
  });

  await step("a retry after a failed step doesn't make a second item", async () => {
    // The assignee step is refused once, after the label went on; the retry clears both in the form.
    let refused = false;
    await page.route("**/api/v1/call/set_task_assignee", async (route) => {
      if (refused) return route.continue();
      refused = true;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ error: { kind: "not_found", message: "That person is gone." } }) });
    });
    const claude = (await ok("assignees", { include_archived: true })).find((person) => person.name === "Claude");
    await page.keyboard.press("c");
    await page.fill("#new-title", "Only once");
    await page.fill("#new-notes", "First try");
    await page.selectOption("#new-assignee", claude.id);
    await page.click("#new-labels");
    await page.click(".menu-item:has-text('Docs')");
    await page.keyboard.press("Escape");
    await page.click("button[type=submit]:has-text('Create')");
    await page.waitForSelector(".toast:has-text('That person is gone')");
    // The item exists now, so its project can't change in the form (items don't move between projects).
    await page.waitForSelector("#new-project:disabled");
    await page.fill("#new-notes", "");
    await page.selectOption("#new-assignee", "");
    await page.click("#new-labels");
    await page.click(".menu-item:has-text('Docs')");
    await page.keyboard.press("Escape");
    await page.click("button[type=submit]:has-text('Create')");
    // The panel of the item made before is still open, so wait for this one's.
    await page.waitForFunction(() => document.getElementById("panel-title")?.value === "Only once");
    await page.unroute("**/api/v1/call/set_task_assignee");
    const project = await projectByKey("OB");
    const made = (await ok("tasks", { project_id: project.id })).filter((task) => task.title === "Only once");
    if (made.length !== 1) throw new Error(`Made ${made.length} items`);
    const [task] = made;
    if (task.label_ids.length || task.notes || task.assignee_id) throw new Error(`The retry kept what the form cleared: ${JSON.stringify(task)}`);
  });

  await step("filters the board", async () => {
    await page.click("#filters");
    await page.click(".menu-item:has-text('Urgent')");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelectorAll("#board .task-card").length === 2);
    await page.click("#clear-filters");
    await page.waitForFunction(() => document.querySelectorAll("#board .task-card").length > 2);
  });

  await step("archives an item and brings it back with Undo", async () => {
    await page.click(".task-card:has-text('Try the web app')");
    await page.click("#panel-more");
    await page.click(".menu-item:has-text('Archive')");
    const project = await projectByKey("OB");
    await eventually("archived", async () => (await ok("archived_tasks", { project_id: project.id })).some((task) => task.title === "Try the web app"));
    await page.click(".toast button:has-text('Undo')");
    await eventually("restored", async () => (await ok("tasks", { project_id: project.id })).some((task) => task.title === "Try the web app"));
  });

  await step("makes a project and sets it up", async () => {
    await page.click("#new-project");
    await page.fill("#project-name", "Garden");
    // A refused key keeps the form open with what was typed, to fix and try again.
    await page.fill("#project-key", "OB");
    await page.click("button[type=submit]:has-text('Create')");
    await page.waitForSelector(".toast:has-text('OB')");
    if ((await page.inputValue("#project-name")) !== "Garden") throw new Error("The form closed on a refusal");
    await page.fill("#project-key", "");
    await page.click("button[type=submit]:has-text('Create')");
    await page.waitForSelector("#project-title:has-text('Garden')");
    await page.waitForSelector("#board .lane");
    const garden = await eventually("Garden exists", () => projectByKey("GAR"));
    await page.goto(`${base}/#/p/GAR/settings`);
    await page.click("#add-lane");
    await page.fill("#lane-name", "Waiting");
    await page.selectOption("#lane-status", "doing");
    await page.click("button[type=submit]:has-text('Add')");
    await page.click("button:has-text('Add Label')");
    await page.fill("#label-name", "Weeds");
    await page.click("button[type=submit]:has-text('Add')");
    await eventually("the lane and label exist", async () => {
      const lanes = await ok("lanes", { project_id: garden.id });
      const labels = await ok("labels", { project_id: garden.id });
      return lanes.some((lane) => lane.name === "Waiting" && lane.status === "doing") && labels.some((label) => label.name === "Weeds");
    });
    await page.waitForSelector(".manage-row:has-text('Waiting')");
    // Move Left puts it one place earlier (the server counts board lanes only, not the Backlog).
    const before = (await ok("lanes", { project_id: garden.id })).map((lane) => lane.name).indexOf("Waiting");
    await page.click(".manage-row:has-text('Waiting') button[aria-label='Waiting menu']");
    await page.click(".menu-item:has-text('Move Left')");
    await eventually("Waiting moved one place left", async () => {
      const names = (await ok("lanes", { project_id: garden.id })).map((lane) => lane.name);
      return names.indexOf("Waiting") === before - 1;
    });
  });

  await step("imports an export file", async () => {
    const project = await projectByKey("JP");
    const file = join(data, "japanese.json");
    writeFileSync(file, await ok("export_project_json", { project_id: project.id }));
    await ok("update_project", { project: { ...project, name: "Renamed since the export" } });
    await page.goto(`${base}/#/settings`);
    await page.click("#import");
    await page.setInputFiles("#import-file", file);
    await page.click("button[type=submit]:has-text('Import')");
    // Merge puts the file's version back over the same project.
    await eventually("the file's name is back", async () => (await projectByKey("JP")).name === project.name);
  });

  await step("notes that look like the renderer's own markers still show", async () => {
    await ok("update_task", { task: { ...(await taskOf("OB", 2)), notes: "`\u00000\u0000` and **bold**" } });
    await page.goto(`${base}/#/p/OB/board/2`);
    await page.waitForSelector("#panel-notes-view strong", { timeout: 5000 });
  });

  await step("Next Up shows the next items across projects, as customized for every device", async () => {
    await page.goto(`${base}/#/next`);
    await page.waitForSelector("#next-up .next-up-project");
    const projects = await page.locator("#next-up .next-up-project").count();
    if (projects < 3) throw new Error(`Next Up shows ${projects} projects`);
    await page.click("#next-up-customize");
    // An explicit choice of no project can't be saved (an empty list means every project).
    await page.uncheck("#next-up-all-projects");
    for (const box of await page.locator("input[data-project]").all()) await box.uncheck();
    if (!(await page.isDisabled("button[type=submit]:has-text('Save')"))) throw new Error("Saved a choice of no projects");
    await page.check("#next-up-all-projects");
    await page.uncheck("#next-up-kind-todo");
    await page.fill("#next-up-per-lane", "1");
    await page.click("button[type=submit]:has-text('Save')");
    await eventually("saved on the server", async () => {
      const settings = await ok("next_up_settings");
      return settings.statuses.join() === "doing" && settings.per_lane === 1;
    });
    await page.waitForFunction(() => [...document.querySelectorAll("#next-up .list-row")].length > 0 &&
      [...document.querySelectorAll("#next-up .next-up-project")].every((card) => card.querySelectorAll(".list-row").length <= 2));
    const shown = await ok("next_up");
    if (shown.some((lane) => lane.tasks.length > 1)) throw new Error("More than one item per lane");
    // Clicking an item opens it on its project's board.
    await page.click("#next-up .list-row >> nth=0");
    await page.waitForSelector("#panel-title");
    await ok("set_next_up_settings", { settings: { project_ids: [], statuses: ["doing", "todo"], hidden_lane_ids: [], per_lane: 3, assignee_ids: [] } });
  });

  await step("adds a person", async () => {
    await page.goto(`${base}/#/people`);
    await page.click("#add-person");
    await page.fill("#person-name", "Dana");
    await page.click("button[type=submit]:has-text('Add')");
    await page.waitForSelector("#people .manage-row:has-text('Dana')");
  });

  await step("searches with Ctrl K", async () => {
    await page.keyboard.press("Control+k");
    await page.fill("#palette-input", "anki");
    await page.waitForSelector("#palette-results .menu-item:has-text('Anki')");
    await page.keyboard.press("Enter");
    await page.waitForSelector("#panel-title");
    if (!(await page.inputValue("#panel-title")).includes("Anki")) throw new Error("Search didn't open the item");
  });

  await step("on a phone, the sidebar puts itself away", async () => {
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const small = await phone.newPage();
    watch(small, "phone");
    await small.goto(`${base}/#token=${appToken}`);
    await small.waitForSelector("#home-greeting");
    await small.click("button[aria-label='Projects']");
    await small.waitForSelector(".sidebar", { state: "visible" });
    await small.click("#nav-home");
    await small.waitForSelector(".sidebar", { state: "hidden" });
    await small.click("button[aria-label='Projects']");
    await small.click(".scrim", { position: { x: 370, y: 400 } });
    await small.waitForSelector(".sidebar", { state: "hidden" });
    await phone.close();
  });

  const wall = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const kiosk = await wall.newPage();
  watch(kiosk, "kiosk");
  await step("the kiosk shows lanes with a read-only token, and follows changes", async () => {
    await kiosk.goto(`${base}/#kiosk=OB&token=${viewToken}`);
    await kiosk.waitForSelector("#kiosk-title:has-text('OpenBoard App')");
    if (kiosk.url().includes("token=")) throw new Error("The token stayed in the address");
    if (await kiosk.locator(".lane[aria-label='Backlog']").count()) throw new Error("Backlog shows without backlog=1");
    await ok("update_task", { task: { ...(await taskOf("OB", 1)), title: "Shown on the wall" } });
    await kiosk.waitForSelector(".task-card:has-text('Shown on the wall')", { timeout: 3000 });
    const refused = await call("delete_task", { id: (await taskOf("OB", 1)).id }, viewToken);
    if (!refused.error) throw new Error("A view token could delete");
  });

  await step("the kiosk shows Next Up", async () => {
    await kiosk.goto(`${base}/#kiosk=next`);
    await kiosk.waitForSelector("#kiosk-title:has-text('Next Up')");
    await kiosk.waitForSelector(".kiosk-next-up .task-card");
    await kiosk.screenshot({ path: join(shots, "kiosk-next-up.png") });
  });

  await step("a view token opened while the server was out of reach still ends up in the kiosk", async () => {
    const screen = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page2 = await screen.newPage();
    watch(page2, "late kiosk");
    let first = true;
    await page2.route("**/api/v1/info", (route) => {
      if (first) { first = false; return route.abort(); }
      return route.continue();
    });
    await page2.goto(`${base}/#token=${viewToken}`);
    await page2.waitForSelector("text=Pick what this screen shows", { timeout: 10000 });
    await screen.close();
  });

  await step("screenshots in light and dark", async () => {
    for (const scheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: scheme });
      await kiosk.emulateMedia({ colorScheme: scheme });
      const shoot = async (hash, wait, name) => {
        await page.goto(`${base}/${hash}`);
        await page.waitForSelector(wait);
        await page.waitForTimeout(150);
        await page.screenshot({ path: join(shots, `${name}-${scheme}.png`) });
      };
      await shoot("#/", "#home-greeting", "home");
      await shoot("#/p/OB/board", "#board", "board");
      await shoot("#/p/OB/board/1", "#panel-title", "panel");
      await shoot("#/p/OB/list", "#list", "list");
      await shoot("#/p/OB/overview", "#overview-progress", "overview");
      await shoot("#/p/OB/modules", ".tile", "modules");
      await shoot("#/p/OB/labels", ".manage-row", "labels");
      await shoot("#/p/OB/settings", "#add-lane", "project-settings");
      await shoot("#/people", "#people", "people");
      await shoot("#/next", "#next-up", "next-up");
      await shoot("#/settings", "#theme", "settings");
      await page.keyboard.press("Control+k");
      await page.fill("#palette-input", "board");
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(shots, `palette-${scheme}.png`) });
      await page.keyboard.press("Escape");
      await kiosk.waitForTimeout(150);
      await kiosk.screenshot({ path: join(shots, `kiosk-${scheme}.png`) });
    }
  });

  if (errors.length) throw new Error(`The page logged errors:\n${errors.join("\n")}`);
  console.log(`\n${passed} checks passed. Screenshots: ${shots}`);
} finally {
  await browser.close();
  server.kill();
  rmSync(data, { recursive: true, force: true });
}
