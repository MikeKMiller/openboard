// Kiosk: a wall screen showing one project's lanes, kept up to date by the server's events, with
// nothing to click. `#kiosk=WEB` shows WEB; `#kiosk=WEB,OB` takes turns every 30 seconds
// (`&every=60` to change it); `&backlog=1` adds the Backlog lane. A `view` token (it can only read)
// is enough, and the first visit can carry it once: `#kiosk=WEB&token=obt_…`.

import { nextUpKiosk } from "./nextup.js";
import { h, icon, statusIcon, priorityIcon, kindIcon, dot, chip, avatar, projectIcon, formatDue, isOverdue } from "./ui.js";

const NEXT_UP = { next: true };

export function startKiosk(app, route, root) {
  const board = app.board;
  const params = route.params;
  const showBacklog = params.get("backlog") === "1";
  const every = Math.max(5, Number(params.get("every")) || 30) * 1000;
  let turn = 0;

  const clock = h("span", { class: "clock" });
  const tick = () => {
    clock.textContent = new Date().toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
  };

  // What takes turns on the screen: projects by key, and "next" for Next Up.
  const projectsShown = () =>
    // Lowercase only: project keys are upper case, so a project keyed NEXT stays reachable as NEXT.
    route.keys.map((key) => (key === "next" ? NEXT_UP : board.projectByKey(key))).filter(Boolean);

  const render = () => {
    const state = board.state;
    tick();
    if (!state.loaded) {
      root.replaceChildren(h("div", { class: "kiosk" }, h("div", { class: "empty" }, "Loading…")));
      return;
    }
    const shown = projectsShown();
    if (shown.length === 0) {
      root.replaceChildren(picker(state, route.keys));
      return;
    }
    const project = shown[turn % shown.length];
    if (project === NEXT_UP) {
      const stale = state.connection !== "connected" && state.connection !== "connecting";
      root.replaceChildren(
        h("div", { class: "kiosk", id: "kiosk" },
          h("div", { class: "kiosk-head" },
            icon("next", { class: "kiosk-icon" }),
            h("h1", { id: "kiosk-title" }, "Next Up"),
            stale ? h("span", { class: "stale" }, state.connection === "refused" ? "Token refused" : "Reconnecting…") : null,
            shown.length > 1 ? h("span", { class: "faint" }, `${(turn % shown.length) + 1} of ${shown.length}`) : null,
            clock),
          nextUpKiosk(board)));
      fitCards();
      return;
    }
    const data = board.dataOf(project.id);
    const lanes = data.lanes.filter((lane) => showBacklog || lane.status !== "backlog");
    const stale = state.connection !== "connected" && state.connection !== "connecting";
    const colors = project.theme_colors ?? [];
    const background = colors.length
      ? `linear-gradient(135deg, color-mix(in srgb, ${colors[0]} 12%, var(--bg)), color-mix(in srgb, ${colors[1] ?? colors[0]} 12%, var(--bg)))`
      : null;

    root.replaceChildren(
      h("div", { class: "kiosk", style: background ? { background } : null, id: "kiosk" },
        h("div", { class: "kiosk-head" },
          projectIcon(project, true),
          h("h1", { id: "kiosk-title" }, project.name),
          stale ? h("span", { class: "stale" }, state.connection === "refused" ? "Token refused" : "Reconnecting…") : null,
          shown.length > 1 ? h("span", { class: "faint" }, `${(turn % shown.length) + 1} of ${shown.length}`) : null,
          clock),
        h("div", { class: "kiosk-lanes" }, lanes.map((lane) => {
          const tasks = board.laneTasks(project.id, lane.id);
          const cards = h("div", { class: "lane-cards" }, tasks.map((task) => card(board, project, data, task)));
          return h("section", { class: "lane", "aria-label": lane.name },
            h("div", { class: "lane-head" }, statusIcon(lane.status), h("span", { class: "ellipsis" }, lane.name), h("span", { class: "count" }, String(tasks.length))),
            cards);
        }))),
    );
    fitCards();
  };

  // Cards that don't fit give way to a count, so nothing is cut in half.
  const fitCards = () => {
    requestAnimationFrame(() => {
      for (const cards of root.querySelectorAll(".kiosk .lane-cards")) {
        const bottom = cards.getBoundingClientRect().bottom;
        const all = [...cards.children];
        const hidden = all.filter((node) => node.getBoundingClientRect().bottom > bottom - 28);
        if (hidden.length === 0) continue;
        // Count only work items (Next Up mixes in lane names), and drop a lane name left with no item under it.
        const extra = hidden.filter((node) => node.classList.contains("task-card")).length;
        hidden.forEach((node) => node.remove());
        while (cards.lastElementChild && !cards.lastElementChild.classList.contains("task-card")) cards.lastElementChild.remove();
        if (extra) cards.append(h("div", { class: "more-cards" }, `+${extra} more`));
      }
    });
  };

  board.subscribe(render);
  board.start();
  render();
  setInterval(tick, 15000);
  setInterval(() => {
    if (projectsShown().length > 1) {
      turn += 1;
      render();
    }
  }, every);
  window.addEventListener("resize", () => render());
  window.addEventListener("hashchange", () => location.reload());
  keepAwake();
}

function card(board, project, data, task) {
  const labels = data.labels.filter((label) => task.label_ids.includes(label.id));
  const person = board.assignee(task.assignee_id);
  return h("article", { class: "task-card" },
    h("div", { class: "row", style: { gap: "6px" } }, kindIcon(task.kind), h("span", { class: "task-id grow" }, `${project.key}-${task.number}`), priorityIcon(task.priority)),
    h("div", { class: "card-title" }, task.title),
    labels.length || task.due_date || person
      ? h("div", { class: "meta" },
        labels.map((label) => chip([dot(label.color), label.name])),
        task.due_date ? chip([icon("calendar"), formatDue(task.due_date)], { class: isOverdue(task) && "overdue" }) : null,
        avatar(person, 26))
      : null);
}

/** Without a project in the address (or with one that isn't there), pick one. */
function picker(state, keys) {
  return h("div", { class: "kiosk", style: { cursor: "auto" } },
    h("div", { class: "kiosk-head" }, h("h1", null, "Kiosk")),
    h("div", { class: "card card-pad column", style: { maxWidth: "560px" } },
      keys.length ? h("div", { class: "error-text" }, `No project with the key ${keys.join(", ")}.`) : null,
      h("div", { class: "muted" }, "Pick what this screen shows."),
      h("a", { class: "nav-row", href: "#kiosk=next" }, icon("next"), h("span", { class: "grow" }, "Next Up"), h("span", { class: "faint small" }, "across projects")),
      state.projects.map((project) => h("a", { class: "nav-row", href: `#kiosk=${encodeURIComponent(project.key)}` }, projectIcon(project), h("span", { class: "grow" }, project.name), h("span", { class: "faint small" }, project.key)))));
}

/** Keeps the screen on while the page shows, where the browser allows it. */
async function keepAwake() {
  if (!("wakeLock" in navigator)) return;
  const request = async () => {
    try {
      await navigator.wakeLock.request("screen");
    } catch {
      // Not allowed here (no HTTPS, or the page is hidden).
    }
  };
  await request();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") request();
  });
}
