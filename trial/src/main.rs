#[cfg(windows)]
#[path = "../../src-tauri/src/security/windows_fence.rs"]
mod windows_fence;
#[cfg(windows)]
mod reach;
#[cfg(windows)]
mod saved;
#[cfg(windows)]
mod trial;
fn main() {
    #[cfg(windows)]
    trial::run();
}
