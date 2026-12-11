// OpenBoard on the web. The server serves this page on its app API port, so it is as private as the
// API (inside Pangolin), and it uses that API with a token kept in this browser.
//
// Where you are lives in the address (`#/p/WEB/board/12`), so reloading or sharing a link keeps it.
// `#kiosk=WEB` shows one project's lanes on a wall screen (kiosk.js).

import { Api, ApiError } from "./api.js";
import { Board, emptyFilters, filterCount, within } from "./board.js";
import { h, icon, projectIcon, showMenu, closeMenu, hasLayer, toast, emptyState } from "./ui.js";
import * as pages from "./pages.js";
import { Panel } from "./panel.js";
import * as dialogs from "./dialogs.js";
import { startKiosk } from "./kiosk.js";
import { nextUpPage } from "./nextup.js";

const TOKEN_KEY = "openboard.token";
const THEME_KEY = "openboard.theme";
const VIEW_KEY = "openboard.views";

export const app = {
  api: null,
  board: null,
  info: null,
  route: { page: "home" },
  filters: new Map(),
  panel: null,
  sidebarOpen: false,
  kiosk: false,

  go(hash) {
    if (location.hash !== hash) location.hash = hash;
    else render();
  },

  /** The address of a project page, with a work item open in the panel if `task` is given. */
  projectHash(project, tab, task) {
    return `#/p/${encodeURIComponent(project.key)}/${tab ?? app.viewOf(project.id)}${task ? `/${task.number}` : ""}`;
  },

  openTask(task) {
    const project = app.board.project(task.project_id);
    if (!project) return;
    const tab = app.route.page === "project" && app.route.key === project.key && ["board", "list"].includes(app.route.tab) ? app.route.tab : app.viewOf(project.id);
    app.go(app.projectHash(project, tab, task));
  },

  closeTask() {
    if (app.route.page !== "project") return;
    const project = app.board.projectByKey(app.route.key);
    if (project) app.go(app.projectHash(project, app.route.tab));
  },

  /** Board or List, as last used for the project. */
  viewOf(projectId) {
    return readJson(VIEW_KEY, {})[projectId] ?? "board";
  },

  setView(projectId, view) {
    const views = readJson(VIEW_KEY, {});
    views[projectId] = view;
    localStorage.setItem(VIEW_KEY, JSON.stringify(views));
  },

  filtersOf(projectId) {
    return app.filters.get(projectId) ?? emptyFilters();
  },

  setFilters(projectId, filters) {
    app.filters.set(projectId, filters);
    render();
  },

  get theme() {
    return localStorage.getItem(THEME_KEY) ?? "auto";
  },

  setTheme(theme) {
    localStorage.setItem(THEME_KEY, theme);
    applyTheme();
  },

  signOut() {
    app.board?.stop();
    localStorage.removeItem(TOKEN_KEY);
    location.hash = "";
    location.reload();
  },

  render: () => render(),
};

