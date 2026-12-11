// The pages: Home; a project's Overview, Board, List, Modules, Labels, Settings, and archived items;
// People and Agents; archived projects; and Settings.

import { app } from "./main.js";
import { matches, filterCount, emptyFilters, UNASSIGNED } from "./board.js";
import {
  h, icon, statusIcon, priorityIcon, kindIcon, dot, chip, avatar, projectIcon, showMenu, confirmDialog, toast, emptyState, select,
  STATUS, PRIORITIES, PRIORITY_TITLES, KINDS, KIND_TITLES, isOverdue, formatDue, daysFromToday, today, formatTime,
} from "./ui.js";
import * as dialogs from "./dialogs.js";

const board = () => app.board;

// Home

export function homePage() {
  const state = board().state;
  if (state.projects.length === 0) {
    // The menu button stays, so a phone can still reach Settings (import) and Archived.
    return h("div", { class: "page-body" },
      h("div", { class: "page-pad" }, head(h("h1", null, "OpenBoard"))),
      emptyState("folder", "No projects yet", "Make a project to start planning, or import an export file in Settings.",
        h("button", { class: "button primary", id: "home-new-project", onclick: () => dialogs.projectDialog(null) }, icon("plus"), "New Project")));
  }
  const tasks = Object.values(state.data).flatMap((data) => data.tasks);
  const open = tasks.filter((task) => task.status !== "done");
  const overdue = open.filter((task) => task.due_date && task.due_date < today()).sort(byDue);
  const horizon = daysFromToday(7);
  const week = open.filter((task) => task.due_date && task.due_date >= today() && task.due_date <= horizon).sort(byDue);
  const doing = open.filter((task) => task.status === "doing");
  const now = new Date();
  const hour = now.getHours();
  const greeting = hour < 5 ? "Good evening" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  return h(
    "div",
    { class: "page-body", "data-scroll": "home" },
    h(
      "div",
      { class: "page-pad column", style: { gap: "20px" } },
      head(h("div", { class: "column", style: { gap: "2px" } }, h("h1", { id: "home-greeting" }, greeting), h("div", { class: "muted" }, now.toLocaleDateString(undefined, { dateStyle: "full" })))),
      h("div", { class: "grid-2" },
        taskCard("Overdue", overdue.slice(0, 8), "Nothing overdue.", "home-overdue"),
        taskCard("Due this week", week.slice(0, 8), "Nothing due this week.", "home-due-week")),
      taskCard("In progress", doing.slice(0, 12), "Nothing in progress.", "home-in-progress"),
      h("div", { class: "card card-pad column", id: "home-projects" },
        h("h2", null, "Projects"),
        h("div", { class: "tiles" }, state.projects.map((project) => projectTile(project)))),
    ),
  );
}

function head(...content) {
  return h("div", { class: "row" },
    h("button", { class: "icon-button narrow-only", type: "button", "aria-label": "Projects", onclick: () => { app.sidebarOpen = true; app.render(); } }, icon("menu")),
    content);
}

function byDue(a, b) {
  return a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : 0;
}

function projectTile(project) {
  const tasks = board().dataOf(project.id).tasks;
  const done = tasks.filter((task) => task.status === "done").length;
  const doing = tasks.filter((task) => task.status === "doing").length;
  const share = tasks.length ? Math.round((done / tasks.length) * 100) : 0;
  return h(
    "a",
    { class: "card tile", href: app.projectHash(project), style: { color: "inherit", textDecoration: "none" } },
    h("div", { class: "row" }, projectIcon(project), h("strong", { class: "grow ellipsis" }, project.name), h("span", { class: "faint small" }, project.key)),
    h("div", { class: "muted small" }, `${tasks.length - done} open · ${doing} in progress`),
    h("div", { class: "progress", title: `${share}% done` }, h("div", { style: { width: `${share}%` } })),
  );
}

/** A card listing work items across projects, each opening its project with the item. */
function taskCard(title, tasks, empty, id) {
  return h(
    "div",
    { class: "card card-pad column", id },
    h("h2", null, title),
    tasks.length === 0 ? h("div", { class: "faint" }, empty) : tasks.map((task) => taskRow(task, { project: true })),
  );
}

function taskRow(task, options = {}) {
  const b = board();
  const project = b.project(task.project_id);
  const selected = app.route.page === "project" && app.route.task === task.number && app.route.key === project?.key;
  return h(
    "div",
    { class: ["list-row", selected && "selected"], role: "button", tabindex: "0", onclick: () => app.openTask(task), onkeydown: (event) => { if (event.key === "Enter") app.openTask(task); } },
    statusIcon(task.status),
    h("span", { class: "task-id" }, b.identifier(task)),
    h("span", { class: "grow ellipsis" }, task.title),
    task.due_date ? chip([icon("calendar"), formatDue(task.due_date)], { class: isOverdue(task) && "overdue" }) : null,
    options.project && project ? h("span", { class: "faint small ellipsis", style: { maxWidth: "140px" } }, project.name) : null,
    avatar(b.assignee(task.assignee_id), 20),
  );
}

