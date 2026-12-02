//! Watches an open OEBF bundle folder and reports which entity files changed.
//!
//! An OEBF bundle is a directory of JSON entities, SVG profiles and a Markdown
//! guide. When an LLM CLI (or a person) edits those files, the desktop viewer
//! must reload. [`BundleWatcher`] watches the bundle recursively with `notify`
//! and calls back with the bundle-relative paths (forward slashes) of the
//! relevant files that were created, modified or removed.
//!
//! There is no debounce here: the callback runs once per `notify` event batch,
//! so one save can produce several calls. The viewer coalesces them (it waits
//! 300 ms after the last `bundle-changed` event, then reloads once).
//!
//! [`resolve_in_bundle`] is the read-side guard: it maps a bundle-relative path
//! from the webview to a file under the bundle root, and refuses anything that
//! could escape it. It applies the same rule as `resolve` in
//! `live-server/live_server.py`.

use std::path::{Component, Path, PathBuf};

use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};

/// True when `part` matches `^[A-Za-z0-9][A-Za-z0-9._ -]*$` (the `SAFE_PART`
/// rule in `live-server/live_server.py`).
fn safe_part(part: &str) -> bool {
    let mut chars = part.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphanumeric() => {}
        _ => return false,
    }
    chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ' ' | '-'))
}

/// The file `rel` names under `root`, or `None` when `rel` is not a plain
/// relative path inside the bundle.
///
/// `rel` uses forward slashes. It is refused when it is empty or absolute,
/// contains a backslash, has an empty, `.` or `..` part, or has a part that
/// does not match `^[A-Za-z0-9][A-Za-z0-9._ -]*$`. When the target exists,
/// both paths are canonicalised and the target must stay inside the root, so a
/// symbolic link cannot lead out of the bundle.
pub fn resolve_in_bundle(root: &Path, rel: &str) -> Option<PathBuf> {
    if rel.is_empty() || rel.starts_with('/') || rel.contains('\\') {
        return None;
    }
    let mut target = root.to_path_buf();
    for part in rel.split('/') {
        if part.is_empty() || part == "." || part == ".." || !safe_part(part) {
            return None;
        }
        target.push(part);
    }
    if target.exists() {
        let canon_root = root.canonicalize().ok()?;
        let canon_target = target.canonicalize().ok()?;
        if !canon_target.starts_with(&canon_root) {
            return None;
        }
        return Some(canon_target);
    }
    Some(target)
}

/// True when `name` looks like a temporary or backup file an editor writes.
fn is_temp_name(name: &str) -> bool {
    name.ends_with('~')
        || name.ends_with(".swp")
        || name.ends_with(".swx")
        || name.ends_with(".tmp")
        || name.starts_with('#')
        || name.starts_with(".#")
        || name.contains(".tmp.")
}

/// Bundle-relative path for `rel_path`, when every part is visible and the
/// file is a bundle file (`.json`, `.svg` or `.md`) and not an editor temp file.
fn relevant_rel(rel_path: &Path) -> Option<String> {
    let mut parts = Vec::new();
    for comp in rel_path.components() {
        match comp {
            Component::Normal(os) => {
                let s = os.to_str()?;
                if s.is_empty() || s.starts_with('.') {
                    return None;
                }
                parts.push(s);
            }
            _ => return None,
        }
    }
    let name = *parts.last()?;
    if is_temp_name(name) {
        return None;
    }
    let ext = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
    if !matches!(ext.as_str(), "json" | "svg" | "md") {
        return None;
    }
    Some(parts.join("/"))
}

/// The forward-slash bundle-relative path of `path`, when `path` is a bundle
/// file inside `root` that the viewer cares about; otherwise `None`.
///
/// A relevant file has a `.json`, `.svg` or `.md` extension, no path part
/// starting with `.` (so `.git/` and hidden files are ignored), and is not an
/// editor temp file (`~`, `.swp`, `.swx`, `.tmp` suffix, `#` or `.#` prefix,
/// or `.tmp.` within the name). The file need not still exist (a removal is a
/// change too), but an existing directory is never relevant.
///
/// `root` can be non-canonical. Both the given root and its canonical form are
/// tried as a prefix, because `notify` can report canonical paths (on macOS a
/// temporary folder under `/var` is reported as `/private/var`). As a last
/// resort the parent folder of `path` is canonicalised.
pub fn relevant_path(root: &Path, path: &Path) -> Option<String> {
    if path.is_dir() {
        return None;
    }
    if let Ok(rel) = path.strip_prefix(root) {
        return relevant_rel(rel);
    }
    let canon_root = root.canonicalize().ok()?;
    if let Ok(rel) = path.strip_prefix(&canon_root) {
        return relevant_rel(rel);
    }
    let parent = path.parent()?.canonicalize().ok()?;
    let joined = parent.join(path.file_name()?);
    let rel = joined.strip_prefix(&canon_root).ok()?;
    relevant_rel(rel)
}

