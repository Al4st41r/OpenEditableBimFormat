import { describe, test, expect } from 'vitest';
import * as THREE from 'three';
import { buildSymbolGeometries } from './loadSymbol.js';

const BOX_SYMBOL = {
  id: 'symbol-fence-post',
  type: 'Symbol',
  geometry_definition: 'box',
  parameters: { width_m: 0.075, depth_m: 0.075, height_m: 1.2, material: 'mat-timber' },
};

const MAT_MAP = new Map([
  ['mat-timber', new THREE.MeshLambertMaterial({ color: 0x8B5E3C })],
]);

describe('buildSymbolGeometries — box', () => {
  test('returns one entry for a box symbol', () => {
    const geoms = buildSymbolGeometries(BOX_SYMBOL, MAT_MAP);
    expect(geoms).toHaveLength(1);
  });

  test('geometry is a BoxGeometry (has position attribute)', () => {
    const [{ geometry }] = buildSymbolGeometries(BOX_SYMBOL, MAT_MAP);
    expect(geometry.attributes.position).toBeDefined();
  });

  test('material falls back to grey when material_id not in map', () => {
    const [{ material }] = buildSymbolGeometries(BOX_SYMBOL, new Map());
    expect(material.color.getHexString()).toBe('888888');
  });

  test('throws for unknown geometry_definition', () => {
    const bad = { ...BOX_SYMBOL, geometry_definition: 'cylinder' };
    expect(() => buildSymbolGeometries(bad, MAT_MAP)).toThrow(/unsupported/i);
  });
});

describe('symbolMaterials', () => {
  test('colours the symbol from the bundle materials, lit like the walls', async () => {
    const { symbolMaterials } = await import('./loadSymbol.js');
    const map = symbolMaterials(BOX_SYMBOL, [{ id: 'mat-timber', colour_hex: '#9C7E52' }]);
    const [{ material }] = buildSymbolGeometries(BOX_SYMBOL, map);
    expect(material.color.getHexString()).toBe('9c7e52');
    expect(material.isMeshStandardMaterial).toBe(true);
  });

  test('a material missing from the bundle falls back to grey', async () => {
    const { symbolMaterials } = await import('./loadSymbol.js');
    expect(symbolMaterials(BOX_SYMBOL, []).size).toBe(0);
  });
});

describe('a symbol takes its material\'s opacity (#272)', () => {
  const arrayDef = { id: 'a', mode: 'spacing', spacing: 1, start_offset: 0, end_offset: 0, alignment: 'fixed' };
  const line = [{ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }];

  test('at 0.15 it is see-through; at 0 it draws no faces and its array keeps its outline in every mode', async () => {
    const { symbolMaterials } = await import('./loadSymbol.js');
    const { buildArrayGroup } = await import('../array/arrayRenderer.js');
    const { applyRenderMode } = await import('../scene/renderMode.js');
    const glass = symbolMaterials(BOX_SYMBOL, [{ id: 'mat-timber', colour_hex: '#9C7E52', opacity: 0.15 }]);
    const [{ material }] = buildSymbolGeometries(BOX_SYMBOL, glass);
    expect(material.opacity).toBeCloseTo(0.15);
    expect(material.transparent).toBe(true);
    expect(material.depthWrite).toBe(false);

    const geoms = buildSymbolGeometries(BOX_SYMBOL, symbolMaterials(BOX_SYMBOL, [{ id: 'mat-timber', colour_hex: '#9C7E52', opacity: 0 }]));
    expect(geoms[0].material.opacity).toBe(0);
    const group = buildArrayGroup(arrayDef, line, geoms);
    const edges = group.children.find((c) => c.name === 'edges');
    for (const mode of ['solid', 'lines', 'solid+edges']) {
      applyRenderMode(group, mode);
      expect(edges.visible).toBe(true);
    }
  });

  test('a solid material stays opaque and its array outline is left to the render mode', async () => {
    const { symbolMaterials } = await import('./loadSymbol.js');
    const { buildArrayGroup } = await import('../array/arrayRenderer.js');
    const geoms = buildSymbolGeometries(BOX_SYMBOL, symbolMaterials(BOX_SYMBOL, [{ id: 'mat-timber', colour_hex: '#9C7E52' }]));
    expect(geoms[0].material.transparent).toBe(false);
    expect(buildArrayGroup(arrayDef, line, geoms).children.find((c) => c.name === 'edges').visible).toBe(false);
  });
});