// A project

export function projectPage(project, tab, selected) {
  const title = h(
    "div",
    { class: "title" },
    projectIcon(project, true),
    h("h1", { id: "project-title" }, project.name),
    h("span", { class: "key" }, project.key),
  );
  const tabs = [
    ["overview", "Overview"],
    ["board", "Board"],
    ["list", "List"],
    ["modules", "Modules"],
    ["labels", "Labels"],
  ];
  const more = h("button", {
    class: "icon-button", type: "button", "aria-label": "Project menu", id: "project-more",
    onclick: (event) => showMenu(event.currentTarget, [
      { label: "Project Settings", icon: icon("gear"), onclick: () => app.go(`#/p/${encodeURIComponent(project.key)}/settings`) },
      { label: "Archived Items", icon: icon("archive"), onclick: () => app.go(`#/p/${encodeURIComponent(project.key)}/archived`) },
      { label: "Open Kiosk View", icon: icon("monitor"), onclick: () => window.open(`${location.pathname}#kiosk=${encodeURIComponent(project.key)}`, "_blank", "noopener") },
      { label: "Export Project…", icon: icon("download"), onclick: () => exportProject(project) },
      "-",
      { label: "Archive Project", icon: icon("archive"), onclick: () => dialogs.archiveProject(project) },
    ], { alignRight: true }),
  }, icon("more"));

  const inTabs = tabs.some(([name]) => name === tab);
  const header = [
    h("div", { class: "page-head" },
      h("button", { class: "icon-button narrow-only", type: "button", "aria-label": "Projects", onclick: () => { app.sidebarOpen = true; app.render(); } }, icon("menu")),
      title,
      h("button", { class: "button primary", type: "button", id: "new-task", title: "New work item (C)", onclick: () => dialogs.newTask({ projectId: project.id }) }, icon("plus"), h("span", { class: "button-label" }, "New Work Item")),
      more),
    inTabs
      ? h("div", { class: "tabs", role: "tablist" }, tabs.map(([name, label]) =>
        h("a", { class: ["tab", name === tab && "selected"], role: "tab", href: `#/p/${encodeURIComponent(project.key)}/${name}`, id: `tab-${name}`, onclick: () => { if (name === "board" || name === "list") app.setView(project.id, name); } }, label)))
      : h("div", { class: "tabs" }, h("a", { class: "tab", href: app.projectHash(project) }, icon("back"), " Back to the board")),
  ];

  let body;
  switch (tab) {
    case "overview": body = overview(project); break;
    case "list": body = workItems(project, "list"); break;
    case "modules": body = modulesPage(project); break;
    case "labels": body = labelsPage(project); break;
    case "settings": body = projectSettings(project); break;
    case "archived": body = archivedItems(project); break;
    default: body = workItems(project, "board");
  }
  return [header, body];
}

function overview(project) {
  const data = board().dataOf(project.id);
  const tasks = data.tasks;
  const open = tasks.filter((task) => task.status !== "done");
  const due = open.filter((task) => task.due_date).sort(byDue);
  const overdue = due.filter((task) => task.due_date < today());
  const upcoming = due.filter((task) => task.due_date >= today() && task.due_date <= daysFromToday(7));
  const complete = tasks.filter((task) => task.status === "done").sort((a, b) => (b.completed_at ?? 0) - (a.completed_at ?? 0));
  const done = tasks.length - open.length;
  const share = tasks.length ? Math.round((done / tasks.length) * 100) : 0;

  const counts = ["backlog", "todo", "doing", "done"].map((status) => [status, tasks.filter((task) => task.status === status).length]);
  const work = h("div", { class: "column", style: { gap: "20px" } },
    h("div", { class: "card card-pad column", id: "overview-due-soon" },
      h("h2", null, "Due dates"),
      overdue.length ? [h("h3", { style: { color: "var(--danger)" } }, "Overdue"), overdue.slice(0, 6).map((task) => taskRow(task))] : null,
      upcoming.length ? [h("h3", null, "Next 7 days"), upcoming.slice(0, 6).map((task) => taskRow(task))] : null,
      !overdue.length && !upcoming.length ? h("div", { class: "faint" }, "Nothing due in the next 7 days.") : null),
    h("div", { class: "card card-pad column", id: "overview-recently-done" },
      h("h2", null, "Recently completed"),
      complete.length ? complete.slice(0, 5).map((task) => taskRow(task)) : h("div", { class: "faint" }, "No completed work yet.")));

  const summary = h("div", { class: "column", style: { gap: "16px" } },
    h("div", { class: "card card-pad column", id: "overview-progress" },
      h("div", { class: "row" }, h("h2", { class: "grow" }, "Progress"), h("strong", null, `${share}%`)),
      h("div", { class: "progress" }, h("div", { style: { width: `${share}%` } })),
      h("div", { class: "row wrap", style: { gap: "14px" } }, counts.map(([status, count]) => h("span", { class: "row", style: { gap: "5px" } }, statusIcon(status), h("span", { class: "muted" }, `${count} ${STATUS[status].title}`))))),
    data.modules.length ? h("div", { class: "card card-pad column", id: "overview-modules" },
      h("h2", null, "Modules"),
      data.modules.map((module) => moduleProgress(project, module, tasks))) : null,
    data.labels.length ? h("div", { class: "card card-pad column", id: "overview-labels" },
      h("h2", null, "Labels"),
      h("div", { class: "row wrap" }, data.labels.map((label) => chip([dot(label.color), label.name, h("span", { class: "faint" }, String(open.filter((task) => task.label_ids.includes(label.id)).length))], {
        onclick: () => showFiltered(project, { labels: [label.id] }),
      })))) : null);

  return h("div", { class: "page-body", "data-scroll": `overview-${project.id}` },
    h("div", { class: "page-pad column", style: { gap: "20px" } },
      project.notes.trim() ? h("div", { class: "muted", style: { whiteSpace: "pre-wrap" } }, project.notes) : null,
      h("div", { class: "overview" }, work, summary)));
}

