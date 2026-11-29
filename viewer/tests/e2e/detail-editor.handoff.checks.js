// Handoff check for the detail editor (#223): plays the part of the window that opened the bundle. Hosts a session on
// the terraced-house archive, opens detail-editor.html on it (?session=), edits the extrusion in the popup and checks
// that the edit reaches this window's store before Save, and that Save leaves the popup clean. Writes PASS/FAIL
// lines to <pre id="rep"> ending in DONE. Run in viewer.html by tests/e2e/editor-checks.spec.js.
(() => {
  const log = [];
  const show = () => {
    let pre = document.getElementById('rep');
    if (!pre) { pre = document.createElement('pre'); pre.id = 'rep'; pre.style.cssText = 'position:fixed;left:8px;top:8px;z-index:99;background:#000d;color:#9f9;font:13px monospace;padding:10px;white-space:pre-wrap;max-width:900px'; document.body.appendChild(pre); }
    pre.textContent = log.join('\n');
  };
  const note = (ok, name, extra) => { log.push(`${ok ? 'PASS' : 'FAIL'} ${name}${extra !== undefined ? ' ' + JSON.stringify(extra) : ''}`); show(); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (cond, ms = 15000) => { const t0 = Date.now(); while (!(await cond())) { if (Date.now() - t0 > ms) throw new Error('timeout ' + cond); await sleep(100); } };
  const base = '/oebf/';
  const path = 'details/detail-corner-cavity-butt.json';
  (async () => {
    try {
      const [sa, sess, blob] = await Promise.all([
        import(base + 'src/editor/storageAdapter.js'), import(base + 'src/store/session.js'),
        fetch(base + 'terraced-house.oebfz').then((r) => r.blob()),
      ]);
      const host = sess.hostSession(await sa.MemoryAdapter.fromFile(new File([blob], 'terraced-house.oebfz')));
      const w = window.open(base + host.url('detail-editor.html', { detail: 'detail-corner-cavity-butt' }));
      note(!!w, 'popup opened');
      await until(() => w.__detailEditor?.state()?.doc.id === 'detail-corner-cavity-butt', 30000);
      note(w.__detailEditor.session()?.id === host.id, 'popup joined the session and shows the detail');

      // edit the extrusion (Detail tab): the edit is in this window's store before any Save
      const d = w.document;
      [...d.querySelectorAll('#right-panel .tab')].find((b) => b.textContent.startsWith('Detail')).click();
      await until(() => [...d.querySelectorAll('#right-panel .row')].some((r) => r.textContent.startsWith('Extrusion')));
      const ext = [...d.querySelectorAll('#right-panel .row')].find((r) => r.textContent.startsWith('Extrusion')).querySelector('input');
      ext.value = '3000'; ext.dispatchEvent(new w.Event('change', { bubbles: true }));
      await until(() => !d.getElementById('dirty').hidden && !d.getElementById('save-btn').disabled, 5000).catch(() => {});
      note(!d.getElementById('dirty').hidden && !d.getElementById('save-btn').disabled, 'popup is dirty and Save is enabled after the edit');
      const extrusion = async () => (await host.adapter.readJson(path)).geometry?.extrusion_m;
      await until(async () => Math.abs((await extrusion()) - 3) < 1e-9, 5000).catch(() => {});
      note(Math.abs((await extrusion()) - 3) < 1e-9, 'the edit reached the opener before Save', { extrusion_m: await extrusion() });
      note(host.store.isPathDirty(path), 'the opener shows it as unsaved');
      d.getElementById('save-btn').click();
      await until(() => d.getElementById('dirty').hidden);
      note(true, 'popup is clean after save');
      note(!(w.__errors?.length), 'no popup errors', w.__errors);
      w.close();
      host.close();
    } catch (e) { note(false, 'script error', String(e)); }
    log.push('DONE'); show();
  })();
})();
