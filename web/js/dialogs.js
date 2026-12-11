// Dialogs and menus: new work item, projects, lanes, labels, modules, people, import, the search
// palette (Ctrl K), and the keyboard shortcuts. Setup changes wait for the server (`board.change`),
// show its refusal as a message, and refresh after.

import { app } from "./main.js";
import {
  h, icon, dot, field, select, colorDots, formDialog, confirmDialog, showDialog, showMenu, toast, statusIcon, projectIcon,
  PRIORITIES, PRIORITY_TITLES, KINDS, KIND_TITLES, STATUS,
} from "./ui.js";

const board = () => app.board;

/** The project a new item goes to: the one on screen, else the first. */
function currentProject() {
  const b = board();
  if (app.route.page === "project") return b.projectByKey(app.route.key);
  return b.state.projects[0] ?? null;
}

// Work items

export function newTask(options = {}) {
  const b = board();
  let project = options.projectId ? b.project(options.projectId) : currentProject();
  if (!project) {
    toast("Make a project first.");
    return;
  }
  const draft = { title: "", notes: "", laneId: options.laneId ?? "", priority: "none", kind: "task", due: "", labels: [], module: "", assignee: "" };
  // The item made by an attempt whose later step failed: a retry finishes it instead of making another.
  let createdId = null;
  let createdProject = null;
  const defaultLane = (data) => data.lanes.find((lane) => lane.status === "todo") ?? data.lanes[0];

  const title = h("input", { class: "input", id: "new-title", placeholder: "Title", required: true, autofocus: true, oninput: (event) => { draft.title = event.target.value; } });
  const notes = h("textarea", { class: "input", rows: 5, id: "new-notes", placeholder: "Notes, in Markdown", oninput: (event) => { draft.notes = event.target.value; } });
  const details = h("div", { class: "grid-2", style: { gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "12px" } });

  const fill = () => {
    const data = b.dataOf(project.id);
    if (!data.lanes.some((lane) => lane.id === draft.laneId)) draft.laneId = defaultLane(data)?.id ?? "";
    draft.labels = draft.labels.filter((id) => data.labels.some((label) => label.id === id));
    if (!data.modules.some((module) => module.id === draft.module)) draft.module = "";
    const labelsButton = h("button", { class: "button", type: "button", id: "new-labels", style: { justifyContent: "flex-start" }, onclick: (event) => {
      if (data.labels.length === 0) { toast("This project has no labels yet."); return; }
      showMenu(event.currentTarget, data.labels.map((label) => ({
        label: label.name, icon: dot(label.color), checked: draft.labels.includes(label.id), keepOpen: true,
        onclick: () => {
          draft.labels = draft.labels.includes(label.id) ? draft.labels.filter((id) => id !== label.id) : [...draft.labels, label.id];
          labelsButton.replaceChildren(...labelSummary(data));
        },
      })));
    } }, labelSummary(data));
    details.replaceChildren(
      // Once the item exists (a later step failed), it stays in its project: items don't move between projects.
      field("Project", select(b.state.projects.map((item) => [item.id, item.name]), project.id, (id) => { project = b.project(id); fill(); },
        { id: "new-project", disabled: createdId !== null, title: createdId ? "The item was made in this project; finish it here." : null })),
      field("Lane", select(data.lanes.map((lane) => [lane.id, lane.name]), draft.laneId, (id) => { draft.laneId = id; }, { id: "new-lane" })),
      field("Priority", select(PRIORITIES.map((value) => [value, PRIORITY_TITLES[value]]), draft.priority, (value) => { draft.priority = value; }, { id: "new-priority" })),
      field("Type", select(KINDS.map((value) => [value, KIND_TITLES[value]]), draft.kind, (value) => { draft.kind = value; }, { id: "new-type" })),
      field("Assignee", select([["", "No one"], ...b.liveAssignees.map((person) => [person.id, person.name])], draft.assignee, (value) => { draft.assignee = value; }, { id: "new-assignee" })),
      field("Due", h("input", { class: "input", type: "date", id: "new-due", value: draft.due, onchange: (event) => { draft.due = event.target.value; } })),
      field("Labels", labelsButton),
      field("Module", select([["", "None"], ...data.modules.map((module) => [module.id, module.name])], draft.module, (value) => { draft.module = value; }, { id: "new-module" })),
    );
  };
  const labelSummary = (data) => {
    const chosen = data.labels.filter((label) => draft.labels.includes(label.id));
    return chosen.length ? chosen.map((label) => h("span", { class: "row", style: { gap: "4px" } }, dot(label.color), label.name)) : ["None"];
  };
  fill();

  formDialog({
    title: "New work item",
    wide: true,
    confirm: "Create",
    valid: () => draft.title.trim().length > 0,
    body: [title, notes, details],
    onConfirm: () => {
      const projectId = project.id;
      const wanted = { ...draft, title: draft.title.trim() };
      return b.change(async (api) => {
        // A retry after a later step failed finishes the item made the first time instead of making
        // another (it is looked up again: it may have been changed, moved, or deleted meanwhile).
        let made = createdId ? (await api.call("tasks", { project_id: createdProject })).find((task) => task.id === createdId) : null;
        if (made && made.lane_id !== wanted.laneId) made = await api.call("move_task", { id: made.id, lane_id: wanted.laneId, index: 1000000 });
        if (!made) {
          made = await api.call("create_task", { lane_id: wanted.laneId, title: wanted.title, at_top: false });
          createdId = made.id;
          createdProject = made.project_id;
        }
        const changed = { ...made, title: wanted.title, notes: wanted.notes, priority: wanted.priority, kind: wanted.kind, due_date: wanted.due || null, module_id: wanted.module || null };
        // Each step runs when the item differs from the form, so a retry also clears what the form cleared.
        const same = ["title", "notes", "priority", "kind", "due_date", "module_id"].every((key) => (made[key] ?? null) === (changed[key] ?? null));
        const task = same ? made : await api.call("update_task", { task: changed });
        const labels = [...wanted.labels].sort();
        if (labels.join() !== [...task.label_ids].sort().join()) await api.call("set_task_labels", { task_id: task.id, label_ids: wanted.labels });
        if ((task.assignee_id ?? "") !== wanted.assignee) await api.call("set_task_assignee", { task_id: task.id, assignee_id: wanted.assignee || null });
        return task;
      }, (task) => {
        const where = b.project(projectId);
        if (where && task) app.go(app.projectHash(where, app.route.key === where.key && ["board", "list"].includes(app.route.tab) ? app.route.tab : app.viewOf(where.id), task));
      }).then((done) => {
        if (!done && createdId) fill(); // locks the project to the item's
        return done;
      });
    },
  });
}

