# OEBF desktop

A Tauri v2 window round the OEBF viewer. It watches the open `.oebf` bundle folder, so the model reloads when a person or an LLM CLI edits files in the bundle.

## Layout

| Path | Contents |
|---|---|
| `oebf-watch/` | Library crate: the folder watch (`notify`) and the bundle path rules. No Tauri dependency. |
| `src-tauri/` | The Tauri app (`oebf-desktop`). Commands `initial_bundle`, `open_bundle`, `read_bundle_file`; event `bundle-changed`. |

## Prerequisites

- Rust (stable) and Node.js.
- The Tauri v2 system dependencies for your platform: <https://v2.tauri.app/start/prerequisites/> (on Linux, WebKitGTK 4.1 and its development packages).
- The Tauri CLI: `cargo install tauri-cli --version "^2"`

## Run and build

```sh
cd desktop/src-tauri
cargo tauri dev      # starts the viewer dev server (npm run dev:desktop) and opens the window
cargo tauri build    # builds viewer/dist-desktop (npm run build:desktop) and the installers
```

Open a bundle from the command line:

```sh
oebf-desktop path/to/terraced-house.oebf
```

With no argument, use the viewer's open button: a folder picker opens. The folder must contain `manifest.json`.

## How live reload works

1. Opening a bundle starts a recursive watch on its folder.
2. When a `.json`, `.svg` or `.md` file is created, changed or removed, the app sends a `bundle-changed` event. Its payload is `{ "paths": [...] }`, with bundle-relative paths such as `elements/wall-01.json`. Hidden files and folders (for example `.git/`) and editor temporary files (`~`, `.swp`, `.tmp` and similar) are ignored.
3. The viewer waits until no event has arrived for 300 ms, then reloads the whole scene, keeps the camera where it was, and shows "Last updated" with the time.

The watch and the file reads run in Rust and are limited to the open bundle. The webview reads files only through `read_bundle_file`, which refuses any path outside the bundle, so it has no general file-system permission.

## Tests

```sh
cd desktop
cargo test -p oebf-watch
```

These tests do not need the Tauri system dependencies.
