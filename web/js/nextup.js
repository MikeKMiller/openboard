// Next Up: one page with the next work items of every chosen project, from the lanes chosen for it
// (In Progress and To Do unless set otherwise). The server works it out (`next_up`) from settings it
// keeps for every device; Customize changes them. The kiosk shows the same page (`#kiosk=next`).

import { app } from "./main.js";
import {
  h, icon, statusIcon, priorityIcon, kindIcon, dot, chip, avatar, projectIcon, formatDue, isOverdue, field, formDialog, emptyState,
  STATUS,
} from "./ui.js";

const board = () => app.board;

/** The lanes to show, each with its items as they are now (an edit here shows before the next load). */
export function nextUpLanes(b) {
  return b.state.nextUp
    .map((lane) => {
      const project = b.project(lane.project_id);
      const data = b.dataOf(lane.project_id);
      const laneInfo = data.lanes.find((item) => item.id === lane.lane_id);
      if (!project || !laneInfo) return null;
      const tasks = lane.tasks.map((task) => data.tasks.find((item) => item.id === task.id)).filter((task) => task && task.lane_id === lane.lane_id);
      return { project, lane: laneInfo, tasks, total: lane.total };
    })
    .filter((lane) => lane && lane.tasks.length);
}

/** Lanes grouped by project, in order. */
function byProject(lanes) {
  const groups = [];
  for (const lane of lanes) {
    const last = groups[groups.length - 1];
    if (last && last.project.id === lane.project.id) last.lanes.push(lane);
    else groups.push({ project: lane.project, lanes: [lane] });
  }
  return groups;
}

export function nextUpPage() {
  const b = board();
  const groups = byProject(nextUpLanes(b));
  const customize = h("button", { class: "button", type: "button", id: "next-up-customize", onclick: () => nextUpDialog() }, icon("filter"), "Customize");
  const kiosk = h("button", { class: "icon-button", type: "button", title: "Open on a wall screen", "aria-label": "Open the kiosk view", onclick: () => window.open(`${location.pathname}#kiosk=next`, "_blank", "noopener") }, icon("monitor"));
  return h("div", { class: "page-body", "data-scroll": "next-up" },
    h("div", { class: "page-pad column", style: { gap: "16px" } },
      h("div", { class: "row" },
        h("button", { class: "icon-button narrow-only", type: "button", "aria-label": "Projects", onclick: () => { app.sidebarOpen = true; app.render(); } }, icon("menu")),
        h("h1", { class: "grow", id: "next-up-title" }, "Next Up"), kiosk, customize),
      h("div", { class: "muted" }, summary(b)),
      groups.length === 0
        ? emptyState("check", "Nothing up next", "No work items in the chosen lanes. Customize picks the projects, lanes, and people shown.")
        : h("div", { class: "next-up", id: "next-up" }, groups.map((group) => projectCard(group)))));
}

function summary(b) {
  const settings = b.state.nextUpSettings;
  if (!settings) return "";
  const kinds = settings.statuses.map((status) => STATUS[status]?.title).filter(Boolean).join(" and ");
  const chosen = settings.project_ids.filter((id) => b.project(id)).length;
  const projects = chosen ? `${chosen} chosen ${chosen === 1 ? "project" : "projects"}` : "every project";
  const people = settings.assignee_ids.length
    ? ` · for ${settings.assignee_ids.map((id) => (id ? b.assignee(id)?.name : "no one")).filter(Boolean).join(", ")}`
    : "";
  return `The first ${settings.per_lane} in ${kinds} lanes, from ${projects}${people}.`;
}

function projectCard(group) {
  const { project } = group;
  return h("section", { class: "card card-pad column next-up-project", "aria-label": project.name },
    h("a", { class: "row", href: app.projectHash(project), style: { color: "inherit", textDecoration: "none" } },
      projectIcon(project), h("h2", { class: "grow" }, project.name), h("span", { class: "faint small" }, project.key)),
    group.lanes.map((lane) => h("div", { class: "column", style: { gap: "2px" } },
      h("div", { class: "row small muted", style: { padding: "4px 10px 0" } },
        statusIcon(lane.lane.status), h("span", { class: "grow" }, lane.lane.name),
        h("span", { class: "faint" }, lane.total > lane.tasks.length ? `${lane.tasks.length} of ${lane.total}` : String(lane.total))),
      lane.tasks.map((task) => row(project, task)))));
}

function row(project, task) {
  const b = board();
  const labels = b.dataOf(project.id).labels.filter((label) => task.label_ids.includes(label.id));
  return h("div", {
    class: "list-row", role: "button", tabindex: "0", dataset: { task: task.id },
    onclick: () => app.openTask(task), onkeydown: (event) => { if (event.key === "Enter") app.openTask(task); },
  },
  priorityIcon(task.priority),
  h("span", { class: "task-id", style: { width: "64px" } }, `${project.key}-${task.number}`),
  kindIcon(task.kind),
  h("span", { class: "grow ellipsis" }, task.title),
  labels.slice(0, 2).map((label) => chip([dot(label.color), label.name])),
  task.due_date ? chip([icon("calendar"), formatDue(task.due_date)], { class: isOverdue(task) && "overdue" }) : null,
  avatar(b.assignee(task.assignee_id), 20) ?? h("span", { style: { width: "20px" } }));
}

