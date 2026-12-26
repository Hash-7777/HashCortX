pub mod audit;
pub mod browser;
pub mod checkpoint;
pub mod embed;
pub mod env_names;
pub mod erp_backup;
pub mod export;
pub mod forge_projects;
pub mod git_commit;
pub mod git_remote;
pub mod fs;
pub mod host;
pub mod keychain;
pub mod mcp;
pub mod net;
pub mod notch;
pub mod office;
pub mod provider;
pub mod receipt;
pub mod shell;
pub mod skill_store;
pub mod skills;
pub mod swarm_site;
pub mod usage_log;

/// Run blocking work on a worker thread and wait for it without holding the
/// window.
///
/// A command written without `async` runs on the main thread, and the whole
/// window waits for it: a shell command that takes minutes, a page read, a
/// search over a large project or a large export all held every click and
/// redraw still until they finished.
pub(crate) async fn off_main<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| format!("the task stopped unexpectedly: {e}"))?
}

/// Held by the commands that read and change the agent's files and their
/// safety copies. On the main thread they ran one after another; on worker
/// threads two could overlap, and one that looks before it acts (a move that
/// refuses to replace a file, a record read and written again) could act on
/// what the other had just changed.
static FILES: std::sync::RwLock<()> = std::sync::RwLock::new(());

/// `off_main` for work that only reads the agent's files: side by side with
/// other reads, never during a change.
pub(crate) async fn reading<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    off_main(move || {
        // The lock guards no data, so one left by work that panicked is as good.
        let _shared = FILES.read().unwrap_or_else(|e| e.into_inner());
        work()
    })
    .await
}

/// `off_main` for work that changes the agent's files: alone.
pub(crate) async fn changing<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    off_main(move || {
        let _alone = FILES.write().unwrap_or_else(|e| e.into_inner());
        work()
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

    #[test]
    fn a_change_is_made_alone_and_reads_go_side_by_side() {
        let (inside, most_reading) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let mut waits = Vec::new();
        for i in 0..12 {
            let (inside, most_reading) = (inside.clone(), most_reading.clone());
            let changes = i % 3 == 0;
            let work = move || {
                let now = inside.fetch_add(1, Ordering::SeqCst) + 1;
                if !changes {
                    most_reading.fetch_max(now, Ordering::SeqCst);
                }
                std::thread::sleep(Duration::from_millis(15));
                let after = inside.fetch_sub(1, Ordering::SeqCst);
                if changes && (now != 1 || after != 1) {
                    return Err("something ran during a change".to_string());
                }
                Ok(())
            };
            waits.push(if changes {
                tauri::async_runtime::spawn(changing(work))
            } else {
                tauri::async_runtime::spawn(reading(work))
            });
        }
        for wait in waits {
            tauri::async_runtime::block_on(wait).unwrap().unwrap();
        }
        assert!(most_reading.load(Ordering::SeqCst) > 1, "reads waited for one another");
    }

    #[test]
    fn work_that_panics_does_not_stop_the_work_after_it() {
        let broken = tauri::async_runtime::block_on(changing(|| -> Result<(), String> { panic!("on purpose") }));
        assert!(broken.is_err());
        assert_eq!(tauri::async_runtime::block_on(changing(|| Ok(1))), Ok(1));
        assert_eq!(tauri::async_runtime::block_on(reading(|| Ok(2))), Ok(2));
    }
}
