/**
 * pathPosition394.test.js — openings and hosted objects on curved walls are placed by the arc length, with its rise,
 * as path_position is measured, not along each segment's chord (#394).
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { exportBundleToIfc, pointAlong } from './ifcExporter.js';
import { parseStep } from './stepParser.js';
import { buildOpeningOutline } from '../loader/loadOpening.js';

const { cases } = JSON.parse(readFileSync(new URL('../../../fixtures/path-position/points.json', import.meta.url), 'utf8'));
const close = (got, want, digits = 9) => want.forEach((v, i) => expect(got[i]).toBeCloseTo(v, digits));

describe('pointAlong on the shared cases (#394)', () => {
  for (const c of cases) {
    it(c.name, () => close(pointAlong({ segments: c.segments }, c.distance), c.expected));
  }

  it('gives a vertical segment the previous tangent, else (1, 0)', () => {
    const up = (x, y) => ({ type: 'line', start: { x, y, z: 0 }, end: { x, y, z: 2 } });
    expect(pointAlong({ segments: [up(0, 0)] }, 1)).toEqual([0, 0, 1, 1, 0]);
    const along = { type: 'line', start: { x: 0, y: 0, z: 0 }, end: { x: 0, y: 3, z: 0 } };
    expect(pointAlong({ segments: [along, up(0, 3)] }, 4)).toEqual([0, 3, 1, 0, 1]);
  });

  // The viewer measures and draws an arc as 32 chords. Over these cases (radius up to 10 m, up to 270 degrees) that is
  // within 4 mm of the true arc: the chords' sagitta and their shortfall in length. 5 mm allows for that and no more.
  for (const c of cases.filter((k) => !k.name.startsWith('past the end'))) {
    it(`the viewer draws an opening at the same point: ${c.name}`, () => {
      const { positions } = buildOpeningOutline({ id: 'o', path_position: c.distance, width_m: 0.1, height_m: 1 },
        { segments: c.segments });
      const [x, y, z] = c.expected;
      expect(Math.hypot(positions[0] - x, positions[1] - y, positions[2] - z)).toBeLessThan(0.005);
    });
  }
});

describe('IFC export of openings on a curved wall (#394)', () => {
  const pt = (x, y) => ({ x, y, z: 0 });
  const mid = 10 * Math.SQRT1_2, arcLength = 5 * Math.PI;   // a quarter circle of radius 10, then 5 m of line
  const at30 = 10 * Math.PI / 6;
  const files = {
    'manifest.json': { project_name: 'T394' },
    'model.json': { elements: ['w1'], openings: ['o-arc', 'o-line'], objects: ['door'] },
    'materials/library.json': { materials: [{ id: 'mat-brick', name: 'Brick' }] },
    'elements/w1.json': { id: 'w1', type: 'Element', description: 'Wall', ifc_type: 'IfcWall', path_id: 'p1', profile_id: 'pr1' },
    'paths/p1.json': { id: 'p1', type: 'Path', segments: [
      { type: 'arc', start: pt(10, 0), mid: pt(mid, mid), end: pt(0, 10) },
      { type: 'line', start: pt(0, 10), end: pt(-5, 10) }] },
    'profiles/pr1.json': { id: 'pr1', type: 'Profile', assembly: [
      { layer: 1, name: 'Leaf', material_id: 'mat-brick', thickness: 0.1, function: 'structure' }] },
    'openings/o-arc.json': { id: 'o-arc', type: 'Opening', description: 'On the arc', host_element_id: 'w1', path_id: 'p1',
      path_position: at30 - 0.45, width_m: 0.9, height_m: 2.1, sill_height_m: 0 },
    'openings/o-line.json': { id: 'o-line', type: 'Opening', description: 'On the line', host_element_id: 'w1', path_id: 'p1',
      path_position: arcLength + 2 - 0.45, width_m: 0.9, height_m: 1, sill_height_m: 0.9 },
    'symbols/sym-door.json': { id: 'sym-door', type: 'Symbol', ifc_type: 'IfcDoor', parameters: { width_m: 0.9, depth_m: 0.05, height_m: 2.1 } },
    'objects/door.json': { id: 'door', type: 'Object', description: 'Door', symbol_id: 'sym-door', path_id: 'p1',
      host_element_id: 'w1', opening_id: 'o-arc' },
  };
  const adapter = () => {
    const store = new Map(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v)]));
    return { async readJson(p) { if (!store.has(p)) throw new Error(`Missing: ${p}`); return JSON.parse(store.get(p)); } };
  };

  it('places the openings and the door on the true arc, facing along its tangent', async () => {
    const ents = parseStep(await exportBundleToIfc(adapter()));
    const placement = (type, name) => {
      const e = [...ents.values()].find((v) => v.type === type && v.attrs[2] === name);
      const axes = ents.get(ents.get(e.attrs[5].id).attrs[1].id);
      return { at: ents.get(axes.attrs[0].id).attrs[0], ref: ents.get(axes.attrs[2].id).attrs[0] };
    };
    const onArc = [10 * Math.cos(Math.PI / 6), 5, 0], tangent = [-0.5, Math.sqrt(3) / 2, 0];
    for (const [type, name] of [['IFCOPENINGELEMENT', 'On the arc'], ['IFCDOOR', 'Door']]) {
      const got = placement(type, name);
      close(got.at, onArc, 5);
      close(got.ref, tangent, 5);
    }
    const onLine = placement('IFCOPENINGELEMENT', 'On the line');
    close(onLine.at, [-2, 10, 0.9], 5);
    close(onLine.ref, [-1, 0, 0], 5);
  });
});
