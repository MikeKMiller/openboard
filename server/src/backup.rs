//! Backups: a consistent copy of the store (`VACUUM INTO`) and a JSON export, side by side in
//! `backups/` in the data folder, named by the time they were made. The newest `keep` of each stay.

use std::path::{Path, PathBuf};

use openboard_core::ProjectStore;

/// Writes one backup pair and removes old ones. Returns the two new files.
pub fn back_up(store: &ProjectStore, folder: &Path, keep: usize) -> Result<(PathBuf, PathBuf), String> {
    std::fs::create_dir_all(folder).map_err(|error| format!("Can't make {}: {error}", folder.display()))?;
    let stamp = timestamp(crate::tokens::now_millis() / 1000);
    let database = folder.join(format!("OpenBoard-{stamp}.sqlite"));
    let export = folder.join(format!("OpenBoard-{stamp}.json"));
    store.backup_to(&database.to_string_lossy()).map_err(|error| format!("Backup failed: {error}"))?;
    let json = store.export_json().map_err(|error| format!("Export failed: {error}"))?;
    std::fs::write(&export, json).map_err(|error| format!("Can't write {}: {error}", export.display()))?;
    prune(folder, keep)?;
    Ok((database, export))
}

fn prune(folder: &Path, keep: usize) -> Result<(), String> {
    for extension in ["sqlite", "json"] {
        let mut names: Vec<PathBuf> = std::fs::read_dir(folder)
            .map_err(|error| error.to_string())?
            .filter_map(|entry| entry.ok().map(|entry| entry.path()))
            .filter(|path| {
                let name = path.file_name().and_then(|name| name.to_str()).unwrap_or_default();
                name.starts_with("OpenBoard-") && path.extension().is_some_and(|ext| ext == extension)
            })
            .collect();
        // The names sort by time.
        names.sort();
        let excess = names.len().saturating_sub(keep);
        for old in &names[..excess] {
            let _ = std::fs::remove_file(old);
        }
    }
    Ok(())
}

/// `2026-12-08-201205` for a Unix time in seconds, in UTC.
fn timestamp(seconds: i64) -> String {
    let days = seconds.div_euclid(86_400);
    let rest = seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    format!("{year:04}-{month:02}-{day:02}-{:02}{:02}{:02}", rest / 3600, rest % 3600 / 60, rest % 60)
}

/// Howard Hinnant's days-to-date conversion.
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tokens::tests::temp_folder;

    #[test]
    fn timestamps_read_as_dates() {
        assert_eq!(timestamp(0), "1970-01-01-000000");
        assert_eq!(timestamp(1_796_760_725), "2026-12-08-201205");
        assert_eq!(timestamp(951_782_400), "2000-02-29-000000");
    }

    #[test]
    fn keeps_the_newest_backups() {
        let folder = temp_folder();
        let store = ProjectStore::open(folder.join("OpenBoard.sqlite").to_string_lossy().into_owned()).unwrap();
        store.create_project("Website".into()).unwrap();
        let backups = folder.join("backups");
        for name in ["OpenBoard-2020-01-01-000000", "OpenBoard-2020-01-02-000000"] {
            std::fs::create_dir_all(&backups).unwrap();
            std::fs::write(backups.join(format!("{name}.sqlite")), "old").unwrap();
            std::fs::write(backups.join(format!("{name}.json")), "old").unwrap();
        }
        let (database, export) = back_up(&store, &backups, 2).unwrap();
        assert!(std::fs::read_to_string(&export).unwrap().contains("Website"));
        let count = std::fs::read_dir(&backups).unwrap().count();
        assert_eq!(count, 4, "two of each kind stay");
        let copy = ProjectStore::open(database.to_string_lossy().into_owned()).unwrap();
        assert_eq!(copy.projects(false).unwrap().len(), 1);
        assert!(!backups.join("OpenBoard-2020-01-01-000000.sqlite").exists());
        let _ = std::fs::remove_dir_all(folder);
    }
}
