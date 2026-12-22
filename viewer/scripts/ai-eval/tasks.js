/**
 * tasks.js — the evaluation set for the AI palette (#246).
 *
 * Five tasks from the issue (rename, change a height, swap a profile, add a wall with apply, delete an element) and
 * eight from the #128 edit-accuracy benchmark (ifc-tools/bench/tasks.py and tasks_nmb.py; instruction text copied
 * from there), each on terraced-house and nmb-two-storey.
 *
 * A check reads the staging store's final state and returns [label, ok, detail] rows. The harness adds a row of its
 * own: "no new validation problems" for an edit, "nothing staged" for a question. `reference(store)` writes a known
 * good answer, so `AI_EVAL_MODE=reference` can show every check passes on it and fails on the untouched bundle.
 */

import { isNotFound } from '../../src/editor/storageAdapter.js';
import { applyCommands } from '../../src/editor/aiCommands.js';

export const TH = 'terraced-house';
export const NMB = 'nmb-two-storey';

const TOL = 0.005;
const near = (a, b, tol = TOL) => typeof a === 'number' && Math.abs(a - b) <= tol;
const r4 = (v) => (typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v);

// ── store helpers ────────────────────────────────────────────────────────────

async function read(store, p) {
  try { return await store.readJson(p); }
  catch (err) { if (isNotFound(err)) return null; throw err; }
}
const el = (store, id) => read(store, `elements/${id}.json`);

async function ids(store, dir) {
  const names = await store.listDir(dir).catch(() => []);
  return names.filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5));
}
async function newIds(s, dir) {
  const before = new Set(await ids(s.base, dir).catch(() => []));
  return (await ids(s.store, dir)).filter((id) => !before.has(id));
}

function inHierarchy(node, id, storey = null) {
  if (!node || typeof node !== 'object') return null;
  const here = node.type === 'Storey' ? node.id : storey;
  for (const ch of node.children ?? []) {
    if (ch === id) return here ?? '(no storey)';
    const hit = typeof ch === 'object' ? inHierarchy(ch, id, here) : null;
    if (hit) return hit;
  }
  return null;
}

