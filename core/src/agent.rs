//! What agents use: the `openboard` command and its MCP server (`openboard mcp`) both call `call`
//! with a tool name and JSON arguments, and get JSON back. Everything goes through `ProjectStore`, so
//! agents follow the same rules as the app and every edit lands in the task's history.
//!
//! Agents name things the way people see them: projects by key (`WEB`), tasks by id (`WEB-12`), lanes
//! by name or status ("In Progress", "doing"), labels and modules by name.

use std::sync::Arc;

use serde_json::{Map, Value, json};

use crate::error::CoreError;
use crate::model::{Assignee, Lane, Module, Priority, Project, TaskItem, TaskKind, TaskLabel, TaskStatus};
use crate::store::ProjectStore;

const AGENTS_MD: &str = include_str!("../../AGENTS.md");
/// Where the guide ends in `AGENTS.md`; what follows is for people and agents changing OpenBoard's code.
const GUIDE_END: &str = "<!-- The app's built-in guide";

/// The guide for agents, shown by `openboard help` and sent to MCP clients when they connect: the
/// first part of `AGENTS.md`, up to its marker line.
pub fn guide() -> &'static str {
    AGENTS_MD.split(GUIDE_END).next().unwrap_or(AGENTS_MD).trim_end()
}

/// One tool: its name, what it does, and its JSON Schema, for `tools/list`.
pub struct Tool {
    pub name: &'static str,
    pub description: &'static str,
    pub schema: fn() -> Value,
}

/// The tools MCP clients see. Deleting is left out on purpose: agents archive, which the user can undo
/// in the app. The command has `delete` with `--yes`.
pub const TOOLS: &[Tool] = &[
    Tool {
        name: "list_projects",
        description: "List the projects with their keys (WEB in WEB-12), task counts, lanes, labels, and modules.",
        schema: || json!({ "type": "object", "properties": {} }),
    },
    Tool {
        name: "list_tasks",
        description: "List a project's work items, optionally only one status or lane, label, module, or assignee. Done items are left out unless include_done is true.",
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "project": { "type": "string", "description": "Project key, like WEB" },
                    "status": { "type": "string", "description": "Lane name or status: backlog, todo, doing, done" },
                    "label": { "type": "string" },
                    "module": { "type": "string" },
                    "assignee": { "type": "string", "description": "Assignee name, \"me\" for whoever this token acts as, or \"none\" for unassigned" },
                    "include_done": { "type": "boolean" },
                    "archived": { "type": "boolean", "description": "List the archived work items instead" }
                },
                "required": ["project"]
            })
        },
    },
    Tool {
        name: "get_task",
        description: "Get one work item by id (WEB-12), with its notes and its change history.",
        schema: || json!({ "type": "object", "properties": { "id": { "type": "string" } }, "required": ["id"] }),
    },
    Tool {
        name: "search_tasks",
        description: "Search work items in every project. Every word must match the title, notes, id, labels, module, assignee, or project.",
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string" },
                    "limit": { "type": "integer" },
                    "assignee": { "type": "string", "description": "Only this assignee's items: a name, \"me\", or \"none\"" }
                },
                "required": ["query"]
            })
        },
    },
    Tool {
        name: "create_task",
        description: "Create a work item. Lands in the first To Do lane unless status names another lane.",
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "project": { "type": "string", "description": "Project key, like WEB" },
                    "title": { "type": "string" },
                    "notes": { "type": "string" },
                    "status": { "type": "string", "description": "Lane name or status: backlog, todo, doing, done" },
                    "priority": { "type": "string", "enum": ["none", "low", "medium", "high", "urgent"] },
                    "type": { "type": "string", "enum": ["task", "bug", "feature", "improvement"] },
                    "due": { "type": "string", "description": "YYYY-MM-DD" },
                    "labels": { "type": "array", "items": { "type": "string" } },
                    "module": { "type": "string" },
                    "assignee": { "type": "string", "description": "Who does it: an assignee name, or \"me\"" },
                    "top": { "type": "boolean", "description": "Put it at the top of the lane" }
                },
                "required": ["project", "title"]
            })
        },
    },
    Tool {
        name: "update_task",
        description: "Change a work item. Only the fields given change. due, module, or assignee set to an empty string clears them. labels replaces all labels; add_labels and remove_labels change some. append_notes adds a paragraph to the notes.",
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "id": { "type": "string", "description": "Task id, like WEB-12" },
                    "title": { "type": "string" },
                    "notes": { "type": "string" },
                    "append_notes": { "type": "string" },
                    "status": { "type": "string", "description": "Lane name or status: backlog, todo, doing, done" },
                    "priority": { "type": "string", "enum": ["none", "low", "medium", "high", "urgent"] },
                    "type": { "type": "string", "enum": ["task", "bug", "feature", "improvement"] },
                    "due": { "type": "string", "description": "YYYY-MM-DD, or empty to clear" },
                    "labels": { "type": "array", "items": { "type": "string" } },
                    "add_labels": { "type": "array", "items": { "type": "string" } },
                    "remove_labels": { "type": "array", "items": { "type": "string" } },
                    "module": { "type": "string", "description": "Module name, or empty to clear" },
                    "assignee": { "type": "string", "description": "Assignee name, \"me\", or empty to unassign" }
                },
                "required": ["id"]
            })
        },
    },
    Tool {
        name: "list_assignees",
        description: "List the people and agents work can be assigned to, with their open work item counts. Agents can't add assignees; the user adds them in the app.",
        schema: || json!({ "type": "object", "properties": {} }),
    },
    Tool {
        name: "next_up",
        description: "What's next across projects: the first work items of each lane the user chose for Next Up (In Progress and To Do unless set otherwise), project by project, In Progress lanes first. Use it to pick what to work on.",
        schema: || json!({ "type": "object", "properties": {} }),
    },
    Tool {
        name: "create_project",
        description: "Create a project. It gets the default lanes (Backlog, To Do, In Progress, Done). key is the id prefix (WEB in WEB-12); empty picks one from the name. color is a palette name: indigo, blue, teal, green, yellow, orange, red, pink, purple, gray.",
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string" },
                    "key": { "type": "string" },
                    "icon": { "type": "string", "description": "An emoji, or empty for none" },
                    "color": { "type": "string" },
                    "notes": { "type": "string" }
                },
                "required": ["name"]
            })
        },
    },
    Tool {
        name: "update_project",
        description: "Change a project: name, key (its work item ids follow), icon, color, notes, theme, or its place in the project list (index, from 0). Only the fields given change.",
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "project": { "type": "string", "description": "Project key or name" },
                    "name": { "type": "string" },
                    "key": { "type": "string" },
                    "icon": { "type": "string" },
                    "color": { "type": "string" },
                    "notes": { "type": "string" },
                    "theme_colors": { "type": "array", "items": { "type": "string" }, "description": "Up to three #RRGGBB colors" },
                    "theme_mode": { "type": "string", "enum": ["auto", "light", "dark"] },
                    "theme_intensity": { "type": "integer", "description": "0 to 100" },
                    "theme_grain": { "type": "integer", "description": "0 to 100" },
                    "index": { "type": "integer" }
                },
                "required": ["project"]
            })
        },
    },
    Tool {
        name: "archive_project",
        description: "Archive a project: it leaves the sidebar with all its work, kept until restored.",
        schema: || json!({ "type": "object", "properties": { "project": { "type": "string" } }, "required": ["project"] }),
    },
    Tool {
        name: "restore_project",
        description: "Bring an archived project back.",
        schema: || json!({ "type": "object", "properties": { "project": { "type": "string" } }, "required": ["project"] }),
    },
    Tool {
        name: "create_lane",
        description: "Add a board lane to a project, before the Done lanes. status is todo, doing, or done (a project has one backlog).",
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "project": { "type": "string" },
                    "name": { "type": "string" },
                    "status": { "type": "string", "enum": ["todo", "doing", "done"] }
                },
                "required": ["project", "name", "status"]
            })
        },
    },
    Tool {
        name: "update_lane",
        description: "Rename a lane, change its status (its work items follow), or move it on the board (index among the board lanes, from 0).",
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "project": { "type": "string" },
                    "lane": { "type": "string", "description": "Lane name" },
                    "name": { "type": "string" },
                    "status": { "type": "string", "enum": ["todo", "doing", "done"] },
                    "index": { "type": "integer" }
                },
                "required": ["project", "lane"]
            })
        },
    },
    Tool {
        name: "delete_lane",
        description: "Delete a board lane. Its work items move to move_to, another lane of the project.",
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "project": { "type": "string" },
                    "lane": { "type": "string" },
                    "move_to": { "type": "string", "description": "The lane its work items move to" }
                },
                "required": ["project", "lane", "move_to"]
            })
        },
    },
    Tool {
        name: "create_label",
        description: "Add a label to a project. color is a palette name: indigo, blue, teal, green, yellow, orange, red, pink, purple, gray.",
        schema: || {
            json!({
                "type": "object",
                "properties": { "project": { "type": "string" }, "name": { "type": "string" }, "color": { "type": "string" } },
                "required": ["project", "name"]
            })
        },
    },
    Tool {
        name: "update_label",
        description: "Rename a label or change its color.",
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "project": { "type": "string" },
                    "label": { "type": "string", "description": "Label name" },
                    "name": { "type": "string" },
                    "color": { "type": "string" }
                },
                "required": ["project", "label"]
            })
        },
    },
    Tool {
        name: "delete_label",
        description: "Delete a label; work items lose it.",
        schema: || json!({ "type": "object", "properties": { "project": { "type": "string" }, "label": { "type": "string" } }, "required": ["project", "label"] }),
    },
    Tool {
        name: "create_module",
        description: "Add a module (a larger piece of work that groups work items) to a project.",
        schema: || {
            json!({
                "type": "object",
                "properties": { "project": { "type": "string" }, "name": { "type": "string" }, "description": { "type": "string" } },
                "required": ["project", "name"]
            })
        },
    },
    Tool {
        name: "update_module",
        description: "Rename a module or change its description.",
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "project": { "type": "string" },
                    "module": { "type": "string", "description": "Module name" },
                    "name": { "type": "string" },
                    "description": { "type": "string" }
                },
                "required": ["project", "module"]
            })
        },
    },
    Tool {
        name: "delete_module",
        description: "Delete a module; its work items stay and leave it.",
        schema: || json!({ "type": "object", "properties": { "project": { "type": "string" }, "module": { "type": "string" } }, "required": ["project", "module"] }),
    },
    Tool {
        name: "create_assignee",
        description: "Add a person or an agent that work can be assigned to. Shared by every project.",
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string" },
                    "kind": { "type": "string", "enum": ["person", "agent"] },
                    "color": { "type": "string" },
                    "icon": { "type": "string", "description": "An emoji, or empty for initials (a person) or a robot (an agent)" }
                },
                "required": ["name"]
            })
        },
    },
    Tool {
        name: "update_assignee",
        description: "Change a person or agent: name, kind, color, icon, or archived (archived ones keep their work items and leave the menus; false restores).",
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "assignee": { "type": "string", "description": "Current name" },
                    "name": { "type": "string" },
                    "kind": { "type": "string", "enum": ["person", "agent"] },
                    "color": { "type": "string" },
                    "icon": { "type": "string" },
                    "archived": { "type": "boolean" }
                },
                "required": ["assignee"]
            })
        },
    },
    Tool {
        name: "archive_task",
        description: "Archive a work item: it leaves the board, lists, and search but is kept, with its history, until restored. Use this instead of deleting duplicates or dropped work.",
        schema: || json!({ "type": "object", "properties": { "id": { "type": "string" } }, "required": ["id"] }),
    },
    Tool {
        name: "restore_task",
        description: "Bring an archived work item back to the board, in the lane it left.",
        schema: || json!({ "type": "object", "properties": { "id": { "type": "string" } }, "required": ["id"] }),
    },
];

