//! The C ABI the Windows app (C#, `windows/src/OpenBoard.Core/Native.cs`) uses to reach the store.
//!
//! The Swift app goes through UniFFI. C# has no UniFFI generator that keeps up with it, so this is a
//! small, fixed C surface instead, with JSON as the wire format: every model already serializes with
//! serde, so a new store method needs one line in `api.rs` and nothing else changes shape.
//!
//! Safety rules, kept by every function here:
//! - No panic crosses the boundary: each entry point runs inside `catch_unwind` and reports a panic
//!   as an error value.
//! - Null pointers and strings that aren't UTF-8 are errors, never undefined behavior.
//! - Strings returned to the caller are owned by Rust and must go back through [`ob_string_free`];
//!   a store handle from [`ob_store_open`] goes back through [`ob_store_close`], once.
//!
//! A call answers `{"ok": <value>}` or `{"error": {"kind": "...", "message": "..."}}`. Kinds are
//! `storage`, `not_found`, `invalid_input`, `import` (the [`CoreError`] cases), and `bad_call` for a
//! method or argument the bridge doesn't know.

use std::ffi::{CStr, CString, c_char};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::Arc;

use serde_json::{Value, json};

use crate::api::bad_call;
use crate::error::CoreError;
use crate::store::ProjectStore;

/// Bumped when a function here changes signature or a call changes meaning.
pub const ABI_VERSION: u32 = 1;

/// An open store, as the caller holds it.
pub struct StoreHandle {
    store: Arc<ProjectStore>,
}

#[unsafe(no_mangle)]
pub extern "C" fn ob_abi_version() -> u32 {
    ABI_VERSION
}

/// Opens or creates the store at `path`. Returns null and sets `*error` (when `error` isn't null) to
/// an owned message on failure.
///
/// # Safety
/// `path` must be null or a NUL-terminated string; `error` must be null or point to writable memory
/// for one pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ob_store_open(path: *const c_char, error: *mut *mut c_char) -> *mut StoreHandle {
    let opened = catch_unwind(|| {
        // SAFETY: the caller passes null or a NUL-terminated string.
        let path = unsafe { text(path) }.map_err(|message| CoreError::InvalidInput { message })?;
        ProjectStore::open(path)
    });
    let failure = match opened {
        Ok(Ok(store)) => return Box::into_raw(Box::new(StoreHandle { store })),
        Ok(Err(error)) => error.to_string(),
        Err(_) => "The store panicked while opening.".to_string(),
    };
    if !error.is_null() {
        // SAFETY: the caller passes null or a pointer to writable memory for one pointer.
        unsafe { *error = owned(failure) };
    }
    std::ptr::null_mut()
}

/// Closes a store from [`ob_store_open`]. Null is ignored.
///
/// # Safety
/// `handle` must be null or a handle from [`ob_store_open`] that hasn't been closed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ob_store_close(handle: *mut StoreHandle) {
    if !handle.is_null() {
        // SAFETY: the handle came from `Box::into_raw` in `ob_store_open` and is closed once.
        let _ = catch_unwind(AssertUnwindSafe(|| drop(unsafe { Box::from_raw(handle) })));
    }
}

/// Runs one store method with JSON arguments (an object, or null for none) and returns the JSON
/// answer described in the module docs. Never returns null.
///
/// # Safety
/// `handle` must be null or a live handle from [`ob_store_open`]; `method` and `arguments` must be
/// null or NUL-terminated strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ob_store_call(
    handle: *const StoreHandle,
    method: *const c_char,
    arguments: *const c_char,
) -> *mut c_char {
    let answer = catch_unwind(AssertUnwindSafe(|| {
        if handle.is_null() {
            return bad_call("The store is not open.");
        }
        // SAFETY: a non-null handle is live, per the contract above.
        let store = unsafe { &(*handle).store };
        // SAFETY: the caller passes null or NUL-terminated strings.
        let (method, arguments) = match unsafe { (text(method), optional_text(arguments)) } {
            (Ok(method), Ok(arguments)) => (method, arguments),
            (Err(message), _) | (_, Err(message)) => return bad_call(&message),
        };
        let arguments = match arguments.map(|raw| serde_json::from_str::<Value>(&raw)).transpose() {
            Ok(value) => value.unwrap_or(Value::Null),
            Err(error) => return bad_call(&format!("The arguments are not JSON: {error}")),
        };
        call(store, &method, &arguments)
    }))
    .unwrap_or_else(|_| json!({ "error": { "kind": "panic", "message": "The store panicked." } }));
    owned(answer.to_string())
}

