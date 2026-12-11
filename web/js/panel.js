// The work item panel, on the right of a project page: Details (every field) and History.
// Title and notes save after a 2 s pause, on Enter (title), or on leaving the field; everything
// else saves at once. Saves read the item as it is at that moment, never a copy from when the
// panel was built.

import { renderMarkdown, toggleChecklist } from "./markdown.js";
import {
  h, icon, statusIcon, priorityIcon, kindIcon, dot, chip, avatar, select, showMenu, confirmDialog, toast,
  PRIORITIES, PRIORITY_TITLES, KINDS, KIND_TITLES, formatTime, isOverdue,
} from "./ui.js";

const PAUSE = 2000;

export class Panel {
  constructor(app) {
    this.app = app;
    this.element = h("aside", { class: "panel", "aria-label": "Work item" });
    this.taskId = null;
    this.tab = "details";
    this.stale = false;
    this.title = null; // unsaved title
    this.notes = null; // unsaved notes
    this.editingNotes = false;
    this.timers = { title: 0, notes: 0 };
    this.history = { key: null, rows: null };
    this.element.addEventListener("focusout", (event) => {
      if (this.stale && !this.element.contains(event.relatedTarget)) {
        this.stale = false;
        queueMicrotask(() => app.render());
      }
    });
  }

  get board() {
    return this.app.board;
  }

  show(task) {
    if (task.id !== this.taskId) {
      this.saveAll();
      this.taskId = task.id;
      this.tab = "details";
      this.title = null;
      this.notes = null;
      this.editingNotes = false;
    }
    this.stale = false;
    this.build(task);
    return this.element;
  }

  hide() {
    if (this.taskId) this.saveAll();
    this.taskId = null;
  }

  /** Whether the title or notes hold typing that isn't sent yet. */
  get dirty() {
    const task = this.taskId && this.board.task(this.taskId);
    if (!task) return false;
    return (this.title !== null && this.title.trim() !== "" && this.title.trim() !== task.title) || (this.notes !== null && this.notes !== task.notes);
  }

  saveAll() {
    this.saveTitle();
    this.saveNotes();
  }

  saveTitle() {
    clearTimeout(this.timers.title);
    const id = this.taskId;
    const title = this.title?.trim();
    this.title = null;
    const task = id && this.board.task(id);
    if (!task || !title || title === task.title) return;
    this.board.editTask(id, (current) => ({ ...current, title }));
  }

  saveNotes() {
    clearTimeout(this.timers.notes);
    const id = this.taskId;
    const notes = this.notes;
    this.notes = null;
    const task = id && this.board.task(id);
    if (!task || notes === null || notes === task.notes) return;
    this.board.editTask(id, (current) => ({ ...current, notes }));
  }

  build(task) {
    const board = this.board;
    const project = board.project(task.project_id);
    const identifier = board.identifier(task);
    const pinned = board.dataOf(task.project_id).pins.some((pin) => pin.kind === "task" && pin.item_id === task.id);
    const tabButton = (name, label) =>
      h("button", { class: ["tab", this.tab === name && "selected"], type: "button", id: `panel-tab-${name}`, onclick: () => { this.tab = name; this.app.render(); } }, label);

    this.element.replaceChildren(
      h(
        "div",
        { class: "panel-head" },
        kindIcon(task.kind),
        h("span", { class: "task-id grow", id: "panel-identifier" }, identifier),
        h("button", { class: "icon-button", type: "button", title: pinned ? "Unpin from the sidebar" : "Pin to the sidebar", "aria-label": pinned ? "Unpin" : "Pin", onclick: () => board.pin("task", task.id, !pinned) }, icon("pin", { style: pinned ? { color: "var(--accent)", fill: "currentColor" } : null })),
        h("button", { class: "icon-button", type: "button", title: "Copy link", "aria-label": "Copy link", onclick: () => copyLink(this.app, project, task) }, icon("link")),
        h("button", {
          class: "icon-button", type: "button", "aria-label": "More", id: "panel-more",
          onclick: (event) => showMenu(event.currentTarget, [
            { label: "Archive", icon: icon("archive"), onclick: () => this.archive(task) },
            { label: "Delete…", icon: icon("trash"), danger: true, onclick: () => this.remove(task) },
          ], { alignRight: true }),
        }, icon("more")),
        h("button", { class: "icon-button", type: "button", title: "Close (Esc)", "aria-label": "Close", id: "panel-close", onclick: () => this.app.closeTask() }, icon("close")),
      ),
      h("div", { class: "panel-tabs" }, tabButton("details", "Details"), tabButton("history", "History")),
      h("div", { class: "panel-body", "data-scroll": `panel-${task.id}-${this.tab}` }, this.tab === "history" ? this.historyView(task) : this.details(task, project)),
    );
  }