function moduleProgress(project, module, tasks) {
  const inModule = tasks.filter((task) => task.module_id === module.id);
  const done = inModule.filter((task) => task.status === "done").length;
  const share = inModule.length ? Math.round((done / inModule.length) * 100) : 0;
  return h("div", { class: "list-row", role: "button", tabindex: "0", onclick: () => showFiltered(project, { modules: [module.id] }) },
    icon("module"),
    h("span", { class: "grow ellipsis" }, module.name),
    h("div", { class: "progress", style: { width: "90px" } }, h("div", { style: { width: `${share}%` } })),
    h("span", { class: "faint small", style: { width: "48px", textAlign: "right" } }, `${done}/${inModule.length}`));
}

function showFiltered(project, change) {
  app.filters.set(project.id, { ...emptyFilters(), ...change });
  app.go(app.projectHash(project, app.viewOf(project.id)));
}

// Board and List

function workItems(project, view) {
  const b = board();
  const data = b.dataOf(project.id);
  const filters = app.filtersOf(project.id);
  const shown = (task) => matches(filters, task);
  const count = filterCount(filters);

  const text = h("input", {
    class: "input", id: "filter-text", type: "search", placeholder: "Filter by text", value: filters.text, style: { width: "200px" }, "aria-label": "Filter by text",
    oninput: (event) => app.setFilters(project.id, { ...app.filtersOf(project.id), text: event.target.value }),
  });
  const toolbar = h("div", { class: "row", style: { padding: "12px 20px 0", gap: "8px" } },
    text,
    h("button", { class: "button", type: "button", id: "filters", onclick: (event) => filtersMenu(event.currentTarget, project) },
      icon("filter"), count ? `Filters · ${count}` : "Filters"),
    count || filters.text ? h("button", { class: "button", type: "button", id: "clear-filters", onclick: () => app.setFilters(project.id, emptyFilters()) }, "Clear") : null,
    h("span", { class: "grow" }),
    h("span", { class: "faint small" }, `${data.tasks.filter(shown).length} of ${data.tasks.length}`));

  if (data.lanes.length === 0) return [toolbar, h("div", { class: "page-body" }, emptyState("board", "No lanes", "Add lanes in Project Settings."))];
  const body = view === "list" ? listView(project, data, shown) : boardView(project, data, shown);
  return h("div", { class: "column", style: { flex: 1, minHeight: 0, gap: 0 } }, toolbar, body);
}

function filtersMenu(anchor, project) {
  const b = board();
  const data = b.dataOf(project.id);
  const filters = app.filtersOf(project.id);
  const toggle = (group, value) => () => {
    const now = app.filtersOf(project.id);
    const list = now[group].includes(value) ? now[group].filter((item) => item !== value) : [...now[group], value];
    app.setFilters(project.id, { ...now, [group]: list });
  };
  const item = (group, value, label, iconNode) => ({ label, icon: iconNode, checked: filters[group].includes(value), keepOpen: true, onclick: toggle(group, value) });
  const people = [...b.liveAssignees];
  showMenu(anchor, [
    { title: "Type" },
    ...KINDS.map((kind) => item("kinds", kind, KIND_TITLES[kind], kindIcon(kind))),
    { title: "Priority" },
    ...[...PRIORITIES].reverse().map((priority) => item("priorities", priority, PRIORITY_TITLES[priority], priorityIcon(priority))),
    ...(data.labels.length ? [{ title: "Labels" }, ...data.labels.map((label) => item("labels", label.id, label.name, dot(label.color)))] : []),
    ...(data.modules.length ? [{ title: "Module" }, ...data.modules.map((module) => item("modules", module.id, module.name, icon("module"))), item("modules", "", "No module", icon("close"))] : []),
    { title: "Assignee" },
    item("assignees", UNASSIGNED, "No one", icon("people")),
    ...people.map((person) => item("assignees", person.id, person.name, avatar(person, 18))),
  ]);
}

