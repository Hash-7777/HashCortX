// ==============================================================
// HashCortx — Rust library entry point
// ==============================================================

mod app_menu;
mod commands;
mod film;
mod office;
mod security;
mod tv;

// The build script's decision about the embedding runtime, run as tests here.
#[cfg(test)]
#[allow(dead_code)]
#[path = "../cpu_check.rs"]
mod cpu_check;

use commands::{
    audit::{audit_log_append, audit_log_read},
    browser::{
        browser_act, browser_connect, browser_disconnect, browser_end, browser_extension_show,
        browser_site_check, browser_sites_save, browser_status, browser_stop,
    },
    checkpoint::{
        checkpoint_changed, checkpoint_drop, checkpoint_list, checkpoint_put_back, checkpoint_read,
        checkpoint_save, checkpoint_seal,
    },
    embed::{embed_available, embed_texts},
    export::export_write_file,
    forge_projects::{forge_projects_read, forge_projects_write},
    fs::{
        fs_clear_root, fs_delete_file, fs_fuzzy_find, fs_grant_path, fs_grep, fs_list_dir,
        fs_move_file, fs_path_inside_root, fs_read_base64, fs_read_file, fs_search_files,
        fs_set_root, fs_snapshot, fs_write_file,
    },
    env_names::env_names,
    office::{office_change, office_text},
    skill_store::{skill_add_folder, skill_read, skill_remove, skill_write, skills_reveal},
    skills::{skill_open, skills_find},
    erp_backup::{erp_backup_write, erp_backups_reveal},
    receipt::receipt_open,
    git_commit::git_commit_signed,
    git_remote::git_remote_run,
    host::which_programs,
    keychain::{keychain_delete, keychain_retrieve_bundle},
    mcp::{mcp_oauth_sign_in, mcp_request, mcp_server_remove, mcp_server_save},
    net::net_fetch_text,
    notch::notch_activity_post,
    provider::{provider_request, provider_request_cancel},
    shell::{
        shell_cancel, shell_fence, shell_platform, shell_run, shell_run_line, shell_run_line_stream,
        shell_run_stream,
    },
    swarm_site::swarm_site_open,
    usage_log::usage_log_append,
};
use film::{film_export, film_guide, film_score, film_stills};
use tv::{tv_act, tv_find};

/// Some(exit code) when Chrome started this program for the HashCortX
/// extension (src/commands/browser/helper.rs); the app itself is not started.
pub fn browser_helper_mode() -> Option<i32> {
    commands::browser::helper_mode()
}