  details(task, project) {
    const board = this.board;
    const data = board.dataOf(task.project_id);
    const id = task.id;

    const title = h("textarea", {
      class: "title-input", id: "panel-title", rows: 1, "aria-label": "Title", spellcheck: "true",
      oninput: (event) => {
        this.title = event.target.value.replace(/\n/g, " ");
        grow(event.target);
        clearTimeout(this.timers.title);
        this.timers.title = setTimeout(() => this.saveTitle(), PAUSE);
      },
      onkeydown: (event) => {
        // Enter and Escape belong to an input method while it is composing (Japanese, Chinese, Korean).
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter") { event.preventDefault(); this.saveTitle(); event.target.blur(); }
        if (event.key === "Escape") { event.stopPropagation(); this.title = null; event.target.value = task.title; event.target.blur(); }
      },
      onblur: () => this.saveTitle(),
    });
    title.value = this.title ?? task.title;
    requestAnimationFrame(() => grow(title));

    const lanes = data.lanes;
    const assignees = board.liveAssignees;
    const current = board.assignee(task.assignee_id);
    if (current && !assignees.includes(current)) assignees.push(current);
    const labels = data.labels.filter((label) => task.label_ids.includes(label.id));

    const due = h("input", {
      class: "input", type: "date", id: "panel-due", value: task.due_date ?? "", "aria-label": "Due date",
      onchange: (event) => board.editTask(id, (now) => ({ ...now, due_date: event.target.value || null })),
    });

    const labelButton = h("button", {
      class: "chip", type: "button", id: "panel-labels", "aria-label": "Labels",
      onclick: (event) => {
        if (data.labels.length === 0) { toast("This project has no labels yet. Add them in Project Settings."); return; }
        showMenu(event.currentTarget, data.labels.map((label) => ({
          label: label.name, icon: dot(label.color), checked: board.task(id)?.label_ids.includes(label.id) ?? false, keepOpen: true,
          onclick: () => {
            const now = board.task(id);
            if (!now) return;
            const ids = now.label_ids.includes(label.id) ? now.label_ids.filter((other) => other !== label.id) : [...now.label_ids, label.id];
            board.setLabels(id, ids);
          },
        })));
      },
    }, icon("plus"), labels.length ? null : "Add");

    const prop = (label, control) => [h("div", { class: "label" }, label), control];
    const props = h(
      "div",
      { class: "props" },
      prop("Status", h("div", { class: "row" }, statusIcon(task.status),
        select(lanes.map((lane) => [lane.id, lane.name]), task.lane_id, (laneId) => board.moveTask(id, laneId, 0), { id: "panel-status", label: "Status" }))),
      prop("Priority", h("div", { class: "row" }, priorityIcon(task.priority),
        select(PRIORITIES.map((value) => [value, PRIORITY_TITLES[value]]), task.priority, (priority) => board.editTask(id, (now) => ({ ...now, priority })), { id: "panel-priority", label: "Priority" }))),
      prop("Type", h("div", { class: "row" }, kindIcon(task.kind),
        select(KINDS.map((value) => [value, KIND_TITLES[value]]), task.kind, (kind) => board.editTask(id, (now) => ({ ...now, kind })), { id: "panel-type", label: "Type" }))),
      prop("Assignee", h("div", { class: "row" }, avatar(current) ?? icon("people", { style: { color: "var(--text-3)" } }),
        select([["", "No one"], ...assignees.map((person) => [person.id, `${person.name}${person.kind === "agent" ? " (agent)" : ""}${person.archived ? " (archived)" : ""}`])],
          task.assignee_id ?? "", (assigneeId) => board.setAssignee(id, assigneeId || null), { id: "panel-assignee", label: "Assignee" }))),
      prop("Due", h("div", { class: "row" }, due,
        task.due_date ? h("button", { class: "icon-button small", type: "button", title: "Clear the due date", "aria-label": "Clear the due date", onclick: () => board.editTask(id, (now) => ({ ...now, due_date: null })) }, icon("close")) : null,
        isOverdue(task) ? h("span", { class: "chip overdue" }, "Overdue") : null)),
      prop("Labels", h("div", { class: "row wrap" }, labels.map((label) => chip([dot(label.color), label.name])), labelButton)),
      prop("Module", select([["", "None"], ...data.modules.map((module) => [module.id, module.name])], task.module_id ?? "",
        (moduleId) => board.editTask(id, (now) => ({ ...now, module_id: moduleId || null })), { id: "panel-module", label: "Module" })),
    );

    const meta = h("div", { class: "faint small" },
      `Created ${formatTime(task.created_at)}`,
      task.completed_at ? ` · Done ${formatTime(task.completed_at)}` : "",
      project ? ` · ${project.name}` : "");

    return [title, props, h("div", { class: "column" }, h("h3", null, "Notes"), this.notesView(task)), meta];
  }

