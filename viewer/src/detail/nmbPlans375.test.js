/**
 * #375: the NMB plan details redrawn against the source book (core wall T-junction, balcony door threshold, external
 * corner), and the full-fill insulation running the whole depth of the light steel frame.
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAxoModel } from '../detail-axo/detailAxo.js';
import { loadBundle } from '../loader/loadBundle.js';

const BUNDLE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/nmb-two-storey.oebf');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(BUNDLE, rel), 'utf8'));
const readDir = (dir) => fs.readdirSync(path.join(BUNDLE, dir)).filter((f) => f.endsWith('.json')).map((f) => readJson(`${dir}/${f}`));
const profiles = Object.fromEntries(readDir('profiles').map((p) => [p.id, p]));
const materials = Object.fromEntries(readJson('materials/library.json').materials.map((m) => [m.id, m]));
const details = readDir('details');
const byId = (id) => details.find((d) => d.id === `detail-nmb-${id}`);

const box = (pts) => {
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
};
const regions = (d, m) => d.geometry.regions.filter((r) => r.material_id === `mat-nmb-${m}`).map((r) => box(r.vertices));
const inPoly = (pt, pts) => pts.reduce((hit, a, i) => {
  const b = pts[(i + 1) % pts.length];
  return (a.y > pt.y) !== (b.y > pt.y) && pt.x < a.x + ((pt.y - a.y) * (b.x - a.x)) / (b.y - a.y) ? !hit : hit;
}, false);
/** The solids as drawn (members and regions). */
const solids = (d) => buildAxoModel(d, { profiles, materials }).prisms;
/** Pairs of solids that share area. Exact for right-angled outlines: one point is tried in every cell of their edges. */
function overlaps(list) {
  const lines = (k) => [...new Set(list.flatMap((s) => s.points.map((p) => Math.round(p[k] * 1e6) / 1e6)))].sort((a, b) => a - b);
  const mids = (v) => v.slice(1).map((b, i) => (v[i] + b) / 2);
  const found = new Set();
  for (const x of mids(lines('x'))) {
    for (const y of mids(lines('y'))) {
      const here = list.map((s, i) => (inPoly({ x, y }, s.points) ? i : -1)).filter((i) => i >= 0);
      if (here.length > 1) found.add(`${here.join('+')} at ${x.toFixed(3)},${y.toFixed(3)}`);
    }
  }
  return [...found];
}

describe('core wall and corridor wall (p. 57)', () => {
  const d = byId('core-floor-plan');

  test('two walls of the 346 mm build-up, and nothing overlaps', () => {
    expect(d.members.map((m) => [m.role, m.kind, m.profile_id])).toEqual([
      ['core-wall', 'wall', 'profile-nmb-iw-01-a'], ['corridor-wall', 'wall', 'profile-nmb-iw-01-a']]);
    expect(overlaps(solids(d))).toEqual([]);
  });

  test('the core CLT runs through the near lining to the corridor CLT', () => {
    const [core] = solids(d).filter((s) => { const b = box(s.points); return b.x1 > 0.9 && b.y0 < 0 && b.y1 > 0; });
    const corridor = regions(d, 'clt');
    expect(box(core.points).x0).toBeCloseTo(Math.max(...corridor.map((b) => b.x1)));
  });

  test('a 10 x 30 mm gap sealer each side, between the core boards and the corridor boards', () => {
    const sealers = regions(d, 'gap-sealer');
    expect(sealers).toHaveLength(2);
    for (const s of sealers) {
      expect(s.x1 - s.x0).toBeCloseTo(0.03);
      expect(s.y1 - s.y0).toBeCloseTo(0.01);
      expect(Math.min(Math.abs(s.y0), Math.abs(s.y1))).toBeCloseTo(0.17);
    }
  });

  test('the steel brackets are dashed, not cut', () => {
    expect(regions(d, 'steel-bracket')).toEqual([]);
    expect(d.annotations.filter((a) => a.style === 'dashed')).toHaveLength(4);
  });
});

