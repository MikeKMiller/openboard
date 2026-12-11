uniffi::setup_scaffolding!();

pub mod agent;
pub mod api;
pub mod cli;
mod db;
mod error;
pub mod ffi;
mod model;
pub mod previous;
#[cfg(feature = "remote")]
pub mod remote;
mod search;
mod store;
mod transfer;

pub use error::CoreError;
pub use model::{
    Assignee, AssigneeKind, Cycle, Lane, Module, NewProject, NextUpLane, NextUpSettings, Pin, PinKind, Priority,
    Project, TaskChange, TaskItem, TaskKind, TaskLabel, TaskStatus, ThemeMode,
};
pub use search::SearchResults;
pub use store::{ProjectStore, with_acting_assignee, with_history_source};
pub use transfer::{ImportMode, ImportSummary};

/// The `openboard` command, for the app's executable when it starts under that name.
#[uniffi::export]
pub fn run_command_line(arguments: Vec<String>) -> i32 {
    cli::run(arguments)
}
