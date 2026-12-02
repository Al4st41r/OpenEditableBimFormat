//! OEBF desktop: the viewer in a Tauri v2 window, with live reload when files
//! in the open bundle change on disk (for example when an LLM CLI edits them).
//!
//! The file watch and the file reads both live here in Rust and are confined to
//! the one bundle folder the user opened. `tauri-plugin-fs-watch` was the
//! Tauri v1 plugin; in v2 it was folded into `tauri-plugin-fs` (feature
//! `watch`), which also wraps `notify`. We use `notify` directly through the
//! `oebf-watch` crate instead, so the webview needs no broad file-system
//! permission: it can only ask for bundle-relative paths, and
//! `oebf_watch::resolve_in_bundle` refuses anything outside the bundle.
//!
//! Commands for the webview (via `window.__TAURI__.core.invoke`):
//! - `initial_bundle` → the bundle folder given on the command line, if any.
//! - `open_bundle { path }` → open `path`, or ask with a folder dialog when
//!   `path` is null; starts watching it.
//! - `read_bundle_file { rel }` → the text of one file in the open bundle.
//!
//! Event for the webview: `bundle-changed` with payload `{ paths: [...] }`
//! (bundle-relative, forward slashes). The viewer debounces these.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use oebf_watch::{resolve_in_bundle, BundleWatcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;

/// The watcher for the open bundle (it also holds the bundle root).
/// `None` when no bundle is open.
#[derive(Default)]
struct OpenBundle(Mutex<Option<BundleWatcher>>);

/// What `open_bundle` returns to the webview.
#[derive(Clone, Serialize)]
struct BundleInfo {
    /// Absolute path of the bundle folder.
    path: String,
    /// Folder name, e.g. `terraced-house.oebf`.
    name: String,
}

/// Payload of the `bundle-changed` event.
#[derive(Clone, Serialize)]
struct BundleChanged {
    /// Bundle-relative paths of the files that changed.
    paths: Vec<String>,
}

/// The first command-line argument when it names an existing folder, as an
/// absolute path; otherwise `None`.
#[tauri::command]
fn initial_bundle() -> Option<String> {
    let arg = std::env::args().nth(1)?;
    let path = PathBuf::from(arg);
    if !path.is_dir() {
        return None;
    }
    let abs = std::path::absolute(&path).ok()?;
    Some(abs.to_string_lossy().into_owned())
}

/// Opens a bundle folder and starts watching it, replacing any previous watch.
///
/// With no `path`, shows a folder picker; returns `Ok(None)` when the user
/// cancels. The folder must contain `manifest.json`.
#[tauri::command]
async fn open_bundle(
    app: AppHandle,
    state: State<'_, OpenBundle>,
    path: Option<String>,
) -> Result<Option<BundleInfo>, String> {
    let folder: PathBuf = match path {
        Some(p) => PathBuf::from(p),
        None => {
            // Async commands run off the main thread, so the blocking picker is
            // allowed here.
            let picked = app
                .dialog()
                .file()
                .set_title("Open a .oebf bundle folder")
                .blocking_pick_folder();
            match picked {
                Some(fp) => fp.into_path().map_err(|e| e.to_string())?,
                None => return Ok(None),
            }
        }
    };
    let folder = std::path::absolute(&folder).map_err(|e| e.to_string())?;

    if !folder.join("manifest.json").is_file() {
        return Err(format!(
            "Not an OEBF bundle: no manifest.json in {}",
            folder.display()
        ));
    }

    let emitter = app.clone();
    let watcher = BundleWatcher::start(&folder, move |paths| {
        // An emit failure (e.g. the window is closing) is not actionable here.
        let _ = emitter.emit("bundle-changed", BundleChanged { paths });
    })
    .map_err(|e| format!("Cannot watch {}: {e}", folder.display()))?;

    // Replacing the old watcher drops it, which stops the old watch.
    *state.0.lock().map_err(|e| e.to_string())? = Some(watcher);

    Ok(Some(BundleInfo {
        path: folder.to_string_lossy().into_owned(),
        name: folder_name(&folder),
    }))
}

/// Reads one file of the open bundle as text. `rel` is bundle-relative with
/// forward slashes, e.g. `elements/wall-01.json`.
#[tauri::command]
async fn read_bundle_file(state: State<'_, OpenBundle>, rel: String) -> Result<String, String> {
    let root = {
        let guard = state.0.lock().map_err(|e| e.to_string())?;
        match guard.as_ref() {
            Some(w) => w.root().to_path_buf(),
            None => return Err("No bundle open".into()),
        }
    };
    let file = resolve_in_bundle(&root, &rel).ok_or_else(|| format!("Not a bundle path: {rel}"))?;
    std::fs::read_to_string(&file).map_err(|e| format!("{rel}: {e}"))
}

fn folder_name(folder: &Path) -> String {
    folder
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| folder.to_string_lossy().into_owned())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(OpenBundle::default())
        .invoke_handler(tauri::generate_handler![
            initial_bundle,
            open_bundle,
            read_bundle_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running the OEBF desktop app");
}