/// Runs one tool. `delete_task` is here too, for the command; MCP clients don't see it.
pub fn call(store: &Arc<ProjectStore>, tool: &str, args: &Value) -> Result<Value, CoreError> {
    let args = Args(args.as_object().cloned().unwrap_or_default());
    match tool {
        "list_projects" => list_projects(store),
        "list_assignees" => list_assignees(store),
        "next_up" => next_up(store),
        "create_project" => create_project(store, &args),
        "update_project" => update_project(store, &args),
        "archive_project" => set_project_archived(store, &args, true),
        "restore_project" => set_project_archived(store, &args, false),
        "create_lane" => create_lane(store, &args),
        "update_lane" => update_lane(store, &args),
        "delete_lane" => delete_lane(store, &args),
        "create_label" => create_label(store, &args),
        "update_label" => update_label(store, &args),
        "delete_label" => delete_label(store, &args),
        "create_module" => create_module(store, &args),
        "update_module" => update_module(store, &args),
        "delete_module" => delete_module(store, &args),
        "create_assignee" => create_assignee(store, &args),
        "update_assignee" => update_assignee(store, &args),
        "list_tasks" => list_tasks(store, &args),
        "get_task" => get_task(store, &args),
        "search_tasks" => search_tasks(store, &args),
        "create_task" => create_task(store, &args),
        "update_task" => update_task(store, &args),
        "archive_task" => archive_task(store, &args),
        "restore_task" => restore_task(store, &args),
        "delete_task" => delete_task(store, &args),
        other => Err(CoreError::invalid(format!("Unknown tool '{other}'."))),
    }
}

struct Args(Map<String, Value>);

impl Args {
    fn text(&self, key: &str) -> Option<String> {
        match self.0.get(key)? {
            Value::String(text) => Some(text.clone()),
            Value::Null => Some(String::new()),
            other => Some(other.to_string()),
        }
    }

    fn required(&self, key: &str) -> Result<String, CoreError> {
        self.text(key)
            .filter(|text| !text.trim().is_empty())
            .ok_or_else(|| CoreError::invalid(format!("'{key}' is required.")))
    }

    /// A yes/no field: a JSON boolean (MCP), or "true"/"false" text (`openboard tool … --include_done true`).
    fn flag(&self, key: &str) -> bool {
        match self.0.get(key) {
            Some(Value::Bool(value)) => *value,
            Some(Value::String(text)) => matches!(text.trim(), "true" | "yes" | "1"),
            _ => false,
        }
    }

    fn list(&self, key: &str) -> Option<Vec<String>> {
        match self.0.get(key)? {
            Value::Array(items) => Some(items.iter().filter_map(|item| item.as_str().map(str::to_string)).collect()),
            Value::String(text) => {
                Some(text.split(',').map(|part| part.trim().to_string()).filter(|p| !p.is_empty()).collect())
            }
            _ => None,
        }
    }
}

/// A project with what's needed to read its tasks.
struct Context {
    project: Project,
    lanes: Vec<Lane>,
    labels: Vec<TaskLabel>,
    modules: Vec<Module>,
    /// Every assignee, archived ones too, so their old items still show their names.
    assignees: Vec<Assignee>,
}

impl Context {
    fn load(store: &ProjectStore, project: Project) -> Result<Self, CoreError> {
        Ok(Context {
            lanes: store.lanes(project.id.clone())?,
            labels: store.labels(project.id.clone())?,
            modules: store.modules(project.id.clone())?,
            assignees: store.assignees(true)?,
            project,
        })
    }

    fn task_json(&self, task: &TaskItem, full: bool) -> Value {
        let lane = self.lanes.iter().find(|lane| lane.id == task.lane_id);
        let mut value = json!({
            "id": format!("{}-{}", self.project.key, task.number),
            "title": task.title,
            "status": lane.map(|lane| lane.status.as_str()).unwrap_or(task.status.as_str()),
            "lane": lane.map(|lane| lane.name.as_str()).unwrap_or(""),
            "type": task.kind.as_str(),
            "priority": task.priority.as_str(),
            "due": task.due_date,
            "labels": task.label_ids.iter()
                .filter_map(|id| self.labels.iter().find(|label| &label.id == id).map(|label| label.name.clone()))
                .collect::<Vec<_>>(),
            "module": task.module_id.as_ref()
                .and_then(|id| self.modules.iter().find(|module| &module.id == id).map(|module| module.name.clone())),
            "assignee": task.assignee_id.as_ref()
                .and_then(|id| self.assignees.iter().find(|assignee| &assignee.id == id).map(|assignee| assignee.name.clone())),
        });
        if task.archived_at.is_some() {
            value["archived"] = json!(true);
        }
        if full {
            value["project"] = json!(self.project.name);
            value["notes"] = json!(task.notes);
            value["created_at"] = json!(task.created_at);
            value["completed_at"] = json!(task.completed_at);
        } else if !task.notes.is_empty() {
            value["has_notes"] = json!(true);
        }
        value
    }

    /// A lane by name ("In Progress") or status word ("doing", "to do", "done").
    fn lane(&self, wanted: &str) -> Result<&Lane, CoreError> {
        let wanted = wanted.trim().to_lowercase();
        if let Some(lane) = self.lanes.iter().find(|lane| lane.name.to_lowercase() == wanted) {
            return Ok(lane);
        }
        let status = match wanted.replace(['-', '_'], " ").as_str() {
            "backlog" => Some(TaskStatus::Backlog),
            "todo" | "to do" => Some(TaskStatus::Todo),
            "doing" | "in progress" | "started" => Some(TaskStatus::Doing),
            "done" | "complete" | "completed" | "closed" => Some(TaskStatus::Done),
            _ => None,
        };
        status.and_then(|status| self.lanes.iter().find(|lane| lane.status == status)).ok_or_else(|| {
            let names: Vec<&str> = self.lanes.iter().map(|lane| lane.name.as_str()).collect();
            CoreError::invalid(format!("No lane '{wanted}' in {}. Lanes: {}.", self.project.key, names.join(", ")))
        })
    }

    /// For filtering: the lane with this name, or every lane with this status ("doing" is In Progress
    /// and Review).
    fn lanes_matching(&self, wanted: &str) -> Result<Vec<String>, CoreError> {
        let lane = self.lane(wanted)?;
        if lane.name.eq_ignore_ascii_case(wanted.trim()) {
            return Ok(vec![lane.id.clone()]);
        }
        Ok(self.lanes.iter().filter(|other| other.status == lane.status).map(|other| other.id.clone()).collect())
    }

    fn label_ids(&self, names: &[String]) -> Result<Vec<String>, CoreError> {
        names
            .iter()
            .map(|name| {
                self.labels
                    .iter()
                    .find(|label| label.name.eq_ignore_ascii_case(name.trim()))
                    .map(|label| label.id.clone())
                    .ok_or_else(|| {
                        let known: Vec<&str> = self.labels.iter().map(|label| label.name.as_str()).collect();
                        CoreError::invalid(format!(
                            "No label '{name}' in {}. Labels: {}.",
                            self.project.key,
                            if known.is_empty() { "none yet".to_string() } else { known.join(", ") }
                        ))
                    })
            })
            .collect()
    }

    fn module_id(&self, name: &str) -> Result<Option<String>, CoreError> {
        if name.trim().is_empty() {
            return Ok(None);
        }
        self.modules
            .iter()
            .find(|module| module.name.eq_ignore_ascii_case(name.trim()))
            .map(|module| Some(module.id.clone()))
            .ok_or_else(|| {
                let known: Vec<&str> = self.modules.iter().map(|module| module.name.as_str()).collect();
                CoreError::invalid(format!(
                    "No module '{name}' in {}. Modules: {}.",
                    self.project.key,
                    if known.is_empty() { "none yet".to_string() } else { known.join(", ") }
                ))
            })
    }
}

/// An assignee by name, or "me" for whoever this call acts as. Empty means no one. Archived and unknown
/// names are refused with the list of real ones, so a typo can't assign work to no one in particular.
fn assignee_id(assignees: &[Assignee], name: &str) -> Result<Option<String>, CoreError> {
    let name = name.trim();
    if name.is_empty() {
        return Ok(None);
    }
    let wanted = if name.eq_ignore_ascii_case("me") {
        let acting = crate::store::acting_assignee();
        // A server token holds the assignee's id, so a rename doesn't break it; the local command
        // names one.
        if let Some(me) = assignees.iter().find(|assignee| assignee.id == acting) {
            return if me.archived {
                Err(CoreError::invalid(format!("{} is archived. Restore them in People to take work.", me.name)))
            } else {
                Ok(Some(me.id.clone()))
            };
        }
        if acting.is_empty() {
            return Err(CoreError::invalid(
                "'me' needs a token tied to an assignee: openboard-server token create \"Claude\" --scope agent --as Claude \
                 (or OPENBOARD_ASSIGNEE for the local command). Use a name instead.",
            ));
        }
        acting
    } else {
        name.to_string()
    };
    let known = || {
        let names: Vec<&str> = assignees.iter().filter(|a| !a.archived).map(|a| a.name.as_str()).collect();
        if names.is_empty() { "none yet; add people and agents in the app".to_string() } else { names.join(", ") }
    };
    match assignees.iter().find(|assignee| assignee.name.eq_ignore_ascii_case(&wanted)) {
        Some(assignee) if !assignee.archived => Ok(Some(assignee.id.clone())),
        Some(assignee) => Err(CoreError::invalid(format!("{} is archived. Assignees: {}.", assignee.name, known()))),
        None => Err(CoreError::invalid(format!("No assignee '{wanted}'. Assignees: {}.", known()))),
    }
}

