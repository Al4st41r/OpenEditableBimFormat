/**
 * ifcObjectRecords.js — the free-standing Objects and their Symbols an OEBF export records in OEBF_Bundle (#349):
 * which products of the file belong to which record, and where the recorded object now stands. The file is untrusted,
 * so a record is used only when it has the shape the object schema gives it.
 */

import { isA } from './ifcClassTree.js';
import { placementMatrix } from './ifcShapes.js';

const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const MOVED_M = 0.001;     // how far a product may stand from where the record puts it, metres
const TURNED_DEG = 0.01;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => (isObj(o) && Object.hasOwn(o, k) ? o[k] : undefined);
const r4 = (n) => Math.round(n * 1e4) / 1e4 + 0;

function _usableArray(a) {
  if (a === undefined) return true;
  const count = (v) => v === undefined || (Number.isInteger(v) && v >= 1 && v <= 500);
  const spacing = (v) => v === undefined || (Number.isFinite(v) && v >= 0);
  return isObj(a) && count(a.count_along) && count(a.count_up) && spacing(a.spacing_along_m) && spacing(a.spacing_up_m);
}

/** {record, symbol} for object `id` of the bundle set, or null when the record or its symbol cannot be used. */
function _usableRecord(bundle, id) {
  const record = own(bundle.Objects, id);
  if (!SLUG.test(id) || !isObj(record) || record.id !== id) return null;
  const p = record.position;
  if (!isObj(p) || ![p.x, p.y, p.z].every(Number.isFinite)) return null;
  if (typeof record.symbol_id !== 'string' || !SLUG.test(record.symbol_id)) return null;
  const symbol = own(bundle.Symbols, record.symbol_id);
  if (!isObj(symbol) || symbol.id !== record.symbol_id) return null;
  if (!_usableArray(record.array)) return null;
  if (record.rotation_deg !== undefined && !Number.isFinite(record.rotation_deg)) return null;
  return { record, symbol };
}

/**
 * The recorded objects `products` (in STEP number order) are of, as [{id, record, symbol, lead, instances}]:
 * `instances` is [{n, e}] by OEBF_Element.Instance, and `lead` the one of the lowest. A second product of the same
 * object and instance is a copy made in another tool: it is not listed.
 */
export function claimObjects(products, psets, bundle, schema) {
  const found = new Map();   // object id -> {record, symbol, byInstance} or null
  for (const e of products) {
    if (!isA(e.type, 'IfcElement', schema)) continue;
    const identity = psets.get(e.id)?.OEBF_Element;
    const id = identity?.OebfId;
    if (typeof id !== 'string') continue;
    const n = identity.Instance ?? 1;
    if (!Number.isInteger(n) || n < 1) continue;
    if (!found.has(id)) {
      const usable = _usableRecord(bundle, id);
      found.set(id, usable && { ...usable, byInstance: new Map() });
    }
    const group = found.get(id);
    if (group && !group.byInstance.has(n)) group.byInstance.set(n, e);
  }
  return [...found].filter(([, g]) => g).map(([id, { record, symbol, byInstance }]) => {
    const instances = [...byInstance].sort(([a], [b]) => a - b).map(([n, e]) => ({ n, e }));
    return { id, record, symbol, lead: instances[0], instances };
  });
}

/** {point, turn} of the product's placement: metres, and degrees anticlockwise of its X axis (null when upright). */
function _placed(reader, e) {
  if (reader.get(e.attrs[5])?.type !== 'IFCLOCALPLACEMENT') return null;
  const m = placementMatrix(reader, e.attrs[5]);
  const [x, y] = [m[0][0], m[1][0]];
  return { point: [m[0][3], m[1][3], m[2][3]], turn: Math.hypot(x, y) < 1e-6 ? null : Math.atan2(y, x) * 180 / Math.PI };
}

/** Where instance `n` stands from the first, in the exporter's order: along the turned width, then up. */
function _offset(array, turn, n) {
  const along = array?.count_along ?? 1;
  const d = ((n - 1) % along) * (array?.spacing_along_m ?? 0);
  const r = turn * Math.PI / 180;
  return [d * Math.cos(r), d * Math.sin(r), Math.floor((n - 1) / along) * (array?.spacing_up_m ?? 0)];
}

const _apart = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * Where a claimed object (claimObjects) stands now: {placement, moved, arrayKept}. `placement` is the record's
 * position and rotation_deg, exactly, when the lead agrees with them, else those of the IFC (`moved`). `arrayKept`:
 * the instances in the file are not all there, or one is not where the array puts it from the lead.
 */
export function objectPlacement(reader, { record, lead, instances }) {
  const { array, position: p } = record;
  const recorded = record.rotation_deg ?? 0;
  const at = _placed(reader, lead.e);
  let turn = recorded, moved = false;
  let placement = { position: p, ...(record.rotation_deg !== undefined ? { rotation_deg: recorded } : {}) };
  if (at) {
    const ifcTurn = at.turn ?? recorded;
    const off = _offset(array, recorded, lead.n);
    const away = _apart(at.point, [p.x + off[0], p.y + off[1], p.z + off[2]]);
    const twist = Math.abs((((ifcTurn - recorded) % 360) + 540) % 360 - 180);
    if (away > MOVED_M || twist > TURNED_DEG) {
      moved = true;
      turn = ifcTurn;
      const back = _offset(array, turn, lead.n);
      const rotation = Math.abs(turn) < TURNED_DEG ? 0 : r4(turn);
      placement = {
        position: { x: r4(at.point[0] - back[0]), y: r4(at.point[1] - back[1]), z: r4(at.point[2] - back[2]) },
        ...(record.rotation_deg !== undefined || rotation ? { rotation_deg: rotation } : {}),
      };
    }
  }
  const total = (array?.count_along ?? 1) * (array?.count_up ?? 1);
  const first = _offset(array, turn, lead.n);
  const arrayKept = instances.length !== total || instances.some(({ n, e }) => {
    if (n > total) return true;
    if (e === lead.e || !at) return false;
    const off = _offset(array, turn, n);
    const q = _placed(reader, e);
    return !q || _apart(q.point, at.point.map((v, k) => v + off[k] - first[k])) > MOVED_M;
  });
  return { placement, moved, arrayKept };
}