/** The kiosk's Next Up: the same cards, big, nothing to click. */
export function nextUpKiosk(b) {
  const groups = byProject(nextUpLanes(b));
  if (groups.length === 0) return h("div", { class: "empty" }, "Nothing up next.");
  return h("div", { class: "next-up kiosk-next-up" }, groups.map((group) =>
    h("section", { class: "lane", "aria-label": group.project.name },
      h("div", { class: "lane-head" }, projectIcon(group.project), h("span", { class: "ellipsis" }, group.project.name)),
      h("div", { class: "lane-cards" }, group.lanes.flatMap((lane) => [
        h("div", { class: "row small muted", style: { padding: "0 4px" } }, statusIcon(lane.lane.status), lane.lane.name,
          h("span", { class: "faint" }, lane.total > lane.tasks.length ? ` ${lane.tasks.length} of ${lane.total}` : "")),
        ...lane.tasks.map((task) => {
          const person = b.assignee(task.assignee_id);
          return h("article", { class: "task-card" },
            h("div", { class: "row", style: { gap: "6px" } }, kindIcon(task.kind), h("span", { class: "task-id grow" }, `${group.project.key}-${task.number}`), priorityIcon(task.priority)),
            h("div", { class: "card-title" }, task.title),
            task.due_date || person ? h("div", { class: "meta" },
              task.due_date ? chip([icon("calendar"), formatDue(task.due_date)], { class: isOverdue(task) && "overdue" }) : null,
              avatar(person, 26)) : null);
        }),
      ])))));
}

/** Customize: projects, kinds of lane, lanes to leave out, items per lane, and whose work. */
export function nextUpDialog() {
  const b = board();
  const saved = b.state.nextUpSettings ?? { project_ids: [], statuses: ["doing", "todo"], hidden_lane_ids: [], per_lane: 3, assignee_ids: [] };
  const draft = structuredClone(saved);
  // Choices naming what's gone are dropped. Projects: an empty list means every project, so the form
  // keeps that apart (`every`) and won't save an explicit choice of none.
  draft.project_ids = draft.project_ids.filter((id) => b.project(id));
  let every = draft.project_ids.length === 0;
  draft.assignee_ids = draft.assignee_ids.filter((id) => id === "" || b.assignee(id));
  const toggle = (list, value, on) => (on ? [...new Set([...list, value])] : list.filter((item) => item !== value));
  const check = (label, checked, onchange, extra = {}) =>
    h("label", { class: "check" }, h("input", { type: "checkbox", checked, id: extra.id, onchange: (event) => onchange(event.target.checked) }), extra.icon ?? null, label);

  const lanesBox = h("div", { class: "column", style: { gap: "4px" } });
  const drawLanes = () => {
    const projects = draft.project_ids.length ? b.state.projects.filter((project) => draft.project_ids.includes(project.id)) : b.state.projects;
    lanesBox.replaceChildren(...projects.map((project) => {
      const lanes = b.dataOf(project.id).lanes.filter((lane) => draft.statuses.includes(lane.status));
      if (!lanes.length) return null;
      return h("div", { class: "row wrap", style: { gap: "4px 14px" } },
        h("strong", { class: "small", style: { minWidth: "120px" } }, project.name),
        lanes.map((lane) => check(lane.name, !draft.hidden_lane_ids.includes(lane.id), (on) => { draft.hidden_lane_ids = toggle(draft.hidden_lane_ids, lane.id, !on); })));
    }).filter(Boolean));
  };

  const projectsBox = h("div", { class: "row wrap", style: { gap: "4px 14px" } },
    check("Every project", every, (on) => {
      every = on;
      draft.project_ids = on ? [] : b.state.projects.map((project) => project.id);
      projectsBox.querySelectorAll("input[data-project]").forEach((box) => { box.checked = true; box.disabled = on; });
      drawLanes();
    }, { id: "next-up-all-projects" }),
    b.state.projects.map((project) => {
      const box = h("input", {
        type: "checkbox", dataset: { project: project.id }, checked: every || draft.project_ids.includes(project.id), disabled: every,
        onchange: (event) => { draft.project_ids = toggle(draft.project_ids, project.id, event.target.checked); drawLanes(); },
      });
      return h("label", { class: "check" }, box, projectIcon(project), project.name);
    }));

  const kinds = h("div", { class: "row wrap", style: { gap: "4px 14px" } },
    ["doing", "todo", "backlog", "done"].map((status) => check(STATUS[status].title, draft.statuses.includes(status), (on) => { draft.statuses = toggle(draft.statuses, status, on); drawLanes(); }, { icon: statusIcon(status), id: `next-up-kind-${status}` })));

  // People who can take work, plus any archived one the filter still names, so it can be cleared.
  const choosable = [...b.liveAssignees, ...b.state.assignees.filter((person) => person.archived && draft.assignee_ids.includes(person.id))];
  const people = h("div", { class: "row wrap", style: { gap: "4px 14px" } },
    check("No one", draft.assignee_ids.includes(""), (on) => { draft.assignee_ids = toggle(draft.assignee_ids, "", on); }),
    choosable.map((person) => check(person.archived ? `${person.name} (archived)` : person.name, draft.assignee_ids.includes(person.id),
      (on) => { draft.assignee_ids = toggle(draft.assignee_ids, person.id, on); }, { icon: avatar(person, 18) })));

  drawLanes();
  formDialog({
    title: "Customize Next Up",
    wide: true,
    valid: () => draft.statuses.length > 0 && draft.per_lane >= 1 && draft.per_lane <= 50 && (every || draft.project_ids.length > 0),
    body: [
      h("div", { class: "muted small" }, "Saved on the server, so every device shows the same Next Up."),
      field("Projects (with Every project off, pick at least one)", projectsBox),
      field("Lanes", kinds),
      field("Leave out", lanesBox),
      field("Work items per lane", h("input", { class: "input", type: "number", min: 1, max: 50, id: "next-up-per-lane", value: String(draft.per_lane), style: { width: "100px" }, oninput: (event) => { draft.per_lane = Number(event.target.value); } })),
      field("Only for (none checked: everyone's)", people),
    ],
    onConfirm: () => b.change((api) => api.call("set_next_up_settings", { settings: draft })),
  });
}
