# Desktop wrapper: file watching for live editing (Tauri v2)

**Date:** 2026-12-02
**Status:** Implemented (v0.1 of the wrapper)
**Relates to:** GitHub issue #10. Supersedes `2026-03-03-macos-file-watching-design.md` and `2026-03-03-macos-file-watching-implementation.md` (SwiftUI and FSEventStream).

## Problem

An LLM CLI, a text editor or a script edits the JSON files of an open `.oebf` folder. The desktop app must redraw the model when they change, without the user reopening it.

## Decisions

| Question | Decision | Reason |
|---|---|---|
| Watcher | The Rust `notify` crate in the backend (`desktop/oebf-watch/`), not the JS watch API of `tauri-plugin-fs` | `tauri-plugin-fs-watch` was the Tauri v1 plugin; in v2 it became the `watch` feature of `tauri-plugin-fs`, which also wraps `notify`. Watching from Rust keeps the watch and every file read confined to the opened bundle, so the webview needs no file-system permission. |
| Watch depth | The bundle folder, recursively | Entities live in subfolders (`elements/`, `paths/`, `profiles/`); one recursive watch covers folders an edit creates. |
| Filter | `.json`, `.svg` and `.md` files only; hidden files and folders (`.git/`) and editor temporary files (`~`, `.swp`, `.tmp`, `#…#`) are dropped | An atomic save writes a temporary file and renames it; the rename reports the real name. |
| Debounce | 300 ms trailing debounce in the viewer (`viewer/src/desktop/liveReload.js`) | An LLM writes several files in one step. The backend sends one `bundle-changed` event per `notify` batch with the bundle-relative paths; the viewer collects them and reloads once 300 ms after the last. A change during a reload queues one more reload; reloads never overlap. |
| Reload scope | Full scene reload | Simple and correct for cross-references (a profile change moves every wall that uses it). Partial reload by entity is deferred to v0.2 of the wrapper. |
| Camera | Kept on reload | The model is framed only when a bundle is opened, so a live session does not jump. |
| Failure | Keep the last good model | A half-written or invalid file makes the load throw before the scene is cleared; the status line says "Reload failed" and the next change tries again. |
| Feedback | "Last updated HH:MM:SS" beside the status line after each load | Shows the user that an edit reached the view. |

## Flow

1. The user opens a folder (native dialog through `tauri-plugin-dialog`, or the first command-line argument: `oebf-desktop path/to/house.oebf`). The backend checks it holds `manifest.json`.
2. The backend starts a `BundleWatcher` on the folder (replacing any earlier one) and returns `{ path, name }`.
3. The viewer loads the bundle through `loadBundle(null, { readJson })`, where `readJson` calls the `read_bundle_file` command. That command accepts only plain relative paths inside the bundle (the same rule as `live-server`).
4. On a change the backend emits `bundle-changed` with `{ paths }`; the viewer debounces, reloads the whole bundle and rebuilds the scene.

## Build

The web build uses the base `/oebf/`; Tauri serves its build at the root, so the wrapper uses `npm run build:desktop` (`vite build --base=/ --outDir dist-desktop`). See `desktop/README.md`.

## Not in this version

- Partial reload by entity id.
- The model editor and the workspace in the wrapper (they read through the File System Access API or the live server).
- The API key in the OS keychain, and native save dialogs.
