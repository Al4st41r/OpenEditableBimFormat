import { describe, test, expect, vi } from 'vitest';
import { loadBundle } from './loadBundle.js';

// ─── Mock File System Access API ────────────────────────────────────────────
//
// Builds a fake FileSystemDirectoryHandle from a flat map of
// relative paths → JSON-serialisable objects.
//
// Supports paths like "elements/element-wall.json" via recursive
// getDirectoryHandle calls, matching the real FSA API shape.

function mockDirHandle(files) {
  return {
    getDirectoryHandle: async (name) => {
      const prefix = name + '/';
      const sub = Object.fromEntries(
        Object.entries(files)
          .filter(([k]) => k.startsWith(prefix))
          .map(([k, v]) => [k.slice(prefix.length), v])
      );
      return mockDirHandle(sub);
    },
    getFileHandle: async (name) => {
      if (!(name in files)) throw new Error(`File not found: ${name}`);
      return {
        getFile: async () => ({
          text: async () => JSON.stringify(files[name]),
        }),
      };
    },
  };
}

// ─── Minimal valid bundle fixture ─────────────────────────────────────────

const MANIFEST = {
  format: 'oebf',
  format_version: '0.1.0',
  project_name: 'Test Bundle',
  units: 'metres',
  coordinate_system: 'right_hand_z_up',
};

const MODEL = {
  elements: ['element-wall-a'],
  junctions: [],
  arrays: [],
};

const MATERIALS = {
  materials: [
    { id: 'mat-brick', type: 'Material', name: 'Brick', category: 'masonry', colour_hex: '#c8602a' },
  ],
};

const PATH_A = {
  id: 'path-wall-a',
  type: 'Path',
  closed: false,
  segments: [{ type: 'line', start: { x: 0, y: 0, z: 0 }, end: { x: 5, y: 0, z: 0 } }],
};

const PROFILE_A = {
  id: 'profile-simple',
  type: 'Profile',
  width: 0.1,
  origin: { x: 0.05, y: 0 },
  assembly: [
    { layer: 1, name: 'Brick', material_id: 'mat-brick', thickness: 0.1, function: 'structure' },
  ],
};

const ELEMENT_A = {
  id: 'element-wall-a',
  type: 'Element',
  description: 'Test wall',
  path_id: 'path-wall-a',
  profile_id: 'profile-simple',
  sweep_mode: 'perpendicular',
};