let dragging = null;

function boardView(project, data, shown) {
  const b = board();
  const lanes = data.lanes.map((lane) => {
    const all = b.laneTasks(project.id, lane.id);
    const visible = all.filter(shown);
    const cards = h("div", { class: "lane-cards", "data-scroll": `lane-${lane.id}` }, visible.map((task) => card(task, project)));
    const laneElement = h("section", { class: "lane", "aria-label": lane.name, dataset: { lane: lane.id } },
      h("div", { class: "lane-head" },
        statusIcon(lane.status),
        h("span", { class: "ellipsis" }, lane.name),
        h("span", { class: "count" }, visible.length === all.length ? all.length : `${visible.length}/${all.length}`),
        h("span", { class: "grow" }),
        h("button", { class: "icon-button small", type: "button", title: `New work item in ${lane.name}`, "aria-label": `New work item in ${lane.name}`, onclick: () => dialogs.newTask({ projectId: project.id, laneId: lane.id }) }, icon("plus"))),
      cards,
      h("div", { style: { padding: "0 8px 8px" } }, h("button", { class: "add-in-lane", type: "button", onclick: () => dialogs.newTask({ projectId: project.id, laneId: lane.id }) }, "+ Add")));

    // Dragging a card: a marker shows where it lands; dropping moves it there.
    const marker = h("div", { class: "drop-marker" });
    const placeAt = (event) => {
      const others = [...cards.querySelectorAll(".task-card:not(.dragging)")];
      const before = others.find((node) => {
        const rect = node.getBoundingClientRect();
        return event.clientY < rect.top + rect.height / 2;
      });
      if (before) cards.insertBefore(marker, before);
      else cards.append(marker);
      return before ? before.dataset.task : null;
    };
    laneElement.addEventListener("dragover", (event) => {
      if (!dragging) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      laneElement.classList.add("drop");
      placeAt(event);
    });
    laneElement.addEventListener("dragleave", (event) => {
      if (!laneElement.contains(event.relatedTarget)) {
        laneElement.classList.remove("drop");
        marker.remove();
      }
    });
    laneElement.addEventListener("drop", (event) => {
      event.preventDefault();
      laneElement.classList.remove("drop");
      const beforeId = placeAt(event);
      marker.remove();
      const id = dragging;
      dragging = null;
      if (!id) return;
      // The index counts every item in the lane but the moved one, filtered out or not.
      const rest = all.filter((task) => task.id !== id);
      const index = beforeId ? rest.findIndex((task) => task.id === beforeId) : rest.length;
      b.moveTask(id, lane.id, index < 0 ? rest.length : index);
    });
    return laneElement;
  });
  return h("div", { class: "page-body", "data-scroll": `board-${project.id}` }, h("div", { class: "board", id: "board" }, lanes));
}

function card(task, project) {
  const b = board();
  const labels = b.dataOf(project.id).labels.filter((label) => task.label_ids.includes(label.id));
  const module = task.module_id ? b.dataOf(project.id).modules.find((item) => item.id === task.module_id) : null;
  const selected = app.route.task === task.number;
  const person = b.assignee(task.assignee_id);
  const element = h(
    "article",
    {
      class: ["task-card", selected && "selected"], draggable: "true", tabindex: "0", dataset: { task: task.id },
      "aria-label": `${b.identifier(task)} ${task.title}`,
      onclick: () => app.openTask(task),
      onkeydown: (event) => { if (event.key === "Enter") app.openTask(task); },
      ondragstart: (event) => {
        dragging = task.id;
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", b.identifier(task));
        requestAnimationFrame(() => element.classList.add("dragging"));
      },
      ondragend: () => {
        dragging = null;
        element.classList.remove("dragging");
        document.querySelectorAll(".drop-marker").forEach((node) => node.remove());
        document.querySelectorAll(".lane.drop").forEach((node) => node.classList.remove("drop"));
      },
    },
    h("div", { class: "row", style: { gap: "6px" } }, kindIcon(task.kind), h("span", { class: "task-id grow" }, b.identifier(task)), priorityIcon(task.priority)),
    h("div", { class: "card-title" }, task.title),
    labels.length || task.due_date || person || module
      ? h("div", { class: "meta" },
        labels.map((label) => chip([dot(label.color), label.name])),
        module ? chip([icon("module"), module.name]) : null,
        task.due_date ? chip([icon("calendar"), formatDue(task.due_date)], { class: isOverdue(task) && "overdue" }) : null,
        avatar(person, task.status === "doing" ? 26 : 22))
      : null,
  );
  return element;
}

