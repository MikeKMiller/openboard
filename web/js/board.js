// The page's model of the server, with the same rules as the Windows and Android apps:
// - Store work runs in order, one whole operation at a time, so edits reach the server in the order
//   they were made.
// - A refresh loads every project's lanes, work items, labels, modules, and pins in one batch, so
//   switching pages needs no round trip.
// - Everyday edits change the state first and are sent after; a failure shows its message, and a
//   refresh puts the server's state back.
// - A refresh that started before an edit, or lands while edits are still on their way, is dropped.
// - A newer revision from the event stream, or a reconnect, brings a refresh.

import { ApiError } from "./api.js";

export const STATUS_ORDER = ["backlog", "todo", "doing", "done"];

export class Board {
  constructor(api) {
    this.api = api;
    this.state = {
      projects: [],
      data: {},
      assignees: [],
      loaded: false,
      connection: "connecting",
      error: null,
      loads: 0,
      /** Next Up as the server worked it out (`[{project_id, lane_id, tasks, total}]`), and its settings. */
      nextUp: [],
      nextUpSettings: null,
      /** The token's scope (`app`, `view`), as the last load found it. */
      scope: null,
    };
    this.listeners = new Set();
    this.tail = Promise.resolve();
    this.pending = 0;
    this.edits = 0;
    this.refreshQueued = false;
    this.seenRevision = 0;
    /** The work item whose whole saved copy (`update_task`) is on its way right now, if any. */
    this.savingTask = null;
    this.stopper = new AbortController();
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  set(change) {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener(this.state);
  }

  /** Starts following the server: loads now, and again on each newer revision or a reconnect. */
  start() {
    let connection = "connecting";
    this.api.listen(
      (revision) => {
        if (revision !== this.seenRevision) this.refresh();
      },
      (now) => {
        const reconnected = now === "connected" && connection !== "connected" && connection !== "connecting";
        connection = now;
        if (this.state.connection !== now) this.set({ connection: now });
        if (reconnected) this.refresh();
      },
      this.stopper.signal,
    );
    this.refresh();
  }

  stop() {
    this.stopper.abort();
  }

  /** Runs `work` after everything queued before it; resolves with its result. */
  enqueue(work) {
    const result = this.tail.then(work);
    this.tail = result.catch(() => {});
    return result;
  }

  refresh() {
    if (this.refreshQueued) return;
    this.refreshQueued = true;
    this.enqueue(async () => {
      this.refreshQueued = false;
      const startedAt = this.edits;
      try {
        const loaded = await this.loadEverything();
        if (this.pending === 0 && this.edits === startedAt) {
          this.seenRevision = loaded.revision;
          this.set({
            projects: loaded.projects,
            data: loaded.data,
            assignees: loaded.assignees,
            nextUp: loaded.nextUp,
            nextUpSettings: loaded.nextUpSettings,
            loaded: true,
            loads: this.state.loads + 1,
            scope: loaded.scope,
            connection: this.state.connection === "refused" ? "connected" : this.state.connection,
          });
        }
      } catch (error) {
        const quiet = error instanceof ApiError && error.kind === "connection";
        this.set({
          loaded: true,
          connection: error.kind === "refused" ? "refused" : this.state.connection,
          error: quiet ? this.state.error : error.message,
        });
      }
    });
  }

  async loadEverything() {
    const info = await this.api.info();
    const [assignees, projects, nextUp, nextUpSettings] = await this.api.batch([
      ["assignees", { include_archived: true }],
      ["projects", { include_archived: false }],
      ["next_up"],
      ["next_up_settings"],
    ]);
    const calls = [];
    for (const project of projects) {
      const args = { project_id: project.id };
      calls.push(["lanes", args], ["tasks", args], ["labels", args], ["modules", args], ["pins", args]);
    }
    const results = calls.length ? await this.api.batch(calls) : [];
    const data = {};
    projects.forEach((project, index) => {
      const [lanes, tasks, labels, modules, pins] = results.slice(index * 5, index * 5 + 5);
      data[project.id] = { lanes, tasks, labels, modules, pins };
    });
    return { projects, data, assignees, nextUp, nextUpSettings, revision: info.revision, scope: info.token?.scope ?? null };
  }

  /**
   * An everyday edit: `apply(state)` returns the changed state at once, then `send(api)` runs in
   * order. A refusal shows its message and a refresh brings the server's state back.
   */
  write(apply, send) {
    this.edits += 1;
    this.pending += 1;
    const changed = apply(this.state);
    if (changed) this.set(changed);
    return this.enqueue(async () => {
      try {
        await send(this.api);
      } catch (error) {
        this.set({ error: error.message });
        this.pending -= 1;
        this.refresh();
        return;
      }
      this.pending -= 1;
    });
  }

  /**
   * A change that waits for the server (creating, renaming, setting up), then refreshes. Resolves
   * true once the server took it (after `done(result)`), false if it refused or couldn't be reached,
   * so a form can stay open with its draft.
   */
  change(work, done) {
    return this.enqueue(async () => {
      let result;
      try {
        result = await work(this.api);
      } catch (error) {
        this.set({ error: error.message });
        this.refresh();
        return false;
      }
      this.refresh();
      if (done) done(result);
      return true;
    });
  }

  /** A call that needs an answer (history, search, archived lists), in order with the rest. */
  ask(work) {
    return this.enqueue(() => work(this.api));
  }

  clearError() {
    this.set({ error: null });
  }

  // Reading

  project(id) {
    return this.state.projects.find((project) => project.id === id) ?? null;
  }

  projectByKey(key) {
    const wanted = (key ?? "").toUpperCase();
    return this.state.projects.find((project) => project.key.toUpperCase() === wanted) ?? null;
  }

  dataOf(projectId) {
    return this.state.data[projectId] ?? { lanes: [], tasks: [], labels: [], modules: [], pins: [] };
  }

  task(id) {
    for (const data of Object.values(this.state.data)) {
      const found = data.tasks.find((task) => task.id === id);
      if (found) return found;
    }
    return null;
  }

  identifier(task) {
    return `${this.project(task.project_id)?.key ?? ""}-${task.number}`;
  }

  /** Work items in board order: by lane, then by their place in it. */
  laneTasks(projectId, laneId) {
    return this.dataOf(projectId)
      .tasks.filter((task) => task.lane_id === laneId)
      .sort((a, b) => a.sort_order - b.sort_order);
  }

  assignee(id) {
    return id ? this.state.assignees.find((assignee) => assignee.id === id) ?? null : null;
  }

  /** People and agents work can go to now: people first, then agents, in their order. */
  get liveAssignees() {
    return this.state.assignees
      .filter((assignee) => !assignee.archived)
      .sort((a, b) => (a.kind === b.kind ? a.sort_order - b.sort_order : a.kind === "person" ? -1 : 1));
  }

  // Everyday edits

  withTask(id, change) {
    return (state) => {
      const task = Object.values(state.data).flatMap((data) => data.tasks).find((item) => item.id === id);
      if (!task) return null;
      const changed = change(task);
      const data = { ...state.data };
      const project = data[task.project_id];
      data[task.project_id] = { ...project, tasks: project.tasks.map((item) => (item.id === id ? changed : item)) };
      return { data };
    };
  }

  /** Saves the item's fields as `change` makes them, from the item as it is now. */
  editTask(id, change) {
    let sent = null;
    return this.write(
      (state) => {
        const apply = this.withTask(id, (task) => (sent = { ...change(task) }));
        return apply(state);
      },
      async (api) => {
        if (!sent) return;
        // Known while on its way, so leaving the page doesn't race a fresher copy past it.
        this.savingTask = id;
        try {
          await api.call("update_task", { task: sent });
        } finally {
          this.savingTask = null;
        }
      },
    );
  }

  moveTask(id, laneId, index) {
    return this.write(
      (state) => {
        const task = Object.values(state.data).flatMap((data) => data.tasks).find((item) => item.id === id);
        if (!task) return null;
        const project = state.data[task.project_id];
        const lane = project.lanes.find((item) => item.id === laneId);
        if (!lane) return null;
        const others = project.tasks
          .filter((item) => item.lane_id === laneId && item.id !== id)
          .sort((a, b) => a.sort_order - b.sort_order);
        const moved = {
          ...task,
          lane_id: laneId,
          status: lane.status,
          completed_at: lane.status === "done" ? task.completed_at ?? Date.now() : null,
        };
        others.splice(Math.max(0, Math.min(index, others.length)), 0, moved);
        const order = new Map(others.map((item, position) => [item.id, position + 1]));
        const tasks = project.tasks.map((item) => {
          const base = item.id === id ? moved : item;
          return order.has(item.id) ? { ...base, sort_order: order.get(item.id) } : base;
        });
        return { data: { ...state.data, [task.project_id]: { ...project, tasks } } };
      },
      (api) => api.call("move_task", { id, lane_id: laneId, index: Math.max(0, index) }),
    );
  }

  setLabels(id, labelIds) {
    return this.write(this.withTask(id, (task) => ({ ...task, label_ids: labelIds })), (api) =>
      api.call("set_task_labels", { task_id: id, label_ids: labelIds }),
    );
  }

  setAssignee(id, assigneeId) {
    return this.write(this.withTask(id, (task) => ({ ...task, assignee_id: assigneeId })), (api) =>
      api.call("set_task_assignee", { task_id: id, assignee_id: assigneeId }),
    );
  }

  /** Archives or deletes an item: it leaves the board at once. */
  removeTask(id, method) {
    return this.write(
      (state) => {
        const data = {};
        for (const [projectId, project] of Object.entries(state.data)) {
          data[projectId] = { ...project, tasks: project.tasks.filter((task) => task.id !== id) };
        }
        return { data };
      },
      (api) => api.call(method, { id }),
    );
  }

  pin(kind, itemId, pinned) {
    return this.change((api) => api.call(pinned ? "pin_item" : "unpin_item", { kind, item_id: itemId }));
  }
}

/** Filters for a project's board and list: every non-empty group must match. */
export function emptyFilters() {
  return { kinds: [], priorities: [], labels: [], modules: [], assignees: [], text: "" };
}

export const UNASSIGNED = "";

export function filterCount(filters) {
  return (
    filters.kinds.length + filters.priorities.length + filters.labels.length + filters.modules.length + filters.assignees.length
  );
}

export function matches(filters, task) {
  const text = filters.text.trim().toLowerCase();
  return (
    (filters.kinds.length === 0 || filters.kinds.includes(task.kind)) &&
    (filters.priorities.length === 0 || filters.priorities.includes(task.priority)) &&
    (filters.labels.length === 0 || task.label_ids.some((id) => filters.labels.includes(id))) &&
    (filters.modules.length === 0 || filters.modules.includes(task.module_id ?? "")) &&
    (filters.assignees.length === 0 || filters.assignees.includes(task.assignee_id ?? UNASSIGNED)) &&
    (!text || task.title.toLowerCase().includes(text) || task.notes.toLowerCase().includes(text))
  );
}

/** The filters without labels, modules, and people that no longer exist. */
export function within(filters, data, assignees) {
  const labels = new Set(data.labels.map((label) => label.id));
  const modules = new Set(data.modules.map((module) => module.id));
  const people = new Set(assignees.map((assignee) => assignee.id));
  return {
    ...filters,
    labels: filters.labels.filter((id) => labels.has(id)),
    modules: filters.modules.filter((id) => id === "" || modules.has(id)),
    assignees: filters.assignees.filter((id) => id === UNASSIGNED || people.has(id)),
  };
}