function bundleFiles(overrides = {}) {
  return {
    'manifest.json':              MANIFEST,
    'model.json':                 MODEL,
    'materials/library.json':     MATERIALS,
    'elements/element-wall-a.json': ELEMENT_A,
    'paths/path-wall-a.json':     PATH_A,
    'profiles/profile-simple.json': PROFILE_A,
    ...overrides,
  };
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('loadBundle — happy path', () => {
  test('returns manifest with project_name', async () => {
    const dirHandle = mockDirHandle(bundleFiles());
    const { manifest } = await loadBundle(dirHandle);
    expect(manifest.project_name).toBe('Test Bundle');
  });

  test('returns one mesh per profile layer', async () => {
    const dirHandle = mockDirHandle(bundleFiles());
    const { meshes } = await loadBundle(dirHandle);
    expect(meshes).toHaveLength(1); // 1 element × 1 layer
  });

  test('mesh colour comes from the material library', async () => {
    const dirHandle = mockDirHandle(bundleFiles());
    const { meshes } = await loadBundle(dirHandle);
    expect(meshes[0].colour).toBe('#c8602a');
  });

  test('mesh carries elementId and description', async () => {
    const dirHandle = mockDirHandle(bundleFiles());
    const { meshes } = await loadBundle(dirHandle);
    expect(meshes[0].elementId).toBe('element-wall-a');
    expect(meshes[0].description).toBe('Test wall');
  });

  test('mesh has vertices, normals, and indices from sweep', async () => {
    const dirHandle = mockDirHandle(bundleFiles());
    const { meshes } = await loadBundle(dirHandle);
    expect(meshes[0].vertices).toBeInstanceOf(Float32Array);
    expect(meshes[0].normals).toBeInstanceOf(Float32Array);
    expect(meshes[0].indices).toBeInstanceOf(Uint32Array);
    expect(meshes[0].vertices.length).toBeGreaterThan(0);
  });

  test('multi-layer profile produces one mesh per layer', async () => {
    const multiProfile = {
      id: 'profile-cavity',
      type: 'Profile',
      width: 0.29,
      origin: { x: 0.145, y: 0 },
      assembly: [
        { layer: 1, name: 'Brick',   material_id: 'mat-brick',  thickness: 0.102, function: 'finish'    },
        { layer: 2, name: 'Block',   material_id: 'mat-brick',  thickness: 0.100, function: 'structure' },
        { layer: 3, name: 'Plaster', material_id: 'mat-brick',  thickness: 0.013, function: 'finish'    },
      ],
    };
    const files = bundleFiles({ 'profiles/profile-simple.json': multiProfile });
    const { meshes } = await loadBundle(mockDirHandle(files));
    expect(meshes).toHaveLength(3);
  });
});

describe('loadBundle — unknown material fallback', () => {
  test('mesh colour falls back to #888888 for an unknown material_id', async () => {
    const profileUnknownMat = {
      ...PROFILE_A,
      assembly: [{ layer: 1, name: 'X', material_id: 'mat-unknown', thickness: 0.1, function: 'structure' }],
    };
    const files = bundleFiles({ 'profiles/profile-simple.json': profileUnknownMat });
    const { meshes } = await loadBundle(mockDirHandle(files));
    expect(meshes[0].colour).toBe('#888888');
  });
});

describe('loadBundle — slabs', () => {
  const SLAB_PATH = {
    id: 'path-slab-test',
    type: 'Path',
    closed: true,
    segments: [
      { type: 'line', start: { x: 0, y: 0, z: 0 }, end: { x: 5, y: 0, z: 0 } },
      { type: 'line', start: { x: 5, y: 0, z: 0 }, end: { x: 5, y: 4, z: 0 } },
      { type: 'line', start: { x: 5, y: 4, z: 0 }, end: { x: 0, y: 4, z: 0 } },
      { type: 'line', start: { x: 0, y: 4, z: 0 }, end: { x: 0, y: 0, z: 0 } },
    ],
  };
  const SLAB = {
    $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/slab.schema.json',
    id: 'slab-test',
    type: 'Slab',
    description: 'Test slab',
    ifc_type: 'IfcSlab',
    boundary_path_id: 'path-slab-test',
    thickness_m: 0.15,
    material_id: 'mat-brick',
    elevation_m: 0.0,
    parent_group_id: 'storey-gf',
    properties: {},
  };

  function slabBundleFiles() {
    const model = { elements: ['element-wall-a'], junctions: [], slabs: ['slab-test'], arrays: [] };
    return bundleFiles({
      'model.json': model,
      'slabs/slab-test.json': SLAB,
      'paths/path-slab-test.json': SLAB_PATH,
    });
  }

  test('a material\'s opacity reaches wall and slab meshes, 0 and 0.15 included (#269)', async () => {
    for (const opacity of [0, 0.15]) {
      const materials = { materials: [{ ...MATERIALS.materials[0], opacity }] };
      const { meshes, materials: lib } = await loadBundle(mockDirHandle({ ...slabBundleFiles(), 'materials/library.json': materials }));
      expect(meshes.find((m) => m.elementId === 'element-wall-a').opacity).toBe(opacity);
      expect(meshes.find((m) => m.elementId === 'slab-test').opacity).toBe(opacity);
      if (lib) expect(lib.find((m) => m.id === 'mat-brick').opacity).toBe(opacity);
    }
  });

  test('slab mesh appears in returned meshes', async () => {
    const { meshes } = await loadBundle(mockDirHandle(slabBundleFiles()));
    const slabMesh = meshes.find(m => m.elementId === 'slab-test');
    expect(slabMesh).toBeDefined();
  });

  test('slab mesh has correct materialId', async () => {
    const { meshes } = await loadBundle(mockDirHandle(slabBundleFiles()));
    const slabMesh = meshes.find(m => m.elementId === 'slab-test');
    expect(slabMesh.materialId).toBe('mat-brick');
  });

  test('slab mesh has typed array geometry', async () => {
    const { meshes } = await loadBundle(mockDirHandle(slabBundleFiles()));
    const slabMesh = meshes.find(m => m.elementId === 'slab-test');
    expect(slabMesh.vertices).toBeInstanceOf(Float32Array);
    expect(slabMesh.indices).toBeInstanceOf(Uint32Array);
  });

  describe('with a stacked slab profile (#221)', () => {
    const SLAB_PROFILE = {
      id: 'profile-slab-stack', type: 'Profile', width: 1, origin: { x: 0, y: 0 },
      alignment: 'top-face', profile_type: 'slab',
      assembly: [
        { layer: 1, name: 'Deck', material_id: 'mat-brick', thickness: 0.05, function: 'finish' },
        { layer: 2, name: 'Fill', material_id: 'mat-brick', thickness: 0.1, function: 'structure' },
        { type: 'region', layer: 3, name: 'Joist', material_id: 'mat-brick', function: 'structure',
          vertices: [{ x: 0.2, y: 0.05 }, { x: 0.3, y: 0.05 }, { x: 0.3, y: 0.15 }, { x: 0.2, y: 0.15 }] },
      ],
    };
    const files = (slab, profile = SLAB_PROFILE) => {
      const base = slabBundleFiles();
      return { ...base, 'slabs/slab-test.json': slab, 'profiles/profile-slab-stack.json': profile };
    };

    test('gives one mesh per band and one per region strip', async () => {
      const { meshes } = await loadBundle(mockDirHandle(files({ ...SLAB, profile_id: 'profile-slab-stack' })));
      const slabMeshes = meshes.filter(m => m.elementId === 'slab-test');
      // 2 bands + 5 strips across the 5 m plan
      expect(slabMeshes).toHaveLength(7);
      expect(slabMeshes.every(m => m.colour === '#c8602a')).toBe(true);
    });

    test('a profile that is not aligned to a face falls back to the plain slab', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { meshes } = await loadBundle(mockDirHandle(files({ ...SLAB, profile_id: 'profile-slab-stack' }, { ...SLAB_PROFILE, alignment: 'centre' })));
      expect(meshes.filter(m => m.elementId === 'slab-test')).toHaveLength(1);
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    });
  });

  test('missing slab file is skipped without throwing', async () => {
    const model = { elements: [], junctions: [], slabs: ['slab-missing'], arrays: [] };
    const files = bundleFiles({ 'model.json': model });
    const { meshes } = await loadBundle(mockDirHandle(files));
    expect(meshes).toHaveLength(0);
  });
});