function listView(project, data, shown) {
  const b = board();
  const groups = data.lanes.map((lane) => {
    const tasks = b.laneTasks(project.id, lane.id).filter(shown);
    return h("div", { class: "list-group" },
      h("div", { class: "list-group-head" }, statusIcon(lane.status), lane.name, h("span", { class: "count" }, String(tasks.length)),
        h("span", { class: "grow" }),
        h("button", { class: "icon-button small", type: "button", "aria-label": `New work item in ${lane.name}`, onclick: () => dialogs.newTask({ projectId: project.id, laneId: lane.id }) }, icon("plus"))),
      tasks.map((task) => {
        const labels = data.labels.filter((label) => task.label_ids.includes(label.id));
        return h("div", { class: ["list-row", app.route.task === task.number && "selected"], role: "button", tabindex: "0", dataset: { task: task.id },
          onclick: () => app.openTask(task), onkeydown: (event) => { if (event.key === "Enter") app.openTask(task); } },
        priorityIcon(task.priority),
        h("span", { class: "task-id", style: { width: "64px" } }, b.identifier(task)),
        kindIcon(task.kind),
        h("span", { class: "title ellipsis" }, task.title),
        labels.map((label) => chip([dot(label.color), label.name])),
        task.due_date ? chip([icon("calendar"), formatDue(task.due_date)], { class: isOverdue(task) && "overdue" }) : null,
        avatar(b.assignee(task.assignee_id), 20) ?? h("span", { style: { width: "20px" } }));
      }));
  });
  return h("div", { class: "page-body", "data-scroll": `list-${project.id}` }, h("div", { class: "list-view", id: "list" }, groups));
}

// Modules and Labels

function modulesPage(project) {
  const data = board().dataOf(project.id);
  const add = h("button", { class: "button", type: "button", id: "add-module", onclick: () => dialogs.moduleDialog(project, null) }, icon("plus"), "New Module");
  if (data.modules.length === 0) return h("div", { class: "page-body" }, emptyState("module", "No modules", "Modules group work items into parts of the project.", add));
  return h("div", { class: "page-body", "data-scroll": `modules-${project.id}` },
    h("div", { class: "page-pad column", style: { gap: "12px" } },
      h("div", { class: "row" }, h("span", { class: "grow" }), add),
      h("div", { class: "tiles" }, data.modules.map((module) => {
        const tasks = data.tasks.filter((task) => task.module_id === module.id);
        const done = tasks.filter((task) => task.status === "done").length;
        const share = tasks.length ? Math.round((done / tasks.length) * 100) : 0;
        const pinned = data.pins.some((pin) => pin.kind === "module" && pin.item_id === module.id);
        return h("div", { class: "card tile", role: "button", tabindex: "0", onclick: () => showFiltered(project, { modules: [module.id] }) },
          h("div", { class: "row" }, icon("module"), h("strong", { class: "grow ellipsis" }, module.name),
            h("button", { class: "icon-button small", type: "button", "aria-label": `${module.name} menu`, onclick: (event) => {
              event.stopPropagation();
              showMenu(event.currentTarget, [
                { label: pinned ? "Unpin" : "Pin to the Sidebar", icon: icon("pin"), onclick: () => board().pin("module", module.id, !pinned) },
                { label: "Edit…", icon: icon("gear"), onclick: () => dialogs.moduleDialog(project, module) },
                { label: "Delete…", icon: icon("trash"), danger: true, onclick: () => dialogs.deleteModule(module) },
              ], { alignRight: true });
            } }, icon("more"))),
          module.description ? h("div", { class: "muted small" }, module.description) : null,
          h("div", { class: "row" }, h("div", { class: "progress grow" }, h("div", { style: { width: `${share}%` } })), h("span", { class: "faint small" }, `${done}/${tasks.length}`)));
      }))));
}

function labelsPage(project) {
  const data = board().dataOf(project.id);
  const add = h("button", { class: "button", type: "button", id: "add-label", onclick: () => dialogs.labelDialog(project, null) }, icon("plus"), "New Label");
  if (data.labels.length === 0) return h("div", { class: "page-body" }, emptyState("label", "No labels", "Labels mark work items across lanes, like Bug or Design.", add));
  return h("div", { class: "page-body" },
    h("div", { class: "page-pad column", style: { gap: "12px", maxWidth: "720px" } },
      h("div", { class: "row" }, h("span", { class: "grow" }), add),
      h("div", { class: "card" }, data.labels.map((label) => {
        const open = data.tasks.filter((task) => task.status !== "done" && task.label_ids.includes(label.id)).length;
        return h("div", { class: "manage-row list-row", role: "button", tabindex: "0", onclick: () => showFiltered(project, { labels: [label.id] }) },
          dot(label.color), h("span", { class: "grow" }, label.name), h("span", { class: "faint small" }, `${open} open`),
          rowMenu(label.name, [
            { label: "Edit…", onclick: () => dialogs.labelDialog(project, label) },
            { label: "Delete…", danger: true, onclick: () => dialogs.deleteLabel(label) },
          ]));
      }))));
}