/// A filter: `None` for no filter, `Some(None)` for unassigned items, `Some(Some(id))` for one assignee.
/// Archived assignees still filter, so their old items can be found.
fn assignee_filter(store: &ProjectStore, args: &Args) -> Result<Option<Option<String>>, CoreError> {
    let Some(name) = args.text("assignee").filter(|name| !name.trim().is_empty()) else { return Ok(None) };
    if name.trim().eq_ignore_ascii_case("none") || name.trim().eq_ignore_ascii_case("unassigned") {
        return Ok(Some(None));
    }
    let assignees: Vec<Assignee> =
        store.assignees(true)?.into_iter().map(|assignee| Assignee { archived: false, ..assignee }).collect();
    Ok(Some(assignee_id(&assignees, &name)?))
}

fn next_up(store: &ProjectStore) -> Result<Value, CoreError> {
    let mut contexts: Vec<Context> = Vec::new();
    let mut shown = Vec::new();
    for lane in store.next_up()? {
        if !contexts.iter().any(|context| context.project.id == lane.project_id) {
            let project = store
                .projects(false)?
                .into_iter()
                .find(|project| project.id == lane.project_id)
                .ok_or_else(|| CoreError::not_found(&lane.project_id))?;
            contexts.push(Context::load(store, project)?);
        }
        let context = contexts.iter().find(|context| context.project.id == lane.project_id).expect("loaded above");
        let lane_name = context.lanes.iter().find(|item| item.id == lane.lane_id).map(|item| item.name.clone());
        shown.push(json!({
            "project": context.project.key,
            "project_name": context.project.name,
            "lane": lane_name,
            "total": lane.total,
            "items": lane.tasks.iter().map(|task| context.task_json(task, false)).collect::<Vec<_>>(),
        }));
    }
    Ok(json!(shown))
}

fn list_assignees(store: &ProjectStore) -> Result<Value, CoreError> {
    let mut open: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for project in store.projects(false)? {
        for task in store.tasks(project.id)? {
            if let (Some(id), true) = (task.assignee_id, task.status != TaskStatus::Done) {
                *open.entry(id).or_default() += 1;
            }
        }
    }
    let acting = crate::store::acting_assignee();
    Ok(json!(
        store
            .assignees(false)?
            .into_iter()
            .map(|assignee| {
                let mut value = json!({
                    "name": assignee.name,
                    "kind": assignee.kind.as_str(),
                    "open_tasks": open.get(&assignee.id).copied().unwrap_or(0),
                });
                if !acting.is_empty() && (assignee.id == acting || assignee.name.eq_ignore_ascii_case(&acting)) {
                    value["me"] = json!(true);
                }
                value
            })
            .collect::<Vec<_>>()
    ))
}

fn project_by_key(store: &ProjectStore, key: &str) -> Result<Project, CoreError> {
    let projects = store.projects(true)?;
    projects
        .iter()
        .find(|project| project.key.eq_ignore_ascii_case(key.trim()))
        .or_else(|| projects.iter().find(|project| project.name.eq_ignore_ascii_case(key.trim())))
        .cloned()
        .ok_or_else(|| {
            let keys: Vec<String> =
                projects.iter().filter(|p| !p.archived).map(|p| format!("{} ({})", p.key, p.name)).collect();
            let known = if keys.is_empty() { "none yet; create one in the app".to_string() } else { keys.join(", ") };
            CoreError::invalid(format!("No project '{key}'. Projects: {known}."))
        })
}

/// `WEB-12` → the project's context and the task.
fn find_task(store: &ProjectStore, id: &str) -> Result<(Context, TaskItem), CoreError> {
    let id = id.trim();
    let (key, number) = id
        .rsplit_once('-')
        .and_then(|(key, number)| number.parse::<i64>().ok().map(|number| (key, number)))
        .ok_or_else(|| CoreError::invalid(format!("'{id}' is not a task id. Ids look like WEB-12.")))?;
    let context = Context::load(store, project_by_key(store, key)?)?;
    let task = store
        .tasks(context.project.id.clone())?
        .into_iter()
        .chain(store.archived_tasks(context.project.id.clone())?)
        .find(|task| task.number == number)
        .ok_or_else(|| CoreError::invalid(format!("No task {id}.")))?;
    Ok((context, task))
}

fn parse_priority(text: &str) -> Result<Priority, CoreError> {
    let text = text.trim().to_lowercase();
    let text = if text == "no priority" || text.is_empty() { "none".to_string() } else { text };
    Priority::parse(&text)
        .ok_or_else(|| CoreError::invalid(format!("Priority '{text}' is not one of none, low, medium, high, urgent.")))
}

fn parse_kind(text: &str) -> Result<TaskKind, CoreError> {
    let text = text.trim().to_lowercase();
    TaskKind::parse(&text)
        .ok_or_else(|| CoreError::invalid(format!("Type '{text}' is not one of task, bug, feature, improvement.")))
}

fn list_projects(store: &ProjectStore) -> Result<Value, CoreError> {
    let mut projects = Vec::new();
    for project in store.projects(false)? {
        let context = Context::load(store, project)?;
        let tasks = store.tasks(context.project.id.clone())?;
        let open = tasks.iter().filter(|task| task.status != TaskStatus::Done).count();
        projects.push(json!({
            "key": context.project.key,
            "name": context.project.name,
            "open_tasks": open,
            "done_tasks": tasks.len() - open,
            "lanes": context.lanes.iter().map(|lane| json!({ "name": lane.name, "status": lane.status.as_str() })).collect::<Vec<_>>(),
            "labels": context.labels.iter().map(|label| label.name.clone()).collect::<Vec<_>>(),
            "modules": context.modules.iter().map(|module| module.name.clone()).collect::<Vec<_>>(),
        }));
    }
    Ok(json!(projects))
}

fn list_tasks(store: &ProjectStore, args: &Args) -> Result<Value, CoreError> {
    let context = Context::load(store, project_by_key(store, &args.required("project")?)?)?;
    let lanes = args.text("status").filter(|s| !s.is_empty()).map(|s| context.lanes_matching(&s)).transpose()?;
    // The command sends `labels` (from --label); MCP sends `label`.
    let label_names = args.text("label").filter(|s| !s.is_empty()).map(|s| vec![s]).or_else(|| args.list("labels"));
    let label = label_names.filter(|names| !names.is_empty()).map(|names| context.label_ids(&names)).transpose()?;
    let module = args.text("module").filter(|s| !s.is_empty()).map(|s| context.module_id(&s)).transpose()?.flatten();
    let assignee = assignee_filter(store, args)?;
    let include_done = args.flag("include_done")
        || lanes.as_ref().is_some_and(|ids| {
            context.lanes.iter().any(|lane| ids.contains(&lane.id) && lane.status == TaskStatus::Done)
        });
    if args.flag("archived") {
        let archived = store.archived_tasks(context.project.id.clone())?;
        return Ok(json!(archived.iter().map(|task| context.task_json(task, false)).collect::<Vec<_>>()));
    }
    // Board order: lane by lane, then each lane's order.
    let mut tasks = store.tasks(context.project.id.clone())?;
    tasks.sort_by_key(|task| {
        (context.lanes.iter().position(|lane| lane.id == task.lane_id).unwrap_or(usize::MAX), task.sort_order)
    });
    let listed: Vec<Value> = tasks
        .iter()
        .filter(|task| include_done || task.status != TaskStatus::Done)
        .filter(|task| lanes.as_ref().is_none_or(|ids| ids.contains(&task.lane_id)))
        .filter(|task| label.as_ref().is_none_or(|ids| ids.iter().all(|id| task.label_ids.contains(id))))
        .filter(|task| module.as_ref().is_none_or(|id| task.module_id.as_ref() == Some(id)))
        .filter(|task| assignee.as_ref().is_none_or(|wanted| &task.assignee_id == wanted))
        .map(|task| context.task_json(task, false))
        .collect();
    Ok(json!(listed))
}

fn get_task(store: &ProjectStore, args: &Args) -> Result<Value, CoreError> {
    let (context, task) = find_task(store, &args.required("id")?)?;
    let mut value = context.task_json(&task, true);
    value["history"] = json!(
        store
            .task_history(task.id.clone())?
            .into_iter()
            .map(|change| json!({ "at": change.at, "field": change.field, "from": change.old_value, "to": change.new_value }))
            .collect::<Vec<_>>()
    );
    Ok(value)
}

fn search_tasks(store: &ProjectStore, args: &Args) -> Result<Value, CoreError> {
    let limit = args.0.get("limit").and_then(Value::as_u64).unwrap_or(20).min(100) as u32;
    let assignee = assignee_filter(store, args)?;
    // With a filter, rank every match and filter before the limit, so it counts matching items only.
    let found = store.search(args.required("query")?, if assignee.is_some() { u32::MAX } else { limit })?;
    let projects = store.projects(false)?;
    let mut results = Vec::new();
    for task in found
        .tasks
        .into_iter()
        .filter(|task| assignee.as_ref().is_none_or(|wanted| &task.assignee_id == wanted))
        .take(limit as usize)
    {
        if let Some(project) = projects.iter().find(|project| project.id == task.project_id) {
            results.push(Context::load(store, project.clone())?.task_json(&task, false));
        }
    }
    Ok(json!(results))
}