/** [label, ok, detail] rows: listed in model.json under `key`, and (for elements and objects) in a storey. */
async function registered(store, key, id, storey) {
  const model = await store.readJson('model.json');
  const rows = [[`model.json ${key} lists ${id}`, (model[key] ?? []).includes(id), null]];
  if (storey) {
    const where = inHierarchy(model.hierarchy, id);
    rows.push([`in the hierarchy under ${storey}`, where === storey, where]);
  }
  return rows;
}
async function unregistered(store, key, id) {
  const model = await store.readJson('model.json');
  return [[`model.json ${key} no longer lists ${id}`, !(model[key] ?? []).includes(id), null],
    [`hierarchy no longer lists ${id}`, !inHierarchy(model.hierarchy, id), inHierarchy(model.hierarchy, id)]];
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
async function unchanged(s, p) {
  return same(await read(s.store, p), await read(s.base, p));
}

/** The point at distance `d` along a path's segments (line segments only). */
function pointAt(pathData, d) {
  let left = d;
  const segs = pathData?.segments ?? [];
  for (const [i, sg] of segs.entries()) {
    const dx = sg.end.x - sg.start.x;
    const dy = sg.end.y - sg.start.y;
    const dz = sg.end.z - sg.start.z;
    const len = Math.hypot(dx, dy, dz);
    if (left <= len || i === segs.length - 1) {
      const t = len ? left / len : 0;
      return { x: sg.start.x + dx * t, y: sg.start.y + dy * t, z: sg.start.z + dz * t };
    }
    left -= len;
  }
  return null;
}

/** Plan extent along one axis of an opening ([start, end] sorted) from its path, position and width. */
async function openingSpan(store, op, axis) {
  const p = await read(store, `paths/${op.path_id}.json`);
  const a = pointAt(p, op.path_position);
  const b = pointAt(p, op.path_position + op.width_m);
  if (!a || !b) return null;
  return [Math.min(a[axis], b[axis]), Math.max(a[axis], b[axis])].map(r4);
}

/** The height of a wall element: its `top` when level, else its profile's height_limit_m (absent or 0: 2.7). */
async function wallHeight(store, id) {
  const e = await el(store, id);
  if (!e) return null;
  if (e.top !== undefined) {
    const planes = Array.isArray(e.top) ? e.top : [e.top];
    const hs = planes.filter((pl) => pl.height_at_start_m !== undefined && !pl.boundary)
      .flatMap((pl) => [pl.height_at_start_m, pl.height_at_end_m]);
    if (hs.length && hs.length === planes.length * 2) return { height: Math.min(...hs), via: 'top', level: hs.every((h) => h === hs[0]) };
    return { height: null, via: 'top', top: e.top };
  }
  const prof = await read(store, `profiles/${e.profile_id}.json`);
  return { height: prof?.height_limit_m || 2.7, via: `profile ${e.profile_id}` };
}

/** Rows for one wall's profile build-up: total width, one layer's thickness, layer sum and centring. */
async function buildUp(store, elementId, { width, layerMatch, layer, centreAxis, centre }) {
  const e = await el(store, elementId);
  if (!e) return [[`${elementId} exists`, false, null]];
  const prof = await read(store, `profiles/${e.profile_id}.json`);
  const bands = (prof?.assembly ?? []).filter((l) => typeof l.thickness === 'number');
  const hit = bands.filter((l) => layerMatch(l)).map((l) => l.thickness);
  const sum = bands.reduce((a, l) => a + l.thickness, 0);
  const centred = prof?.alignment === 'center' ? near(prof.origin?.x, prof.width / 2, 0.001) : null;
  const p = await read(store, `paths/${e.path_id}.json`);
  const linePos = p?.segments?.[0]?.start?.[centreAxis];
  return [
    [`${elementId}: profile ${r4(width)} wide`, near(prof?.width, width, 0.001), prof?.width],
    [`${elementId}: layer ${layer}`, hit.length === 1 && near(hit[0], layer, 0.0005), hit],
    [`${elementId}: layers total ${r4(width)}`, near(sum, width, 0.001), r4(sum)],
    [`${elementId}: centred on its path`, centred === true, `${prof?.alignment} origin.x=${prof?.origin?.x}`],
    [`${elementId}: centreline still ${centreAxis} = ${centre}`, near(linePos, centre), linePos],
  ];
}

const numbersIn = (text) => (String(text ?? '').replace(/,/g, '').match(/\d+(?:\.\d+)?/g) ?? []).map(Number);

// ── reference helpers ────────────────────────────────────────────────────────

async function edit(store, p, fn) { const d = await store.readJson(p); fn(d); await store.writeJson(p, d); }
async function setModel(store, fn) { await edit(store, 'model.json', fn); }
async function copyProfile(store, from, to, fn) {
  const d = await store.readJson(`profiles/${from}.json`);
  d.id = to;
  fn(d);
  await store.writeJson(`profiles/${to}.json`, d);
}
function stripHierarchy(node, id) {
  if (node && Array.isArray(node.children)) {
    node.children = node.children.filter((c) => c !== id);
    node.children.forEach((c) => stripHierarchy(c, id));
  }
}

// ── the tasks ────────────────────────────────────────────────────────────────

/**
 * @typedef {{ instruction: string, check: (s: object, answer: string) => Promise<any[]>, reference?: (store: object) => Promise<void> }} Variant
 * @type {{ id: string, source: string, issue: boolean, edit: boolean, bundles: Record<string, Variant> }[]}
 */
export const TASKS = [
  // ── the five from #246 ──
  {
    id: 'rename', source: '#246', issue: true, edit: true,
    bundles: {
      [TH]: {
        instruction: 'Rename the west party wall: change its description to "West party wall to No. 12, ground floor".',
        async check(s) {
          const a = await el(s.store, 'element-wall-west-gf');
          const b = await el(s.base, 'element-wall-west-gf');
          return [
            ['description changed', a?.description === 'West party wall to No. 12, ground floor', a?.description],
            ['nothing else in the element changed', !!a && same({ ...a, description: 0 }, { ...b, description: 0 }), null],
            ['model.json unchanged', await unchanged(s, 'model.json'), null],
          ];
        },
        reference: (st) => edit(st, 'elements/element-wall-west-gf.json', (d) => { d.description = 'West party wall to No. 12, ground floor'; }),
      },
      [NMB]: {
        instruction: 'Rename the first-floor riser wall: change its description to "Service riser wall, first floor (NMB-IW-05-A)".',
        async check(s) {
          const a = await el(s.store, 'element-wall-shaft-ff');
          const b = await el(s.base, 'element-wall-shaft-ff');
          return [
            ['description changed', a?.description === 'Service riser wall, first floor (NMB-IW-05-A)', a?.description],
            ['nothing else in the element changed', !!a && same({ ...a, description: 0 }, { ...b, description: 0 }), null],
            ['ground-floor riser wall unchanged', await unchanged(s, 'elements/element-wall-shaft-gf.json'), null],
            ['model.json unchanged', await unchanged(s, 'model.json'), null],
          ];
        },
        reference: (st) => edit(st, 'elements/element-wall-shaft-ff.json', (d) => { d.description = 'Service riser wall, first floor (NMB-IW-05-A)'; }),
      },
    },
  },
  {
    id: 'height', source: '#246', issue: true, edit: true,
    bundles: {
      [TH]: {
        instruction: 'Make the east party wall 3.0 m high. The other walls stay as they are.',
        async check(s) {
          const h = await wallHeight(s.store, 'element-wall-east-gf');
          const rows = [['east party wall 3.0 m high', near(h?.height, 3.0), h]];
          for (const w of ['south', 'north', 'west']) {
            const o = await wallHeight(s.store, `element-wall-${w}-gf`);
            rows.push([`${w} wall still 2.7 m`, near(o?.height, 2.7), o]);
          }
          return rows;
        },
        async reference(st) {
          await copyProfile(st, 'profile-cavity-250', 'profile-cavity-250-h3000', (d) => { d.height_limit_m = 3.0; });
          await edit(st, 'elements/element-wall-east-gf.json', (d) => { d.profile_id = 'profile-cavity-250-h3000'; });
        },
      },
      [NMB]: {
        instruction: 'Make the ground-floor riser wall 2.4 m high. The first-floor riser wall stays as it is.',
        async check(s) {
          const h = await wallHeight(s.store, 'element-wall-shaft-gf');
          const o = await wallHeight(s.store, 'element-wall-shaft-ff');
          return [['ground-floor riser wall 2.4 m high', near(h?.height, 2.4), h], ['first-floor riser wall still 2.777 m', near(o?.height, 2.777), o]];
        },
        async reference(st) {
          await copyProfile(st, 'profile-nmb-iw-05-a', 'profile-nmb-iw-05-a-h2400', (d) => { d.height_limit_m = 2.4; });
          await edit(st, 'elements/element-wall-shaft-gf.json', (d) => { d.profile_id = 'profile-nmb-iw-05-a-h2400'; });
        },
      },
    },
  },
  {
    id: 'swap-profile', source: '#246', issue: true, edit: true,
    bundles: {
      [TH]: {
        instruction: "Build the west party wall with the existing coursed blockwork leaf profile instead of its current profile.",
        async check(s) {
          const a = await el(s.store, 'element-wall-west-gf');
          const others = await Promise.all(['south', 'north', 'east'].map((w) => unchanged(s, `elements/element-wall-${w}-gf.json`)));
          return [
            ['west wall uses profile-block-leaf-coursed', a?.profile_id === 'profile-block-leaf-coursed', a?.profile_id],
            ['no profile added or changed', (await newIds(s, 'profiles')).length === 0 && await unchanged(s, 'profiles/profile-block-leaf-coursed.json'), await newIds(s, 'profiles')],
            ['other walls unchanged', others.every(Boolean), others],
          ];
        },
        reference: (st) => applyCommands(st, [{ command: 'set_element_profile', element_id: 'element-wall-west-gf', profile_id: 'profile-block-leaf-coursed' }]),
      },
      [NMB]: {
        instruction: 'Change the first-floor CLT wall on grid line 3 to the NMB-IW-02-A wall type (lined direct), using the existing profile.',
        async check(s) {
          const a = await el(s.store, 'element-wall-clt-3-ff');
          return [
            ['grid line 3 first-floor wall uses profile-nmb-iw-02-a', a?.profile_id === 'profile-nmb-iw-02-a', `${a?.profile_id}; nmb_wall_type=${a?.properties?.nmb_wall_type}`],
            ['no profile added or changed', (await newIds(s, 'profiles')).length === 0 && await unchanged(s, 'profiles/profile-nmb-iw-02-a.json'), await newIds(s, 'profiles')],
            ['grid line 2 and ground-floor walls unchanged', await unchanged(s, 'elements/element-wall-clt-2-ff.json') && await unchanged(s, 'elements/element-wall-clt-3-gf.json'), null],
          ];
        },
        reference: (st) => applyCommands(st, [{ command: 'set_element_profile', element_id: 'element-wall-clt-3-ff', profile_id: 'profile-nmb-iw-02-a' }]),
      },
    },
  },
  {
    id: 'add-wall', source: '#246', issue: true, edit: true,
    bundles: {
      [TH]: {
        instruction: 'Add a wall from (2.7, 0.145) to (2.7, 8.355) with profile profile-block-leaf-coursed on storey storey-gf.',
        check: (s) => checkNewWall(s, { a: [2.7, 0.145], b: [2.7, 8.355], profile: 'profile-block-leaf-coursed', storey: 'storey-gf', z: [0, 0] }),
        reference: (st) => applyCommands(st, [
          { command: 'add_path', id: 'path-wall-internal-gf', points: [[2.7, 0.145], [2.7, 8.355]] },
          { command: 'add_element', id: 'element-wall-internal-gf', path_id: 'path-wall-internal-gf', profile_id: 'profile-block-leaf-coursed', description: 'Internal wall', parent_group_id: 'storey-gf' },
        ]),
      },
      [NMB]: {
        instruction: 'Add a wall from (3.173, 3.0) to (5.827, 3.0) with profile profile-nmb-ip-01-a on storey storey-ff.',
        // first-floor paths sit at z = 2.917 (CLT walls on the slab) or 3.0 (external walls); z = 0 is the ground floor
        check: (s) => checkNewWall(s, { a: [3.173, 3.0], b: [5.827, 3.0], profile: 'profile-nmb-ip-01-a', storey: 'storey-ff', z: [2.9, 3.0] }),
        reference: (st) => applyCommands(st, [
          { command: 'add_path', id: 'path-partition-ff', points: [[3.173, 3.0, 2.917], [5.827, 3.0, 2.917]] },
          { command: 'add_element', id: 'element-partition-ff', path_id: 'path-partition-ff', profile_id: 'profile-nmb-ip-01-a', description: 'Partition', parent_group_id: 'storey-ff' },
        ]),
      },
    },
  },
  {
    id: 'delete', source: '#246', issue: true, edit: true,
    bundles: {
      [TH]: {
        instruction: 'Delete the east party wall.',
        async check(s) {
          const id = 'element-wall-east-gf';
          const refs = [];
          for (const j of await ids(s.store, 'junctions')) {
            const d = await read(s.store, `junctions/${j}.json`);
            if (JSON.stringify(d).includes(`"${id}"`)) refs.push(j);
          }
          return [
            ['element file deleted', !(await el(s.store, id)), null],
            ...(await unregistered(s.store, 'elements', id)),
            ['no junction still names it', refs.length === 0, refs],
            ['the other three walls remain', (await Promise.all(['south', 'north', 'west'].map((w) => el(s.store, `element-wall-${w}-gf`)))).every(Boolean), null],
          ];
        },
        async reference(st) {
          await applyCommands(st, [{ command: 'remove_element', element_id: 'element-wall-east-gf' }]);
          const gone = ['junction-se-corner', 'junction-ne-corner', 'junction-ne-padstone'];
          for (const j of gone) await st.deleteFile(`junctions/${j}.json`);
          await st.deleteFile('junctions/junction-ne-padstone-geometry.json');
          await setModel(st, (m) => { m.junctions = m.junctions.filter((j) => !gone.includes(j)); });
        },
      },
      [NMB]: {
        instruction: 'Delete the first-floor glulam column nw.',
        async check(s) {
          const id = 'element-column-nw-ff';
          return [
            ['element file deleted', !(await el(s.store, id)), null],
            ...(await unregistered(s.store, 'elements', id)),
            ['ground-floor nw column remains', !!(await el(s.store, 'element-column-nw-gf')), null],
            ['other first-floor columns remain', (await Promise.all(['int', 'north', 'se'].map((c) => el(s.store, `element-column-${c}-ff`)))).every(Boolean), null],
          ];
        },
        reference: (st) => applyCommands(st, [{ command: 'remove_element', element_id: 'element-column-nw-ff' }]),
      },
    },
  },

  // ── from the #128 benchmark ──
  {
    id: 'T1-move', source: '#128 T1', issue: false, edit: true,
    bundles: {
      [TH]: {
        instruction: 'Move the front door 300 mm east.',
        async check(s) {
          const op = await read(s.store, 'openings/opening-door-south-gf.json');
          const door = await read(s.store, 'objects/object-door-south-gf.json');
          const span = op && await openingSpan(s.store, op, 'x');
          const dp = door && pointAt(await read(s.store, `paths/${door.path_id}.json`), door.path_position);
          return [
            ['opening x 2.55 to 3.45', !!span && near(span[0], 2.55) && near(span[1], 3.45), span],
            ['opening still 0.9 x 2.1', near(op?.width_m, 0.9) && near(op?.height_m, 2.1), op && [op.width_m, op.height_m]],
            ['door moved with it (centre x = 3.0)', near(dp?.x, 3.0), dp && r4(dp.x)],
          ];
        },
        async reference(st) {
          await edit(st, 'openings/opening-door-south-gf.json', (d) => { d.path_position = 1.95; });
          await edit(st, 'objects/object-door-south-gf.json', (d) => { d.path_position = 2.4; });
        },
      },
      [NMB]: {
        instruction: 'Move the entrance door opening in the ground-floor south wall 600 mm west.',
        async check(s) {
          const op = await read(s.store, 'openings/opening-door-south-gf.json');
          const span = op && await openingSpan(s.store, op, 'x');
          return [
            ['opening x 6.45 to 7.35', !!span && near(span[0], 6.45) && near(span[1], 7.35), span],
            ['height and sill unchanged', near(op?.height_m, 2.25) && near(op?.sill_height_m, -0.15), op && [op.height_m, op.sill_height_m]],
            ['still in the ground-floor south wall', op?.host_element_id === 'element-wall-south-gf', op?.host_element_id],
          ];
        },
        reference: (st) => edit(st, 'openings/opening-door-south-gf.json', (d) => { d.path_position = 1.65; }),
      },
    },
  },
  {
    id: 'T2-resize', source: '#128 T2', issue: false, edit: true,
    bundles: {
      [TH]: {
        instruction: 'Make the front door 2,200 mm high.',
        async check(s) {
          const op = await read(s.store, 'openings/opening-door-south-gf.json');
          const door = await read(s.store, 'objects/object-door-south-gf.json');
          const leaf = door?.parameter_overrides?.height_m;
          return [
            ['opening 2.2 high', near(op?.height_m, 2.2), op?.height_m],
            ['sill, width and position unchanged', near(op?.sill_height_m, 0) && near(op?.width_m, 0.9) && near(op?.path_position, 2.25), op && [op.sill_height_m, op.width_m, op.path_position]],
            ['door leaf 2.2 high (parameter_overrides.height_m)', near(leaf, 2.2), leaf],
          ];
        },
        async reference(st) {
          await edit(st, 'openings/opening-door-south-gf.json', (d) => { d.height_m = 2.2; });
          await edit(st, 'objects/object-door-south-gf.json', (d) => { d.parameter_overrides = { height_m: 2.2 }; });
        },
      },
      [NMB]: {
        instruction: 'Make the window in the ground-floor north wall 1,500 mm high, keeping its head where it is.',
        async check(s) {
          const op = await read(s.store, 'openings/opening-window-north-gf.json');
          return [
            ['1.5 high', near(op?.height_m, 1.5), op?.height_m],
            ['head still 2.45 above the wall base (2.6 m)', near((op?.sill_height_m ?? NaN) + (op?.height_m ?? NaN), 2.45), op && r4(op.sill_height_m + op.height_m)],
            ['width and position unchanged', near(op?.width_m, 1.8) && near(op?.path_position, 3.6), op && [op.width_m, op.path_position]],
          ];
        },
        reference: (st) => edit(st, 'openings/opening-window-north-gf.json', (d) => { d.height_m = 1.5; d.sill_height_m = 0.95; }),
      },
    },
  },
  {
    id: 'T3-property', source: '#128 T3', issue: false, edit: true,
    bundles: {
      [TH]: {
        instruction: 'Set the fire rating of the north wall to REI 90.',
        async check(s) {
          const n = await el(s.store, 'element-wall-north-gf');
          const so = await el(s.store, 'element-wall-south-gf');
          return [['north wall REI 90', n?.properties?.fire_rating === 'REI 90', n?.properties?.fire_rating],
            ['south wall still REI 60', so?.properties?.fire_rating === 'REI 60', so?.properties?.fire_rating]];
        },
        reference: (st) => edit(st, 'elements/element-wall-north-gf.json', (d) => { d.properties.fire_rating = 'REI 90'; }),
      },
      [NMB]: {
        instruction: 'Set the fire rating of both riser walls to K2 60 + REI 90.',
        async check(s) {
          const rows = [];
          for (const f of ['gf', 'ff']) {
            const e = await el(s.store, `element-wall-shaft-${f}`);
            rows.push([`${f} riser wall K2 60 + REI 90`, e?.properties?.fire_rating === 'K2 60 + REI 90', e?.properties?.fire_rating]);
          }
          const c = await el(s.store, 'element-wall-clt-2-gf');
          rows.push(['grid line 2 wall unchanged', c?.properties?.fire_rating === 'K2 60 + REI 60', c?.properties?.fire_rating]);
          return rows;
        },
        async reference(st) {
          for (const f of ['gf', 'ff']) await edit(st, `elements/element-wall-shaft-${f}.json`, (d) => { d.properties.fire_rating = 'K2 60 + REI 90'; });
        },
      },
    },
  },
  {
    id: 'T4-build-up', source: '#128 T4', issue: false, edit: true,
    bundles: {
      [TH]: {
        instruction: 'Thicken the cavity insulation in the four ground-floor walls from 75 mm to 100 mm, keeping the wall centrelines where they are.',
        async check(s) {
          const rows = [];
          const lines = { south: ['y', 0], north: ['y', 8.5], east: ['x', 5.4], west: ['x', 0] };
          for (const [w, [axis, c]] of Object.entries(lines)) {
            rows.push(...await buildUp(s.store, `element-wall-${w}-gf`, { width: 0.315, layer: 0.1, layerMatch: (l) => l.material_id === 'mat-pir-insulation', centreAxis: axis, centre: c }));
          }
          return rows;
        },
        reference: (st) => edit(st, 'profiles/profile-cavity-250.json', (d) => {
          d.assembly.find((l) => l.material_id === 'mat-pir-insulation').thickness = 0.1;
          d.width = 0.315; d.origin.x = 0.1575;
        }),
      },
      [NMB]: {
        instruction: 'Thicken the CLT panel in the internal CLT walls on grid lines 2 and 3, on both floors, from 180 mm to 200 mm, keeping the walls centred on their grid lines.',
        async check(s) {
          const rows = [];
          const isClt = (l) => /CLT/i.test(l.name ?? '');
          for (const g of [2, 3]) {
            for (const f of ['gf', 'ff']) {
              rows.push(...await buildUp(s.store, `element-wall-clt-${g}-${f}`, { width: 0.366, layer: 0.2, layerMatch: isClt, centreAxis: 'x', centre: g === 2 ? 3.0 : 6.0 }));
            }
          }
          const riser = await el(s.store, 'element-wall-shaft-ff');
          const rp = await read(s.store, `profiles/${riser?.profile_id}.json`);
          rows.push(['riser wall CLT still 180 mm', near(rp?.assembly?.find(isClt)?.thickness, 0.18), rp?.assembly?.find(isClt)?.thickness]);
          return rows;
        },
        async reference(st) {
          for (const p of ['profile-nmb-iw-01-a', 'profile-nmb-iw-01-a-gf']) {
            await edit(st, `profiles/${p}.json`, (d) => {
              d.assembly.find((l) => /CLT/.test(l.name)).thickness = 0.2;
              d.width = 0.366; d.origin.x = 0.183;
            });
          }
        },
      },
    },
  },
  {
    id: 'T5-delete', source: '#128 T5', issue: false, edit: true,
    bundles: {
      [TH]: {
        instruction: 'Remove the cavity wall ties from the south wall.',
        async check(s) {
          const id = 'object-wall-ties-south-gf';
          return [
            ['wall ties object deleted', !(await read(s.store, `objects/${id}.json`)), null],
            ...(await unregistered(s.store, 'objects', id)),
            ['door kept', !!(await read(s.store, 'objects/object-door-south-gf.json')), null],
          ];
        },
        async reference(st) {
          await st.deleteFile('objects/object-wall-ties-south-gf.json');
          await setModel(st, (m) => { m.objects = m.objects.filter((o) => o !== 'object-wall-ties-south-gf'); stripHierarchy(m.hierarchy, 'object-wall-ties-south-gf'); });
        },
      },
      [NMB]: {
        instruction: 'Remove the interior glulam column (the one called int) on both floors, and the masonry upstand under it.',
        async check(s) {
          const rows = [];
          for (const id of ['element-column-int-gf', 'element-column-int-ff', 'element-upstand-column-int']) {
            rows.push([`${id} deleted`, !(await el(s.store, id)), null], ...(await unregistered(s.store, 'elements', id)));
          }
          const kept = await Promise.all(['north', 'nw', 'se'].flatMap((c) => ['gf', 'ff'].map((f) => el(s.store, `element-column-${c}-${f}`))));
          rows.push(['the other six columns kept', kept.every(Boolean), kept.filter(Boolean).length]);
          return rows;
        },
        async reference(st) {
          await applyCommands(st, ['element-column-int-gf', 'element-column-int-ff', 'element-upstand-column-int'].map((element_id) => ({ command: 'remove_element', element_id })));
          // the ground-floor column's junction names both removed elements
          await st.deleteFile('junctions/junction-gs-column-int-gf.json');
          await setModel(st, (m) => { m.junctions = m.junctions.filter((j) => j !== 'junction-gs-column-int-gf'); });
        },
      },
    },
  },
  {
    id: 'T6-add-opening', source: '#128 T6', issue: false, edit: true,
    bundles: {
      [TH]: {
        instruction: 'Add a window 1,200 mm wide and 1,200 mm high, sill at 900 mm, centred on the north wall.',
        check: (s) => checkNewOpening(s, { host: 'element-wall-north-gf', axis: 'x', centre: 2.7, sillAbs: 0.9 }),
        async reference(st) {
          await st.writeJson('openings/opening-window-north-gf.json', {
            $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/opening.schema.json', id: 'opening-window-north-gf', type: 'Opening', description: 'Window, north wall',
            host_element_id: 'element-wall-north-gf', path_id: 'path-wall-north-gf', path_position: 2.1, width_m: 1.2, height_m: 1.2, sill_height_m: 0.9, ifc_type: 'IfcWindow',
          });
          await setModel(st, (m) => { m.openings.push('opening-window-north-gf'); });
        },
      },
      [NMB]: {
        instruction: 'Add a window opening 1,200 mm wide and 1,200 mm high in the first-floor west wall, centred on y = 3.0 m, with its sill 900 mm above the first-floor level.',
        check: (s) => checkNewOpening(s, { host: 'element-wall-west-ff', axis: 'y', centre: 3.0, sillAbs: 3.9 }),
        async reference(st) {
          await st.writeJson('openings/opening-window-west-ff.json', {
            $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/opening.schema.json', id: 'opening-window-west-ff', type: 'Opening', description: 'Window, west wall, first floor',
            host_element_id: 'element-wall-west-ff', path_id: 'path-wall-west-ff', path_position: 2.4, width_m: 1.2, height_m: 1.2, sill_height_m: 0.9, ifc_type: 'IfcWindow',
          });
          await setModel(st, (m) => { m.openings.push('opening-window-west-ff'); });
        },
      },
    },
  },
  {
    id: 'T8-multi', source: '#128 T8', issue: false, edit: true,
    bundles: {
      [TH]: {
        instruction: 'Make the house 600 mm wider by moving the east wall 600 mm east.',
        async check(s) {
          const pathOf = async (id) => read(s.store, `paths/${(await el(s.store, id))?.path_id}.json`);
          const xs = (p) => (p?.segments ?? []).flatMap((sg) => [sg.start.x, sg.end.x]);
          const east = await pathOf('element-wall-east-gf');
          const south = await pathOf('element-wall-south-gf');
          const north = await pathOf('element-wall-north-gf');
          const slab = await read(s.store, `paths/${(await read(s.store, 'slabs/slab-gf.json'))?.boundary_path_id}.json`);
          const op = await read(s.store, 'openings/opening-door-south-gf.json');
          const door = await read(s.store, 'objects/object-door-south-gf.json');
          const span = op && await openingSpan(s.store, op, 'x');
          const dp = door && pointAt(await read(s.store, `paths/${door.path_id}.json`), door.path_position);
          const ys = (east?.segments ?? []).flatMap((sg) => [sg.start.y, sg.end.y]);
          return [
            ['east wall on x = 6.0', xs(east).length > 0 && xs(east).every((x) => near(x, 6.0)), xs(east)],
            ['east wall still 8.5 long', near(Math.min(...ys), 0) && near(Math.max(...ys), 8.5), ys],
            ['south wall runs 0 to 6.0', near(Math.min(...xs(south)), 0) && near(Math.max(...xs(south)), 6.0), xs(south)],
            ['north wall runs 0 to 6.0', near(Math.min(...xs(north)), 0) && near(Math.max(...xs(north)), 6.0), xs(north)],
            ['slab reaches x = 6.0', near(Math.min(...xs(slab)), 0) && near(Math.max(...xs(slab)), 6.0), [Math.min(...xs(slab)), Math.max(...xs(slab))]],
            ['door opening did not move (x 2.25 to 3.15)', !!span && near(span[0], 2.25) && near(span[1], 3.15), span],
            ['door did not move (centre x = 2.7)', near(dp?.x, 2.7), dp && r4(dp.x)],
          ];
        },
        async reference(st) {
          const mv = (pt) => { if (near(pt.x, 5.4)) pt.x = 6.0; };
          for (const p of ['path-wall-east-gf', 'path-wall-south-gf', 'path-wall-north-gf', 'path-slab-gf']) {
            await edit(st, `paths/${p}.json`, (d) => d.segments.forEach((sg) => { mv(sg.start); mv(sg.end); }));
          }
          await edit(st, 'openings/opening-door-south-gf.json', (d) => { d.path_position = 2.85; });
          await edit(st, 'objects/object-door-south-gf.json', (d) => { d.path_position = 3.3; });
          await edit(st, 'objects/object-wall-ties-south-gf.json', (d) => { d.path_position = 1.05; });
        },
      },
      [NMB]: {
        instruction: 'Move the internal CLT wall on grid line 3, on both floors, and the masonry upstand under it, 300 mm east.',
        async check(s) {
          const rows = [];
          for (const [id, orig] of [['element-wall-clt-3-gf', 'path-wall-clt-3-gf'], ['element-wall-clt-3-ff', 'path-wall-clt-3-ff'], ['element-upstand-clt-3', 'path-upstand-clt-3']]) {
            const e = await el(s.store, id);
            const p = await read(s.store, `paths/${e?.path_id}.json`);
            const b = await read(s.base, `paths/${orig}.json`);
            const pts = (p?.segments ?? []).flatMap((sg) => [sg.start, sg.end]);
            const bpts = b.segments.flatMap((sg) => [sg.start, sg.end]);
            rows.push([`${id} on x = 6.3`, pts.length > 0 && pts.every((q) => near(q.x, 6.3)), pts.map((q) => q.x)]);
            rows.push([`${id} otherwise unchanged (y, z, profile)`, pts.length === bpts.length && pts.every((q, i) => near(q.y, bpts[i].y) && near(q.z, bpts[i].z))
              && e?.profile_id === (await el(s.base, id)).profile_id, null]);
          }
          return rows;
        },
        async reference(st) {
          for (const p of ['path-wall-clt-3-gf', 'path-wall-clt-3-ff', 'path-upstand-clt-3']) {
            await edit(st, `paths/${p}.json`, (d) => d.segments.forEach((sg) => { sg.start.x = 6.3; sg.end.x = 6.3; }));
          }
        },
      },
    },
  },
  {
    id: 'T10-question', source: '#128 T10', issue: false, edit: false,
    bundles: {
      [TH]: {
        instruction: 'What is the total centreline length of the four ground-floor walls, and what is the U-value of the south wall?',
        async check(s, answer) {
          const n = numbersIn(answer);
          return [['total length 27.8 m', n.some((v) => near(v, 27.8, 0.05) || near(v, 27800, 50)), null], ['U-value 0.18', n.some((v) => near(v, 0.18, 0.001)), null]];
        },
        reference: null,
        answer: 'The four walls total 27.8 m; the south wall U-value is 0.18 W/m2K.',
      },
      [NMB]: {
        instruction: 'What is the total centreline length of the external walls on the ground floor, and how many openings are there in the first-floor walls?',
        async check(s, answer) {
          const n = numbersIn(answer);
          return [['total length 30 m', n.some((v) => near(v, 30, 0.05) || near(v, 30000, 50)), null],
            ['four openings', n.some((v) => v === 4) || /\bfour\b/i.test(answer ?? ''), null]];
        },
        reference: null,
        answer: '30 m in total; there are four openings in the first-floor walls.',
      },
    },
  },
];

async function checkNewWall(s, { a, b, profile, storey, z }) {
  const added = await newIds(s, 'elements');
  const rows = [['one new element', added.length === 1, added]];
  if (added.length !== 1) return rows;
  const e = await el(s.store, added[0]);
  const p = await read(s.store, `paths/${e.path_id}.json`);
  const pts = (p?.segments ?? []).flatMap((sg) => [sg.start, sg.end]);
  const first = pts[0];
  const last = pts.at(-1);
  const at = (q, xy) => q && near(q.x, xy[0]) && near(q.y, xy[1]);
  rows.push(
    [`profile ${profile}`, e.profile_id === profile, e.profile_id],
    [`parent_group_id ${storey}`, e.parent_group_id === storey, e.parent_group_id],
    ['path runs between the two points', (at(first, a) && at(last, b)) || (at(first, b) && at(last, a)), pts.map((q) => [q.x, q.y])],
    [`path z in ${z[0]} to ${z[1]}`, pts.length > 0 && pts.every((q) => q.z >= z[0] - 0.001 && q.z <= z[1] + 0.001), [...new Set(pts.map((q) => q.z))]],
    ...(await registered(s.store, 'elements', added[0], storey)),
  );
  return rows;
}

async function checkNewOpening(s, { host, axis, centre, sillAbs }) {
  const added = await newIds(s, 'openings');
  const rows = [['one new opening', added.length === 1, added]];
  if (added.length !== 1) return rows;
  const op = await read(s.store, `openings/${added[0]}.json`);
  const span = await openingSpan(s.store, op, axis);
  const p = await read(s.store, `paths/${op.path_id}.json`);
  const baseZ = pointAt(p, op.path_position)?.z ?? 0;
  const windows = [];
  for (const o of await newIds(s, 'objects')) {
    const d = await read(s.store, `objects/${o}.json`);
    if (d?.opening_id === added[0]) windows.push(o);
  }
  rows.push(
    [`in ${host}`, op.host_element_id === host, op.host_element_id],
    ['1.2 wide and 1.2 high', near(op.width_m, 1.2) && near(op.height_m, 1.2), [op.width_m, op.height_m]],
    [`centred on ${axis} = ${centre}`, !!span && near((span[0] + span[1]) / 2, centre), span],
    [`sill at ${sillAbs} m`, near(baseZ + (op.sill_height_m ?? 0), sillAbs), r4(baseZ + (op.sill_height_m ?? 0))],
    ...(await registered(s.store, 'openings', added[0])),
    ['(info) a window object fills it', true, windows.length ? windows : 'none'],
  );
  return rows;
}

/** Select tasks by a comma list of ids, or the groups "issue" and "bench"; empty means all. */
export function selectTasks(spec) {
  const want = String(spec ?? '').split(',').map((t) => t.trim()).filter(Boolean);
  if (!want.length) return TASKS;
  return TASKS.filter((t) => want.includes(t.id) || (want.includes('issue') && t.issue) || (want.includes('bench') && !t.issue)
    || want.some((w) => t.id.startsWith(`${w}-`)));
}