describe('loadBundle — junctions', () => {
  const JUNCTION_A = {
    id: 'junction-ne-corner',
    type: 'Junction',
    rule: 'butt',
    elements: ['element-wall-north-gf', 'element-wall-east-gf'],
    trim_planes: [{ element_id: 'element-wall-north-gf', at_end: 'end',
                    plane_normal: { x: -1, y: 0, z: 0 },
                    plane_origin: { x: 5.4, y: 0, z: 0 } }],
  };

  test('returns junctions array with loaded junction objects', async () => {
    const model = { elements: ['element-wall-a'], junctions: ['junction-ne-corner'], arrays: [] };
    const files = bundleFiles({
      'model.json': model,
      'junctions/junction-ne-corner.json': JUNCTION_A,
    });
    const { junctions } = await loadBundle(mockDirHandle(files));
    expect(junctions).toHaveLength(1);
    expect(junctions[0].id).toBe('junction-ne-corner');
    expect(junctions[0].trim_planes).toHaveLength(1);
  });

  test('returns empty junctions array when model.junctions is empty', async () => {
    const { junctions } = await loadBundle(mockDirHandle(bundleFiles()));
    expect(junctions).toEqual([]);
  });

  test('skips a missing junction file without throwing', async () => {
    const model = { elements: ['element-wall-a'], junctions: ['junction-missing'], arrays: [] };
    const files = bundleFiles({ 'model.json': model });
    const { junctions, meshes } = await loadBundle(mockDirHandle(files));
    expect(junctions).toHaveLength(0);  // skipped
    expect(meshes).toHaveLength(1);     // elements still load
  });

  const CUSTOM_GEOM = {
    junction_id: 'junction-custom',
    vertices: [
      { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 },
      { x: 1, y: 1, z: 0 }, { x: 0, y: 1, z: 0 },
    ],
    faces: [{ indices: [0, 1, 2, 3], material_id: 'mat-brick' }],
  };

  const CUSTOM_JUNCTION = {
    id: 'junction-custom',
    type: 'Junction',
    rule: 'custom',
    elements: ['element-wall-a'],
    trim_planes: [],
    custom_geometry: 'junction-custom-geometry.json',
  };

  test('custom junction has geomData attached from custom_geometry file', async () => {
    const model = { elements: ['element-wall-a'], junctions: ['junction-custom'], arrays: [] };
    const files = bundleFiles({
      'model.json': model,
      'junctions/junction-custom.json': CUSTOM_JUNCTION,
      'junctions/junction-custom-geometry.json': CUSTOM_GEOM,
    });
    const { junctions } = await loadBundle(mockDirHandle(files));
    expect(junctions[0].geomData).toBeDefined();
    expect(junctions[0].geomData.vertices).toHaveLength(4);
  });

  test('custom junction with missing geometry file is skipped with warning', async () => {
    const model = { elements: ['element-wall-a'], junctions: ['junction-custom'], arrays: [] };
    const files = bundleFiles({
      'model.json': model,
      'junctions/junction-custom.json': CUSTOM_JUNCTION,
      // geometry file intentionally absent
    });
    const { junctions } = await loadBundle(mockDirHandle(files));
    expect(junctions).toHaveLength(0); // skipped on error
  });
});