/// Watches a bundle folder recursively. Dropping it stops the watch.
pub struct BundleWatcher {
    root: PathBuf,
    _watcher: RecommendedWatcher,
}

impl BundleWatcher {
    /// Starts watching `root` (recursively). `on_change` receives the
    /// de-duplicated bundle-relative paths of the relevant files in each
    /// create, modify or remove event; access events are ignored, and a batch
    /// with no relevant paths does not call it.
    pub fn start<F>(root: &Path, on_change: F) -> notify::Result<BundleWatcher>
    where
        F: Fn(Vec<String>) + Send + 'static,
    {
        let root = root.canonicalize().map_err(notify::Error::io)?;
        let cb_root = root.clone();
        let mut watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
            let Ok(event) = res else { return };
            if !matches!(
                event.kind,
                EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_) | EventKind::Any
            ) {
                return;
            }
            let mut paths: Vec<String> = Vec::new();
            for p in &event.paths {
                if let Some(rel) = relevant_path(&cb_root, p) {
                    if !paths.contains(&rel) {
                        paths.push(rel);
                    }
                }
            }
            if !paths.is_empty() {
                on_change(paths);
            }
        })?;
        watcher.watch(&root, RecursiveMode::Recursive)?;
        Ok(BundleWatcher {
            root,
            _watcher: watcher,
        })
    }

    /// The canonical bundle root being watched.
    pub fn root(&self) -> &Path {
        &self.root
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn resolve_accepts_plain_paths() {
        let root = Path::new("/bundle");
        assert_eq!(
            resolve_in_bundle(root, "elements/w.json"),
            Some(PathBuf::from("/bundle/elements/w.json"))
        );
        assert_eq!(
            resolve_in_bundle(root, "profiles/p 1.svg"),
            Some(PathBuf::from("/bundle/profiles/p 1.svg"))
        );
        assert_eq!(
            resolve_in_bundle(root, "manifest.json"),
            Some(PathBuf::from("/bundle/manifest.json"))
        );
    }

    #[test]
    fn resolve_refuses_unsafe_paths() {
        let root = Path::new("/bundle");
        for bad in [
            "",
            "../x",
            "elements/../../x",
            "/etc/passwd",
            "a//b",
            "a/",
            "./a.json",
            "a/./b.json",
            "elements\\w.json",
            ".git/config",
            "elements/.w.json",
            "-x.json",
            "elements/w;rm.json",
            "elements/w\u{e9}.json",
        ] {
            assert_eq!(resolve_in_bundle(root, bad), None, "{bad:?} should be refused");
        }
    }

    #[cfg(unix)]
    #[test]
    fn resolve_refuses_symlink_escape() {
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.json"), "{}").unwrap();
        let bundle = tempfile::tempdir().unwrap();
        fs::write(bundle.path().join("ok.json"), "{}").unwrap();
        std::os::unix::fs::symlink(outside.path(), bundle.path().join("link")).unwrap();
        assert_eq!(resolve_in_bundle(bundle.path(), "link/secret.json"), None);
        let ok = resolve_in_bundle(bundle.path(), "ok.json").unwrap();
        assert_eq!(ok, bundle.path().canonicalize().unwrap().join("ok.json"));
    }

    #[test]
    fn relevant_accepts_bundle_files() {
        let root = Path::new("/bundle");
        assert_eq!(
            relevant_path(root, Path::new("/bundle/elements/w.json")),
            Some("elements/w.json".into())
        );
        assert_eq!(
            relevant_path(root, Path::new("/bundle/profiles/p.svg")),
            Some("profiles/p.svg".into())
        );
        assert_eq!(
            relevant_path(root, Path::new("/bundle/README.md")),
            Some("README.md".into())
        );
    }

    #[test]
    fn relevant_refuses_other_files() {
        let root = Path::new("/bundle");
        for bad in [
            "/bundle/.git/x.json",
            "/bundle/elements/w.json~",
            "/bundle/elements/.w.json.swp",
            "/bundle/elements/w.json.swp",
            "/bundle/elements/w.swx",
            "/bundle/elements/w.json.tmp",
            "/bundle/elements/w.json.tmp.1234",
            "/bundle/elements/#w.json#",
            "/bundle/elements/.#w.json",
            "/bundle/.hidden.json",
            "/bundle/notes.txt",
            "/bundle/elements",
            "/elsewhere/w.json",
            "/bundle",
        ] {
            assert_eq!(relevant_path(root, Path::new(bad)), None, "{bad:?} should be ignored");
        }
    }

    #[test]
    fn relevant_handles_non_canonical_root() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("elements")).unwrap();
        let non_canonical = dir.path().join("elements").join("..");
        let canon_file = dir
            .path()
            .canonicalize()
            .unwrap()
            .join("elements")
            .join("w.json");
        assert_eq!(
            relevant_path(&non_canonical, &canon_file),
            Some("elements/w.json".into())
        );
    }
}
