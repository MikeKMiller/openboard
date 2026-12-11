//! The store's methods by name, with JSON arguments and a JSON answer. The Windows app reaches it
//! through the C ABI ([`crate::ffi`]) and the OpenBoard server through HTTP (`server/`), so a new store
//! method needs one line in `dispatch` and works over both.
//!
//! An answer is `{"ok": <value>}` or `{"error": {"kind": "...", "message": "..."}}`. Kinds are
//! `storage`, `not_found`, `invalid_input`, `import` (the [`CoreError`] cases), and `bad_call` for a
//! method or argument this module doesn't know.

use std::sync::Arc;

use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use crate::error::CoreError;
use crate::model::{
    Assignee, AssigneeKind, Cycle, Module, NewProject, NextUpSettings, PinKind, Project, TaskItem, TaskLabel,
    TaskStatus,
};
use crate::store::ProjectStore;
use crate::transfer::ImportMode;

/// Methods that only read. Everything else may write, so the server tells clients to reload after it.
pub const READ_ONLY_METHODS: &[&str] = &[
    "projects",
    "suggest_project_key",
    "labels",
    "assignees",
    "lanes",
    "tasks",
    "archived_tasks",
    "task_history",
    "search",
    "search_tasks",
    "cycles",
    "modules",
    "pins",
    "next_up",
    "next_up_settings",
    "data_version",
    "export_json",
    "export_project_json",
];

/// Runs `method` on `store`.
pub fn call(store: &Arc<ProjectStore>, method: &str, arguments: &Value) -> Value {
    match dispatch(store, method, arguments) {
        Ok(Ok(value)) => json!({ "ok": value }),
        Ok(Err(error)) => {
            let kind = match &error {
                CoreError::Storage { .. } => "storage",
                CoreError::NotFound { .. } => "not_found",
                CoreError::InvalidInput { .. } => "invalid_input",
                CoreError::Import { .. } => "import",
            };
            json!({ "error": { "kind": kind, "message": error.to_string() } })
        }
        Err(message) => bad_call(&message),
    }
}