const ARRAY_PATH = {
  id: 'path-boundary',
  type: 'Path',
  closed: false,
  segments: [{ type: 'line', start: { x: 0, y: 0, z: 0 }, end: { x: 9, y: 0, z: 0 } }],
};

const SYMBOL_DEF = {
  id: 'symbol-post',
  type: 'Symbol',
  geometry_definition: 'box',
  parameters: { width_m: 0.075, depth_m: 0.075, height_m: 1.2, material: 'mat-brick' },
};

const ARRAY_DEF = {
  id: 'array-posts',
  type: 'Array',
  source_id: 'symbol-post',
  path_id: 'path-boundary',
  mode: 'spacing',
  spacing: 1.8,
  start_offset: 0,
  end_offset: 0,
  alignment: 'fixed',
  offset_local: { x: 0, y: 0, z: 0 },
  rotation_local_deg: 0,
};

describe('loadBundle — arrays', () => {
  function arrayBundleFiles() {
    const model = { elements: [], junctions: [], arrays: ['array-posts'] };
    return bundleFiles({
      'model.json': model,
      'arrays/array-posts.json': ARRAY_DEF,
      'paths/path-boundary.json': ARRAY_PATH,
      'symbols/symbol-post.json': SYMBOL_DEF,
    });
  }

  test('returns arrays with arrayDef, pathPoints, and symbolDef', async () => {
    const { arrays } = await loadBundle(mockDirHandle(arrayBundleFiles()));
    expect(arrays).toHaveLength(1);
    expect(arrays[0].arrayDef.id).toBe('array-posts');
    expect(arrays[0].pathPoints).toBeInstanceOf(Array);
    expect(arrays[0].symbolDef.id).toBe('symbol-post');
  });

  test('array pathPoints has at least 2 points', async () => {
    const { arrays } = await loadBundle(mockDirHandle(arrayBundleFiles()));
    expect(arrays[0].pathPoints.length).toBeGreaterThanOrEqual(2);
  });

  test('missing array file is skipped with warning', async () => {
    const model = { elements: [], junctions: [], arrays: ['array-missing'] };
    const files = bundleFiles({ 'model.json': model });
    const { arrays } = await loadBundle(mockDirHandle(files));
    expect(arrays).toHaveLength(0);
  });

  test('returns empty arrays when model.arrays is absent', async () => {
    const { arrays } = await loadBundle(mockDirHandle(bundleFiles()));
    expect(arrays).toEqual([]);
  });
});

