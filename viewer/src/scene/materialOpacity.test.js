/**
 * A material's own opacity in every 3D view (#269): air (0.15) is see-through in the detail 3D, in a placed detail and
 * in the model; X-ray off puts it back; 0 is never lost as "no opacity", and an opacity-0 solid keeps its outline.
 */
import { describe, test, expect } from 'vitest';
import * as THREE from 'three';
import { opacityOf, materialOpacityIn, applyOpacity, ownOpacity, OUTLINE_ONLY } from './materialOpacity.js';
import { buildThreeMesh } from './buildMesh.js';
import { applyRenderMode, applyXray, XRAY_OPACITY } from './renderMode.js';
import { axoSolidMaterial, axoOverlayMaterial } from '../detail-axo/axoScene.js';
import { axoMaterialParams } from '../membrane.js';
import { NONE_COLOUR } from '../detail-review/overlays.js';
import { buildJunctionDetailMeshes } from '../junction-renderer.js';
import { ensureDetailMaterials } from '../detail/detailMaterials.js';
import { libraryMaterialToBundle } from '../loader/loadProfile.js';

const AIR = { id: 'mat-air', type: 'Material', name: 'Air', category: 'air', colour_hex: '#E8F1F5', opacity: 0.15 };
const VOID = { id: 'mat-void', type: 'Material', name: 'Void', category: 'air', colour_hex: '#FFFFFF', opacity: 0 };
const BRICK = { id: 'mat-brick', type: 'Material', name: 'Brick', category: 'masonry', colour_hex: '#C4693A' };

describe('opacityOf: 0 is a value, not "missing"', () => {
  test('numbers are kept (clamped to 0..1); anything else is 1', () => {
    expect(opacityOf(0)).toBe(0);
    expect(opacityOf(0.15)).toBe(0.15);
    expect(opacityOf(1.5)).toBe(1);
    expect(opacityOf(-1)).toBe(0);
    for (const v of [undefined, null, '0.2', NaN]) expect(opacityOf(v)).toBe(1);
  });

  test('materialOpacityIn reads an object or a Map', () => {
    expect(materialOpacityIn({ 'mat-void': VOID }, 'mat-void')).toBe(0);
    expect(materialOpacityIn(new Map([['mat-air', AIR]]), 'mat-air')).toBe(0.15);
    expect(materialOpacityIn({}, 'mat-x')).toBe(1);
  });

  test('applyOpacity: below 1 see-through and writing no depth, kept in userData', () => {
    const m = applyOpacity(new THREE.MeshStandardMaterial(), 0);
    expect(m.opacity).toBe(0);
    expect(m.transparent).toBe(true);
    expect(m.depthWrite).toBe(false);
    expect(ownOpacity(m)).toBe(0);
    const solid = applyOpacity(new THREE.MeshStandardMaterial(), undefined);
    expect(solid.transparent).toBe(false);
    expect(solid.depthWrite).toBe(true);
  });

  test('the library import keeps an opacity of 0', () => {
    expect(libraryMaterialToBundle({ id: 'void', name: 'Void', opacity: 0 }).opacity).toBe(0);
  });
});

describe('the workspace and detail 3D (axoScene)', () => {
  test('an air region is drawn at 0.15, see-through, keeping its polygon offset (#264)', () => {
    const m = axoSolidMaterial({ colour: AIR.colour_hex, opacity: AIR.opacity, offset: 3 });
    expect(m.opacity).toBeCloseTo(0.15);
    expect(m.transparent).toBe(true);
    expect(m.depthWrite).toBe(false);
    expect(m).toMatchObject(axoMaterialParams({ offset: 3 }));
  });

  test('a solid material stays opaque', () => {
    const m = axoSolidMaterial({ colour: BRICK.colour_hex, opacity: undefined, offset: 1 });
    expect(m.opacity).toBe(1);
    expect(m.transparent).toBe(false);
    expect(m.depthWrite).toBe(true);
  });

  test('review overlays keep the material\'s opacity, and a faded solid is never more opaque than its own', () => {
    const coloured = axoOverlayMaterial({ colour: '#ff0000', opacity: 0.15, offset: 2 });
    expect(coloured.opacity).toBeCloseTo(0.15);
    expect(coloured.depthWrite).toBe(false);
    expect(coloured).toMatchObject(axoMaterialParams({ offset: 2 }));
    expect(axoOverlayMaterial({ colour: NONE_COLOUR, opacity: 1, offset: 0 }).opacity).toBeCloseTo(0.22);
    expect(axoOverlayMaterial({ colour: null, opacity: 1, offset: 0 }).opacity).toBeCloseTo(0.5);
    expect(axoOverlayMaterial({ colour: null, opacity: 0.15, offset: 0 }).opacity).toBeCloseTo(0.15);
    expect(axoOverlayMaterial({ colour: '#ff0000', opacity: 1, offset: 0 }).transparent).toBe(false);
  });
});