/// Some(exit code) when the app started this program to run an agent's command
/// in Windows' sandbox (src/security/windows_fence.rs); the app itself is not started.
pub fn agent_command_mode() -> Option<i32> {
    #[cfg(windows)]
    return security::agent_sandbox::command_mode();
    #[cfg(not(windows))]
    None
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // ~/.hashcortx holds copies of project files and the audit log, so it is
    // kept readable by this account only (src/security/private_dir.rs).
    security::private_dir::tighten_app_root();

    // On macOS, the menu bar without the system's Services list (app_menu.rs).
    app_menu::on(tauri::Builder::default())
        // The window shows the app and nothing else: any navigation away from
        // it is refused. Links open in the system browser from the page.
        .plugin(security::navigation::guard())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        // HashGentic's link to the person's own Chrome (src/commands/browser).
        .manage(commands::browser::Browser::default())
        .invoke_handler(tauri::generate_handler![
            // Phase 6 — the one-time migration out of the old Keychain bundle.
            //
            // Only these two are registered. Keys have not lived in the Keychain
            // since the bundle identifier became the store (docs/SECURITY.md
            // says why), so the renderer reads the old bundle once and deletes
            // it. keychain_store, keychain_retrieve and keychain_store_bundle
            // were registered alongside them with nothing calling any of them —
            // one of which would write a secret back into the Keychain, which
            // is the thing this app deliberately stopped doing.
            keychain_retrieve_bundle,
            keychain_delete,
            // Films HashGentic makes (src/film)
            film_guide,
            film_stills,
            film_export,
            film_score,
            // TVs on the home network (src/tv)
            tv_find,
            tv_act,
            // Phase 3 — Audit log
            audit_log_append,
            audit_log_read,
            // Phase 4 — Filesystem
            fs_read_file,
            fs_read_base64,
            fs_write_file,
            fs_list_dir,
            fs_delete_file,
            fs_search_files,
            fs_fuzzy_find,
            fs_grep,
            // Rename or relocate a file. Without it the only way was `mv`
            // through the shell, which the undo history cannot see.
            fs_move_file,
            // Does a path really lead inside the open project, links and all:
            // answered by where it leads, which the renderer cannot resolve.
            fs_path_inside_root,
            fs_set_root,
            fs_clear_root,
            fs_grant_path,
            // Phase 4 — Shell. shell_run_stream is registered again: it was
            // dropped when nothing called it, and the agent now streams its
            // output through it so a long build reports progress instead of
            // going quiet until it ends.
            shell_run,
            shell_run_stream,
            // Ends the commands a stopped agent run started.
            shell_cancel,
            shell_run_line,
            shell_run_line_stream,
            shell_fence,
            shell_platform,
            // Which programs of a fixed list are installed: found as files, nothing run (commands/host.rs).
            which_programs,
            // A commit the person agreed to, made with their own git setup so it is signed (commands/git_commit.rs).
            // The names a project's environment file sets, never their values (commands/env_names.rs).
            env_names,
            // Word and Excel files as lines, changed in place (commands/office.rs, src/office).
            office_text,
            office_change,
            // Guides for one kind of work, the project's and the person's (commands/skills.rs).
            skills_find,
            skill_open,
            // The person's own, written from Settings by a click and by no agent (commands/skill_store.rs).
            skill_read,
            skill_write,
            skill_add_folder,
            skill_remove,
            skills_reveal,
            // A quick record of the project's files, to tell what a command changed (commands/fs.rs).
            fs_snapshot,
            git_commit_signed,
            // A push, pull or fetch the person agreed to, of a remote the project names (commands/git_remote.rs).
            git_remote_run,
            // Local embeddings — bundled bge-small-en-v1.5, run natively
            embed_texts,
            embed_available,
            // HashMeter ecosystem — token-usage log
            usage_log_append,
            // HashNotch — "finished" live-activity ping
            notch_activity_post,
            // Reading a web page: resolved, judged and fetched here, so the
            // connection goes to the address that was checked.
            net_fetch_text,
            // The three providers whose servers refuse a web page. Each call
            // names a provider and a route and reaches one address written in
            // src/commands/provider.rs — never one the caller supplies.
            provider_request,
            provider_request_cancel,
            // Connected systems over MCP. A request names a saved connection,
            // never an address, and goes only to the address its secret was
            // given for; the page can never read a secret back
            // (src/commands/mcp.rs).
            mcp_server_save,
            mcp_server_remove,
            mcp_request,
            mcp_oauth_sign_in,
            // Undo — what a file held before the agent changed it.
            //
            // checkpoint_list is what makes the history readable at all: the
            // records were written to disk and only ever read back out of a map
            // in the renderer's memory, so a restart lost every pending undo
            // while the copies stayed on disk for ever.
            checkpoint_save,
            checkpoint_list,
            checkpoint_read,
            checkpoint_put_back,
            checkpoint_drop,
            // What the file looks like just after the change, and whether it
            // still does — so Undo asks before putting old contents back over
            // edits made since.
            checkpoint_seal,
            checkpoint_changed,
            // Export — write a file the user named in a native save dialog
            export_write_file,
            // Saved 3D projects. In a file rather than the renderer's
            // localStorage, which has a quota a plan can exhaust and which is
            // cleared with website data — and where a failed save was caught
            // and thrown away, so the app said "saved" and had not.
            forge_projects_read,
            forge_projects_write,
            // The ERP's daily backup files: one per system per day under
            // ~/.hashcortx/erp-backups, the newest 30 kept. The caller names
            // no path. See src/commands/erp_backup.rs.
            erp_backup_write,
            erp_backups_reveal,
            // A receipt from the ERP's till: one fixed file under
            // ~/.hashcortx/receipts, opened in the system browser to print.
            // The caller names no path. See src/commands/receipt.rs.
            receipt_open,
            // The Agent Swarm Workspace's Open in browser: one fixed file under
            // ~/.hashcortx, opened in the system browser. The caller names no
            // path. See src/commands/swarm_site.rs.
            swarm_site_open,
            // HashGentic in the person's own Chrome, through the HashCortX
            // extension and a private link with no network port. Steps go
            // only to sites on the person's list, typing and pressing only
            // with that switch on and the person's yes for each one
            // (src/commands/browser, platform/tauri/browser.js).
            browser_status,
            browser_connect,
            browser_disconnect,
            browser_extension_show,
            browser_sites_save,
            browser_site_check,
            browser_act,
            browser_stop,
            browser_end,
        ])
        // The window starts hidden and the page shows it once it has put it
        // in place (src/main.js). If the page never gets that far (a script
        // that did not load, a crash before it runs), a window that never
        // appears looks like an app that did not open. After a while it is
        // shown regardless, so the person sees the page's own error.
        .setup(|app| {
            use tauri::Manager;
            commands::browser::start(app.handle());
            if let Some(window) = app.get_webview_window("main") {
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(10));
                    if !window.is_visible().unwrap_or(true) {
                        let _ = window.show();
                    }
                });
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running HashCortx");
}