function readJson(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

// Theme: the system's light or dark look, unless Settings picks one.
const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
function applyTheme() {
  const theme = app.theme;
  const dark = theme === "dark" || (theme === "auto" && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}
darkQuery.addEventListener("change", applyTheme);
applyTheme();

// The address

function parseRoute() {
  const hash = location.hash.replace(/^#/, "");
  const params = new URLSearchParams(hash.includes("=") && !hash.startsWith("/") ? hash : "");
  if (params.has("kiosk")) return { page: "kiosk", keys: params.get("kiosk").split(",").filter(Boolean), params };
  const parts = hash.replace(/^\//, "").split("/").filter(Boolean).map(decodeURIComponent);
  switch (parts[0]) {
    case "p": {
      const tab = parts[2] ?? "";
      const known = ["overview", "board", "list", "modules", "labels", "settings", "archived"];
      return { page: "project", key: parts[1], tab: known.includes(tab) ? tab : "", task: parts[3] ? Number(parts[3]) : null };
    }
    case "kiosk":
      return { page: "kiosk", keys: (parts[1] ?? "").split(",").filter(Boolean), params: new URLSearchParams() };
    case "next":
      return { page: "next-up" };
    case "people":
      return { page: "people" };
    case "archived":
      return { page: "archived-projects" };
    case "settings":
      return { page: "settings" };
    case "new-project":
      return { page: "new-project" };
    default:
      return { page: "home" };
  }
}

/** A token can come in the address once (`#token=obt_…`), for setting up a kiosk; it is kept and removed. */
function takeTokenFromAddress() {
  const hash = location.hash.replace(/^#/, "");
  if (!hash.includes("token=")) return;
  const params = new URLSearchParams(hash.startsWith("/") ? hash.slice(hash.indexOf("?") + 1) : hash);
  const token = params.get("token");
  if (token) localStorage.setItem(TOKEN_KEY, token.trim());
  params.delete("token");
  const rest = params.toString().replace(/%2C/gi, ",");
  history.replaceState(null, "", `${location.pathname}${rest ? `#${rest}` : ""}`);
}

// Rendering

const root = document.getElementById("app");

// A rebuild while a button is held would take away the element being clicked: leaving a field
// saves it on mousedown, and the click lands on mouseup. Rebuilds wait for the button to come up
// (the click runs first, on the page it was aimed at).
let pointerDown = false;
let renderWaiting = false;
document.addEventListener("pointerdown", () => { pointerDown = true; }, true);
function released() {
  pointerDown = false;
  if (renderWaiting) {
    renderWaiting = false;
    setTimeout(render, 0);
  }
}
for (const type of ["pointerup", "pointercancel", "dragend"]) document.addEventListener(type, released, true);
window.addEventListener("blur", released);

function render() {
  if (!app.board || app.kiosk) return;
  if (pointerDown) {
    renderWaiting = true;
    return;
  }
  app.route = parseRoute();
  if (app.route.page === "kiosk") return;
  const state = app.board.state;

  // A work item open in the address: the panel shows it.
  let selected = null;
  let project = null;
  if (app.route.page === "project") {
    project = app.board.projectByKey(app.route.key);
    if (project && !app.route.tab) {
      history.replaceState(null, "", app.projectHash(project, app.viewOf(project.id)));
      app.route = parseRoute();
    }
    if (project && app.route.task) {
      selected = app.board.dataOf(project.id).tasks.find((task) => task.number === app.route.task) ?? null;
    }
    if (project) {
      // Saved filters lose what was deleted since they were picked.
      const saved = app.filtersOf(project.id);
      const kept = within(saved, app.board.dataOf(project.id), state.assignees);
      if (filterCount(kept) !== filterCount(saved)) app.filters.set(project.id, kept);
    }
  }

  // Keep typing, focus, and scroll positions through the rebuild.
  const active = document.activeElement;
  const typingInPanel = app.panel?.element.contains(active) && active.matches("textarea");
  const focus = active?.id ? { id: active.id, start: active.selectionStart, end: active.selectionEnd } : null;
  const scrolls = new Map([...root.querySelectorAll("[data-scroll]")].map((node) => [node.dataset.scroll, [node.scrollLeft, node.scrollTop]]));

  if (!app.panel) app.panel = new Panel(app);
  let panelElement = null;
  if (selected) {
    if (typingInPanel && app.panel.taskId === selected.id) {
      app.panel.stale = true;
      panelElement = app.panel.element;
    } else {
      panelElement = app.panel.show(selected);
    }
  } else {
    app.panel.hide();
  }

  const old = root.querySelector(":scope > .shell");
  const keepPanel = Boolean(app.panel.stale && panelElement && old?.contains(panelElement));
  const shell = h(
    "div",
    { class: ["shell", panelElement && "with-panel", app.sidebarOpen && "sidebar-open"] },
    sidebar(state),
    h("main", { class: "main" }, connectionBar(state), page(state, project, selected)),
    app.sidebarOpen ? h("div", { class: "scrim", "aria-hidden": "true", onclick: closeSidebar }) : null,
    keepPanel ? null : panelElement,
  );
  applyProjectTheme(project);

  if (keepPanel) {
    // Replace everything but the panel, so the field being typed in keeps its focus.
    const [newSidebar, newMain] = shell.children;
    old.querySelector(":scope > .sidebar").replaceWith(newSidebar);
    old.querySelector(":scope > .main").replaceWith(newMain);
    old.className = shell.className;
  } else {
    root.replaceChildren(shell);
  }

  for (const node of root.querySelectorAll("[data-scroll]")) {
    const saved = scrolls.get(node.dataset.scroll);
    if (saved) [node.scrollLeft, node.scrollTop] = saved;
  }
  if (focus && document.activeElement !== active) {
    const again = document.getElementById(focus.id);
    if (again) {
      again.focus({ preventScroll: true });
      if (typeof focus.start === "number" && "setSelectionRange" in again) {
        try { again.setSelectionRange(focus.start, focus.end); } catch { /* not a text field */ }
      }
    }
  }
  document.title = selected ? `${app.board.identifier(selected)} ${selected.title}` : project ? `${project.name} · OpenBoard` : "OpenBoard";
  if (state.error) {
    toast(state.error);
    app.board.clearError();
  }
}

/** The project's theme colors tint the page, gently, like the desktop's themes. */
function applyProjectTheme(project) {
  const colors = project?.theme_colors ?? [];
  const style = document.documentElement.style;
  if (!project || colors.length === 0) {
    style.removeProperty("--page-bg");
    style.removeProperty("--sidebar-bg");
    return;
  }
  const strength = Math.round(6 + (project.theme_intensity ?? 50) / 10);
  const first = colors[0];
  const second = colors[1] ?? colors[0];
  style.setProperty("--page-bg", `linear-gradient(135deg, color-mix(in srgb, ${first} ${strength}%, var(--bg)), color-mix(in srgb, ${second} ${strength}%, var(--bg)))`);
  style.setProperty("--sidebar-bg", `color-mix(in srgb, ${first} ${Math.round(strength / 2)}%, transparent)`);
}

function connectionBar(state) {
  if (state.connection === "connected" || state.connection === "connecting") return null;
  const refused = state.connection === "refused";
  return h(
    "div",
    { class: "connection-bar", role: "alert" },
    h("span", { class: "grow" }, refused ? "The server refused this browser's token." : "Can't reach the server. Check that Pangolin is connected. Changes wait until it's back."),
    refused ? h("button", { class: "button small", onclick: () => app.signOut() }, "Change Token") : h("button", { class: "button small", onclick: () => app.board.refresh() }, "Try Again"),
  );
}

/** On a narrow screen the sidebar covers the page; picking anything there, even the page already
 *  showing, or tapping beside it, puts it away. */
function closeSidebar() {
  if (!app.sidebarOpen) return;
  app.sidebarOpen = false;
  render();
}

function sidebar(state) {
  const route = app.route;
  const row = (label, iconNode, hash, selected, extra = {}) =>
    h(
      "a",
      { class: ["nav-row", selected && "selected", extra.sub && "sub"], href: hash, id: extra.id, onclick: closeSidebar },
      iconNode,
      h("span", { class: "ellipsis" }, label),
      extra.after ?? null,
    );

  const projects = state.projects.map((project, index) => {
    const open = app.board.dataOf(project.id).tasks.filter((task) => task.status !== "done").length;
    const here = route.page === "project" && route.key === project.key;
    const more = h(
      "button",
      {
        class: "icon-button small more",
        type: "button",
        "aria-label": `${project.name} menu`,
        onclick: (event) => {
          event.preventDefault();
          event.stopPropagation();
          dialogs.projectMenu(event.currentTarget, project, index);
        },
      },
      icon("more"),
    );
    const items = [row(project.name, projectIcon(project), app.projectHash(project), here && !["settings", "archived"].includes(route.tab), { after: [more, h("span", { class: "count" }, open || "")] })];
    if (here) {
      const pins = app.board.dataOf(project.id).pins;
      for (const pin of pins) {
        const data = app.board.dataOf(project.id);
        if (pin.kind === "task") {
          const task = data.tasks.find((item) => item.id === pin.item_id);
          if (task) items.push(row(task.title, icon("pin"), app.projectHash(project, route.tab, task), route.task === task.number, { sub: true }));
        } else if (pin.kind === "module") {
          const module = data.modules.find((item) => item.id === pin.item_id);
          if (module) items.push(h("a", { class: "nav-row sub", href: app.projectHash(project, app.viewOf(project.id)), onclick: () => app.setFilters(project.id, { ...app.filtersOf(project.id), modules: [module.id] }) }, icon("module"), h("span", { class: "ellipsis" }, module.name)));
        }
      }
    }
    return items;
  });

  return h(
    "nav",
    { class: "sidebar", "aria-label": "Projects" },
    h(
      "div",
      { class: "sidebar-head" },
      h("div", { class: "brand" }, h("img", { src: "icon.svg", alt: "" }), "OpenBoard"),
      h("button", { class: "icon-button", type: "button", title: "New work item (C)", "aria-label": "New work item", id: "sidebar-new-task", onclick: () => dialogs.newTask() }, icon("plus")),
    ),
    h("button", { class: "sidebar-search", type: "button", id: "sidebar-search", onclick: () => dialogs.palette() }, icon("search"), "Search", h("kbd", null, navigator.platform.includes("Mac") ? "⌘K" : "Ctrl K")),
    h(
      "div",
      { class: "sidebar-scroll", "data-scroll": "sidebar" },
      row("Home", icon("home"), "#/", route.page === "home", { id: "nav-home" }),
      row("Next Up", icon("next"), "#/next", route.page === "next-up", { id: "nav-next-up" }),
      h(
        "div",
        { class: "sidebar-section" },
        h("span", { class: "grow" }, "Projects"),
        h("button", { class: "icon-button small", type: "button", title: "New project", "aria-label": "New project", id: "new-project", onclick: () => dialogs.projectDialog(null) }, icon("plus")),
      ),
      projects,
      state.loaded && state.projects.length === 0 ? h("div", { class: "faint small", style: { padding: "4px 8px" } }, "No projects yet.") : null,
    ),
    h(
      "div",
      { class: "sidebar-foot" },
      row("People", icon("people"), "#/people", route.page === "people", { id: "nav-people" }),
      row("Archived", icon("archive"), "#/archived", route.page === "archived-projects", { id: "nav-archived" }),
      row("Settings", icon("gear"), "#/settings", route.page === "settings", { id: "nav-settings" }),
    ),
  );
}

function page(state, project, selected) {
  if (!state.loaded) return h("div", { class: "page-body" }, h("div", { class: "empty" }, "Loading…"));
  const route = app.route;
  switch (route.page) {
    case "next-up":
      return nextUpPage();
    case "people":
      return pages.peoplePage();
    case "archived-projects":
      return pages.archivedProjectsPage();
    case "settings":
      return pages.settingsPage();
    case "project":
      if (!project) {
        return h("div", { class: "page-body" }, emptyState("folder", "This project isn't here", "It was archived, deleted, or its key changed.", h("a", { class: "button", href: "#/" }, "Go Home")));
      }
      return pages.projectPage(project, route.tab, selected);
    default:
      return pages.homePage();
  }
}

// Keys

function typing(target) {
  return target instanceof HTMLElement && (target.isContentEditable || target.matches("input, textarea, select"));
}

document.addEventListener("keydown", (event) => {
  if (!app.board || app.route.page === "kiosk") return;
  const command = event.metaKey || event.ctrlKey;
  if (command && event.key.toLowerCase() === "k") {
    event.preventDefault();
    dialogs.palette();
    return;
  }
  if (hasLayer() || typing(event.target) || command || event.altKey) {
    if (event.altKey && !command && /^Digit[1-9]$/.test(event.code) && !hasLayer()) {
      const project = app.board.state.projects[Number(event.code.slice(5)) - 1];
      if (project) { event.preventDefault(); app.go(app.projectHash(project)); }
    }
    return;
  }
  switch (event.key) {
    case "c":
    case "n":
      event.preventDefault();
      dialogs.newTask();
      break;
    case "/":
      event.preventDefault();
      dialogs.palette();
      break;
    case "?":
      dialogs.shortcuts();
      break;
    case "Escape":
      if (app.route.task) app.closeTask();
      break;
    case "b":
    case "l": {
      const project = app.route.page === "project" && app.board.projectByKey(app.route.key);
      if (project) {
        const view = event.key === "b" ? "board" : "list";
        app.setView(project.id, view);
        app.go(app.projectHash(project, view));
      }
      break;
    }
    default:
  }
});

// Leaving the page sends typing that is still waiting for its pause, and asks first while edits
// are on their way, so closing a tab right after typing loses nothing.
window.addEventListener("beforeunload", (event) => {
  if (!app.board || app.kiosk) return;
  const dirty = app.panel?.dirty ?? false;
  const id = app.panel?.taskId;
  app.panel?.saveAll();
  // The queue may be busy with a load, and the page can close before the save's turn comes, so the
  // item as it is now (typing included) goes straight out too, in a request that outlives the page.
  // Not while an older copy of the same item is on its way: that one could land after it and put the
  // old text back. Then the queue keeps the order, and the browser asks before leaving.
  const task = dirty && id && app.board.savingTask !== id ? app.board.task(id) : null;
  if (task) app.api.request("/api/v1/call/update_task", { task }).catch(() => {});
  if (dirty || app.board.pending > 0) {
    event.preventDefault();
    event.returnValue = "";
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") app.panel?.saveAll();
});

window.addEventListener("hashchange", () => {
  closeMenu();
  render();
});

// Start

async function start() {
  takeTokenFromAddress();
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token) {
    connectScreen();
    return;
  }
  app.api = new Api(token);
  try {
    app.info = await app.api.info();
  } catch (error) {
    if (error instanceof ApiError && error.kind === "refused") {
      localStorage.removeItem(TOKEN_KEY);
      connectScreen(error.message);
      return;
    }
    // Unreachable for now: start anyway; the connection bar says so and it loads when it can.
  }
  app.board = new Board(app.api);
  const route = parseRoute();
  if (route.page === "kiosk" || app.info?.token?.scope === "view") {
    app.kiosk = true;
    startKiosk(app, route.page === "kiosk" ? route : { keys: [], params: new URLSearchParams() }, root);
    return;
  }
  app.board.subscribe((state) => {
    // Started while the server was out of reach, the page couldn't tell a view token from an app
    // token; once a load says it is a view token, start again as the kiosk.
    if (state.scope === "view") {
      location.reload();
      return;
    }
    render();
  });
  app.board.start();
  render();
}

function connectScreen(problem) {
  const input = h("input", { class: "input mono", id: "token", type: "password", placeholder: "obt_…", autocomplete: "off", spellcheck: "false", required: true, autofocus: true });
  const message = h("div", { class: "error-text", role: "alert" }, problem ?? "");
  const button = h("button", { class: "button primary", type: "submit" }, "Connect");
  root.replaceChildren(
    h(
      "div",
      { class: "connect" },
      h(
        "form",
        {
          class: "card",
          onsubmit: async (event) => {
            event.preventDefault();
            const token = input.value.trim();
            if (!token) return;
            button.disabled = true;
            message.textContent = "";
            try {
              await new Api(token).info();
              localStorage.setItem(TOKEN_KEY, token);
              location.reload();
            } catch (error) {
              message.textContent = error.message;
              button.disabled = false;
            }
          },
        },
        h("div", { class: "brand" }, h("img", { src: "icon.svg", alt: "" }), "OpenBoard"),
        h("p", { class: "muted", style: { margin: 0 } }, "Enter a token for this browser. Make one in the server's console: ", h("code", null, 'openboard-server token create "Browser"'), ". For a wall screen, a ", h("code", null, "--scope view"), " token can only read."),
        h("label", { class: "field" }, h("span", null, "Token"), input),
        message,
        h("div", { class: "row" }, h("span", { class: "grow faint small" }, `Server: ${location.host}`), button),
      ),
    ),
  );
  input.focus();
}

start();