/** A detail placed at a junction: one triangle of air and one of brick (or of a void at opacity 0). */
function placedDetail(materials, ids) {
  const detailMatMap = new Map();
  const junction = {
    detail_id: 'detail-a',
    detailGeometry: {
      junction_id: 'j1',
      vertices: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }],
      faces: ids.map((id, i) => ({ indices: [0, i + 1, i + 2], material_id: id })),
    },
  };
  // as the model editor makes them (editor.js _makeDetailMaterial)
  ensureDetailMaterials(detailMatMap, [junction, { ...junction, detail_id: 'detail-b' }], materials, (hex, m) => applyOpacity(new THREE.MeshStandardMaterial({
    color: new THREE.Color(hex), polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }), m?.opacity));
  return buildJunctionDetailMeshes([junction, { ...junction, detail_id: 'detail-b' }], detailMatMap);
}
const meshOf = (group, colourHex) => group.children.find((c) => c.isMesh && `#${c.material.color.getHexString()}` === colourHex.toLowerCase());

describe('a detail placed in the model', () => {
  test('an air region is drawn at 0.15, in the first group and in the next one (its own depth bias)', () => {
    const groups = placedDetail([AIR, BRICK], ['mat-air', 'mat-brick']);
    for (const g of groups) {
      const air = meshOf(g, AIR.colour_hex);
      expect(air.material.opacity).toBeCloseTo(0.15);
      expect(air.material.transparent).toBe(true);
      expect(air.material.depthWrite).toBe(false);
      expect(meshOf(g, BRICK.colour_hex).material.transparent).toBe(false);
    }
    expect(meshOf(groups[1], AIR.colour_hex).material.polygonOffsetFactor).toBe(-3);   // stackDepthBias kept
  });

  test('an opacity-0 region draws no faces but keeps its outline, in every render mode', () => {
    const [group] = placedDetail([VOID, BRICK], ['mat-void', 'mat-brick']);
    const root = new THREE.Group();
    root.add(group);
    const v = meshOf(group, VOID.colour_hex);
    expect(v.material.opacity).toBe(0);
    const edges = v.getObjectByName('edges');
    expect(edges.visible).toBe(true);
    expect(edges.userData[OUTLINE_ONLY]).toBe(true);
    applyRenderMode(root, 'solid');
    expect(edges.visible).toBe(true);
    expect(meshOf(group, BRICK.colour_hex).getObjectByName('edges').visible).toBe(false);
    expect(v.visible).toBe(true);   // still there to pick
  });
});

const meshData = (opacity) => ({
  vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2]), colour: '#e8f1f5', elementId: 'el-a', description: 'a', opacity,
});

describe('the model editor and viewer (buildMesh)', () => {
  test('opacity 0 is see-through at 0, not solid, and its outline stays shown', () => {
    const mesh = buildThreeMesh(meshData(0));
    expect(mesh.material.opacity).toBe(0);
    expect(mesh.material.transparent).toBe(true);
    expect(mesh.material.depthWrite).toBe(false);
    const edges = mesh.getObjectByName('edges');
    expect(edges.visible).toBe(true);
    applyRenderMode(mesh, 'solid');
    expect(edges.visible).toBe(true);
  });
});

describe('X-ray puts back each material\'s own opacity', () => {
  function xrayable(opacity) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), applyOpacity(new THREE.MeshStandardMaterial(), opacity));
    mesh.userData.xrayable = true;
    const group = new THREE.Group();
    group.add(mesh);
    return { group, mesh };
  }

  test('air: X-ray on then off leaves it at 0.15, see-through', () => {
    const { group, mesh } = xrayable(0.15);
    applyXray(group, true);
    expect(mesh.material.opacity).toBeCloseTo(0.15);   // never more opaque than its own
    applyXray(group, false);
    expect(mesh.material.opacity).toBeCloseTo(0.15);
    expect(mesh.material.transparent).toBe(true);
  });

  test('a solid material: X-ray on fades it, off makes it opaque again', () => {
    const { group, mesh } = xrayable(undefined);
    applyXray(group, true);
    expect(mesh.material.opacity).toBe(XRAY_OPACITY);
    applyXray(group, false);
    expect(mesh.material.opacity).toBe(1);
    expect(mesh.material.transparent).toBe(false);
  });

  test('opacity 0 stays 0 through X-ray', () => {
    const { group, mesh } = xrayable(0);
    applyXray(group, true);
    applyXray(group, false);
    expect(mesh.material.opacity).toBe(0);
  });
});
