/**
 * #279: the NMB section details after #250. A floor drawn by its slab member stops where the detail does, the layers
 * cut around an item that interrupts them (an acoustic strip, a downstand beam), and the items that sit inside a layer
 * on purpose (a bracket, a sealer, a pipe through the floor) are the only overlaps left: there the smaller solid is
 * drawn on top and owns the shared area. A reference floor's dashed outline stops at the wall faces.
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMemberShapes, isStackedSlab } from '../detail-editor/memberShapes.js';
import { buildCanvasModel } from '../detail-editor/canvasModel.js';
import { signedArea } from './regionGeometry.js';

const BUNDLE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/nmb-two-storey.oebf');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(BUNDLE, rel), 'utf8'));
const profiles = Object.fromEntries(fs.readdirSync(path.join(BUNDLE, 'profiles')).filter((f) => f.endsWith('.json'))
  .map((f) => readJson(`profiles/${f}`)).map((p) => [p.id, p]));
const sections = fs.readdirSync(path.join(BUNDLE, 'details')).filter((f) => f.endsWith('-section.json')).map((f) => readJson(`details/${f}`));

// Items that sit inside a floor layer, or pass through it, on purpose: drawn on top, they own the overlap
const ACCEPTED = new Set(['mat-nmb-steel-bracket', 'mat-nmb-gap-sealer', 'mat-nmb-pipe', 'mat-nmb-firestop-collar',
  'mat-nmb-ablative-batt', 'mat-nmb-end-grain-sealer', 'mat-nmb-dpm']);

/** Area shared by a polygon and an axis-aligned rectangle (Sutherland-Hodgman against the rectangle's four sides). */
function overlapArea(poly, rect) {
  const xs = rect.map((p) => p.x), ys = rect.map((p) => p.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const sides = [[(p) => p.x >= x0, (a, b) => ({ x: x0, y: a.y + ((x0 - a.x) * (b.y - a.y)) / (b.x - a.x) })],
    [(p) => p.x <= x1, (a, b) => ({ x: x1, y: a.y + ((x1 - a.x) * (b.y - a.y)) / (b.x - a.x) })],
    [(p) => p.y >= y0, (a, b) => ({ x: a.x + ((y0 - a.y) * (b.x - a.x)) / (b.y - a.y), y: y0 })],
    [(p) => p.y <= y1, (a, b) => ({ x: a.x + ((y1 - a.y) * (b.x - a.x)) / (b.y - a.y), y: y1 })]];
  let out = poly;
  for (const [inside, cut] of sides) {
    const src = out; out = [];
    src.forEach((b, i) => {
      const a = src[(i + src.length - 1) % src.length];
      if (inside(b)) { if (!inside(a)) out.push(cut(a, b)); out.push(b); } else if (inside(a)) out.push(cut(a, b));
    });
    if (!out.length) return 0;
  }
  return Math.abs(signedArea(out));
}

const drawnSlabs = (d) => d.members.filter((m) => m.draw !== false && isStackedSlab(profiles[m.profile_id]));
const shapesOf = (m) => buildMemberShapes(m, profiles[m.profile_id], { plane: 'section' }).shapes;

describe('NMB sections: floor layers and the items in them (#279)', () => {
  test('a drawn floor overlaps only the items that sit in its layers on purpose', () => {
    const found = [];
    for (const d of sections) {
      for (const m of drawnSlabs(d)) {
        for (const sh of shapesOf(m)) {
          (d.geometry?.regions ?? []).forEach((r) => {
            if (overlapArea(r.vertices, sh.points) > 1e-6 && !ACCEPTED.has(r.material_id)) found.push(`${d.id}: ${m.role} layer ${sh.key} x ${r.material_id}`);
          });
        }
      }
    }
    expect(found).toEqual([]);
  });

  test('no other member overlaps a drawn floor (the column stops at the floor edge)', () => {
    const found = [];
    for (const d of sections) {
      for (const slab of drawnSlabs(d)) {
        const layers = shapesOf(slab);
        for (const m of d.members.filter((x) => x !== slab && x.draw !== false)) {
          for (const sh of shapesOf(m)) if (layers.some((l) => overlapArea(sh.points, l.points) > 1e-6)) found.push(`${d.id}: ${m.role}`);
        }
      }
    }
    expect(found).toEqual([]);
  });

  test('a drawn floor runs from the wall face to where the detail stops, not a whole metre', () => {
    const ewColumn = sections.find((d) => d.id === 'detail-nmb-ew-column-section');
    const floor = ewColumn.members.find((m) => m.role === 'floor');
    const xs = shapesOf(floor).flatMap((s) => s.points.map((p) => p.x));
    expect(Math.min(...xs)).toBeCloseTo(0.614);
    expect(Math.max(...xs)).toBeCloseTo(1.05);
    for (const d of sections) for (const m of drawnSlabs(d)) expect(m.length_m, d.id).toBeGreaterThan(0);
  });

  test('the floating floor stops at the acoustic strip in the two-sided details too', () => {
    for (const id of ['detail-nmb-core-floor-section', 'detail-nmb-penetration-party-wall-section']) {
      const regions = sections.find((d) => d.id === id).geometry.regions;
      const strips = regions.filter((r) => r.material_id === 'mat-nmb-acoustic-strip');
      expect(strips.length).toBe(2);
      for (const r of regions.filter((x) => x.material_id !== 'mat-nmb-acoustic-strip')) {
        for (const s of strips) expect(overlapArea(r.vertices, s.vertices), `${id} ${r.material_id}`).toBeLessThan(1e-6);
      }
    }
  });
});

describe('NMB sections: a reference floor stops at the wall faces (#279)', () => {
  const twoSided = ['detail-nmb-core-floor-section', 'detail-nmb-penetration-party-wall-section', 'detail-nmb-gs-clt-wall-section', 'detail-nmb-gs-glulam-column-section'];
  test.each(twoSided)('%s', (id) => {
    const d = sections.find((x) => x.id === id);
    const wall = d.members.find((m) => m.draw !== false);
    const wx = buildMemberShapes(wall, profiles[wall.profile_id], { plane: 'section' }).bounds;
    // the floor's reference outline; a reference upstand under the wall (#293) is not a floor
    const floors = new Set(d.members.filter((m) => m.kind === 'slab' && m.draw === false).map((m) => m.role));
    const refs = buildCanvasModel(d, { profiles }).primitives.filter((p) => p.reference && floors.has(p.ref.role));
    expect(refs.length).toBeGreaterThan(0);
    for (const p of refs) {
      expect(p.outline, p.id).toBeDefined();
      expect(p.outline.length).toBe(2);   // one piece each side
      for (const line of p.outline) {
        for (let i = 1; i < line.length; i++) {
          const mid = (line[i - 1].x + line[i].x) / 2;
          expect(mid > wx.min.x + 1e-6 && mid < wx.max.x - 1e-6, `${p.id} crosses the wall`).toBe(false);
        }
      }
    }
  });
});

describe('NMB sections: a column is drawn once (#289)', () => {
  // Known gap: the regions and the member both draw the column (#332)
  const KNOWN = new Set(['detail-nmb-gs-glulam-column-section']);

  test('no region overlaps a drawn column member', () => {
    const found = [];
    for (const d of sections.filter((x) => !KNOWN.has(x.id))) {
      for (const m of d.members.filter((x) => x.kind === 'column' && x.draw !== false)) {
        for (const sh of shapesOf(m)) {
          (d.geometry?.regions ?? []).forEach((r) => {
            if (overlapArea(r.vertices, sh.points) > 1e-6 && !ACCEPTED.has(r.material_id)) found.push(`${d.id}: ${m.role} layer ${sh.key} x ${r.material_id}`);
          });
        }
      }
    }
    expect(found).toEqual([]);
  });

  test('the ew-column member has fire board outside and lining inside, like the regions below the datum', () => {
    const d = sections.find((x) => x.id === 'detail-nmb-ew-column-section');
    const col = d.members.find((m) => m.role === 'column');
    const mats = profiles[col.profile_id].assembly.map((l) => l.material_id);
    expect(mats[0]).toBe('mat-nmb-fire-board');
    expect(mats.at(-1)).toBe('mat-nmb-wall-lining-board');
    const xs = shapesOf(col).flatMap((s) => s.points.map((p) => p.x));
    const below = d.geometry.regions.filter((r) => ['mat-nmb-fire-board', 'mat-nmb-glulam', 'mat-nmb-wall-lining-board'].includes(r.material_id));
    const rx = below.flatMap((r) => r.vertices.map((p) => p.x)), ry = below.flatMap((r) => r.vertices.map((p) => p.y));
    expect(Math.min(...rx)).toBeCloseTo(Math.min(...xs));
    expect(Math.max(...rx)).toBeCloseTo(Math.max(...xs));
    expect(Math.max(...ry)).toBeCloseTo(0);
  });

  test.fails('known gap: gs-glulam-column-section draws its column twice (#332)', () => {
    const d = sections.find((x) => x.id === 'detail-nmb-gs-glulam-column-section');
    const m = d.members.find((x) => x.kind === 'column' && x.draw !== false);
    const hit = m && shapesOf(m).some((sh) => d.geometry.regions.some((r) => overlapArea(r.vertices, sh.points) > 1e-6 && !ACCEPTED.has(r.material_id)));
    expect(hit).toBe(false);
  });
});
