import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import {
  spaceLabelText, polygonCentroid, labelPoint, outlinePositions, seedMarkPositions, spaceOverlayItems,
  buildSpaceOverlay, setSpaceSelected, applySpaceVisibility, SPACE_LIFT_M, SPACE_COLOUR, SPACE_WARN_COLOUR,
  SPACE_SELECTED_COLOUR,
} from './spaceOverlay.js';
import { deriveSpaces, readSpaceInputs } from './bundleSpaces.js';

const TH = new URL('../../../example/terraced-house.oebf/', import.meta.url);
const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, TH), 'utf8'));

const square = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }, { x: 0, y: 3 }];
const space = (over = {}) => ({ id: 'space-a', type: 'Space', name: 'Kitchen', storey_id: 'storey-1', seed: { x: 1, y: 1 }, ...over });
const okDerived = (over = {}) => ({ space: space(), status: 'ok', boundary: square, elevation_m: 3, storey_id: 'storey-1', ...over });

describe('labels', () => {
  test('number and name, the name alone, or the id', () => {
    expect(spaceLabelText(space({ properties: { number: 'G01' } }))).toBe('G01 Kitchen');
    expect(spaceLabelText(space({ properties: { number: 12 } }))).toBe('12 Kitchen');
    expect(spaceLabelText(space())).toBe('Kitchen');
    expect(spaceLabelText(space({ name: '  ' }))).toBe('space-a');
  });

  test('the label sits at the centroid, or at the seed when the centroid is outside the room', () => {
    expect(polygonCentroid(square)).toEqual({ x: 2, y: 1.5 });
    expect(labelPoint(square, { x: 1, y: 1 })).toEqual({ x: 2, y: 1.5 });
    // a thin L: its centroid falls in the notch
    const ell = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 1 }, { x: 1, y: 1 }, { x: 1, y: 10 }, { x: 0, y: 10 }];
    expect(labelPoint(ell, { x: 0.5, y: 5 })).toEqual({ x: 0.5, y: 5 });
    expect(labelPoint(null, { x: 7, y: 8 })).toEqual({ x: 7, y: 8 });
  });
});

describe('line positions', () => {
  test('an outline closes back to its first point', () => {
    const p = outlinePositions(square, 0.5);
    expect(p).toHaveLength(4 * 6);
    expect([...p.slice(-6)]).toEqual([0, 3, 0.5, 0, 0, 0.5]);
  });

  test('a cross at the seed', () => {
    expect([...seedMarkPositions({ x: 1, y: 2 }, 0, 0.5)]).toEqual([0.5, 1.5, 0, 1.5, 2.5, 0, 0.5, 2.5, 0, 1.5, 1.5, 0]);
  });
});

describe('spaceOverlayItems', () => {
  test('an enclosed space: outline at its storey level plus the lift, labelled', () => {
    const [item] = spaceOverlayItems([okDerived({ space: space({ properties: { number: '1.01' } }) })]);
    expect(item).toMatchObject({ id: 'space-a', storeyId: 'storey-1', ok: true, label: '1.01 Kitchen', mark: null });
    expect(item.z).toBeCloseTo(3 + SPACE_LIFT_M, 12);
    expect(item.outline[2]).toBeCloseTo(3 + SPACE_LIFT_M, 6);
    expect(item.labelAt).toMatchObject({ x: 2, y: 1.5 });
  });

  test('a space that is not enclosed or has its seed in a wall: a cross at the seed, and the label says so', () => {
    const items = spaceOverlayItems([
      { space: space(), status: 'not-enclosed', boundary: null, elevation_m: 0 },
      { space: space({ id: 'space-b' }), status: 'seed-in-wall', boundary: null, elevation_m: null },
    ], { lift: 0 });
    expect(items.map((i) => i.label)).toEqual(['Kitchen (not enclosed)', 'Kitchen (seed in wall)']);
    expect(items.every((i) => !i.ok && i.outline === null && i.mark.length === 12)).toBe(true);
    expect(items[1].z).toBe(0);   // an unknown storey: drawn at 0
  });

  test('a space with no usable seed is left out', () => {
    expect(spaceOverlayItems([{ space: space({ seed: { x: 'a', y: 1 } }), status: 'not-enclosed' }])).toEqual([]);
  });
});

describe('buildSpaceOverlay', () => {
  const noLabel = () => null;

  test('the terraced house living room: outline, fill and label, tagged with the space and storey', async () => {
    const derived = deriveSpaces(await readSpaceInputs(readJson));
    const labels = [];
    const group = buildSpaceOverlay(derived, { makeLabel: (text) => { labels.push(text); return new THREE.Object3D(); } });
    expect(group.children).toHaveLength(1);
    const g = group.children[0];
    expect(g.userData).toMatchObject({ spaceId: 'space-living-gf', storeyId: 'storey-gf', status: 'ok' });
    expect(g.children.map((c) => c.name)).toEqual(['space-outline', 'space-fill', 'space-label']);
    expect(g.children.every((c) => c.userData.spaceId === 'space-living-gf')).toBe(true);
    expect(labels).toEqual(['G01 Living Room']);
    const fill = g.children[1];
    fill.geometry.computeBoundingBox();
    const size = fill.geometry.boundingBox.getSize(new THREE.Vector3());
    expect(size.x * size.y).toBeCloseTo(derived[0].net_area_m2, 3);   // a rectangle
  });

  test('a click in the room picks its fill; a space with no boundary is picked at its seed', () => {
    const group = buildSpaceOverlay([okDerived({ elevation_m: 0 }), { space: space({ id: 'space-b', seed: { x: 10, y: 10 } }), status: 'not-enclosed', elevation_m: 0 }], { makeLabel: noLabel });
    group.updateMatrixWorld(true);
    const ray = new THREE.Raycaster(new THREE.Vector3(2, 1, 5), new THREE.Vector3(0, 0, -1));
    const meshes = [];
    group.traverse((c) => { if (c.isMesh) meshes.push(c); });
    expect(ray.intersectObjects(meshes)[0].object.userData.spaceId).toBe('space-a');
    ray.set(new THREE.Vector3(10.1, 10.1, 5), new THREE.Vector3(0, 0, -1));
    expect(ray.intersectObjects(meshes)[0].object.userData.spaceId).toBe('space-b');
    expect(group.children[1].children.map((c) => c.name)).toEqual(['space-mark', 'space-pick']);
    expect(group.children[1].children[0].material.color.getHex()).toBe(SPACE_WARN_COLOUR);
  });

  test('selection recolours the space; visibility follows its storey', () => {
    const group = buildSpaceOverlay([okDerived(), okDerived({ space: space({ id: 'space-b', storey_id: 'storey-2' }) })], { makeLabel: noLabel, selectedId: 'space-b' });
    const colour = (i) => group.children[i].children[0].material.color.getHex();
    expect([colour(0), colour(1)]).toEqual([SPACE_COLOUR, SPACE_SELECTED_COLOUR]);
    setSpaceSelected(group, 'space-a');
    expect([colour(0), colour(1)]).toEqual([SPACE_SELECTED_COLOUR, SPACE_COLOUR]);
    setSpaceSelected(group, null);
    expect([colour(0), colour(1)]).toEqual([SPACE_COLOUR, SPACE_COLOUR]);
    applySpaceVisibility(group, (id) => id !== 'storey-2');
    expect(group.children.map((g) => g.visible)).toEqual([true, false]);
  });

  test('no labels without a DOM', () => {
    const group = buildSpaceOverlay([okDerived()]);
    expect(group.children[0].children.some((c) => c.name === 'space-label')).toBe(false);
  });
});