/// The outer `Result` is a bad call (unknown method, missing or malformed argument); the inner one is
/// the store's own answer.
fn dispatch(store: &ProjectStore, method: &str, args: &Value) -> Result<Result<Value, CoreError>, String> {
    let a = Args(args);
    Ok(match method {
        "projects" => to_json(store.projects(a.get("include_archived")?)),
        "create_project" => to_json(store.create_project(a.get("name")?)),
        "create_project_from" => to_json(store.create_project_from(a.get::<NewProject>("draft")?)),
        "suggest_project_key" => to_json(store.suggest_project_key(a.get("name")?)),
        "rename_project" => to_json(store.rename_project(a.get("id")?, a.get("name")?)),
        "update_project" => to_json(store.update_project(a.get::<Project>("project")?)),
        "move_project" => to_json(store.move_project(a.get("id")?, a.get("index")?)),
        "set_project_archived" => to_json(store.set_project_archived(a.get("id")?, a.get("archived")?)),
        "delete_project" => to_json(store.delete_project(a.get("id")?)),

        "labels" => to_json(store.labels(a.get("project_id")?)),
        "create_label" => to_json(store.create_label(a.get("project_id")?, a.get("name")?, a.get("color")?)),
        "update_label" => to_json(store.update_label(a.get::<TaskLabel>("label")?)),
        "delete_label" => to_json(store.delete_label(a.get("id")?)),
        "set_task_labels" => to_json(store.set_task_labels(a.get("task_id")?, a.get("label_ids")?)),

        "assignees" => to_json(store.assignees(a.get("include_archived")?)),
        "create_assignee" => {
            to_json(store.create_assignee(a.get("name")?, a.get::<AssigneeKind>("kind")?, a.get("color")?))
        }
        "update_assignee" => to_json(store.update_assignee(a.get::<Assignee>("assignee")?)),
        "delete_assignee" => to_json(store.delete_assignee(a.get("id")?)),
        "set_assignee_order" => to_json(store.set_assignee_order(a.get("ordered_ids")?)),
        "set_task_assignee" => to_json(store.set_task_assignee(a.get("task_id")?, a.get("assignee_id")?)),

        "lanes" => to_json(store.lanes(a.get("project_id")?)),
        "create_lane" => {
            to_json(store.create_lane(a.get("project_id")?, a.get("name")?, a.get::<TaskStatus>("status")?))
        }
        "rename_lane" => to_json(store.rename_lane(a.get("id")?, a.get("name")?)),
        "set_lane_status" => to_json(store.set_lane_status(a.get("id")?, a.get::<TaskStatus>("status")?)),
        "move_lane" => to_json(store.move_lane(a.get("id")?, a.get("index")?)),
        "delete_lane" => to_json(store.delete_lane(a.get("id")?, a.get("move_tasks_to")?)),

        "tasks" => to_json(store.tasks(a.get("project_id")?)),
        "create_task" => to_json(store.create_task(a.get("lane_id")?, a.get("title")?, a.get("at_top")?)),
        "update_task" => to_json(store.update_task(a.get::<TaskItem>("task")?)),
        "move_task" => to_json(store.move_task(a.get("id")?, a.get("lane_id")?, a.get("index")?)),
        "set_task_status" => to_json(store.set_task_status(a.get("id")?, a.get::<TaskStatus>("status")?)),
        "delete_task" => to_json(store.delete_task(a.get("id")?)),
        "archive_task" => to_json(store.archive_task(a.get("id")?)),
        "restore_task" => to_json(store.restore_task(a.get("id")?)),
        "archived_tasks" => to_json(store.archived_tasks(a.get("project_id")?)),
        "task_history" => to_json(store.task_history(a.get("task_id")?)),

        "search" => to_json(store.search(a.get("query")?, a.get("limit")?)),
        "search_tasks" => to_json(store.search_tasks(a.get("query")?, a.get("limit")?)),

        "cycles" => to_json(store.cycles(a.get("project_id")?)),
        "create_cycle" => {
            to_json(store.create_cycle(a.get("project_id")?, a.get("name")?, a.get("start_date")?, a.get("end_date")?))
        }
        "update_cycle" => to_json(store.update_cycle(a.get::<Cycle>("cycle")?)),
        "delete_cycle" => to_json(store.delete_cycle(a.get("id")?)),

        "modules" => to_json(store.modules(a.get("project_id")?)),
        "create_module" => to_json(store.create_module(a.get("project_id")?, a.get("name")?, a.get("description")?)),
        "update_module" => to_json(store.update_module(a.get::<Module>("module")?)),
        "delete_module" => to_json(store.delete_module(a.get("id")?)),

        "pins" => to_json(store.pins(a.get("project_id")?)),
        "pin_item" => to_json(store.pin_item(a.get::<PinKind>("kind")?, a.get("item_id")?)),
        "unpin_item" => to_json(store.unpin_item(a.get::<PinKind>("kind")?, a.get("item_id")?)),
        "move_pin" => to_json(store.move_pin(a.get("id")?, a.get("index")?)),

        "next_up" => to_json(store.next_up()),
        "next_up_settings" => to_json(store.next_up_settings()),
        "set_next_up_settings" => to_json(store.set_next_up_settings(a.get::<NextUpSettings>("settings")?)),

        "data_version" => to_json(store.data_version()),
        "export_json" => to_json(store.export_json()),
        "export_project_json" => to_json(store.export_project_json(a.get("project_id")?)),
        "import_json" => to_json(store.import_json(a.get("json")?, a.get::<ImportMode>("mode")?)),
        _ => return Err(format!("Unknown store method '{method}'.")),
    })
}

struct Args<'a>(&'a Value);

impl Args<'_> {
    fn get<T: DeserializeOwned>(&self, name: &str) -> Result<T, String> {
        let value = self.0.get(name).ok_or_else(|| format!("Missing argument '{name}'."))?;
        serde_json::from_value(value.clone()).map_err(|error| format!("Argument '{name}': {error}"))
    }
}

fn to_json<T: serde::Serialize>(result: Result<T, CoreError>) -> Result<Value, CoreError> {
    result.and_then(|value| {
        serde_json::to_value(value).map_err(|error| CoreError::Storage { message: error.to_string() })
    })
}

pub(crate) fn bad_call(message: &str) -> Value {
    json!({ "error": { "kind": "bad_call", "message": message } })
}
