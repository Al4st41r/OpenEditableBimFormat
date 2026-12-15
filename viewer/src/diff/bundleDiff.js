/**
 * Model-terms diff of two bundles held as file maps (#304). The JavaScript twin of ifc-tools/src/oebf/diff.py; the two
 * are kept in step by spec/diff-cases.json. Spec: docs/plans/2026-12-15-oebf-diff.md. No file system access, so it runs
 * in the browser and in Node.
 */

const EPS = 1e-9;
const GEO_EPS = 1e-6;

const isNum = (v) => typeof v === 'number';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function entries(files) {
  if (!files) return [];
  return files instanceof Map ? [...files.entries()] : Object.entries(files);
}

// ── Number formatting ────────────────────────────────────────────────────────

/** Python's format(v, ".10g"). */
function formatG(v) {
  if (v === 0) return '0';
  if (!Number.isFinite(v)) return String(v);
  const exp = Number(v.toExponential(9).split('e')[1]);
  if (exp < -4 || exp >= 10) {
    let [m, e] = v.toExponential(9).split('e');
    if (m.includes('.')) m = m.replace(/0+$/, '').replace(/\.$/, '');
    const sign = e[0] === '-' ? '-' : '+';
    const digits = e.replace(/^[+-]/, '').padStart(2, '0');
    return `${m}e${sign}${digits}`;
  }
  let s = v.toFixed(Math.max(0, 9 - exp));
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s;
}

/** A value as printed in the text output: numbers as .10g, anything else as compact JSON. */
function formatValue(v) {
  return isNum(v) ? formatG(v) : JSON.stringify(v);
}

/** Metres to at most three decimals, no trailing zeros. */
function fmtM(v) {
  let s = Number(v).toFixed(3);
  s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}

// ── Field changes ────────────────────────────────────────────────────────────

