import { describe, test, expect, beforeAll } from 'vitest';
import * as THREE from 'three';

beforeAll(() => {
  globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
});

describe('GridOverlayManager — axis lines and the ground slab (#173)', () => {
  async function manager() {
    const { GridOverlayManager } = await import('./gridOverlayManager.js');
    const gm = new GridOverlayManager(new THREE.Group(), null);
    gm._drawAxis('g', { id: 'A', label: 'A', direction: 'y', offset_m: 0 }, true);
    return gm;
  }
  const lineOf = (gm, i = 0) => gm.getAxes()[i].object3d.userData.axisLine;

  test('in 3D an axis line is depth-tested and sits under Z 0, so a slab top at Z 0 hides it', async () => {
    const gm = await manager();
    expect(lineOf(gm).material.depthTest).toBe(true);
    expect(lineOf(gm).position.z).toBeLessThan(0);
    gm.placeLines({ plan: false, drop: 0.05 });
    expect(lineOf(gm).position.z).toBeCloseTo(-0.05);
  });

  test('in plan it is drawn over everything, at Z 0', async () => {
    const gm = await manager();
    gm.placeLines({ plan: true, drop: 0.01 });
    expect(lineOf(gm).material.depthTest).toBe(false);
    expect(lineOf(gm).position.z).toBe(0);
  });

  test('an axis drawn later takes the current view', async () => {
    const gm = await manager();
    gm.placeLines({ plan: true, drop: 0.01 });
    gm._drawAxis('g', { id: 'B', label: 'B', direction: 'x', offset_m: 3 }, true);
    expect(lineOf(gm, 1).material.depthTest).toBe(false);
  });
});

describe('GridOverlayManager — radial and arc axes (#389)', () => {
  const grid = { id: 'g', type: 'Grid', axes: [
    { id: 'R1', direction: 'radial', angle_deg: 0 }, { id: 'R2', direction: 'radial', angle_deg: 90 },
    { id: 'C1', direction: 'arc', radius_m: 6 },
  ] };

  async function load() {
    const { GridOverlayManager } = await import('./gridOverlayManager.js');
    const overlay = new THREE.Group();
    globalThis.document = { createElement: () => ({ append() {}, appendChild() {}, addEventListener() {}, style: {} }) };
    const gm = new GridOverlayManager(overlay, { appendChild() {} });
    gm.loadFromBundle([grid]);
    delete globalThis.document;
    return { gm, overlay };
  }

  test('each is a plane and a dashed line; the arc spans its radial axes plus the margin', async () => {
    const { gm, overlay } = await load();
    expect(gm.getAxes().map((a) => a.key)).toEqual(['g/R1', 'g/R2', 'g/C1']);
    expect(overlay.children).toHaveLength(3);
    const arc = gm.getAxes()[2].object3d;
    const plane = arc.children.find((o) => o.userData.gridPlane);
    plane.geometry.computeBoundingBox();
    const { min, max } = plane.geometry.boundingBox;
    expect(max.x).toBeCloseTo(6);
    expect(min.x).toBeCloseTo(6 * Math.cos(Math.PI / 2 + 1.5 / 6));
    expect(max.z).toBe(8);
    const distances = arc.userData.axisLine.geometry.attributes.instanceDistanceEnd;
    expect(distances.getX(distances.count - 1)).toBeCloseTo(6 * (Math.PI / 2 + 0.5), 1);   // dashes run on round the arc
  });
});