fn create_task(store: &ProjectStore, args: &Args) -> Result<Value, CoreError> {
    let context = Context::load(store, project_by_key(store, &args.required("project")?)?)?;
    let lane = match args.text("status").filter(|s| !s.is_empty()) {
        Some(status) => context.lane(&status)?.clone(),
        None => context.lane("todo").or_else(|_| context.lane("backlog"))?.clone(),
    };
    // Check everything before creating, so a bad label leaves no half-made task behind.
    let labels = args.list("labels").map(|names| context.label_ids(&names)).transpose()?;
    let module = args.text("module").map(|name| context.module_id(&name)).transpose()?.flatten();
    let assignee = args.text("assignee").map(|name| assignee_id(&context.assignees, &name)).transpose()?.flatten();
    let priority = args.text("priority").map(|p| parse_priority(&p)).transpose()?;
    let kind = args.text("type").map(|k| parse_kind(&k)).transpose()?;
    let due = args.text("due").filter(|d| !d.trim().is_empty());
    if let Some(due) = &due {
        crate::model::validate_date(due)?;
    }

    let created = store.create_task(lane.id.clone(), args.required("title")?, args.flag("top"))?;
    let task = TaskItem {
        notes: args.text("notes").unwrap_or_default(),
        priority: priority.unwrap_or(created.priority),
        kind: kind.unwrap_or(created.kind),
        due_date: due,
        module_id: module,
        ..created.clone()
    };
    let mut task = if task != created { store.update_task(task)? } else { task };
    if let Some(labels) = labels.filter(|labels| !labels.is_empty()) {
        task = store.set_task_labels(task.id.clone(), labels)?;
    }
    if assignee.is_some() {
        task = store.set_task_assignee(task.id.clone(), assignee)?;
    }
    Ok(context.task_json(&task, true))
}

fn update_task(store: &ProjectStore, args: &Args) -> Result<Value, CoreError> {
    let (context, saved) = find_task(store, &args.required("id")?)?;
    let mut task = saved.clone();
    if let Some(title) = args.text("title") {
        task.title = title;
    }
    if let Some(notes) = args.text("notes") {
        task.notes = notes;
    }
    if let Some(more) = args.text("append_notes").filter(|text| !text.trim().is_empty()) {
        task.notes = if task.notes.trim().is_empty() { more } else { format!("{}\n\n{}", task.notes.trim_end(), more) };
    }
    if let Some(priority) = args.text("priority") {
        task.priority = parse_priority(&priority)?;
    }
    if let Some(kind) = args.text("type") {
        task.kind = parse_kind(&kind)?;
    }
    if let Some(due) = args.text("due") {
        task.due_date = if due.trim().is_empty() { None } else { Some(due.trim().to_string()) };
    }
    if let Some(module) = args.text("module") {
        task.module_id = context.module_id(&module)?;
    }
    let mut labels = task.label_ids.clone();
    if let Some(names) = args.list("labels") {
        labels = context.label_ids(&names)?;
    }
    for id in args.list("add_labels").map(|names| context.label_ids(&names)).transpose()?.unwrap_or_default() {
        if !labels.contains(&id) {
            labels.push(id);
        }
    }
    let removed = args.list("remove_labels").map(|names| context.label_ids(&names)).transpose()?.unwrap_or_default();
    labels.retain(|id| !removed.contains(id));
    let lane =
        args.text("status").filter(|s| !s.is_empty()).map(|status| context.lane(&status).cloned()).transpose()?;
    let assignee = args.text("assignee").map(|name| assignee_id(&context.assignees, &name)).transpose()?;

    if task != saved {
        task = store.update_task(task)?;
    }
    let mut sorted_old = saved.label_ids.clone();
    sorted_old.sort();
    let mut sorted_new = labels.clone();
    sorted_new.sort();
    if sorted_old != sorted_new {
        task = store.set_task_labels(task.id.clone(), labels)?;
    }
    if let Some(assignee) = assignee.filter(|assignee| assignee != &task.assignee_id) {
        task = store.set_task_assignee(task.id.clone(), assignee)?;
    }
    if let Some(lane) = lane.filter(|lane| lane.id != task.lane_id) {
        task = store.move_task(task.id.clone(), lane.id, 0)?;
    }
    Ok(context.task_json(&task, true))
}

fn archive_task(store: &ProjectStore, args: &Args) -> Result<Value, CoreError> {
    let (context, task) = find_task(store, &args.required("id")?)?;
    Ok(context.task_json(&store.archive_task(task.id)?, true))
}

fn restore_task(store: &ProjectStore, args: &Args) -> Result<Value, CoreError> {
    let (context, task) = find_task(store, &args.required("id")?)?;
    Ok(context.task_json(&store.restore_task(task.id)?, true))
}

fn delete_task(store: &ProjectStore, args: &Args) -> Result<Value, CoreError> {
    let (context, task) = find_task(store, &args.required("id")?)?;
    let id = format!("{}-{}", context.project.key, task.number);
    store.delete_task(task.id)?;
    Ok(json!({ "deleted": id }))
}

// MARK: Projects, lanes, labels, modules, and people

const COLORS: [&str; 10] = ["indigo", "blue", "teal", "green", "yellow", "orange", "red", "pink", "purple", "gray"];

fn color(args: &Args) -> Result<Option<String>, CoreError> {
    match args.text("color").map(|color| color.trim().to_lowercase()) {
        None => Ok(None),
        Some(color) if color.is_empty() => Ok(Some(String::new())),
        Some(color) if COLORS.contains(&color.as_str()) => Ok(Some(color)),
        Some(color) => Err(CoreError::invalid(format!("No color '{color}'. Colors: {}.", COLORS.join(", ")))),
    }
}

/// A whole number, given as one (MCP) or as text (`openboard tool … --index 2`).
fn number(args: &Args, key: &str) -> Result<Option<i64>, CoreError> {
    match args.0.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) if text.trim().is_empty() => Ok(None),
        Some(value) => value
            .as_i64()
            .or_else(|| value.as_str().and_then(|text| text.trim().parse().ok()))
            .map(Some)
            .ok_or_else(|| CoreError::invalid(format!("{key} is a whole number."))),
    }
}

fn index(args: &Args) -> Result<Option<u32>, CoreError> {
    match number(args, "index")? {
        None => Ok(None),
        Some(index) if index >= 0 => Ok(Some(index.min(i64::from(u32::MAX)) as u32)),
        Some(_) => Err(CoreError::invalid("index counts from 0.")),
    }
}

/// One item by name, ignoring case; an unknown name is refused with the list of real ones.
fn named<'a, T>(
    items: &'a [T],
    name: &str,
    what: &str,
    place: &str,
    name_of: impl Fn(&T) -> &str,
) -> Result<&'a T, CoreError> {
    let name = name.trim();
    items.iter().find(|item| name_of(item).eq_ignore_ascii_case(name)).ok_or_else(|| {
        let known: Vec<&str> = items.iter().map(&name_of).collect();
        let known = if known.is_empty() { "none yet".to_string() } else { known.join(", ") };
        CoreError::invalid(format!(
            "No {what} '{name}'{place}. {what_title}s: {known}.",
            what_title = capitalized(what)
        ))
    })
}

fn capitalized(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map(|first| first.to_uppercase().chain(chars).collect()).unwrap_or_default()
}

fn project_json(store: &ProjectStore, project: &Project) -> Result<Value, CoreError> {
    let context = Context::load(store, project.clone())?;
    Ok(json!({
        "key": project.key,
        "name": project.name,
        "icon": project.icon,
        "color": project.color,
        "notes": project.notes,
        "archived": project.archived,
        "lanes": context.lanes.iter().map(|lane| json!({ "name": lane.name, "status": lane.status.as_str() })).collect::<Vec<_>>(),
        "labels": context.labels.iter().map(|label| json!({ "name": label.name, "color": label.color })).collect::<Vec<_>>(),
        "modules": context.modules.iter().map(|module| json!({ "name": module.name, "description": module.description })).collect::<Vec<_>>(),
    }))
}

fn board_status(text: &str) -> Result<TaskStatus, CoreError> {
    match text.trim().to_lowercase().replace(['-', '_'], " ").as_str() {
        "todo" | "to do" => Ok(TaskStatus::Todo),
        "doing" | "in progress" => Ok(TaskStatus::Doing),
        "done" => Ok(TaskStatus::Done),
        "backlog" => Err(CoreError::invalid("A project has one backlog. Board lanes are todo, doing, or done.")),
        other => Err(CoreError::invalid(format!("No status '{other}'. Lanes are todo, doing, or done."))),
    }
}

fn create_project(store: &ProjectStore, args: &Args) -> Result<Value, CoreError> {
    let draft = crate::model::NewProject {
        key: args.text("key").unwrap_or_default(),
        icon: args.text("icon").unwrap_or_default(),
        color: color(args)?.unwrap_or_default(),
        ..crate::model::NewProject::named(args.required("name")?)
    };
    let mut project = store.create_project_from(draft)?;
    if let Some(notes) = args.text("notes").filter(|notes| !notes.is_empty()) {
        project = store.update_project(Project { notes, ..project })?;
    }
    project_json(store, &project)
}

fn update_project(store: &ProjectStore, args: &Args) -> Result<Value, CoreError> {
    let saved = project_by_key(store, &args.required("project")?)?;
    // Everything is checked before anything is saved, so a refused call changes nothing.
    let place = index(args)?;
    if place.is_some() && saved.archived {
        return Err(CoreError::invalid("An archived project has no place in the list. Restore it first."));
    }
    let mut project = saved.clone();
    if let Some(name) = args.text("name") {
        project.name = name;
    }
    if let Some(key) = args.text("key") {
        project.key = key;
    }
    if let Some(icon) = args.text("icon") {
        project.icon = icon;
    }
    if let Some(color) = color(args)?.filter(|color| !color.is_empty()) {
        project.color = color;
    }
    if let Some(notes) = args.text("notes") {
        project.notes = notes;
    }
    if let Some(colors) = args.list("theme_colors") {
        project.theme_colors = colors;
    }
    if let Some(mode) = args.text("theme_mode") {
        project.theme_mode = match mode.trim().to_lowercase().as_str() {
            "auto" => crate::model::ThemeMode::Auto,
            "light" => crate::model::ThemeMode::Light,
            "dark" => crate::model::ThemeMode::Dark,
            other => return Err(CoreError::invalid(format!("No theme mode '{other}'. Use auto, light, or dark."))),
        };
    }
    if let Some(value) = number(args, "theme_intensity")? {
        project.theme_intensity = value;
    }
    if let Some(value) = number(args, "theme_grain")? {
        project.theme_grain = value;
    }
    if project != saved {
        project = store.update_project(project)?;
    }
    if let Some(index) = place {
        store.move_project(project.id.clone(), index)?;
    }
    project_json(store, &project)
}