const esc = (k) => String(k).replace(/~/g, '~0').replace(/\//g, '~1');
const kindOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
const allStrings = (arr) => arr.every((x) => typeof x === 'string');
const unique = (arr) => new Set(arr).size === arr.length;
const hasIds = (arr) => arr.every((x) => isObj(x) && typeof x.id === 'string') && unique(arr.map((x) => x.id));

function diffValues(a, b, ptr, out) {
  const ka = kindOf(a);
  const kb = kindOf(b);
  if (ka !== kb) { out.push({ op: 'replace', pointer: ptr, old: a, new: b }); return; }
  if (ka === 'object') {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort(cmp);
    for (const k of keys) {
      const p = `${ptr}/${esc(k)}`;
      const inA = Object.hasOwn(a, k);
      const inB = Object.hasOwn(b, k);
      if (inA && inB) diffValues(a[k], b[k], p, out);
      else if (inB) out.push({ op: 'add', pointer: p, new: b[k] });
      else out.push({ op: 'remove', pointer: p, old: a[k] });
    }
  } else if (ka === 'array') {
    if (allStrings(a) && allStrings(b) && unique(a) && unique(b)) {
      const sa = new Set(a);
      const sb = new Set(b);
      a.forEach((s, i) => { if (!sb.has(s)) out.push({ op: 'remove', pointer: `${ptr}/${i}`, old: s }); });
      b.forEach((s, i) => { if (!sa.has(s)) out.push({ op: 'add', pointer: `${ptr}/${i}`, new: s }); });
    } else if (hasIds(a) && hasIds(b)) {
      const byIdA = new Map(a.map((x) => [x.id, x]));
      const idsB = new Set(b.map((x) => x.id));
      a.forEach((x, i) => { if (!idsB.has(x.id)) out.push({ op: 'remove', pointer: `${ptr}/${i}`, old: x }); });
      b.forEach((x, i) => {
        if (byIdA.has(x.id)) diffValues(byIdA.get(x.id), x, `${ptr}/${i}`, out);
        else out.push({ op: 'add', pointer: `${ptr}/${i}`, new: x });
      });
    } else {
      const n = Math.min(a.length, b.length);
      for (let i = 0; i < n; i++) diffValues(a[i], b[i], `${ptr}/${i}`, out);
      for (let i = n; i < a.length; i++) out.push({ op: 'remove', pointer: `${ptr}/${i}`, old: a[i] });
      for (let i = n; i < b.length; i++) out.push({ op: 'add', pointer: `${ptr}/${i}`, new: b[i] });
    }
  } else if (ka === 'number') {
    if (!(Math.abs(a - b) <= EPS)) out.push({ op: 'replace', pointer: ptr, old: a, new: b });
  } else if (a !== b) {
    out.push({ op: 'replace', pointer: ptr, old: a, new: b });
  }
}

// ── Geometry summaries ───────────────────────────────────────────────────────

function collectPoints(node, out) {
  if (Array.isArray(node)) { for (const x of node) collectPoints(x, out); return; }
  if (!isObj(node)) return;
  if (isNum(node.x) && isNum(node.y)) { out.push([node.x, node.y, isNum(node.z) ? node.z : 0]); return; }
  for (const k of Object.keys(node).sort(cmp)) collectPoints(node[k], out);
}

function segmentLength(segs) {
  if (!Array.isArray(segs)) return null;
  let total = 0;
  for (const s of segs) {
    if (!isObj(s) || s.type !== 'line' || !isObj(s.start) || !isObj(s.end)) return null;
    const p = []; const q = [];
    collectPoints(s.start, p); collectPoints(s.end, q);
    if (!p.length || !q.length) return null;
    total += Math.hypot(q[0][0] - p[0][0], q[0][1] - p[0][1], q[0][2] - p[0][2]);
  }
  return total;
}

function pathGeometry(a, b, out) {
  const pa = []; const pb = [];
  collectPoints(a.segments, pa); collectPoints(b.segments, pb);
  if (pa.length === pb.length) {
    if (pa.length > 0) {
      const d = pa.map((p, i) => [pb[i][0] - p[0], pb[i][1] - p[1], pb[i][2] - p[2]]);
      const uniform = d.every((v) => v.every((c, j) => Math.abs(c - d[0][j]) <= GEO_EPS));
      if (uniform && d[0].some((c) => Math.abs(c) > GEO_EPS)) {
        const names = [['east', 'west'], ['north', 'south'], ['up', 'down']];
        const parts = [];
        d[0].forEach((c, j) => { if (Math.abs(c) > GEO_EPS) parts.push(`${fmtM(Math.abs(c))} m ${names[j][c > 0 ? 0 : 1]}`); });
        out.push(`moved ${parts.join(', ')}`);
      } else {
        const dist = d.map((v) => Math.hypot(...v));
        const moved = dist.filter((x) => x > GEO_EPS).length;
        if (moved > 0) out.push(`reshaped: ${moved} of ${pa.length} points moved, the furthest ${fmtM(Math.max(...dist))} m`);
      }
    }
  } else {
    out.push(`points ${pa.length} → ${pb.length}`);
  }
  const la = segmentLength(a.segments);
  const lb = segmentLength(b.segments);
  if (la !== null && lb !== null && Math.abs(la - lb) > GEO_EPS) out.push(`length ${fmtM(la)} m → ${fmtM(lb)} m`);
}

function profileGeometry(a, b, out) {
  if (!Array.isArray(a.assembly) || !Array.isArray(b.assembly)) return;
  if (a.assembly.length !== b.assembly.length) out.push(`layers ${a.assembly.length} → ${b.assembly.length}`);
  const total = (asm) => asm.reduce((s, l) => s + (isObj(l) && isNum(l.thickness) ? l.thickness : 0), 0);
  const ta = total(a.assembly);
  const tb = total(b.assembly);
  if (Math.abs(ta - tb) > GEO_EPS) out.push(`thickness ${fmtM(ta)} m → ${fmtM(tb)} m`);
}

function geometryOf(type, a, b, changes) {
  const out = [];
  if (type === 'Path' && isObj(a) && isObj(b)) pathGeometry(a, b, out);
  if (type === 'Profile' && isObj(a) && isObj(b)) profileGeometry(a, b, out);
  for (const c of changes) {
    if (c.op !== 'replace') continue;
    const token = c.pointer.slice(c.pointer.lastIndexOf('/') + 1);
    if (token.endsWith('_m') && isNum(c.old) && isNum(c.new)) out.push(`${token} ${fmtM(c.old)} m → ${fmtM(c.new)} m`);
  }
  const pp = changes.find((c) => c.op === 'replace' && c.pointer === '/path_position' && isNum(c.old) && isNum(c.new));
  if (pp) out.push(`moved ${fmtM(Math.abs(pp.new - pp.old))} m along its path`);
  return out;
}

// ── Records ──────────────────────────────────────────────────────────────────

/** Split text into lines: strip one trailing CR each, drop the empty string after a final newline. */
function splitLines(text) {
  const lines = text.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function lineCounts(a, b) {
  const count = (lines) => { const m = new Map(); for (const l of lines) m.set(l, (m.get(l) ?? 0) + 1); return m; };
  const unmatched = (xs, other) => {
    const left = count(other);
    let n = 0;
    for (const l of xs) { const c = left.get(l) ?? 0; if (c > 0) left.set(l, c - 1); else n++; }
    return n;
  };
  const la = splitLines(a);
  const lb = splitLines(b);
  return { added: unmatched(lb, la), removed: unmatched(la, lb) };
}

/** Classify the files of one side into records keyed by entity id or path. */
function records(files) {
  const out = new Map();
  for (const [p, text] of entries(files).sort((x, y) => cmp(x[0], y[0]))) {
    if (text === null || text === undefined) continue;
    let rec = { path: p, text, kind: 'text', type: 'File', id: p, key: `path:${p}`, value: undefined };
    if (p.endsWith('.json')) {
      rec.type = 'JSON';
      try {
        const value = JSON.parse(text);
        rec.value = value;
        rec.kind = 'json';
        if (isObj(value) && typeof value.id === 'string') {
          // a second file with the same id keeps its id and type but is matched by path
          const key = out.has(`id:${value.id}`) ? rec.key : `id:${value.id}`;
          rec = { ...rec, id: value.id, key, type: typeof value.type === 'string' ? value.type : (p.includes('/') ? p.split('/')[0] : 'JSON') };
        }
      } catch { /* compared as text */ }
    } else if (p.endsWith('.svg')) {
      rec.type = 'SVG';
    }
    out.set(rec.key, rec);
  }
  return out;
}

/**
 * Compare two bundles.
 * @param {Object<string, string|null>|Map<string, string|null>} a - path to text, or null when absent
 * @param {Object<string, string|null>|Map<string, string|null>} b
 */
export function diffFiles(a, b) {
  const ra = records(a);
  const rb = records(b);
  const entities = [];
  for (const [key, y] of rb) {
    const x = ra.get(key);
    if (!x) { entities.push({ status: 'added', type: y.type, id: y.id, path: y.path }); continue; }
    const ent = { status: 'changed', type: y.type, id: y.id, path: y.path };
    if (x.path !== y.path) ent.old_path = x.path;
    if (x.kind === 'json' && y.kind === 'json') {
      const changes = [];
      diffValues(x.value, y.value, '', changes);
      if (!changes.length) continue;
      ent.changes = changes;
      ent.geometry = geometryOf(y.type, x.value, y.value, changes);
    } else {
      if (x.text === y.text) continue;
      ent.lines = lineCounts(x.text, y.text);
      ent.geometry = [];
    }
    entities.push(ent);
  }
  for (const [key, x] of ra) {
    if (!rb.has(key)) entities.push({ status: 'removed', type: x.type, id: x.id, path: x.path });
  }
  entities.sort((p, q) => cmp(p.path, q.path));
  const summary = { added: 0, removed: 0, changed: 0 };
  for (const e of entities) summary[e.status]++;
  return { identical: entities.length === 0, summary, entities };
}

// ── Text output ──────────────────────────────────────────────────────────────

const SIGN = { added: '+', removed: '-', changed: '~' };

function headerOf(e) {
  let s = `${SIGN[e.status]} ${e.type} ${e.id}`;
  if (e.id !== e.path) s += `  ${e.path}`;
  if (e.lines) s += `  +${e.lines.added} −${e.lines.removed} lines`;
  if (e.old_path) s += ` (was ${e.old_path})`;
  return s;
}

/** The result as text, one block per entity and a count line; ends with a newline. */
export function formatDiffText(result) {
  if (result.identical) return 'No differences\n';
  const lines = [];
  for (const e of result.entities) {
    lines.push(headerOf(e));
    for (const g of e.geometry ?? []) lines.push(`    ${g}`);
    for (const c of e.changes ?? []) {
      if (c.op === 'add') lines.push(`    ${c.pointer}: + ${formatValue(c.new)}`);
      else if (c.op === 'remove') lines.push(`    ${c.pointer}: − ${formatValue(c.old)}`);
      else lines.push(`    ${c.pointer}: ${formatValue(c.old)} → ${formatValue(c.new)}`);
    }
  }
  const s = result.summary;
  lines.push(`${s.changed} changed, ${s.added} added, ${s.removed} removed`);
  return `${lines.join('\n')}\n`;
}

// ── Staged edits ─────────────────────────────────────────────────────────────

/** Build the a and b file maps from the staging store's [{ path, before, after }]. */
export function stagedMaps(changes) {
  const a = new Map();
  const b = new Map();
  for (const c of changes) { a.set(c.path, c.before ?? null); b.set(c.path, c.after ?? null); }
  return { a, b };
}

/** Diff the staged changes against the files they replace. */
export function diffStaged(changes) {
  const { a, b } = stagedMaps(changes);
  return diffFiles(a, b);
}

/**
 * One line per entity for a compact review, eg "~ Path path-wall-south-gf: moved 0.6 m east (2 fields)".
 * @returns {string[]}
 */
export function summariseStaged(changes) {
  return diffStaged(changes).entities.map((e) => {
    const name = `${SIGN[e.status]} ${e.type} ${e.id}`;
    if (e.status !== 'changed') return name;
    const notes = [...(e.geometry ?? [])];
    const n = e.changes?.length ?? 0;
    const tail = e.lines ? `+${e.lines.added} −${e.lines.removed} lines` : `${n} field${n === 1 ? '' : 's'}`;
    return `${name}${notes.length ? `: ${notes.join('; ')}` : ''} (${tail})`;
  });
}