// Projects

export function projectMenu(anchor, project, index) {
  const count = board().state.projects.length;
  showMenu(anchor, [
    { label: "Edit…", icon: icon("gear"), onclick: () => projectDialog(project) },
    { label: "Project Settings", icon: icon("board"), onclick: () => app.go(`#/p/${encodeURIComponent(project.key)}/settings`) },
    { label: "Move Up", disabled: index === 0, onclick: () => board().change((api) => api.call("move_project", { id: project.id, index: index - 1 })) },
    { label: "Move Down", disabled: index === count - 1, onclick: () => board().change((api) => api.call("move_project", { id: project.id, index: index + 1 })) },
    "-",
    { label: "Archive", icon: icon("archive"), onclick: () => archiveProject(project) },
  ]);
}

export function projectDialog(project) {
  let createdId = null;
  const draft = {
    name: project?.name ?? "",
    key: project?.key ?? "",
    icon: project?.icon && project.icon.codePointAt(0) > 0x7f ? project.icon : "",
    color: project?.color || "indigo",
    notes: project?.notes ?? "",
  };
  const b = board();
  const name = h("input", { class: "input", id: "project-name", value: draft.name, required: true, autofocus: true, oninput: (event) => { draft.name = event.target.value; } });
  const key = h("input", { class: "input mono", id: "project-key", value: draft.key, maxlength: 10, placeholder: project ? "" : "Picked from the name", oninput: (event) => { draft.key = event.target.value.toUpperCase(); event.target.value = draft.key; } });
  formDialog({
    title: project ? "Edit project" : "New project",
    confirm: project ? "Save" : "Create",
    valid: () => draft.name.trim().length > 0,
    body: [
      field("Name", name),
      field("Key (work items are KEY-12)", key),
      field("Emoji (optional)", h("input", { class: "input", id: "project-icon", value: draft.icon, maxlength: 8, placeholder: "🚀", oninput: (event) => { draft.icon = event.target.value.trim(); } })),
      field("Color", colorDots(draft.color, (color) => { draft.color = color; })),
      field("Description", h("textarea", { class: "input", rows: 3, id: "project-notes", oninput: (event) => { draft.notes = event.target.value; } }, draft.notes)),
    ],
    onConfirm: () => {
      if (project) {
        const icon = draft.icon || (project.icon.codePointAt(0) > 0x7f ? "" : project.icon);
        return b.change((api) => api.call("update_project", { project: { ...b.project(project.id) ?? project, name: draft.name.trim(), key: draft.key.trim() || project.key, icon, color: draft.color, notes: draft.notes } }), (saved) => {
          if (saved && app.route.page === "project" && app.route.key === project.key && saved.key !== project.key) {
            app.go(location.hash.replace(`/p/${encodeURIComponent(project.key)}`, `/p/${encodeURIComponent(saved.key)}`));
          }
        });
      } else {
        return b.change(async (api) => {
          // As with work items: a retry finishes the project made the first time.
          let made = createdId ? (await api.call("projects", { include_archived: true })).find((item) => item.id === createdId) : null;
          const again = Boolean(made);
          if (made) made = { ...made, name: draft.name.trim(), key: draft.key.trim() || made.key, icon: draft.icon, color: draft.color };
          made ??= await api.call("create_project_from", {
            draft: { name: draft.name.trim(), key: draft.key.trim(), icon: draft.icon, color: draft.color, theme_colors: [], theme_mode: "auto", theme_intensity: 50, theme_grain: 0 },
          });
          createdId = made.id;
          return draft.notes.trim() || again ? api.call("update_project", { project: { ...made, notes: draft.notes } }) : made;
        }, (made) => { if (made) app.go(`#/p/${encodeURIComponent(made.key)}/board`); });
      }
    },
  });
}

