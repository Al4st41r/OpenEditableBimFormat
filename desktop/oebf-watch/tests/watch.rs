//! Integration test: a real watcher on a temporary bundle folder.

use std::fs;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use oebf_watch::BundleWatcher;

#[test]
fn reports_entity_writes_and_ignores_hidden_and_temp_files() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("elements")).unwrap();

    let (tx, rx) = mpsc::channel::<Vec<String>>();
    let watcher = BundleWatcher::start(dir.path(), move |paths| {
        let _ = tx.send(paths);
    })
    .expect("watcher starts");
    assert_eq!(watcher.root(), dir.path().canonicalize().unwrap());

    // Give the backend a moment to register the watch.
    std::thread::sleep(Duration::from_millis(200));

    fs::write(dir.path().join(".hidden.json"), "{}").unwrap();
    fs::write(dir.path().join("x.tmp"), "{}").unwrap();
    fs::write(dir.path().join("elements").join("w1.json"), "{\"id\":\"w1\"}").unwrap();

    let mut received: Vec<String> = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(5);
    while !received.iter().any(|p| p == "elements/w1.json") {
        let left = deadline.saturating_duration_since(Instant::now());
        assert!(!left.is_zero(), "no event for elements/w1.json within 5 s; got {received:?}");
        if let Ok(batch) = rx.recv_timeout(left) {
            assert!(!batch.is_empty(), "the callback is never called with no paths");
            received.extend(batch);
        }
    }

    // Collect anything still in flight, then check nothing unwanted came through.
    while let Ok(batch) = rx.recv_timeout(Duration::from_millis(300)) {
        received.extend(batch);
    }
    for p in &received {
        assert!(p != ".hidden.json" && p != "x.tmp", "unexpected path {p:?}");
    }
    drop(watcher);
}
