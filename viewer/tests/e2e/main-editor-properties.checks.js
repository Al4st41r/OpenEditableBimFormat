// Properties panel checks (issue #83, #98): element fields, path nodes, storey, offsets re-render. Run in the editor
// page with the demo bundle; writes PASS/FAIL lines to an on-screen <pre id="rep"> ending in DONE.
// Run by tests/e2e/main-editor-checks.spec.js.
(() => {
  const log = [];
  const show = () => { let pre = document.getElementById('rep'); if (!pre) { pre = document.createElement('pre'); pre.id = 'rep'; pre.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:99;background:#000d;color:#9f9;font:12px monospace;padding:8px;white-space:pre-wrap;max-width:900px;margin:0'; document.body.appendChild(pre); } pre.textContent = log.join('\n'); };
  const note = (ok, name, extra) => { log.push(`${ok ? 'PASS' : 'FAIL'} ${name}${extra !== undefined ? ' ' + JSON.stringify(extra) : ''}`); show(); };
  const E = window.__editor;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (cond, ms = 10000) => { const t0 = Date.now(); while (!cond()) { if (Date.now() - t0 > ms) throw new Error('timeout ' + cond); await sleep(100); } };
  const file = (p) => JSON.parse(E.adapter()._map.get(p));
  // wait for the state a check expects instead of a fixed pause (#186); on a timeout the check after it reports FAIL
  const wait = (cond, ms) => until(() => { try { return cond(); } catch { return false; } }, ms).catch(() => {});
  const set = async (id, v, done) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); await wait(done); };
  const xRange = (elementId) => {
    let lo = Infinity, hi = -Infinity;
    E.scene().traverse((o) => { if (o.isMesh && o.userData?.elementId === elementId) { const a = o.geometry.attributes.position; for (let i = 0; i < a.count; i++) { lo = Math.min(lo, a.getX(i)); hi = Math.max(hi, a.getX(i)); } } });
    return { lo, hi };
  };
  (async () => {
    try {
      await until(() => E.junctions().length > 0);
      await until(() => document.querySelector('#elements-list .tree-item[data-element-id="element-wall-south-gf"]'));
      const id = 'element-wall-south-gf';
      document.querySelector('#elements-list .tree-item[data-element-id="element-wall-south-gf"]').click();
      await until(() => document.getElementById('field-ifc_type'));

      note(['field-ifc_type', 'field-description', 'field-sweep_mode', 'field-cap_start', 'field-cap_end', 'field-start_offset', 'field-end_offset'].every((f) => document.getElementById(f)), 'element field rows are shown');
      note(document.getElementById('field-twist_per_metre') === null, 'twist rate hidden for perpendicular sweeps');

      await set('field-description', 'South wall edited', () => file(`elements/${id}.json`).description === 'South wall edited');
      note(file(`elements/${id}.json`).description === 'South wall edited', 'description is written to the element file');
      await set('field-ifc_type', 'Wall', () => /IFC type starts with/.test(E.status()));
      note(/IFC type starts with/.test(E.status()) && file(`elements/${id}.json`).ifc_type === 'IfcWall', 'invalid IFC type refused', E.status());
      await set('field-ifc_type', 'IfcWallStandardCase', () => file(`elements/${id}.json`).ifc_type === 'IfcWallStandardCase');
      note(file(`elements/${id}.json`).ifc_type === 'IfcWallStandardCase', 'IFC type written');

      // The south wall runs east to west, so its start is the east end. At a corner its layers run past the path node
      // to meet the through wall's layers (#206: the brick leaf reaches x = 5.443), so a 1 m start offset takes the
      // east end from the corner to a square end 1 m along the path (x = 4.4); the west end does not move.
      const startX = file(`paths/path-wall-south-gf.json`).segments[0].start.x;
      const before = xRange(id);
      const offsetDone = () => { const r = xRange(id); return file(`elements/${id}.json`).start_offset === 1 && Math.abs(r.hi - (startX - 1)) < 0.001 && Math.abs(r.lo - before.lo) < 0.001; };
      // the re-render removes the wall's meshes before it rebuilds them, so wait for the rebuilt range
      await set('field-start_offset', '1000', offsetDone);
      note(offsetDone(), 'start offset 1000 mm ends the wall 1 m along the path from its start', { before, after: xRange(id) });

      await set('field-sweep_mode', 'twisted', () => !!document.getElementById('field-twist_per_metre'));
      note(!!document.getElementById('field-twist_per_metre'), 'twisted sweep shows the twist rate');
      await set('field-sweep_mode', 'perpendicular', () => file(`elements/${id}.json`).sweep_mode === 'perpendicular'
        && !document.getElementById('field-twist_per_metre') && document.getElementById('node-1-x'));

      // path section
      note(document.getElementById('node-0-x') && document.getElementById('node-1-y'), 'path nodes are listed');
      const path = file('paths/path-wall-south-gf.json');
      const endX = path.segments[0].end.x;
      await set('node-1-x', '0.5m', () => Math.abs(file('paths/path-wall-south-gf.json').segments[0].end.x - 0.5) < 1e-9);
      note(Math.abs(file('paths/path-wall-south-gf.json').segments[0].end.x - 0.5) < 1e-9 && endX !== 0.5, 'node coordinate edit is written to the path file');

      // slab material
      document.querySelector('#elements-list .tree-item[data-element-id="slab-gf"]').click();
      await until(() => document.getElementById('field-material_id'));
      const slabId = E.selectedId();
      const mat = document.getElementById('field-material_id');
      // names, in name order, with the id as the value (#178)
      const shown = [...mat.options].map((o) => o.textContent);
      note(shown.every((t, i) => i === 0 || shown[i - 1].localeCompare(t, 'en', { sensitivity: 'base' }) <= 0), 'slab materials are in name order', shown);
      note([...mat.options].some((o) => o.value.startsWith('mat-') && o.textContent !== o.value), 'slab materials show names, not ids', shown);
      const other = [...mat.options].map((o) => o.value).find((v) => v !== mat.value);
      await set('field-material_id', other, () => file(`slabs/${slabId}.json`).material_id === other);
      note(file(`slabs/${slabId}.json`).material_id === other, 'slab material written to the slab file', { other });

      // slab profile and profile x axis (#249): the demo has no slab profile aligned to a face, so add one
      await E.adapter().writeJson('profiles/test-slab-top.json', {
        $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/profile.schema.json', id: 'test-slab-top', type: 'Profile', svg_file: 'profiles/test-slab-top.svg',
        width: 1, height: 0.2, origin: { x: 0, y: 0 }, alignment: 'top-face', profile_type: 'slab',
        assembly: [{ layer: 1, name: 'Screed', material_id: other, thickness: 0.05, function: 'finish' },
          { layer: 2, name: 'Slab', material_id: other, thickness: 0.15, function: 'structure' }],
      });
      document.querySelector('#elements-list .tree-item[data-element-id="slab-gf"]').click();
      await wait(() => [...document.getElementById('field-slab-profile').options].some((o) => o.value === 'test-slab-top'));
      const slabProfileSel = document.getElementById('field-slab-profile');
      const profileChoices = [...(slabProfileSel?.options ?? [])].map((o) => o.value);
      note(!!slabProfileSel && !!document.getElementById('field-slab-axis') && !!document.getElementById('field-slab-axis-angle'), 'slab panel shows the profile and profile x axis fields');
      note(JSON.stringify(profileChoices) === JSON.stringify(['', 'test-slab-top']), 'slab profile picker lists none and the face-aligned slab profiles only', profileChoices);
      note(document.getElementById('field-slab-axis').disabled, 'profile x axis is off while the slab has no profile');
      const slabMeshes = () => { let n = 0; E.scene().traverse((o) => { if (o.isMesh && o.userData?.elementId === slabId) n++; }); return n; };
      await set('field-slab-profile', 'test-slab-top', () => file(`slabs/${slabId}.json`).profile_id === 'test-slab-top' && slabMeshes() === 2);
      note(file(`slabs/${slabId}.json`).profile_id === 'test-slab-top' && file(`slabs/${slabId}.json`).thickness_m === 0.2, 'choosing a slab profile writes profile_id and its band thickness', file(`slabs/${slabId}.json`));
      note(slabMeshes() === 2, 'the slab is drawn again, one solid per profile band', slabMeshes());
      await wait(() => !document.getElementById('field-slab-axis').disabled);
      note(document.getElementById('field-material_id').disabled
        && [...document.querySelectorAll('#props-content .note')].some((n) => /set by the profile \(test-slab-top\)/.test(n.textContent)),
      'a slab laid up from a profile shows its material read-only, with a note');
      const edge2 = file(`paths/${file(`slabs/${slabId}.json`).boundary_path_id}.json`).segments[1];
      const len2 = Math.hypot(edge2.end.x - edge2.start.x, edge2.end.y - edge2.start.y);
      const axisIs = (x, y) => { const a = file(`slabs/${slabId}.json`).profile_x_axis; return !!a && Math.abs(a.x - x) < 1e-5 && Math.abs(a.y - y) < 1e-5; };
      const along2 = [(edge2.end.x - edge2.start.x) / len2, (edge2.end.y - edge2.start.y) / len2];
      await set('field-slab-axis', 'edge-2', () => axisIs(...along2));
      note(axisIs(...along2), 'profile x axis along edge 2 is written to the slab file', file(`slabs/${slabId}.json`).profile_x_axis);
      await wait(() => document.getElementById('field-slab-axis').value === 'edge-2');   // the panel is shown again
      await set('field-slab-axis-angle', '30', () => axisIs(Math.cos(Math.PI / 6), 0.5));
      note(axisIs(Math.cos(Math.PI / 6), 0.5), 'profile x angle 30 degrees is written as a direction', file(`slabs/${slabId}.json`).profile_x_axis);
      await wait(() => /^Custom/.test(document.getElementById('field-slab-axis').selectedOptions[0].textContent));
      await set('field-slab-profile', '', () => !('profile_id' in file(`slabs/${slabId}.json`)) && slabMeshes() === 1);
      note(!('profile_id' in file(`slabs/${slabId}.json`)) && !('profile_x_axis' in file(`slabs/${slabId}.json`)), 'none removes the slab profile and its axis', file(`slabs/${slabId}.json`));
      await wait(() => document.getElementById('field-material_id') && !document.getElementById('field-material_id').disabled);
      note(!document.getElementById('field-material_id').disabled, 'with no slab profile the material can be edited again');

      // the Model tab's default slab profile list: none first, then face-aligned slab profiles only (the demo has none)
      const defaults = [...document.getElementById('default-slab-profile').options].map((o) => o.value);
      note(defaults[0] === '' && defaults.length === 1, 'default slab profile list offers none and no wall profiles', defaults);

      // storey: the demo has one ('Ground Floor'); add a storey 3 m above it so its height is derived
      const demoStoreys = E.storeys().getAll();
      note(demoStoreys.length >= 1, 'the demo has a storey', demoStoreys.map((s) => s.name));
      const gf = [...demoStoreys].sort((a, b) => b.z_m - a.z_m)[0];   // the top one, so the new storey is next above it
      E.storeys()._addStorey('storey-test-above', 'Test above', gf.z_m + 3, true);
      const gfIndex = E.storeys().getAll().findIndex((s) => s.id === gf.id);
      document.querySelectorAll('#storeys-list .tree-item-name')[gfIndex].click();
      await until(() => document.querySelector('#props-content h3')?.textContent === 'Storey' && document.getElementById('field-z_m'));
      note(!!document.getElementById('field-name') && !!document.getElementById('field-z_m'), 'storey name and elevation shown');
      note([...document.querySelectorAll('#props-content .prop-row')].some((r) => /Height/.test(r.textContent) && /3000/.test(r.querySelector('input').value)), 'storey height is derived from the next storey');
      const renamed = () => [...E.adapter()._map.keys()].find((k) => k.startsWith('groups/') && JSON.parse(E.adapter()._map.get(k)).name === 'Ground renamed');
      await set('field-name', 'Ground renamed', renamed);
      const storeyFile = renamed();
      note(storeyFile === `groups/${gf.id}.json`, 'storey name written to its group file', storeyFile);
    } catch (e) { note(false, 'script error', String(e)); }
    log.push('DONE'); show();
  })();
})();