export function archiveProject(project) {
  confirmDialog(`Archive ${project.name}?`, "It leaves the sidebar with its work items kept. Restore it from Archived.", "Archive", () => {
    board().change((api) => api.call("set_project_archived", { id: project.id, archived: true }), () => {
      if (app.route.page === "project" && app.route.key === project.key) app.go("#/");
      toast(`Archived ${project.name}.`, { label: "Undo", run: () => board().change((api) => api.call("set_project_archived", { id: project.id, archived: false })) });
    });
  });
}

export function deleteProject(project) {
  confirmDialog(`Delete ${project.name}?`, "Every work item in it, with its history, is deleted for good. Archive keeps them instead.", "Delete", () => {
    board().change((api) => api.call("delete_project", { id: project.id }), () => {
      if (app.route.page === "project" && app.route.key === project.key) app.go("#/");
    });
  });
}

// Lanes, labels, modules

export function laneDialog(project, lane) {
  const draft = { name: lane?.name ?? "", status: lane?.status ?? "todo" };
  formDialog({
    title: lane ? "Edit lane" : "New lane",
    confirm: lane ? "Save" : "Add",
    valid: () => draft.name.trim().length > 0,
    body: [
      field("Name", h("input", { class: "input", id: "lane-name", value: draft.name, autofocus: true, oninput: (event) => { draft.name = event.target.value; } })),
      field("Type", select(["todo", "doing", "done"].map((status) => [status, STATUS[status].title]), draft.status, (status) => { draft.status = status; }, { id: "lane-status" })),
    ],
    onConfirm: () => board().change((api) => api.call("create_lane", { project_id: project.id, name: draft.name.trim(), status: draft.status })),
  });
}