fn set_project_archived(store: &ProjectStore, args: &Args, archived: bool) -> Result<Value, CoreError> {
    let project = project_by_key(store, &args.required("project")?)?;
    let project = store.set_project_archived(project.id, archived)?;
    project_json(store, &project)
}

fn create_lane(store: &ProjectStore, args: &Args) -> Result<Value, CoreError> {
    let project = project_by_key(store, &args.required("project")?)?;
    store.create_lane(project.id.clone(), args.required("name")?, board_status(&args.required("status")?)?)?;
    project_json(store, &project)
}

fn update_lane(store: &ProjectStore, args: &Args) -> Result<Value, CoreError> {
    let project = project_by_key(store, &args.required("project")?)?;
    let lanes = store.lanes(project.id.clone())?;
    let place = format!(" in {}", project.key);
    let lane = named(&lanes, &args.required("lane")?, "lane", &place, |lane| lane.name.as_str())?.clone();
    let status = args.text("status").filter(|s| !s.trim().is_empty()).map(|s| board_status(&s)).transpose()?;
    let place = index(args)?;
    // The backlog's rules, checked before anything is saved, so a refused call changes nothing.
    if lane.status == TaskStatus::Backlog && (status.is_some() || place.is_some()) {
        return Err(CoreError::invalid(
            "The backlog stays the backlog, off the board: it can be renamed, not given a status or moved.",
        ));
    }
    if let Some(name) = args.text("name").filter(|name| name.trim() != lane.name) {
        store.rename_lane(lane.id.clone(), name)?;
    }
    if let Some(status) = status.filter(|status| *status != lane.status) {
        store.set_lane_status(lane.id.clone(), status)?;
    }
    if let Some(index) = place {
        store.move_lane(lane.id.clone(), index)?;
    }
    project_json(store, &project)
}

fn delete_lane(store: &ProjectStore, args: &Args) -> Result<Value, CoreError> {
    let project = project_by_key(store, &args.required("project")?)?;
    let lanes = store.lanes(project.id.clone())?;
    let place = format!(" in {}", project.key);
    let lane = named(&lanes, &args.required("lane")?, "lane", &place, |lane| lane.name.as_str())?;
    let target = named(&lanes, &args.required("move_to")?, "lane", &place, |lane| lane.name.as_str())?;
    store.delete_lane(lane.id.clone(), target.id.clone())?;
    project_json(store, &project)
}

fn create_label(store: &ProjectStore, args: &Args) -> Result<Value, CoreError> {
    let project = project_by_key(store, &args.required("project")?)?;
    let color = color(args)?.filter(|color| !color.is_empty()).unwrap_or_else(|| "gray".into());
    store.create_label(project.id.clone(), args.required("name")?, color)?;
    project_json(store, &project)
}

fn update_label(store: &ProjectStore, args: &Args) -> Result<Value, CoreError> {
    let project = project_by_key(store, &args.required("project")?)?;
    let labels = store.labels(project.id.clone())?;
    let place = format!(" in {}", project.key);
    let mut label = named(&labels, &args.required("label")?, "label", &place, |label| label.name.as_str())?.clone();
    if let Some(name) = args.text("name") {
        label.name = name;
    }
    if let Some(color) = color(args)?.filter(|color| !color.is_empty()) {
        label.color = color;
    }
    store.update_label(label)?;
    project_json(store, &project)
}

fn delete_label(store: &ProjectStore, args: &Args) -> Result<Value, CoreError> {
    let project = project_by_key(store, &args.required("project")?)?;
    let labels = store.labels(project.id.clone())?;
    let place = format!(" in {}", project.key);
    let label = named(&labels, &args.required("label")?, "label", &place, |label| label.name.as_str())?;
    store.delete_label(label.id.clone())?;
    project_json(store, &project)
}

fn create_module(store: &ProjectStore, args: &Args) -> Result<Value, CoreError> {
    let project = project_by_key(store, &args.required("project")?)?;
    store.create_module(project.id.clone(), args.required("name")?, args.text("description").unwrap_or_default())?;
    project_json(store, &project)
}

fn update_module(store: &ProjectStore, args: &Args) -> Result<Value, CoreError> {
    let project = project_by_key(store, &args.required("project")?)?;
    let modules = store.modules(project.id.clone())?;
    let place = format!(" in {}", project.key);
    let mut module =
        named(&modules, &args.required("module")?, "module", &place, |module| module.name.as_str())?.clone();
    if let Some(name) = args.text("name") {
        module.name = name;
    }
    if let Some(description) = args.text("description") {
        module.description = description;
    }
    store.update_module(module)?;
    project_json(store, &project)
}

fn delete_module(store: &ProjectStore, args: &Args) -> Result<Value, CoreError> {
    let project = project_by_key(store, &args.required("project")?)?;
    let modules = store.modules(project.id.clone())?;
    let place = format!(" in {}", project.key);
    let module = named(&modules, &args.required("module")?, "module", &place, |module| module.name.as_str())?;
    store.delete_module(module.id.clone())?;
    project_json(store, &project)
}

fn assignee_kind(text: &str) -> Result<crate::model::AssigneeKind, CoreError> {
    crate::model::AssigneeKind::parse(&text.trim().to_lowercase())
        .ok_or_else(|| CoreError::invalid(format!("No kind '{text}'. Use person or agent.")))
}

fn assignee_json(assignee: &Assignee) -> Value {
    json!({
        "name": assignee.name,
        "kind": assignee.kind.as_str(),
        "color": assignee.color,
        "icon": assignee.icon,
        "archived": assignee.archived,
    })
}

fn create_assignee(store: &ProjectStore, args: &Args) -> Result<Value, CoreError> {
    let kind =
        args.text("kind").filter(|k| !k.trim().is_empty()).map(|k| assignee_kind(&k)).transpose()?.unwrap_or_default();
    let mut assignee = store.create_assignee(args.required("name")?, kind, color(args)?.unwrap_or_default())?;
    if let Some(icon) = args.text("icon").filter(|icon| !icon.trim().is_empty()) {
        assignee = store.update_assignee(Assignee { icon, ..assignee })?;
    }
    Ok(assignee_json(&assignee))
}

fn update_assignee(store: &ProjectStore, args: &Args) -> Result<Value, CoreError> {
    let assignees = store.assignees(true)?;
    let mut assignee =
        named(&assignees, &args.required("assignee")?, "assignee", "", |assignee| assignee.name.as_str())?.clone();
    if let Some(name) = args.text("name") {
        assignee.name = name;
    }
    if let Some(kind) = args.text("kind").filter(|k| !k.trim().is_empty()) {
        assignee.kind = assignee_kind(&kind)?;
    }
    if let Some(color) = color(args)?.filter(|color| !color.is_empty()) {
        assignee.color = color;
    }
    if let Some(icon) = args.text("icon") {
        assignee.icon = icon;
    }
    match args.0.get("archived") {
        Some(Value::Bool(archived)) => assignee.archived = *archived,
        Some(Value::String(text)) => {
            assignee.archived = match text.trim() {
                "true" | "yes" => true,
                "false" | "no" => false,
                other => return Err(CoreError::invalid(format!("archived is true or false, not '{other}'."))),
            }
        }
        _ => {}
    }
    Ok(assignee_json(&store.update_assignee(assignee)?))
}

// MARK: MCP

/// The tools that only read, for agents that may look but not change anything.
pub const READ_ONLY_TOOLS: &[&str] =
    &["list_projects", "list_tasks", "get_task", "search_tasks", "list_assignees", "next_up"];

/// Answers one MCP (JSON-RPC 2.0) message. Notifications get no answer.
pub fn handle_mcp(store: &Arc<ProjectStore>, message: &Value) -> Option<Value> {
    handle_mcp_with(store, message, false)
}

/// [`handle_mcp`], offering only [`READ_ONLY_TOOLS`] when `read_only` is set.
pub fn handle_mcp_with(store: &Arc<ProjectStore>, message: &Value, read_only: bool) -> Option<Value> {
    answer_mcp(message, read_only, &|tool, args| call(store, tool, args))
}

/// Answers one MCP message, running tools with `run`: on a store here ([`call`]), or on an OpenBoard
/// server (`openboard --server … mcp`), so both offer the same tools in the same way.
pub fn answer_mcp(
    message: &Value,
    read_only: bool,
    run: &dyn Fn(&str, &Value) -> Result<Value, CoreError>,
) -> Option<Value> {
    let offered = |name: &str| !read_only || READ_ONLY_TOOLS.contains(&name);
    let id = message.get("id").cloned();
    let method = message.get("method").and_then(Value::as_str).unwrap_or("");
    let params = message.get("params").cloned().unwrap_or(Value::Null);
    let result = match method {
        "initialize" => Ok(json!({
            "protocolVersion": params.get("protocolVersion").and_then(Value::as_str).unwrap_or("2025-06-18"),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "openboard", "version": env!("CARGO_PKG_VERSION") },
            "instructions": guide(),
        })),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({
            "tools": TOOLS.iter().filter(|tool| offered(tool.name)).map(|tool| json!({
                "name": tool.name,
                "description": tool.description,
                "inputSchema": (tool.schema)(),
            })).collect::<Vec<_>>()
        })),
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            // Tool errors are answers the agent can read and fix, not protocol errors.
            let (text, is_error) = if TOOLS.iter().any(|tool| tool.name == name && offered(name)) {
                match run(name, &args) {
                    Ok(value) => (serde_json::to_string_pretty(&value).unwrap_or_default(), false),
                    Err(error) => (error.to_string(), true),
                }
            } else {
                (format!("Unknown tool '{name}'."), true)
            };
            Ok(json!({ "content": [{ "type": "text", "text": text }], "isError": is_error }))
        }
        _ if id.is_none() => return None,
        _ => Err(json!({ "code": -32601, "message": format!("Method not found: {method}") })),
    };
    let id = id?;
    Some(match result {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err(error) => json!({ "jsonrpc": "2.0", "id": id, "error": error }),
    })
}

// MARK: Command line