/// Frees a string this library returned. Null is ignored.
///
/// # Safety
/// `value` must be null or a string from this library that hasn't been freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ob_string_free(value: *mut c_char) {
    if !value.is_null() {
        // SAFETY: the string came from `CString::into_raw` in `owned` and is freed once.
        let _ = catch_unwind(AssertUnwindSafe(|| drop(unsafe { CString::from_raw(value) })));
    }
}

/// The store the app and the `openboard` command use when no other is given, for this platform.
#[unsafe(no_mangle)]
pub extern "C" fn ob_default_store_path() -> *mut c_char {
    owned(crate::cli::default_store_path().to_string_lossy().into_owned())
}

/// Copies data kept under the app's previous name next to `path` when there is no store there yet.
/// Returns 1 when it copied, 0 otherwise (including on any error).
///
/// # Safety
/// `path` must be null or a NUL-terminated string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ob_adopt_previous_data(path: *const c_char) -> i32 {
    catch_unwind(|| {
        // SAFETY: the caller passes null or a NUL-terminated string.
        match unsafe { text(path) } {
            Ok(path) => i32::from(crate::previous::adopt_data(std::path::Path::new(&path)).unwrap_or(false)),
            Err(_) => 0,
        }
    })
    .unwrap_or(0)
}

/// The agent guide (`openboard help`), for the app's Help menu.
#[unsafe(no_mangle)]
pub extern "C" fn ob_guide() -> *mut c_char {
    owned(crate::agent::guide().to_string())
}

/// Runs `method` on `store`: the same answer [`ob_store_call`] returns, as a value. The server
/// answers its HTTP calls with the same function, [`crate::api::call`].
pub fn call(store: &Arc<ProjectStore>, method: &str, arguments: &Value) -> Value {
    crate::api::call(store, method, arguments)
}

/// A C string handed to the caller; NUL bytes inside (impossible in JSON, possible in a path) are dropped.
fn owned(value: String) -> *mut c_char {
    let value = CString::new(value).unwrap_or_else(|error| {
        let mut bytes = error.into_vec();
        bytes.retain(|byte| *byte != 0);
        CString::new(bytes).unwrap_or_default()
    });
    value.into_raw()
}

/// # Safety
/// `value` must be null or a NUL-terminated string.
unsafe fn text(value: *const c_char) -> Result<String, String> {
    // SAFETY: forwarded from the caller.
    unsafe { optional_text(value) }?.ok_or_else(|| "A required string was null.".to_string())
}