export function renameLane(lane) {
  let name = lane.name;
  formDialog({
    title: "Rename lane",
    valid: () => name.trim().length > 0,
    body: field("Name", h("input", { class: "input", id: "lane-name", value: name, autofocus: true, oninput: (event) => { name = event.target.value; } })),
    onConfirm: () => board().change((api) => api.call("rename_lane", { id: lane.id, name: name.trim() })),
  });
}

export function deleteLane(lane, lanes) {
  const others = lanes.filter((other) => other.id !== lane.id);
  let target = (others.find((other) => other.status === lane.status) ?? others[0])?.id;
  formDialog({
    title: `Delete ${lane.name}?`,
    confirm: "Delete",
    danger: true,
    body: [
      h("p", { class: "muted", style: { margin: 0 } }, "Its work items move to another lane."),
      field("Move them to", select(others.map((other) => [other.id, other.name]), target, (id) => { target = id; }, { id: "lane-move-to" })),
    ],
    onConfirm: () => board().change((api) => api.call("delete_lane", { id: lane.id, move_tasks_to: target })),
  });
}

export function labelDialog(project, label) {
  const draft = { name: label?.name ?? "", color: label?.color || "blue" };
  formDialog({
    title: label ? "Edit label" : "New label",
    confirm: label ? "Save" : "Add",
    valid: () => draft.name.trim().length > 0,
    body: [
      field("Name", h("input", { class: "input", id: "label-name", value: draft.name, autofocus: true, oninput: (event) => { draft.name = event.target.value; } })),
      field("Color", colorDots(draft.color, (color) => { draft.color = color; })),
    ],
    onConfirm: () => board().change((api) => label
      ? api.call("update_label", { label: { ...label, name: draft.name.trim(), color: draft.color } })
      : api.call("create_label", { project_id: project.id, name: draft.name.trim(), color: draft.color })),
  });
}

export function deleteLabel(label) {
  confirmDialog(`Delete ${label.name}?`, "Work items lose this label. This can't be undone.", "Delete", () => board().change((api) => api.call("delete_label", { id: label.id })));
}

export function moduleDialog(project, module) {
  const draft = { name: module?.name ?? "", description: module?.description ?? "" };
  formDialog({
    title: module ? "Edit module" : "New module",
    confirm: module ? "Save" : "Add",
    valid: () => draft.name.trim().length > 0,
    body: [
      field("Name", h("input", { class: "input", id: "module-name", value: draft.name, autofocus: true, oninput: (event) => { draft.name = event.target.value; } })),
      field("Description", h("textarea", { class: "input", rows: 3, id: "module-description", oninput: (event) => { draft.description = event.target.value; } }, draft.description)),
    ],
    onConfirm: () => board().change((api) => module
      ? api.call("update_module", { module: { ...module, name: draft.name.trim(), description: draft.description } })
      : api.call("create_module", { project_id: project.id, name: draft.name.trim(), description: draft.description })),
  });
}

export function deleteModule(module) {
  confirmDialog(`Delete ${module.name}?`, "Its work items stay and leave the module. This can't be undone.", "Delete", () => board().change((api) => api.call("delete_module", { id: module.id })));
}

// People

export function personDialog(person) {
  const draft = { name: person?.name ?? "", kind: person?.kind ?? "person", color: person?.color || "teal", icon: person?.icon ?? "" };
  formDialog({
    title: person ? "Edit" : "Add someone",
    confirm: person ? "Save" : "Add",
    valid: () => draft.name.trim().length > 0,
    body: [
      field("Name", h("input", { class: "input", id: "person-name", value: draft.name, autofocus: true, oninput: (event) => { draft.name = event.target.value; } })),
      field("Kind", select([["person", "Person"], ["agent", "Agent"]], draft.kind, (kind) => { draft.kind = kind; }, { id: "person-kind" })),
      field("Emoji (optional)", h("input", { class: "input", id: "person-icon", value: draft.icon, maxlength: 8, oninput: (event) => { draft.icon = event.target.value.trim(); } })),
      field("Color", colorDots(draft.color, (color) => { draft.color = color; })),
    ],
    onConfirm: () => board().change(async (api) => {
      if (person) return api.call("update_assignee", { assignee: { ...person, name: draft.name.trim(), kind: draft.kind, color: draft.color, icon: draft.icon } });
      const made = await api.call("create_assignee", { name: draft.name.trim(), kind: draft.kind, color: draft.color });
      return draft.icon ? api.call("update_assignee", { assignee: { ...made, icon: draft.icon } }) : made;
    }),
  });
}