function rowMenu(name, items) {
  return h("button", {
    class: "icon-button small", type: "button", "aria-label": `${name} menu`,
    onclick: (event) => { event.stopPropagation(); showMenu(event.currentTarget, items, { alignRight: true }); },
  }, icon("more"));
}

// Project settings

function projectSettings(project) {
  const b = board();
  const data = b.dataOf(project.id);
  const section = (title, action, ...content) => h("section", { class: "settings-section" },
    h("div", { class: "head" }, h("h2", null, title), action), content);
  const lanes = data.lanes;
  const boardLanes = lanes.filter((lane) => lane.status !== "backlog");
  return h("div", { class: "page-body", "data-scroll": `settings-${project.id}` },
    h("div", { class: "page-pad", style: { maxWidth: "760px" } },
      section("Project", h("button", { class: "button", type: "button", id: "edit-project", onclick: () => dialogs.projectDialog(project) }, "Edit"),
        h("div", { class: "card card-pad row" }, projectIcon(project, true),
          h("div", { class: "grow column", style: { gap: "2px" } }, h("strong", null, project.name), h("span", { class: "faint small" }, `Key ${project.key} · ids like ${project.key}-12`),
            project.notes ? h("span", { class: "muted small" }, project.notes) : null))),
      section("Lanes", h("button", { class: "button", type: "button", id: "add-lane", onclick: () => dialogs.laneDialog(project, null) }, icon("plus"), "Add Lane"),
        h("div", { class: "muted small" }, "Backlog comes first and holds work not planned yet. Each other lane is To Do, In Progress, or Done, which sets the status of its work items."),
        h("div", { class: "card" }, lanes.map((lane) => {
          const backlog = lane.status === "backlog";
          const place = boardLanes.indexOf(lane);
          const count = data.tasks.filter((task) => task.lane_id === lane.id).length;
          return h("div", { class: "manage-row" },
            statusIcon(lane.status),
            h("span", { class: "grow" }, lane.name),
            h("span", { class: "faint small" }, `${STATUS[lane.status].title} · ${count} ${count === 1 ? "item" : "items"}`),
            rowMenu(lane.name, [
              { label: "Rename…", onclick: () => dialogs.renameLane(lane) },
              ...(backlog ? [] : ["todo", "doing", "done"].map((status) => ({
                label: `Type: ${STATUS[status].title}`, checked: lane.status === status,
                onclick: () => b.change((api) => api.call("set_lane_status", { id: lane.id, status })),
              }))),
              // move_lane counts board lanes only: the Backlog isn't one.
              { label: "Move Left", disabled: backlog || place <= 0, onclick: () => b.change((api) => api.call("move_lane", { id: lane.id, index: place - 1 })) },
              { label: "Move Right", disabled: backlog || place >= boardLanes.length - 1, onclick: () => b.change((api) => api.call("move_lane", { id: lane.id, index: place + 1 })) },
              { label: "Delete…", danger: true, disabled: backlog, onclick: () => dialogs.deleteLane(lane, lanes) },
            ]));
        }))),
      section("Labels", h("button", { class: "button", type: "button", onclick: () => dialogs.labelDialog(project, null) }, icon("plus"), "Add Label"),
        data.labels.length === 0 ? h("div", { class: "faint" }, "No labels yet.") : h("div", { class: "card" }, data.labels.map((label) =>
          h("div", { class: "manage-row" }, dot(label.color), h("span", { class: "grow" }, label.name),
            rowMenu(label.name, [
              { label: "Edit…", onclick: () => dialogs.labelDialog(project, label) },
              { label: "Delete…", danger: true, onclick: () => dialogs.deleteLabel(label) },
            ]))))),
      section("Modules", h("button", { class: "button", type: "button", onclick: () => dialogs.moduleDialog(project, null) }, icon("plus"), "Add Module"),
        data.modules.length === 0 ? h("div", { class: "faint" }, "No modules yet.") : h("div", { class: "card" }, data.modules.map((module) =>
          h("div", { class: "manage-row" }, icon("module"), h("div", { class: "grow column", style: { gap: 0 } }, h("span", null, module.name), module.description ? h("span", { class: "faint small" }, module.description) : null),
            rowMenu(module.name, [
              { label: "Edit…", onclick: () => dialogs.moduleDialog(project, module) },
              { label: "Delete…", danger: true, onclick: () => dialogs.deleteModule(module) },
            ]))))),
      section("Archive or delete", null,
        h("div", { class: "muted small" }, "Archiving hides the project and keeps everything; restore it from Archived. Deleting removes it and its work items for good."),
        h("div", { class: "row" },
          h("button", { class: "button", type: "button", id: "archive-project", onclick: () => dialogs.archiveProject(project) }, icon("archive"), "Archive Project"),
          h("button", { class: "button danger", type: "button", id: "delete-project", onclick: () => dialogs.deleteProject(project) }, icon("trash"), "Delete Project…")))));
}