const GRID_DEF = {
  id: 'grid-structural',
  type: 'Grid',
  axes: [
    { id: '1', direction: 'y', offset_m: 0 },
    { id: '2', direction: 'y', offset_m: 5.4 },
    { id: 'A', direction: 'x', offset_m: 0 },
    { id: 'B', direction: 'x', offset_m: 8.5 },
  ],
  elevations: [],
};

describe('loadBundle — grids', () => {
  test('returns grids array with loaded grid objects', async () => {
    const model = { elements: [], junctions: [], arrays: [], grids: ['grid-structural'] };
    const files = bundleFiles({
      'model.json': model,
      'grids/grid-structural.json': GRID_DEF,
    });
    const { grids } = await loadBundle(mockDirHandle(files));
    expect(grids).toHaveLength(1);
    expect(grids[0].id).toBe('grid-structural');
  });

  test('returns empty grids array when model.grids is absent', async () => {
    const { grids } = await loadBundle(mockDirHandle(bundleFiles()));
    expect(grids).toEqual([]);
  });

  test('missing grid file is skipped with warning', async () => {
    const model = { elements: [], junctions: [], arrays: [], grids: ['grid-missing'] };
    const files = bundleFiles({ 'model.json': model });
    const { grids } = await loadBundle(mockDirHandle(files));
    expect(grids).toHaveLength(0);
  });
});

describe('loadBundle — missing core files', () => {
  test('throws when manifest.json is missing', async () => {
    const files = {
      'model.json': { elements: [], junctions: [], arrays: [] },
      'materials/library.json': { materials: [] },
    };
    await expect(loadBundle(mockDirHandle(files))).rejects.toThrow();
  });

  test('throws when model.json is missing', async () => {
    const files = {
      'manifest.json': { format: 'oebf', format_version: '0.1.0', project_name: 'T', units: 'metres', coordinate_system: 'right_hand_z_up' },
      'materials/library.json': { materials: [] },
    };
    await expect(loadBundle(mockDirHandle(files))).rejects.toThrow();
  });
});

describe('loadBundle — two elements sharing a profile', () => {
  test('two elements sharing the same profile both produce mesh data', async () => {
    const model = { elements: ['element-wall-a', 'element-wall-b'], junctions: [], arrays: [] };
    const ELEMENT_B = { ...ELEMENT_A, id: 'element-wall-b', description: 'Wall B' };
    // element-wall-b uses the same path and profile as element-wall-a
    const files = bundleFiles({
      'model.json': model,
      'elements/element-wall-b.json': ELEMENT_B,
    });
    const { meshes } = await loadBundle(mockDirHandle(files));
    expect(meshes.length).toBeGreaterThanOrEqual(2); // at least 1 mesh per element
    expect(meshes.some(m => m.elementId === 'element-wall-a')).toBe(true);
    expect(meshes.some(m => m.elementId === 'element-wall-b')).toBe(true);
  });
});

describe('loadBundle — resilience', () => {
  test('skips a missing element file and loads the rest', async () => {
    const model = { elements: ['element-wall-a', 'element-missing'], junctions: [], arrays: [] };
    const files = bundleFiles({ 'model.json': model });
    const { meshes } = await loadBundle(mockDirHandle(files));
    // element-wall-a loads fine; element-missing is skipped with a warning
    expect(meshes).toHaveLength(1);
  });

  test('skips an element with a missing path file', async () => {
    const elementNoBath = { ...ELEMENT_A, path_id: 'path-nonexistent' };
    const files = bundleFiles({ 'elements/element-wall-a.json': elementNoBath });
    const { meshes } = await loadBundle(mockDirHandle(files));
    expect(meshes).toHaveLength(0);
  });
});