// Import

export function importDialog() {
  let file = null;
  let mode = "merge";
  formDialog({
    title: "Import",
    confirm: "Import",
    valid: () => file !== null,
    body: [
      h("p", { class: "muted", style: { margin: 0 } }, "An OpenBoard export file (.json). Merge adds what's new and updates what's already here from the file; Replace puts the file in place of everything on the server."),
      field("File", h("input", { class: "input", type: "file", id: "import-file", accept: ".json,application/json", oninput: (event) => { file = event.target.files[0] ?? null; }, onchange: (event) => { file = event.target.files[0] ?? null; } })),
      field("How", select([["merge", "Merge with what's here"], ["replace", "Replace everything"]], mode, (value) => { mode = value; }, { id: "import-mode" })),
    ],
    onConfirm: async () => {
      const text = await file.text();
      if (mode === "replace" && !window.confirm("Replace every project on the server with this file? The server's daily backup can bring them back.")) return false;
      return board().change((api) => api.call("import_json", { json: text, mode }), (summary) => {
        if (summary) toast(`Imported ${summary.projects} ${summary.projects === 1 ? "project" : "projects"} and ${summary.tasks} work items.`);
      });
    },
  });
}

// Search and commands (Ctrl K)

export function palette() {
  const b = board();
  let query = "";
  let results = { projects: [], tasks: [], modules: [] };
  let active = 0;
  let asked = 0;
  const list = h("div", { role: "listbox", id: "palette-results" });

  const commands = () => {
    const project = currentProject();
    const all = [
      { label: "New Work Item", hint: "C", icon: icon("plus"), run: () => newTask() },
      { label: "New Project", icon: icon("folder"), run: () => projectDialog(null) },
      { label: "Go Home", icon: icon("home"), run: () => app.go("#/") },
      { label: "Next Up", icon: icon("next"), run: () => app.go("#/next") },
      { label: "People and Agents", icon: icon("people"), run: () => app.go("#/people") },
      { label: "Archived Projects", icon: icon("archive"), run: () => app.go("#/archived") },
      { label: "Settings", icon: icon("gear"), run: () => app.go("#/settings") },
      { label: "Keyboard Shortcuts", hint: "?", icon: icon("keyboard"), run: () => shortcuts() },
    ];
    if (project && app.route.page === "project") {
      all.push(
        { label: `${project.name}: Board`, hint: "B", icon: icon("board"), run: () => { app.setView(project.id, "board"); app.go(app.projectHash(project, "board")); } },
        { label: `${project.name}: List`, hint: "L", icon: icon("list"), run: () => { app.setView(project.id, "list"); app.go(app.projectHash(project, "list")); } },
        { label: `${project.name}: Project Settings`, icon: icon("gear"), run: () => app.go(`#/p/${encodeURIComponent(project.key)}/settings`) },
        { label: `${project.name}: Archived Items`, icon: icon("archive"), run: () => app.go(`#/p/${encodeURIComponent(project.key)}/archived`) },
      );
    }
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return all.filter((command) => words.every((word) => command.label.toLowerCase().includes(word)));
  };

  const entries = () => {
    const out = [];
    const projects = query.trim() ? results.projects : b.state.projects;
    if (projects.length) out.push({ group: "Projects" }, ...projects.slice(0, 6).map((project) => ({ label: project.name, hint: project.key, icon: projectIcon(project), run: () => app.go(app.projectHash(project)) })));
    if (results.tasks.length) out.push({ group: "Work items" }, ...results.tasks.slice(0, 12).map((task) => ({ label: task.title, hint: b.identifier(task), icon: statusIcon(task.status), run: () => app.openTask(b.task(task.id) ?? task) })));
    if (results.modules.length) out.push({ group: "Modules" }, ...results.modules.slice(0, 5).map((module) => ({
      label: module.name, hint: b.project(module.project_id)?.key, icon: icon("module"),
      run: () => {
        const project = b.project(module.project_id);
        if (!project) return;
        app.filters.set(project.id, { ...app.filtersOf(project.id), modules: [module.id] });
        app.go(app.projectHash(project, app.viewOf(project.id)));
      },
    })));
    const matching = commands();
    if (matching.length) out.push({ group: "Commands" }, ...matching);
    return out;
  };

  let close;
  const draw = () => {
    const items = entries();
    const runnable = items.filter((item) => !item.group);
    active = Math.max(0, Math.min(active, runnable.length - 1));
    let index = -1;
    list.replaceChildren(...(items.length === 0 ? [h("div", { class: "empty", style: { padding: "24px" } }, "Nothing found.")] : items.map((item) => {
      if (item.group) return h("div", { class: "palette-group" }, item.group);
      index += 1;
      const mine = index;
      return h("button", {
        class: ["menu-item", mine === active && "active"], type: "button", role: "option", "aria-selected": String(mine === active),
        onmousemove: () => { if (active !== mine) { active = mine; draw(); } },
        onclick: () => { close(); item.run(); },
      }, item.icon, h("span", { class: "grow ellipsis" }, item.label), item.hint ? h("span", { class: "faint small" }, item.hint) : null);
    })));
    list.querySelector(".active")?.scrollIntoView({ block: "nearest" });
    return runnable;
  };

  const search = async () => {
    const mine = ++asked;
    const text = query.trim();
    if (!text) {
      results = { projects: [], tasks: [], modules: [] };
      draw();
      return;
    }
    try {
      const found = await b.api.call("search", { query: text, limit: 20 });
      if (mine === asked) {
        results = found;
        active = 0;
        draw();
      }
    } catch (error) {
      toast(error.message);
    }
  };

  const input = h("input", {
    class: "palette-input", id: "palette-input", placeholder: "Search work items, projects, modules, and commands", autocomplete: "off", "aria-label": "Search",
    oninput: (event) => { query = event.target.value; active = 0; draw(); search(); },
    onkeydown: (event) => {
      const runnable = entries().filter((item) => !item.group);
      if (event.key === "ArrowDown") { event.preventDefault(); active = (active + 1) % Math.max(1, runnable.length); draw(); }
      else if (event.key === "ArrowUp") { event.preventDefault(); active = (active - 1 + runnable.length) % Math.max(1, runnable.length); draw(); }
      else if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        const item = runnable[active];
        if (item) { close(); item.run(); }
      }
    },
  });
  close = showDialog(() => [input, h("div", { class: "dialog-body" }, list)], { wide: true, class: "palette" });
  draw();
}

export function shortcuts() {
  const mac = navigator.platform.includes("Mac");
  const rows = [
    [mac ? "⌘K" : "Ctrl K", "Search and commands"],
    ["/", "Search"],
    ["C or N", "New work item"],
    ["B / L", "Board / List"],
    ["Alt 1–9", "Go to a project"],
    ["Esc", "Close the work item"],
    ["Enter", "Save the title"],
    [mac ? "⌘B / ⌘I" : "Ctrl B / Ctrl I", "Bold / italic in notes"],
    ["?", "These shortcuts"],
  ];
  showDialog((close) => [
    h("div", { class: "dialog-head" }, h("h2", { class: "grow" }, "Keyboard shortcuts"), h("button", { class: "icon-button", type: "button", "aria-label": "Close", onclick: close }, icon("close"))),
    h("div", { class: "dialog-body", style: { paddingBottom: "18px" } }, rows.map(([keys, what]) => h("div", { class: "row" }, h("span", { class: "grow" }, what), h("kbd", null, keys)))),
  ]);
}