// Lists that load on their own: archived items and projects. Reloaded after every refresh.

const loaded = new Map();

function loadOnce(key, load) {
  const stamp = `${key}:${board().state.loads}`;
  const entry = loaded.get(key);
  if (entry?.stamp !== stamp) {
    loaded.set(key, { stamp, rows: entry?.rows ?? null });
    board().ask(load).then(
      (rows) => {
        if (loaded.get(key)?.stamp !== stamp) return;
        loaded.set(key, { stamp, rows });
        app.render();
      },
      (error) => toast(error.message),
    );
  }
  return loaded.get(key).rows;
}

function archivedItems(project) {
  const b = board();
  const rows = loadOnce(`archived-${project.id}`, (api) => api.call("archived_tasks", { project_id: project.id }));
  if (!rows) return h("div", { class: "page-body" }, h("div", { class: "empty" }, "Loading…"));
  if (rows.length === 0) return h("div", { class: "page-body" }, emptyState("archive", "No archived items", "Archive a work item from its menu; it comes back here."));
  return h("div", { class: "page-body" },
    h("div", { class: "page-pad", style: { maxWidth: "860px" } },
      h("div", { class: "card", id: "archived-items" }, rows.map((task) =>
        h("div", { class: "manage-row" }, statusIcon(task.status), h("span", { class: "task-id" }, `${project.key}-${task.number}`),
          h("span", { class: "grow ellipsis" }, task.title),
          h("span", { class: "faint small" }, task.archived_at ? `Archived ${formatTime(task.archived_at)}` : ""),
          h("button", { class: "button small", type: "button", onclick: () => b.change((api) => api.call("restore_task", { id: task.id }), () => toast(`Restored ${project.key}-${task.number}.`)) }, "Restore"),
          rowMenu(task.title, [{ label: "Delete…", danger: true, onclick: () => confirmDialog(`Delete ${project.key}-${task.number}?`, "It's deleted for good, with its history.", "Delete", () => b.change((api) => api.call("delete_task", { id: task.id }))) }]))))));
}

export function archivedProjectsPage() {
  const b = board();
  const rows = loadOnce("archived-projects", async (api) => (await api.call("projects", { include_archived: true })).filter((project) => project.archived));
  const content = !rows
    ? h("div", { class: "empty" }, "Loading…")
    : rows.length === 0
      ? emptyState("archive", "No archived projects", "Archive a project from its menu; it comes back here.")
      : h("div", { class: "card", id: "archived-projects" }, rows.map((project) =>
        h("div", { class: "manage-row" }, projectIcon(project), h("span", { class: "grow" }, project.name), h("span", { class: "faint small" }, project.key),
          h("button", { class: "button small", type: "button", onclick: () => b.change((api) => api.call("set_project_archived", { id: project.id, archived: false }), () => toast(`Restored ${project.name}.`)) }, "Restore"),
          rowMenu(project.name, [{ label: "Delete…", danger: true, onclick: () => dialogs.deleteProject(project) }]))));
  return h("div", { class: "page-body" }, h("div", { class: "page-pad column", style: { gap: "16px", maxWidth: "760px" } }, head(h("h1", null, "Archived projects")), content));
}

// People and agents

export function peoplePage() {
  const b = board();
  const all = [...b.state.assignees].sort((a, z) => a.sort_order - z.sort_order);
  const openCount = (person) => Object.values(b.state.data).reduce((sum, data) => sum + data.tasks.filter((task) => task.assignee_id === person.id && task.status !== "done").length, 0);
  const order = (from, to) => {
    const ids = all.map((person) => person.id);
    const [moved] = ids.splice(from, 1);
    ids.splice(to, 0, moved);
    b.change((api) => api.call("set_assignee_order", { ordered_ids: ids }));
  };
  const add = h("button", { class: "button primary", type: "button", id: "add-person", onclick: () => dialogs.personDialog(null) }, icon("plus"), "Add");
  return h("div", { class: "page-body" },
    h("div", { class: "page-pad column", style: { gap: "16px", maxWidth: "760px" } },
      head(h("h1", { class: "grow" }, "People and agents"), add),
      h("div", { class: "muted" }, "The people and agents work is assigned to. Nobody signs in: they're names, shared by every project. An agent's token can act as one of them."),
      all.length === 0 ? emptyState("people", "No one yet", "Add the people and agents you give work to.") :
        h("div", { class: "card", id: "people" }, all.map((person, index) => {
          const open = openCount(person);
          return h("div", { class: "manage-row" }, avatar(person, 28),
            h("div", { class: "grow column", style: { gap: 0 } }, h("span", null, person.name),
              h("span", { class: "faint small" }, [person.kind === "agent" ? "Agent" : "Person", person.archived ? "Archived" : null, `${open} open ${open === 1 ? "item" : "items"}`].filter(Boolean).join(" · "))),
            rowMenu(person.name, [
              { label: "Edit…", onclick: () => dialogs.personDialog(person) },
              { label: person.archived ? "Restore" : "Archive", onclick: () => b.change((api) => api.call("update_assignee", { assignee: { ...person, archived: !person.archived } })) },
              { label: "Move Up", disabled: index === 0, onclick: () => order(index, index - 1) },
              { label: "Move Down", disabled: index === all.length - 1, onclick: () => order(index, index + 1) },
              { label: "Delete…", danger: true, onclick: () => confirmDialog(`Delete ${person.name}?`, "Their work items become unassigned. Archive keeps them assigned instead.", "Delete", () => b.change((api) => api.call("delete_assignee", { id: person.id }))) },
            ]));
        }))));
}