describe('balcony door threshold (p. 91)', () => {
  const d = byId('balcony-door-plan');

  test('nothing overlaps', () => {
    expect(overlaps(solids(d).filter((s) => box(s.points).y1 > -0.29))).toEqual([]);
  });

  test('every layer of the wall is drawn beyond both jambs', () => {
    const drawn = profiles['profile-nmb-ew-01-gf'].assembly.map((l) => l.material_id);
    for (const side of [-1, 1]) {
      const at = new Set(d.geometry.regions.filter((r) => r.vertices.some((v) => v.x * side > 0.65)).map((r) => r.material_id));
      expect(drawn.filter((m) => !at.has(m))).toEqual([]);
    }
  });

  test('1.2 m door: barriers in the cavity at the jambs, EPDM from the frame to the breather membrane', () => {
    const barriers = regions(d, 'cavity-barrier-window');
    expect(barriers.map((b) => Math.min(Math.abs(b.x0), Math.abs(b.x1)))).toEqual([0.6, 0.6]);
    for (const b of barriers) expect([b.y0 >= -0.094, b.y1]).toEqual([true, 0.271]);
    const frame = regions(d, 'window-frame');
    for (const e of regions(d, 'epdm')) {
      const side = Math.sign(e.x0 + e.x1);
      const jamb = frame.find((f) => Math.abs((side > 0 ? f.x1 : f.x0) - 0.6 * side) < 1e-6);
      expect(jamb.y1).toBeGreaterThan(e.y0);
      const skin = regions(d, 'breather-membrane').find((m) => Math.sign(m.x0 + m.x1) === side);
      expect(e.y0 < skin.y1 && e.y1 > skin.y1).toBe(true);
    }
  });
});

describe('external corner', () => {
  const d = byId('ew-corner-butt');

  test('each layer turns the corner, and the cavity barrier is inside the wall', () => {
    const list = solids(d);
    expect(Math.min(...list.map((s) => box(s.points).x0))).toBeCloseTo(-0.291);
    expect(overlaps(list.filter((s) => s.materialId !== 'mat-nmb-cavity-barrier-vertical'))).toEqual([]);
    const through = list.filter((s) => box(s.points).x1 > 2);
    const barrier = regions(d, 'cavity-barrier-vertical')[0];
    expect(through.some((s) => box(s.points).x0 < barrier.x0 && box(s.points).y1 > 0)).toBe(true);
  });

  test('its layer ends are those the building model already gives the walls', async () => {
    const walls = async (strip) => {
      const out = await loadBundle(null, { courses: false, readJson: async (rel) => {
        const doc = readJson(rel);
        if (strip && rel === `details/${d.id}.json`) doc.members.forEach((m) => delete m.layer_ends);
        return doc;
      } });
      return out.meshes.filter((m) => /element-wall-(north|south|east|west)-/.test(m.elementId ?? ''))
        .map((m) => [m.elementId, m.materialId, Array.from(m.vertices, (v) => Math.round(v * 1e4))]);
    };
    const drawn = await walls(false);
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn).toEqual(await walls(true));
  }, 30000);
});

describe('full-fill insulation in the steel frame', () => {
  test('a region that starts at the frame\'s outer face reaches its inner face', () => {
    const short = [];
    let checked = 0;
    for (const d of details) {
      if (!d.members.some((m) => m.profile_id === 'profile-nmb-ew-01-gf' && m.placement.offset_x_m === 0 && m.placement.rotation_deg === 0)) continue;
      for (const b of regions(d, 'full-fill-insulation')) {
        const [outer, inner] = d.plane === 'plan' ? [-b.y1, -b.y0] : [b.x0, b.x1];
        if (Math.abs(outer - 0.107) > 1e-6) continue;
        checked++;
        // at the glulam column the insulation stops at the column's fire board, 3 mm short
        const face = d.id === 'detail-nmb-ew-column-section' ? 0.254 : 0.257;
        if (Math.abs(inner - face) > 1e-6) short.push(`${d.id}: ${inner}`);
      }
    }
    expect(short).toEqual([]);
    expect(checked).toBeGreaterThan(10);
  });
});