describe('loadBundle — a slab opening (#258)', () => {
  const sq = (id, x0, y0, x1, y1) => ({
    id, type: 'Path', closed: true,
    segments: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y], i, a) => ({ type: 'line', start: { x, y, z: 0 }, end: { x: a[(i + 1) % 4][0], y: a[(i + 1) % 4][1], z: 0 } })),
  });
  const files = () => bundleFiles({
    'model.json': { ...MODEL, slabs: ['slab-a'], openings: ['opening-hole', 'opening-door'] },
    'slabs/slab-a.json': { id: 'slab-a', type: 'Slab', boundary_path_id: 'path-slab-a', thickness_m: 0.2, elevation_m: 3, material_id: 'mat-brick' },
    'paths/path-slab-a.json': sq('path-slab-a', 0, 0, 4, 3),
    'paths/path-hole.json': sq('path-hole', 1, 1, 1.5, 1.5),
    'openings/opening-hole.json': { id: 'opening-hole', type: 'Opening', host_element_id: 'slab-a', boundary_path_id: 'path-hole' },
    'openings/opening-door.json': { id: 'opening-door', type: 'Opening', host_element_id: 'element-wall-a', path_id: 'path-wall-a', path_position: 1, width_m: 0.9, height_m: 2 },
  });

  test('reads the boundary path, not paths/undefined.json, and keeps the wall opening as it was', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { openings } = await loadBundle(mockDirHandle(files()));
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
    expect(openings.map((o) => o.openingId)).toEqual(['opening-hole', 'opening-door']);
    const hole = openings[0];
    expect(hole.pathData.id).toBe('path-hole');
    expect(hole.opening.boundary_path_id).toBe('path-hole');
    // drawn at the slab's top (z 3) and bottom (z 2.8), joined at the four corners: 12 segments
    expect(hole.positions.length).toBe(12 * 6);
    const zs = new Set([...hole.positions].filter((_, i) => i % 3 === 2).map((z) => Math.round(z * 1000) / 1000));
    expect([...zs].sort()).toEqual([2.8, 3]);
    expect(openings[1].pathData.id).toBe('path-wall-a');
  });

  test('skips a slab opening whose boundary path is missing', async () => {
    const f = files();
    delete f['paths/path-hole.json'];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { openings } = await loadBundle(mockDirHandle(f));
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/Skipping opening opening-hole: .*path-hole/));
    warn.mockRestore();
    expect(openings.map((o) => o.openingId)).toEqual(['opening-door']);
  });
});

describe('loadBundle — spaces (#302)', () => {
  const SPACE = { id: 'space-a', type: 'Space', name: 'Room', storey_id: 'storey-gf', seed: { x: 1, y: 1 } };

  test('returns the spaces model.json lists', async () => {
    const files = bundleFiles({ 'model.json': { ...MODEL, spaces: ['space-a', 'space-missing'] }, 'spaces/space-a.json': SPACE });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { spaces } = await loadBundle(mockDirHandle(files));
    warn.mockRestore();
    expect(spaces).toEqual([SPACE]);
  });

  test('derives each space from the walls of its storey (no walls here: not enclosed)', async () => {
    const files = bundleFiles({ 'model.json': { ...MODEL, spaces: ['space-a'] }, 'spaces/space-a.json': SPACE });
    const { derivedSpaces } = await loadBundle(mockDirHandle(files));
    expect(derivedSpaces.map((d) => [d.space.id, d.status])).toEqual([['space-a', 'not-enclosed']]);
  });

  test('returns an empty spaces array when model.spaces is absent', async () => {
    const { spaces, derivedSpaces } = await loadBundle(mockDirHandle(bundleFiles()));
    expect(spaces).toEqual([]);
    expect(derivedSpaces).toEqual([]);
  });
});

describe('loadBundle — free-standing objects (#316)', () => {
  test('loads an object with a position and no path', async () => {
    const files = bundleFiles({
      'model.json': { elements: [], junctions: [], arrays: [], objects: ['object-stair'] },
      'symbols/symbol-stair.json': { id: 'symbol-stair', type: 'Symbol', parameters: { width_m: 1, depth_m: 3, height_m: 2.7 } },
      'objects/object-stair.json': { id: 'object-stair', type: 'Object', symbol_id: 'symbol-stair', parent_group_id: 'storey-gf',
        position: { x: 2, y: 3, z: 0.5 }, rotation_deg: 90 },
    });
    const { objects } = await loadBundle(mockDirHandle(files));
    expect(objects).toHaveLength(1);
    expect(objects[0].placement).toMatchObject({ x: 2, y: 3, z: 0.5 });
    expect(objects[0].placement.angle).toBeCloseTo(Math.PI / 2);
  });
});