// Settings

export function settingsPage() {
  const info = app.info;
  const section = (title, ...content) => h("section", { class: "settings-section" }, h("div", { class: "head" }, h("h2", null, title)), content);
  const projects = board().state.projects;
  let kioskKey = projects[0]?.key ?? "";
  let kioskBacklog = false;
  const kioskLink = h("input", { class: "input mono", readonly: true, id: "kiosk-link", "aria-label": "Kiosk link" });
  const updateLink = () => { kioskLink.value = `${location.origin}${location.pathname}#kiosk=${encodeURIComponent(kioskKey)}${kioskBacklog ? "&backlog=1" : ""}`; };
  updateLink();

  return h("div", { class: "page-body" },
    h("div", { class: "page-pad", style: { maxWidth: "760px" } },
      head(h("h1", { style: { marginBottom: "18px" } }, "Settings")),
      section("Appearance",
        h("div", { class: "row" }, h("span", { class: "grow" }, "Look"),
          select([["auto", "Match the system"], ["light", "Light"], ["dark", "Dark"]], app.theme, (theme) => { app.setTheme(theme); app.render(); }, { id: "theme", label: "Look" }))),
      section("Server",
        h("div", { class: "card card-pad column" },
          h("div", { class: "row" }, h("span", { class: "grow muted" }, "Address"), h("span", { class: "mono" }, location.host)),
          h("div", { class: "row" }, h("span", { class: "grow muted" }, "This browser's token"), h("span", null, info ? `${info.token.name} (${info.token.scope})` : "Not checked")),
          h("div", { class: "row" }, h("span", { class: "grow muted" }, "Server version"), h("span", null, info?.server ?? "")),
          h("div", { class: "row" }, h("span", { class: "grow" }), h("button", { class: "button", type: "button", id: "sign-out", onclick: () => app.signOut() }, "Use Another Token")))),
      section("Data",
        h("div", { class: "muted small" }, "An export file holds every project, with lanes, labels, modules, work items, and their history. The server also keeps daily backups."),
        h("div", { class: "row wrap" },
          h("button", { class: "button", type: "button", id: "export", onclick: () => exportAll() }, icon("download"), "Export Everything…"),
          h("button", { class: "button", type: "button", id: "import", onclick: () => dialogs.importDialog() }, icon("upload"), "Import…"))),
      section("Kiosk",
        h("div", { class: "muted small" }, "A wall screen that shows one project's lanes and updates by itself. Open the link on that screen, and enter a token made with ", h("code", null, "--scope view"), ", which can only read. Several keys, like WEB,OB, take turns every 30 seconds."),
        h("div", { class: "row wrap" },
          projects.length ? select(projects.map((project) => [project.key, project.name]), kioskKey, (key) => { kioskKey = key; updateLink(); }, { id: "kiosk-project", label: "Kiosk project" }) : null,
          h("label", { class: "check" }, h("input", { type: "checkbox", onchange: (event) => { kioskBacklog = event.target.checked; updateLink(); } }), "Show Backlog")),
        h("div", { class: "row" }, kioskLink,
          h("button", { class: "button", type: "button", onclick: () => window.open(kioskLink.value, "_blank", "noopener") }, icon("monitor"), "Open"))),
      section("Keyboard",
        h("button", { class: "button", type: "button", onclick: () => dialogs.shortcuts() }, icon("keyboard"), "Keyboard Shortcuts")),
    ));
}

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = h("a", { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportAll() {
  board().ask((api) => api.call("export_json")).then(
    (text) => download(`OpenBoard-${today()}.json`, text),
    (error) => toast(error.message),
  );
}

function exportProject(project) {
  board().ask((api) => api.call("export_project_json", { project_id: project.id })).then(
    (text) => download(`OpenBoard-${project.key}-${today()}.json`, text),
    (error) => toast(error.message),
  );
}