/// What a command line asks for.
#[derive(Debug, PartialEq)]
pub enum Command {
    Help,
    Mcp,
    Tool(&'static str, Value),
    /// Delete needs `--yes`; without it the command explains instead.
    Refused(String),
}

/// Turns `openboard edit WEB-12 --title X --add-label Bug` into a tool and its arguments. `--store`
/// is taken out before this.
pub fn parse_command(args: &[String]) -> Result<Command, CoreError> {
    let Some((command, rest)) = args.split_first() else { return Ok(Command::Help) };
    let mut positional = Vec::new();
    let mut options = Map::new();
    let mut index = 0;
    while index < rest.len() {
        let arg = &rest[index];
        if let Some(name) = arg.strip_prefix("--") {
            let key = name.replace('-', "_");
            match key.as_str() {
                "all" | "top" | "yes" | "archived" | "include_done" => {
                    // `--archived false` restores through `tool update_assignee`.
                    let value = match rest.get(index + 1).map(String::as_str) {
                        Some(word @ ("true" | "false")) => {
                            index += 1;
                            word == "true"
                        }
                        _ => true,
                    };
                    options.insert(key, json!(value));
                }
                "no_due" => {
                    options.insert("due".into(), json!(""));
                }
                "no_module" => {
                    options.insert("module".into(), json!(""));
                }
                "no_assignee" => {
                    options.insert("assignee".into(), json!(""));
                }
                _ => {
                    let value =
                        rest.get(index + 1).ok_or_else(|| CoreError::invalid(format!("--{name} needs a value.")))?;
                    index += 1;
                    // `openboard tool` passes fields as the tool names them (`--label` for update_label).
                    let key = match key.as_str() {
                        _ if command == "tool" => key,
                        "label" => "labels".to_string(),
                        "add_label" => "add_labels".to_string(),
                        "remove_label" => "remove_labels".to_string(),
                        _ => key,
                    };
                    if key.ends_with("labels") {
                        let list = options.entry(key).or_insert_with(|| json!([]));
                        if let Some(items) = list.as_array_mut() {
                            items.extend(value.split(',').map(|part| json!(part.trim())));
                        }
                    } else if key == "limit" {
                        options.insert(
                            key,
                            json!(value.parse::<u64>().map_err(|_| CoreError::invalid("--limit takes a number."))?),
                        );
                    } else {
                        options.insert(key, json!(value));
                    }
                }
            }
        } else {
            positional.push(arg.clone());
        }
        index += 1;
    }
    let need = |count: usize, usage: &str| -> Result<(), CoreError> {
        if positional.len() < count { Err(CoreError::invalid(format!("Usage: openboard {usage}"))) } else { Ok(()) }
    };
    let tool = match command.as_str() {
        "help" | "--help" | "-h" => return Ok(Command::Help),
        "mcp" => return Ok(Command::Mcp),
        "projects" => "list_projects",
        "assignees" | "people" => "list_assignees",
        "next" | "next-up" => "next_up",
        "tool" => {
            need(1, "tool <NAME> [--field value]…  (any MCP tool, like create_label --project WEB --name Bug)")?;
            let name = positional[0].replace('-', "_");
            if positional.len() > 1 {
                return Err(CoreError::invalid("Give tool fields as --name value pairs."));
            }
            let Some(tool) = TOOLS.iter().map(|tool| tool.name).chain(["delete_task"]).find(|known| *known == name)
            else {
                let names: Vec<&str> = TOOLS.iter().map(|tool| tool.name).collect();
                return Err(CoreError::invalid(format!("No tool '{name}'. Tools: {}.", names.join(", "))));
            };
            if tool == "delete_task" && options.remove("yes") != Some(json!(true)) {
                return Ok(Command::Refused("Deleting can't be undone. Add --yes to confirm.".into()));
            }
            tool
        }
        "tasks" => {
            need(1, "tasks <PROJECT> [--status S] [--label L] [--module M] [--assignee A] [--all]")?;
            options.insert("project".into(), json!(positional[0]));
            if options.remove("all").is_some() {
                options.insert("include_done".into(), json!(true));
            }
            "list_tasks"
        }
        "show" | "history" => {
            need(1, "show <ID>")?;
            options.insert("id".into(), json!(positional[0]));
            "get_task"
        }
        "search" => {
            need(1, "search <WORDS> [--limit N]")?;
            options.insert("query".into(), json!(positional.join(" ")));
            "search_tasks"
        }
        "add" => {
            need(
                2,
                "add <PROJECT> <TITLE> [--notes …] [--status …] [--priority …] [--type …] [--due …] [--label …] [--module …] [--assignee …]",
            )?;
            options.insert("project".into(), json!(positional[0]));
            options.insert("title".into(), json!(positional[1..].join(" ")));
            "create_task"
        }
        "edit" => {
            need(1, "edit <ID> [--title …] [--notes …] [--append-notes …] [--status …] [--priority …] [--label …] …")?;
            options.insert("id".into(), json!(positional[0]));
            "update_task"
        }
        "move" => {
            need(2, "move <ID> <LANE OR STATUS>")?;
            options.insert("id".into(), json!(positional[0]));
            options.insert("status".into(), json!(positional[1..].join(" ")));
            "update_task"
        }
        "done" => {
            need(1, "done <ID>")?;
            options.insert("id".into(), json!(positional[0]));
            options.insert("status".into(), json!("done"));
            "update_task"
        }
        "archive" | "restore" => {
            need(1, &format!("{command} <ID>"))?;
            options.insert("id".into(), json!(positional[0]));
            if command == "archive" { "archive_task" } else { "restore_task" }
        }
        "delete" => {
            need(1, "delete <ID> --yes")?;
            // Only a real yes deletes: `--yes false` refuses like no --yes at all.
            if options.remove("yes") != Some(json!(true)) {
                return Ok(Command::Refused(format!(
                    "Deleting {} can't be undone. Run `openboard delete {} --yes` to confirm.",
                    positional[0], positional[0]
                )));
            }
            options.insert("id".into(), json!(positional[0]));
            "delete_task"
        }
        other => return Err(CoreError::invalid(format!("Unknown command '{other}'. Run `openboard help`."))),
    };
    Ok(Command::Tool(tool, Value::Object(options)))
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_built_in_guide_stops_before_the_notes_for_code_changes() {
        let guide = super::guide();
        assert!(guide.starts_with("# Working with OpenBoard tasks"));
        assert!(guide.contains("## Where the data is"));
        assert!(!guide.contains("Working on OpenBoard's code"));
        assert!(!guide.contains("<!--"));
    }

    use super::*;
    use crate::store::IN_MEMORY;

    fn store() -> Arc<ProjectStore> {
        let store = ProjectStore::open(IN_MEMORY.into()).unwrap();
        let project = store.create_project("Website".into()).unwrap();
        let project = store.update_project(Project { key: "WEB".into(), ..project }).unwrap();
        store.create_label(project.id.clone(), "Bug".into(), "red".into()).unwrap();
        store.create_label(project.id.clone(), "Design".into(), "pink".into()).unwrap();
        store.create_module(project.id.clone(), "Launch".into(), String::new()).unwrap();
        store
    }

    fn run(store: &Arc<ProjectStore>, tool: &str, args: Value) -> Result<Value, CoreError> {
        call(store, tool, &args)
    }

    #[test]
    fn agents_create_edit_and_move_tasks_by_names() {
        let store = store();
        let created = run(
            &store,
            "create_task",
            json!({
                "project": "web", "title": "Fix the header", "priority": "high", "type": "bug",
                "labels": ["bug"], "module": "launch", "due": "2026-12-01", "notes": "Repro on Safari."
            }),
        )
        .unwrap();
        assert_eq!(created["id"], "WEB-1");
        assert_eq!((created["status"].as_str(), created["lane"].as_str()), (Some("todo"), Some("To Do")));
        assert_eq!((created["priority"].as_str(), created["type"].as_str()), (Some("high"), Some("bug")));
        assert_eq!(created["labels"], json!(["Bug"]));
        assert_eq!(created["module"], "Launch");

        let updated = run(
            &store,
            "update_task",
            json!({
                "id": "web-1", "title": "Fix the sticky header", "append_notes": "Also on Chrome.",
                "add_labels": ["Design"], "remove_labels": ["Bug"], "status": "In Progress", "due": ""
            }),
        )
        .unwrap();
        assert_eq!(updated["title"], "Fix the sticky header");
        assert_eq!(updated["notes"], "Repro on Safari.\n\nAlso on Chrome.");
        assert_eq!(updated["labels"], json!(["Design"]));
        assert_eq!(updated["status"], "doing");
        assert_eq!(updated["due"], Value::Null);

        let task = run(&store, "get_task", json!({ "id": "WEB-1" })).unwrap();
        let fields: Vec<&str> =
            task["history"].as_array().unwrap().iter().filter_map(|c| c["field"].as_str()).collect();
        for field in ["created", "title", "notes", "labels", "status", "due date", "priority", "type", "module"] {
            assert!(fields.contains(&field), "history has no {field}: {fields:?}");
        }

        let web = store.projects(false).unwrap().remove(0);
        store.create_lane(web.id.clone(), "Review".into(), TaskStatus::Doing).unwrap();
        run(
            &store,
            "create_task",
            json!({ "project": "WEB", "title": "In review", "status": "Review", "labels": "Bug" }),
        )
        .unwrap();
        let doing = run(&store, "list_tasks", json!({ "project": "WEB", "status": "doing" })).unwrap();
        assert_eq!(doing.as_array().unwrap().len(), 2, "doing covers In Progress and Review: {doing}");
        assert_eq!(
            run(&store, "list_tasks", json!({ "project": "WEB", "status": "review" }))
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            run(&store, "list_tasks", json!({ "project": "WEB", "labels": ["Bug"] })).unwrap()[0]["id"],
            "WEB-2"
        );
        assert!(run(&store, "list_tasks", json!({ "project": "WEB", "label": "Nope" })).is_err());
        run(&store, "delete_task", json!({ "id": "WEB-2" })).unwrap();

        run(&store, "update_task", json!({ "id": "WEB-1", "status": "done" })).unwrap();
        assert_eq!(run(&store, "list_tasks", json!({ "project": "WEB" })).unwrap(), json!([]));
        assert_eq!(
            run(&store, "list_tasks", json!({ "project": "WEB", "include_done": true }))
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            run(&store, "list_tasks", json!({ "project": "WEB", "status": "done" })).unwrap().as_array().unwrap().len(),
            1
        );
        assert_eq!(run(&store, "search_tasks", json!({ "query": "sticky" })).unwrap()[0]["id"], "WEB-1");
        assert_eq!(run(&store, "list_projects", json!({})).unwrap()[0]["done_tasks"], 1);
    }

    #[test]
    fn agents_assign_work_by_name_and_find_their_own() {
        let store = store();
        store.create_assignee("Dana".into(), crate::model::AssigneeKind::Person, String::new()).unwrap();
        store.create_assignee("Claude".into(), crate::model::AssigneeKind::Agent, String::new()).unwrap();

        let created =
            run(&store, "create_task", json!({ "project": "WEB", "title": "Fix header", "assignee": "dana" })).unwrap();
        assert_eq!(created["assignee"], "Dana");
        run(&store, "create_task", json!({ "project": "WEB", "title": "Write copy" })).unwrap();

        // "me" is whoever the token (or OPENBOARD_ASSIGNEE) acts as.
        let mine = crate::with_acting_assignee("Claude", || {
            run(&store, "update_task", json!({ "id": "WEB-2", "assignee": "me" })).unwrap();
            run(&store, "list_tasks", json!({ "project": "WEB", "assignee": "me" })).unwrap()
        });
        assert_eq!(mine.as_array().unwrap().len(), 1);
        assert_eq!(mine[0]["id"], "WEB-2");
        assert!(run(&store, "list_tasks", json!({ "project": "WEB", "assignee": "me" })).is_err(), "no one to be");

        run(&store, "update_task", json!({ "id": "WEB-1", "assignee": "" })).unwrap();
        let unassigned = run(&store, "list_tasks", json!({ "project": "WEB", "assignee": "none" })).unwrap();
        assert_eq!(unassigned[0]["id"], "WEB-1");
        assert_eq!(unassigned[0]["assignee"], Value::Null);

        let error = run(&store, "update_task", json!({ "id": "WEB-1", "assignee": "Danaa" })).unwrap_err().to_string();
        assert!(error.contains("Dana, Claude"), "{error}");
        let error =
            run(&store, "create_task", json!({ "project": "WEB", "title": "X", "assignee": "Nobody" })).unwrap_err();
        assert!(error.to_string().contains("Nobody"));
        assert_eq!(
            run(&store, "list_tasks", json!({ "project": "WEB" })).unwrap().as_array().unwrap().len(),
            2,
            "nothing half-made"
        );

        let people = crate::with_acting_assignee("Claude", || run(&store, "list_assignees", json!({})).unwrap());
        assert_eq!(people[1], json!({ "name": "Claude", "kind": "agent", "open_tasks": 1, "me": true }));
        let found = run(&store, "search_tasks", json!({ "query": "claude" })).unwrap();
        assert_eq!(found[0]["id"], "WEB-2");
        // The filter applies before the limit: Dana's item ranks below others but is still found.
        run(&store, "create_task", json!({ "project": "WEB", "title": "Copy edit pass" })).unwrap();
        run(&store, "update_task", json!({ "id": "WEB-2", "assignee": "Dana" })).unwrap();
        let top = run(&store, "search_tasks", json!({ "query": "copy", "limit": 1 })).unwrap();
        assert_eq!(top[0]["id"], "WEB-3", "the unassigned item ranks first");
        let found = run(&store, "search_tasks", json!({ "query": "copy", "limit": 1, "assignee": "Dana" })).unwrap();
        assert_eq!(found.as_array().unwrap().len(), 1);
        assert_eq!(found[0]["id"], "WEB-2");
        let history = run(&store, "get_task", json!({ "id": "WEB-2" })).unwrap()["history"].clone();
        assert!(
            history.as_array().unwrap().iter().any(|change| change["field"] == "assignee" && change["to"] == "Claude")
        );
    }

    #[test]
    fn next_up_names_projects_lanes_and_items() {
        let store = ProjectStore::open(IN_MEMORY.into()).unwrap();
        run(&store, "create_project", json!({ "name": "Website", "key": "WEB" })).unwrap();
        run(&store, "create_task", json!({ "project": "WEB", "title": "Hero", "status": "todo" })).unwrap();
        run(&store, "create_task", json!({ "project": "WEB", "title": "Header", "status": "doing" })).unwrap();
        let shown = run(&store, "next_up", json!({})).unwrap();
        assert_eq!(shown[0]["project"], "WEB");
        assert_eq!(shown[0]["lane"], "In Progress");
        assert_eq!(shown[0]["items"][0]["id"], "WEB-2");
        assert_eq!(shown[1]["lane"], "To Do");
        assert_eq!(shown[1]["total"], 1);
        assert!(READ_ONLY_TOOLS.contains(&"next_up"));
        assert_eq!(parse_command(&argv("next")).unwrap(), Command::Tool("next_up", json!({})));
    }

    #[test]
    fn agents_set_up_projects_lanes_labels_modules_and_people() {
        let store = store();
        let made = run(
            &store,
            "create_project",
            json!({ "name": "Garden", "key": "GDN", "icon": "🌱", "color": "green", "notes": "Beds" }),
        )
        .unwrap();
        assert_eq!(
            (made["key"].as_str(), made["icon"].as_str(), made["notes"].as_str()),
            (Some("GDN"), Some("🌱"), Some("Beds"))
        );
        assert_eq!(made["lanes"].as_array().unwrap().len(), 4);

        let changed = run(
            &store,
            "update_project",
            json!({ "project": "gdn", "name": "Allotment", "key": "ALT", "theme_mode": "dark", "index": 0 }),
        )
        .unwrap();
        assert_eq!((changed["name"].as_str(), changed["key"].as_str()), (Some("Allotment"), Some("ALT")));
        assert_eq!(store.projects(false).unwrap()[0].key, "ALT");
        assert!(run(&store, "update_project", json!({ "project": "ALT", "color": "chartreuse" })).is_err());
        // A bad index refuses the whole call: the key stays.
        assert!(run(&store, "update_project", json!({ "project": "ALT", "key": "NEW", "index": -1 })).is_err());
        assert_eq!(store.projects(false).unwrap()[0].key, "ALT");

        run(&store, "create_lane", json!({ "project": "ALT", "name": "Review", "status": "doing" })).unwrap();
        assert!(run(&store, "create_lane", json!({ "project": "ALT", "name": "Ideas", "status": "backlog" })).is_err());
        assert!(
            run(&store, "update_lane", json!({ "project": "ALT", "lane": "Review", "name": "X", "index": -1 }))
                .is_err()
        );
        let backlog = json!({ "project": "ALT", "lane": "Backlog", "name": "Ideas", "status": "todo" });
        assert!(run(&store, "update_lane", backlog).is_err());
        let backlog = json!({ "project": "ALT", "lane": "Backlog", "name": "Ideas", "index": 1 });
        assert!(run(&store, "update_lane", backlog).is_err());
        let lanes = store.lanes(store.projects(false).unwrap()[0].id.clone()).unwrap();
        assert!(lanes.iter().any(|lane| lane.name == "Backlog"), "a refused call renames nothing");
        assert!(
            store.lanes(store.projects(false).unwrap()[0].id.clone()).unwrap().iter().any(|lane| lane.name == "Review")
        );
        let lanes =
            run(&store, "update_lane", json!({ "project": "ALT", "lane": "review", "name": "Checking", "index": 0 }))
                .unwrap()["lanes"]
                .clone();
        assert_eq!(lanes[1]["name"], "Checking", "first board lane, after the backlog");
        run(&store, "create_task", json!({ "project": "ALT", "title": "Water", "status": "Checking" })).unwrap();
        let after =
            run(&store, "delete_lane", json!({ "project": "ALT", "lane": "Checking", "move_to": "Done" })).unwrap();
        assert_eq!(after["lanes"].as_array().unwrap().len(), 4);
        assert_eq!(run(&store, "get_task", json!({ "id": "ALT-1" })).unwrap()["lane"], "Done");

        run(&store, "create_label", json!({ "project": "ALT", "name": "Weeds", "color": "yellow" })).unwrap();
        let labeled =
            run(&store, "update_label", json!({ "project": "ALT", "label": "weeds", "name": "Pests", "color": "red" }))
                .unwrap();
        assert_eq!(labeled["labels"], json!([{ "name": "Pests", "color": "red" }]));
        run(&store, "create_module", json!({ "project": "ALT", "name": "Spring", "description": "Planting" })).unwrap();
        run(&store, "update_module", json!({ "project": "ALT", "module": "spring", "name": "Spring 2027" })).unwrap();
        run(
            &store,
            "create_task",
            json!({ "project": "ALT", "title": "Dig", "labels": ["Pests"], "module": "Spring 2027" }),
        )
        .unwrap();
        run(&store, "delete_label", json!({ "project": "ALT", "label": "Pests" })).unwrap();
        let emptied = run(&store, "delete_module", json!({ "project": "ALT", "module": "Spring 2027" })).unwrap();
        assert_eq!(emptied["labels"], json!([]));
        assert_eq!(run(&store, "get_task", json!({ "id": "ALT-2" })).unwrap()["labels"], json!([]));
        let error = run(&store, "delete_label", json!({ "project": "ALT", "label": "Nope" })).unwrap_err().to_string();
        assert!(error.contains("No label 'Nope' in ALT"), "{error}");

        let codex = run(&store, "create_assignee", json!({ "name": "Codex", "kind": "agent", "icon": "🤖" })).unwrap();
        assert_eq!((codex["kind"].as_str(), codex["icon"].as_str()), (Some("agent"), Some("🤖")));
        run(&store, "update_assignee", json!({ "assignee": "codex", "name": "Codex CLI", "archived": true })).unwrap();
        assert!(run(&store, "list_assignees", json!({})).unwrap().as_array().unwrap().is_empty());
        run(&store, "update_assignee", json!({ "assignee": "Codex CLI", "archived": false })).unwrap();
        assert_eq!(run(&store, "list_assignees", json!({})).unwrap()[0]["name"], "Codex CLI");

        run(&store, "archive_project", json!({ "project": "ALT" })).unwrap();
        // Moving an archived project is refused before its other changes are saved.
        assert!(run(&store, "update_project", json!({ "project": "ALT", "key": "NEW", "index": 0 })).is_err());
        assert!(store.projects(true).unwrap().iter().any(|project| project.key == "ALT"));
        assert!(store.projects(false).unwrap().iter().all(|project| project.key != "ALT"));
        run(&store, "restore_project", json!({ "project": "ALT" })).unwrap();
        assert!(store.projects(false).unwrap().iter().any(|project| project.key == "ALT"));
    }

    #[test]
    fn any_tool_runs_from_the_command_line() {
        assert_eq!(
            parse_command(&argv("tool|create-label|--project|WEB|--name|Bug|--color|red")).unwrap(),
            Command::Tool("create_label", json!({ "project": "WEB", "name": "Bug", "color": "red" }))
        );
        assert_eq!(
            parse_command(&argv("tool|update_assignee|--assignee|Dana|--archived|false")).unwrap(),
            Command::Tool("update_assignee", json!({ "assignee": "Dana", "archived": false }))
        );
        assert_eq!(
            parse_command(&argv("tool|update_label|--project|WEB|--label|Bug|--name|Defect")).unwrap(),
            Command::Tool("update_label", json!({ "project": "WEB", "label": "Bug", "name": "Defect" }))
        );
        assert_eq!(
            parse_command(&argv("tool|list_tasks|--project|WEB|--include_done|true")).unwrap(),
            Command::Tool("list_tasks", json!({ "project": "WEB", "include_done": true }))
        );
        assert!(parse_command(&argv("tool|drop_everything")).is_err());
        assert!(matches!(parse_command(&argv("tool|delete_task|--id|WEB-1")).unwrap(), Command::Refused(_)));
        assert!(matches!(
            parse_command(&argv("tool|delete_task|--id|WEB-1|--yes|false")).unwrap(),
            Command::Refused(_)
        ));
        assert!(matches!(parse_command(&argv("delete|WEB-1|--yes|false")).unwrap(), Command::Refused(_)));
        let store = store();
        run(&store, "update_project", json!({ "project": "WEB", "index": "0", "theme_intensity": "80" })).unwrap();
        run(&store, "create_task", json!({ "project": "WEB", "title": "Shipped", "status": "done" })).unwrap();
        let all = run(&store, "list_tasks", json!({ "project": "WEB", "include_done": "true" })).unwrap();
        assert_eq!(all.as_array().unwrap().len(), 1, "text true counts as true");
    }

    #[test]
    fn bad_names_explain_what_exists_and_change_nothing() {
        let store = store();
        let error =
            run(&store, "create_task", json!({ "project": "WEB", "title": "X", "labels": ["Nope"] })).unwrap_err();
        assert!(error.to_string().contains("Labels: Bug, Design"), "{error}");
        assert!(
            run(&store, "list_tasks", json!({ "project": "WEB", "include_done": true }))
                .unwrap()
                .as_array()
                .unwrap()
                .is_empty()
        );

        assert!(
            run(&store, "create_task", json!({ "project": "NOPE", "title": "X" }))
                .unwrap_err()
                .to_string()
                .contains("WEB (Website)")
        );
        assert!(run(&store, "get_task", json!({ "id": "WEB" })).unwrap_err().to_string().contains("look like WEB-12"));
        assert!(run(&store, "update_task", json!({ "id": "WEB-9" })).is_err());
        assert!(
            run(&store, "create_task", json!({ "project": "WEB", "title": "X", "status": "later" }))
                .unwrap_err()
                .to_string()
                .contains("Lanes:")
        );
        assert!(run(&store, "create_task", json!({ "project": "WEB", "title": "X", "priority": "huge" })).is_err());
        assert!(run(&store, "create_task", json!({ "project": "WEB", "title": "X", "due": "2026-13-01" })).is_err());
        assert!(run(&store, "create_task", json!({ "project": "WEB", "title": "  " })).is_err());
        assert!(
            run(&store, "list_tasks", json!({ "project": "WEB", "include_done": true }))
                .unwrap()
                .as_array()
                .unwrap()
                .is_empty()
        );

        run(&store, "create_task", json!({ "project": "WEB", "title": "Keep" })).unwrap();
        // Archive hides it, get_task still finds it, restore brings it back.
        assert_eq!(run(&store, "archive_task", json!({ "id": "WEB-1" })).unwrap()["archived"], true);
        assert!(run(&store, "list_tasks", json!({ "project": "WEB" })).unwrap().as_array().unwrap().is_empty());
        assert_eq!(run(&store, "list_tasks", json!({ "project": "WEB", "archived": true })).unwrap()[0]["id"], "WEB-1");
        assert_eq!(run(&store, "get_task", json!({ "id": "WEB-1" })).unwrap()["archived"], true);
        assert!(run(&store, "restore_task", json!({ "id": "WEB-1" })).unwrap().get("archived").is_none());
        assert_eq!(run(&store, "list_tasks", json!({ "project": "WEB" })).unwrap().as_array().unwrap().len(), 1);
        assert_eq!(run(&store, "delete_task", json!({ "id": "WEB-1" })).unwrap()["deleted"], "WEB-1");
        assert!(!TOOLS.iter().any(|tool| tool.name == "delete_task"));
    }

    fn argv(line: &str) -> Vec<String> {
        line.split('|').map(str::to_string).collect()
    }

    #[test]
    fn command_lines_become_tool_calls() {
        assert_eq!(parse_command(&[]).unwrap(), Command::Help);
        assert_eq!(
            parse_command(&argv("add|WEB|Fix the header|--label|Bug,Design|--priority|high|--top")).unwrap(),
            Command::Tool(
                "create_task",
                json!({
                    "project": "WEB", "title": "Fix the header", "labels": ["Bug", "Design"], "priority": "high", "top": true
                })
            )
        );
        assert_eq!(
            parse_command(&argv("edit|WEB-1|--add-label|Bug|--add-label|Docs|--no-due|--append-notes|Done.")).unwrap(),
            Command::Tool(
                "update_task",
                json!({ "id": "WEB-1", "add_labels": ["Bug", "Docs"], "due": "", "append_notes": "Done." })
            )
        );
        assert_eq!(
            parse_command(&argv("move|WEB-1|In|Progress")).unwrap(),
            Command::Tool("update_task", json!({ "id": "WEB-1", "status": "In Progress" }))
        );
        assert_eq!(
            parse_command(&argv("tasks|WEB|--all")).unwrap(),
            Command::Tool("list_tasks", json!({ "project": "WEB", "include_done": true }))
        );
        assert_eq!(
            parse_command(&argv("tasks|WEB|--assignee|me")).unwrap(),
            Command::Tool("list_tasks", json!({ "project": "WEB", "assignee": "me" }))
        );
        assert_eq!(
            parse_command(&argv("edit|WEB-1|--no-assignee")).unwrap(),
            Command::Tool("update_task", json!({ "id": "WEB-1", "assignee": "" }))
        );
        assert_eq!(parse_command(&argv("assignees")).unwrap(), Command::Tool("list_assignees", json!({})));
        assert!(matches!(parse_command(&argv("delete|WEB-1")).unwrap(), Command::Refused(_)));
        assert_eq!(
            parse_command(&argv("archive|WEB-1")).unwrap(),
            Command::Tool("archive_task", json!({ "id": "WEB-1" }))
        );
        assert_eq!(
            parse_command(&argv("restore|WEB-1")).unwrap(),
            Command::Tool("restore_task", json!({ "id": "WEB-1" }))
        );
        assert_eq!(
            parse_command(&argv("tasks|WEB|--archived")).unwrap(),
            Command::Tool("list_tasks", json!({ "project": "WEB", "archived": true }))
        );
        assert_eq!(
            parse_command(&argv("delete|WEB-1|--yes")).unwrap(),
            Command::Tool("delete_task", json!({ "id": "WEB-1" }))
        );
        assert!(parse_command(&argv("add|WEB")).is_err());
        assert!(parse_command(&argv("edit|WEB-1|--title")).is_err());
        assert!(parse_command(&argv("frobnicate")).is_err());
    }

    #[test]
    fn mcp_lists_tools_and_answers_calls() {
        let store = store();
        let init = handle_mcp(&store, &json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-06-18" } })).unwrap();
        assert_eq!(init["result"]["serverInfo"]["name"], "openboard");
        assert!(init["result"]["instructions"].as_str().unwrap().contains("WEB-12"));
        assert!(handle_mcp(&store, &json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).is_none());

        let list = handle_mcp(&store, &json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" })).unwrap();
        let names: Vec<&str> =
            list["result"]["tools"].as_array().unwrap().iter().filter_map(|t| t["name"].as_str()).collect();
        assert_eq!(
            names,
            [
                "list_projects",
                "list_tasks",
                "get_task",
                "search_tasks",
                "create_task",
                "update_task",
                "list_assignees",
                "next_up",
                "create_project",
                "update_project",
                "archive_project",
                "restore_project",
                "create_lane",
                "update_lane",
                "delete_lane",
                "create_label",
                "update_label",
                "delete_label",
                "create_module",
                "update_module",
                "delete_module",
                "create_assignee",
                "update_assignee",
                "archive_task",
                "restore_task"
            ]
        );

        let created = handle_mcp(
            &store,
            &json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call",
            "params": { "name": "create_task", "arguments": { "project": "WEB", "title": "From MCP" } } }),
        )
        .unwrap();
        assert_eq!(created["result"]["isError"], false);
        assert!(created["result"]["content"][0]["text"].as_str().unwrap().contains("WEB-1"));

        let refused = handle_mcp(
            &store,
            &json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/call",
            "params": { "name": "delete_task", "arguments": { "id": "WEB-1" } } }),
        )
        .unwrap();
        assert_eq!(refused["result"]["isError"], true);
        let bad = handle_mcp(
            &store,
            &json!({ "jsonrpc": "2.0", "id": 5, "method": "tools/call",
            "params": { "name": "update_task", "arguments": { "id": "WEB-1", "priority": "huge" } } }),
        )
        .unwrap();
        assert_eq!(bad["result"]["isError"], true);
        let unknown = handle_mcp(&store, &json!({ "jsonrpc": "2.0", "id": 6, "method": "resources/list" })).unwrap();

        let list =
            handle_mcp_with(&store, &json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/list" }), true).unwrap();
        let names: Vec<&str> =
            list["result"]["tools"].as_array().unwrap().iter().map(|tool| tool["name"].as_str().unwrap()).collect();
        assert_eq!(names, READ_ONLY_TOOLS);
        let refused = handle_mcp_with(
            &store,
            &json!({ "jsonrpc": "2.0", "id": 8, "method": "tools/call",
                     "params": { "name": "create_task", "arguments": { "project": "WEB", "title": "No" } } }),
            true,
        )
        .unwrap();
        assert_eq!(refused["result"]["isError"], true);
        assert_eq!(unknown["error"]["code"], -32601);
    }
}