  notesView(task) {
    const id = task.id;
    if (this.editingNotes) {
      const editor = h("textarea", {
        class: "input notes-editor", id: "panel-notes", "aria-label": "Notes", placeholder: "Notes, in Markdown: # headings, - lists, - [ ] checklists, **bold**, `code`",
        oninput: (event) => {
          this.notes = event.target.value;
          grow(event.target, 180);
          clearTimeout(this.timers.notes);
          this.timers.notes = setTimeout(() => this.saveNotes(), PAUSE);
        },
        onkeydown: (event) => {
          if (event.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") { event.stopPropagation(); event.target.blur(); }
          if ((event.metaKey || event.ctrlKey) && (event.key === "b" || event.key === "i")) {
            event.preventDefault();
            wrapSelection(event.target, event.key === "b" ? "**" : "*");
            // Setting the value sends no input event; send one, so the save waits its pause like typing.
            event.target.dispatchEvent(new Event("input", { bubbles: true }));
          }
        },
        onblur: () => {
          this.saveNotes();
          this.editingNotes = false;
          queueMicrotask(() => this.app.render());
        },
      });
      editor.value = this.notes ?? task.notes;
      requestAnimationFrame(() => { grow(editor, 180); if (document.activeElement !== editor) editor.focus(); });
      return editor;
    }
    const notes = this.notes ?? task.notes;
    const view = h("div", {
      class: ["notes-view", "markdown", !notes.trim() && "placeholder"], id: "panel-notes-view", tabindex: "0", role: "button", "aria-label": "Edit the notes",
      onclick: (event) => {
        if (event.target.closest("a")) return;
        const box = event.target.closest("input[type=checkbox][data-line]");
        if (box) {
          event.preventDefault();
          const now = this.board.task(id);
          if (now) this.board.editTask(id, (current) => ({ ...current, notes: toggleChecklist(current.notes, Number(box.dataset.line)) }));
          return;
        }
        this.editingNotes = true;
        this.app.render();
      },
      onkeydown: (event) => {
        if (event.key === "Enter") { event.preventDefault(); this.editingNotes = true; this.app.render(); }
      },
    });
    if (notes.trim()) view.innerHTML = renderMarkdown(notes);
    else view.textContent = "Add notes…";
    return view;
  }

  historyView(task) {
    const key = `${task.id}:${JSON.stringify(task)}`;
    if (this.history.key !== key) {
      this.history.key = key;
      this.board.ask((api) => api.call("task_history", { task_id: task.id })).then(
        (rows) => {
          if (this.history.key !== key) return;
          this.history.rows = rows.sort((a, b) => b.at - a.at);
          this.app.render();
        },
        (error) => toast(error.message),
      );
    }
    const rows = this.history.rows;
    if (!rows) return h("div", { class: "faint" }, "Loading…");
    if (rows.length === 0) return h("div", { class: "faint" }, "No changes yet.");
    return h("div", { id: "panel-history" }, rows.slice(0, 200).map((change) =>
      h("div", { class: "history-row" },
        h("div", null, describe(change)),
        h("div", { class: "faint small" }, change.source ? `${formatTime(change.at)} · ${change.source}` : formatTime(change.at)))));
  }

  archive(task) {
    const identifier = this.board.identifier(task);
    this.saveAll();
    this.app.closeTask();
    this.board.removeTask(task.id, "archive_task");
    toast(`Archived ${identifier}.`, {
      label: "Undo",
      run: () => this.board.change((api) => api.call("restore_task", { id: task.id })),
    });
  }

  remove(task) {
    const identifier = this.board.identifier(task);
    confirmDialog(`Delete ${identifier}?`, "It's deleted for good, with its history. Archive keeps it instead.", "Delete", () => {
      this.saveAll();
      this.app.closeTask();
      this.board.removeTask(task.id, "delete_task");
    });
  }
}

function describe(change) {
  const field = change.field.replace(/_/g, " ");
  const name = field.charAt(0).toUpperCase() + field.slice(1);
  if (change.field === "created") return "Created";
  if (change.field === "notes") return "Changed the notes";
  if (!change.old_value) return `${name} set to ${change.new_value}`;
  if (!change.new_value) return `${name} cleared (was ${change.old_value})`;
  return `${name}: ${change.old_value} → ${change.new_value}`;
}

function grow(textarea, minimum = 0) {
  textarea.style.height = "auto";
  textarea.style.height = `${Math.max(minimum, textarea.scrollHeight + 2)}px`;
}

function wrapSelection(textarea, mark) {
  const { selectionStart: start, selectionEnd: end, value } = textarea;
  textarea.value = value.slice(0, start) + mark + value.slice(start, end) + mark + value.slice(end);
  textarea.setSelectionRange(start + mark.length, end + mark.length);
}

async function copyLink(app, project, task) {
  const url = `${location.origin}${location.pathname}${app.projectHash(project, app.route.tab || "board", task)}`;
  try {
    await navigator.clipboard.writeText(url);
    toast(`Copied the link to ${app.board.identifier(task)}.`);
  } catch {
    toast(url);
  }
}