/// # Safety
/// `value` must be null or a NUL-terminated string.
unsafe fn optional_text(value: *const c_char) -> Result<Option<String>, String> {
    if value.is_null() {
        return Ok(None);
    }
    // SAFETY: the caller passes a NUL-terminated string.
    let value = unsafe { CStr::from_ptr(value) };
    value.to_str().map(|text| Some(text.to_string())).map_err(|_| "A string was not UTF-8.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::IN_MEMORY;

    fn store() -> Arc<ProjectStore> {
        ProjectStore::open(IN_MEMORY.to_string()).unwrap()
    }

    fn ok(answer: Value) -> Value {
        assert!(answer.get("error").is_none(), "unexpected error: {answer}");
        answer["ok"].clone()
    }

    #[test]
    fn runs_store_methods_with_json_arguments() {
        let store = store();
        let project = ok(call(&store, "create_project", &json!({ "name": "Personal Website" })));
        assert_eq!(project["key"], "PW");
        let project_id = project["id"].as_str().unwrap();

        let lanes = ok(call(&store, "lanes", &json!({ "project_id": project_id })));
        let statuses: Vec<_> = lanes.as_array().unwrap().iter().map(|lane| lane["status"].clone()).collect();
        assert_eq!(statuses, [json!("backlog"), json!("todo"), json!("doing"), json!("done")]);

        let todo = lanes[1]["id"].as_str().unwrap();
        let mut task = ok(call(&store, "create_task", &json!({ "lane_id": todo, "title": "Write", "at_top": false })));
        assert_eq!(task["priority"], "none");
        task["priority"] = json!("high");
        task["due_date"] = json!("2026-12-01");
        let saved = ok(call(&store, "update_task", &json!({ "task": task })));
        assert_eq!(saved["priority"], "high");
        assert_eq!(saved["due_date"], "2026-12-01");

        let found = ok(call(&store, "search", &json!({ "query": "write", "limit": 10 })));
        assert_eq!(found["tasks"].as_array().unwrap().len(), 1);

        let history = ok(call(&store, "task_history", &json!({ "task_id": saved["id"] })));
        assert!(history.as_array().unwrap().iter().any(|change| change["field"] == "priority"));

        let exported = ok(call(&store, "export_json", &Value::Null));
        let fresh = self::store();
        let summary = ok(call(&fresh, "import_json", &json!({ "json": exported, "mode": "replace" })));
        assert_eq!(summary, json!({ "projects": 1, "tasks": 1 }));
    }

    #[test]
    fn creates_a_project_from_a_draft() {
        let store = store();
        let draft = json!({
            "name": "Apartment Move", "key": "", "icon": "house.fill", "color": "",
            "theme_colors": ["#f2a65a"], "theme_mode": "dark", "theme_intensity": 60, "theme_grain": 10
        });
        let project = ok(call(&store, "create_project_from", &json!({ "draft": draft })));
        assert_eq!(project["key"], "AM");
        assert_eq!(project["theme_colors"], json!(["#F2A65A"]));
        assert_eq!(project["theme_mode"], "dark");
    }

    #[test]
    fn reports_store_errors_by_kind() {
        let store = store();
        let answer = call(&store, "delete_task", &json!({ "id": "missing" }));
        assert_eq!(answer["error"]["kind"], "not_found");
        let answer = call(&store, "create_project", &json!({ "name": "  " }));
        assert_eq!(answer["error"]["kind"], "invalid_input");
    }

    #[test]
    fn refuses_unknown_methods_and_bad_arguments() {
        let store = store();
        assert_eq!(call(&store, "drop_everything", &Value::Null)["error"]["kind"], "bad_call");
        assert_eq!(call(&store, "lanes", &json!({}))["error"]["kind"], "bad_call");
        assert_eq!(
            call(&store, "move_task", &json!({ "id": "x", "lane_id": "y", "index": -1 }))["error"]["kind"],
            "bad_call"
        );
    }

    #[test]
    fn the_c_functions_round_trip_and_survive_bad_pointers() {
        unsafe {
            let path = CString::new(IN_MEMORY).unwrap();
            let mut error = std::ptr::null_mut();
            let handle = ob_store_open(path.as_ptr(), &mut error);
            assert!(!handle.is_null());
            assert!(error.is_null());

            let method = CString::new("create_project").unwrap();
            let args = CString::new(r#"{"name":"Reading List"}"#).unwrap();
            let answer = ob_store_call(handle, method.as_ptr(), args.as_ptr());
            let text = CStr::from_ptr(answer).to_str().unwrap().to_string();
            ob_string_free(answer);
            assert!(text.contains(r#""key":"RL""#), "{text}");

            let answer = ob_store_call(handle, std::ptr::null(), std::ptr::null());
            assert!(CStr::from_ptr(answer).to_str().unwrap().contains("bad_call"));
            ob_string_free(answer);

            let answer = ob_store_call(std::ptr::null(), method.as_ptr(), args.as_ptr());
            assert!(CStr::from_ptr(answer).to_str().unwrap().contains("not open"));
            ob_string_free(answer);

            let bad = CString::new("{not json").unwrap();
            let answer = ob_store_call(handle, method.as_ptr(), bad.as_ptr());
            assert!(CStr::from_ptr(answer).to_str().unwrap().contains("not JSON"));
            ob_string_free(answer);

            ob_store_close(handle);
            ob_store_close(std::ptr::null_mut());
            ob_string_free(std::ptr::null_mut());

            let handle = ob_store_open(std::ptr::null(), &mut error);
            assert!(handle.is_null());
            assert!(!error.is_null());
            ob_string_free(error);
            assert_eq!(ob_abi_version(), ABI_VERSION);
        }
    }
}
