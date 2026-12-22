import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProfileShape, normaliseProfile, libraryProfileToBundle, profileSweepHeight, DEFAULT_WALL_HEIGHT_M } from './loadProfile.js';

const LIB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public/library/profiles');
const libProfile = (name) => JSON.parse(fs.readFileSync(path.join(LIB, `${name}.json`), 'utf8'));

describe('buildProfileShape — single layer', () => {
  test('single layer: returns one shape with four rectangle points', () => {
    const profileData = {
      id: 'profile-simple',
      type: 'Profile',
      svg_file: 'profiles/test.svg',
      width: 0.1,
      origin: { x: 0.05, y: 0 },
      alignment: 'center',
      assembly: [
        { layer: 1, name: 'Wall', material_id: 'mat-a', thickness: 0.1, function: 'structure' }
      ]
    };
    const shapes = buildProfileShape(profileData);
    expect(shapes).toHaveLength(1);
    expect(shapes[0].points).toHaveLength(4);
    expect(shapes[0].materialId).toBe('mat-a');
    expect(shapes[0].width).toBeCloseTo(0.1);
  });

  test('single layer: rectangle is centred on origin.x', () => {
    const profileData = {
      id: 'profile-centred',
      type: 'Profile',
      width: 0.2,
      origin: { x: 0.1, y: 0 },
      assembly: [
        { layer: 1, name: 'Wall', material_id: 'mat-a', thickness: 0.2, function: 'structure' }
      ]
    };
    const shapes = buildProfileShape(profileData);
    const pts = shapes[0].points;
    // With origin.x = 0.1 and thickness 0.2: x0 = -0.1, x1 = 0.1
    expect(pts[0].x).toBeCloseTo(-0.1);
    expect(pts[1].x).toBeCloseTo(0.1);
  });
});

describe('buildProfileShape — multi-layer', () => {
  test('multi-layer: returns one shape per assembly layer', () => {
    const profileData = {
      id: 'profile-multi',
      type: 'Profile',
      width: 0.25,
      origin: { x: 0.125, y: 0 },
      assembly: [
        { layer: 1, name: 'L1', material_id: 'mat-a', thickness: 0.102, function: 'finish'     },
        { layer: 2, name: 'L2', material_id: 'mat-b', thickness: 0.075, function: 'insulation' },
        { layer: 3, name: 'L3', material_id: 'mat-c', thickness: 0.073, function: 'structure'  }
      ]
    };
    const shapes = buildProfileShape(profileData);
    expect(shapes).toHaveLength(3);
    expect(shapes[0].width).toBeCloseTo(0.102);
    expect(shapes[1].width).toBeCloseTo(0.075);
    expect(shapes[2].width).toBeCloseTo(0.073);
  });

  test('multi-layer: materialId is set on each shape', () => {
    const profileData = {
      id: 'profile-ids',
      type: 'Profile',
      width: 0.2,
      origin: { x: 0.1, y: 0 },
      assembly: [
        { layer: 1, name: 'A', material_id: 'mat-brick', thickness: 0.1, function: 'finish'    },
        { layer: 2, name: 'B', material_id: 'mat-block', thickness: 0.1, function: 'structure' }
      ]
    };
    const shapes = buildProfileShape(profileData);
    expect(shapes[0].materialId).toBe('mat-brick');
    expect(shapes[1].materialId).toBe('mat-block');
  });

  test('multi-layer: layers are contiguous — no gaps between rectangles', () => {
    const profileData = {
      id: 'profile-contiguous',
      type: 'Profile',
      width: 0.3,
      origin: { x: 0.15, y: 0 },
      assembly: [
        { layer: 1, name: 'A', material_id: 'mat-a', thickness: 0.1, function: 'finish'    },
        { layer: 2, name: 'B', material_id: 'mat-b', thickness: 0.1, function: 'insulation'},
        { layer: 3, name: 'C', material_id: 'mat-c', thickness: 0.1, function: 'structure' }
      ]
    };
    const shapes = buildProfileShape(profileData);
    // Right edge of each layer must equal left edge of next
    for (let i = 0; i < shapes.length - 1; i++) {
      const rightEdge = shapes[i].points[1].x;    // x1 of layer i
      const leftEdge  = shapes[i + 1].points[0].x; // x0 of layer i+1
      expect(rightEdge).toBeCloseTo(leftEdge);
    }
  });
});

describe('buildProfileShape — real cavity wall profile', () => {
  test('cavity-250: 4 layers, widths match spec', () => {
    const profileData = {
      '$schema': 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/profile.schema.json',
      id: 'profile-cavity-250',
      type: 'Profile',
      svg_file: 'profiles/profile-cavity-250.svg',
      width: 0.290,
      height: null,
      origin: { x: 0.145, y: 0.0 },
      alignment: 'center',
      assembly: [
        { layer: 1, name: 'External Brick Leaf',  material_id: 'mat-brick-common',    thickness: 0.102, function: 'finish'     },
        { layer: 2, name: 'Cavity + PIR',          material_id: 'mat-pir-insulation',  thickness: 0.075, function: 'insulation' },
        { layer: 3, name: 'Dense Aggregate Block', material_id: 'mat-dense-aggregate', thickness: 0.100, function: 'structure'  },
        { layer: 4, name: 'Gypsum Plaster Skim',   material_id: 'mat-gypsum-plaster',  thickness: 0.013, function: 'finish'     }
      ]
    };
    const shapes = buildProfileShape(profileData);
    expect(shapes).toHaveLength(4);
    expect(shapes[0].width).toBeCloseTo(0.102);
    expect(shapes[1].width).toBeCloseTo(0.075);
    expect(shapes[2].width).toBeCloseTo(0.100);
    expect(shapes[3].width).toBeCloseTo(0.013);
    // Total width of all layers = 0.290
    const totalWidth = shapes.reduce((sum, s) => sum + s.width, 0);
    expect(totalWidth).toBeCloseTo(0.290);
  });

  test('cavity-250: custom wall height is applied to all layers', () => {
    const profileData = {
      id: 'profile-cavity-250',
      type: 'Profile',
      width: 0.290,
      origin: { x: 0.145, y: 0.0 },
      assembly: [
        { layer: 1, name: 'Brick', material_id: 'mat-brick', thickness: 0.102, function: 'finish' }
      ]
    };
    const shapes = buildProfileShape(profileData, 3.0);
    const pts = shapes[0].points;
    const maxY = Math.max(...pts.map(p => p.y));
    expect(maxY).toBeCloseTo(3.0);
  });
});

describe('buildProfileShape — edge cases', () => {
  test('empty assembly: returns empty array', () => {
    const profileData = {
      id: 'profile-empty',
      type: 'Profile',
      width: 0.1,
      origin: { x: 0.05, y: 0 },
      assembly: []
    };
    const shapes = buildProfileShape(profileData);
    expect(shapes).toHaveLength(0);
  });

  test('missing origin: defaults to half width as centreline', () => {
    const profileData = {
      id: 'profile-no-origin',
      type: 'Profile',
      width: 0.2,
      assembly: [
        { layer: 1, name: 'Wall', material_id: 'mat-a', thickness: 0.2, function: 'structure' }
      ]
    };
    const shapes = buildProfileShape(profileData);
    const pts = shapes[0].points;
    // origin defaults to width/2 = 0.1 → x0 = -0.1, x1 = 0.1
    expect(pts[0].x).toBeCloseTo(-0.1);
    expect(pts[1].x).toBeCloseTo(0.1);
  });

  test('zero-thickness layer is skipped or produces zero-width shape without throwing', () => {
    const profile = {
      id: 'p', type: 'Profile', width: 0.1,
      origin: { x: 0.05, y: 0 },
      assembly: [
        { layer: 1, name: 'Brick', material_id: 'mat-a', thickness: 0.1, function: 'structure' },
        { layer: 2, name: 'Air',   material_id: 'mat-b', thickness: 0.0, function: 'cavity' },
      ],
    };
    expect(() => buildProfileShape(profile)).not.toThrow();
    const shapes = buildProfileShape(profile);
    // Should return at least the non-zero layer
    expect(shapes.length).toBeGreaterThanOrEqual(1);
  });

  test('origin.x outside total width: produces finite vertex positions without throwing', () => {
    // origin.x = 0.5 but total profile width = 0.2 — origin overshoots the profile
    const profile = {
      id: 'p', type: 'Profile', width: 0.2,
      origin: { x: 0.5, y: 0 },
      assembly: [
        { layer: 1, name: 'Brick', material_id: 'mat-a', thickness: 0.2, function: 'structure' },
      ],
    };
    expect(() => buildProfileShape(profile)).not.toThrow();
    const shapes = buildProfileShape(profile);
    expect(shapes.length).toBeGreaterThanOrEqual(1);
    for (const s of shapes) {
      expect(s.points.every(p => isFinite(p.x) && isFinite(p.y))).toBe(true);
    }
  });

  test('single-layer profile produces exactly one shape', () => {
    const profile = {
      id: 'p', type: 'Profile', width: 0.102,
      origin: { x: 0.051, y: 0 },
      assembly: [
        { layer: 1, name: 'Brick', material_id: 'mat-a', thickness: 0.102, function: 'structure' },
      ],
    };
    const shapes = buildProfileShape(profile);
    expect(shapes).toHaveLength(1);
  });
});

describe('buildProfileShape — band height (#179)', () => {
  const band = (extra = {}) => ({
    id: 'p', type: 'Profile', width: 0.1, origin: { x: 0.05, y: 0 }, ...extra,
    assembly: [{ layer: 1, name: 'Wall', material_id: 'mat-a', thickness: 0.1, function: 'structure' }],
  });
  const top = (shapes) => Math.max(...shapes[0].points.map((p) => p.y));

  test('a band is swept to the profile height_limit_m', () => {
    expect(top(buildProfileShape(band({ height_limit_m: 0.66 })))).toBeCloseTo(0.66);
    expect(top(buildProfileShape(band({ height_limit_m: 3.252 })))).toBeCloseTo(3.252);
  });
  test('with no height_limit_m (or 0) the band is 2.7 m tall', () => {
    expect(DEFAULT_WALL_HEIGHT_M).toBe(2.7);
    expect(top(buildProfileShape(band()))).toBeCloseTo(2.7);
    expect(top(buildProfileShape(band({ height_limit_m: 0 })))).toBeCloseTo(2.7);
  });
  test('an explicit height still wins', () => {
    expect(top(buildProfileShape(band({ height_limit_m: 0.66 }), 1.2))).toBeCloseTo(1.2);
  });
  test('profileSweepHeight', () => {
    expect(profileSweepHeight({ height_limit_m: 0.14 })).toBe(0.14);
    expect(profileSweepHeight({ height_limit_m: -1 })).toBe(2.7);
    expect(profileSweepHeight(undefined)).toBe(2.7);
  });
  test('the NMB parapet and upstand profiles sweep to their own heights', () => {
    const NMB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/nmb-two-storey.oebf/profiles');
    const nmb = (id) => JSON.parse(fs.readFileSync(path.join(NMB, `${id}.json`), 'utf8'));
    expect(top(buildProfileShape(nmb('profile-nmb-ew-01-parapet')))).toBeCloseTo(0.66);
    expect(top(buildProfileShape(nmb('profile-nmb-upstand-int')))).toBeCloseTo(0.14);
    expect(top(buildProfileShape(nmb('profile-nmb-upstand-col')))).toBeCloseTo(0.14);
  });
});

describe('buildProfileShape — region layers', () => {
  test('region layer: uses vertices array instead of thickness', () => {
    const profile = {
      id: 'p', type: 'Profile', width: 0.3,
      origin: { x: 0.15, y: 0 },
      assembly: [
        {
          layer: 1, name: 'Polygon region', material_id: 'mat-a', function: 'structure',
          type: 'region',
          vertices: [
            { x: 0.0, y: 0.0 }, { x: 0.3, y: 0.0 },
            { x: 0.3, y: 0.2 }, { x: 0.0, y: 0.2 },
          ],
        },
      ],
    };
    const shapes = buildProfileShape(profile);
    expect(shapes).toHaveLength(1);
    expect(shapes[0].materialId).toBe('mat-a');
    expect(shapes[0].points).toHaveLength(4);
  });

  test('region layer: origin offset is applied to vertices', () => {
    const profile = {
      id: 'p', type: 'Profile', width: 0.2,
      origin: { x: 0.1, y: 0 },
      assembly: [
        {
          layer: 1, name: 'Region', material_id: 'mat-a', function: 'structure',
          type: 'region',
          vertices: [{ x: 0.0, y: 0 }, { x: 0.2, y: 0 }, { x: 0.1, y: 0.2 }],
        },
      ],
    };
    const shapes = buildProfileShape(profile);
    // origin.x = 0.1 → vertices shifted left by 0.1
    expect(shapes[0].points[0].x).toBeCloseTo(-0.1);
    expect(shapes[0].points[1].x).toBeCloseTo(0.1);
  });

  test('region layer with fewer than 3 vertices is skipped', () => {
    const profile = {
      id: 'p', type: 'Profile', width: 0.2,
      origin: { x: 0.1, y: 0 },
      assembly: [
        {
          layer: 1, name: 'Bad region', material_id: 'mat-a', function: 'structure',
          type: 'region',
          vertices: [{ x: 0, y: 0 }, { x: 0.1, y: 0 }], // only 2 — invalid
        },
      ],
    };
    const shapes = buildProfileShape(profile);
    expect(shapes).toHaveLength(0);
  });

  test('region layer does not advance the band cursor', () => {
    const profile = {
      id: 'p', type: 'Profile', width: 0.3,
      origin: { x: 0.0, y: 0 },
      assembly: [
        {
          layer: 1, name: 'Region', material_id: 'mat-a', function: 'structure',
          type: 'region',
          vertices: [{ x: 0, y: 0 }, { x: 0.1, y: 0 }, { x: 0.05, y: 0.1 }],
        },
        { layer: 2, name: 'Band', material_id: 'mat-b', thickness: 0.2, function: 'structure' },
      ],
    };
    const shapes = buildProfileShape(profile);
    expect(shapes).toHaveLength(2);
    // Band layer cursor should start at 0 (region did not advance it)
    expect(shapes[1].points[0].x).toBeCloseTo(0.0);
    expect(shapes[1].points[1].x).toBeCloseTo(0.2);
    // All coordinates must be finite
    for (const s of shapes) {
      expect(s.points.every(p => isFinite(p.x) && isFinite(p.y))).toBe(true);
    }
  });
});

// ─── library dialect (issue #91): layers[] / thickness_m / origin_x ────────────

describe('library profiles (layers, thickness_m, origin_x)', () => {
  test('cavity-wall from the library sweeps: one shape per layer with the library thicknesses', () => {
    const shapes = buildProfileShape(libProfile('cavity-wall'));
    expect(shapes).toHaveLength(5);
    const widths = shapes.map((s) => Math.max(...s.points.map((p) => p.x)) - Math.min(...s.points.map((p) => p.x)));
    [0.102, 0.05, 0.05, 0.1, 0.013].forEach((w, i) => expect(widths[i]).toBeCloseTo(w, 9));
  });

  test('layers are contiguous and the profile is centred on the path when origin_x is 0', () => {
    const shapes = buildProfileShape(libProfile('cavity-wall'));
    const xs = shapes.flatMap((s) => s.points.map((p) => p.x));
    expect(Math.min(...xs)).toBeCloseTo(-0.315 / 2, 9);
    expect(Math.max(...xs)).toBeCloseTo(0.315 / 2, 9);
  });

  test('a layer with no material (an air cavity) becomes a placeholder material, not null', () => {
    const shapes = buildProfileShape(libProfile('cavity-wall'));
    expect(shapes[1].materialId).toBe('mat-unset');
    expect(shapes[0].materialId).toBe('clay-brick-general');
  });

  test('a non-zero origin_x is honoured as the distance from the left face', () => {
    const p = { id: 'x', layers: [{ id: 'a', name: 'a', thickness_m: 0.2, material_id: 'm', function: 'structure' }], origin_x: 0.05 };
    const xs = buildProfileShape(p)[0].points.map((q) => q.x);
    expect(Math.min(...xs)).toBeCloseTo(-0.05, 9);
    expect(Math.max(...xs)).toBeCloseTo(0.15, 9);
  });

  test('every library profile produces geometry', () => {
    for (const name of fs.readdirSync(LIB).filter((f) => f.endsWith('.json'))) {
      const shapes = buildProfileShape(libProfile(name.replace('.json', '')));
      expect(shapes.length, name).toBeGreaterThan(0);
      expect(shapes.flatMap((s) => s.points).every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)), name).toBe(true);
    }
  });

  test('a profile with neither assembly nor layers throws a clear error naming it', () => {
    expect(() => buildProfileShape({ id: 'profile-broken' })).toThrow(/profile-broken/);
    expect(() => buildProfileShape({ id: 'profile-broken' })).toThrow(/assembly|layers/);
  });
});

describe('normaliseProfile', () => {
  test('a bundle profile is returned unchanged (same object)', () => {
    const p = { id: 'a', assembly: [{ layer: 1, thickness: 0.1 }], width: 0.1 };
    expect(normaliseProfile(p)).toBe(p);
  });

  test('a library profile becomes a bundle profile', () => {
    const b = normaliseProfile(libProfile('solid-wall'));
    expect(b.assembly).toHaveLength(1);
    expect(b.assembly[0]).toMatchObject({ layer: 1, name: 'Solid Brick', material_id: 'clay-brick-general', thickness: 0.215, function: 'structure' });
    expect(b.width).toBeCloseTo(0.215, 9);
    expect(b.origin).toEqual({ x: 0.1075, y: 0 });
  });

  test('the input is not mutated', () => {
    const lib = Object.freeze(libProfile('cavity-wall'));
    expect(() => normaliseProfile(lib)).not.toThrow();
  });
});

describe('libraryProfileToBundle (what the library browser writes)', () => {
  const REQUIRED = ['$schema', 'id', 'type', 'svg_file', 'origin', 'alignment', 'assembly'];   // profile.schema.json

  test('has every field profile.schema.json requires, and none of the library-only ones', () => {
    for (const name of ['cavity-wall', 'solid-wall', 'concrete-slab']) {
      const b = libraryProfileToBundle(libProfile(name));
      for (const k of REQUIRED) expect(b, `${name}.${k}`).toHaveProperty(k);
      expect(b).not.toHaveProperty('layers'); expect(b).not.toHaveProperty('origin_x');
      expect(b.type).toBe('Profile');
      expect(b.svg_file).toBe(`profiles/${name}.svg`);
      for (const l of b.assembly) {
        expect(typeof l.material_id).toBe('string');
        expect(l.thickness).toBeGreaterThan(0);
        expect(['finish', 'structure', 'insulation', 'membrane', 'service']).toContain(l.function);
      }
    }
  });

  test('keeps the profile type, description and width', () => {
    const b = libraryProfileToBundle(libProfile('cavity-wall'));
    expect(b.profile_type).toBe('wall'); expect(b.description).toBe('Standard cavity wall');
    expect(b.width).toBeCloseTo(0.315, 9);
  });

  test('the converted profile sweeps to the same geometry as the library original', () => {
    const lib = libProfile('cavity-wall');
    const a = buildProfileShape(lib), b = buildProfileShape(libraryProfileToBundle(lib));
    expect(b.map((s) => s.points)).toEqual(a.map((s) => s.points));
    expect(b.map((s) => s.materialId)).toEqual(a.map((s) => s.materialId));
  });
});

// ── Library dialect to bundle dialect (issue #100) ───────────────────────────
// The editor's default library keeps its own dialect (ids without "mat-", carbon and density fields, layers[]).
// Importing converts it, so the bundle validates against the spec schemas.

import { libraryMaterialToBundle, bundleMaterialId } from './loadProfile.js';

const SPEC = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../spec/schema');
const schema = (name) => JSON.parse(fs.readFileSync(path.join(SPEC, `${name}.schema.json`), 'utf8'));
const LIB_MATERIALS = JSON.parse(fs.readFileSync(path.join(LIB, '../materials/library.json'), 'utf8')).materials;

/** What the spec's additionalProperties:false, required and pattern keywords say about one object. */
function problems(obj, s) {
  const out = [];
  for (const k of s.required ?? []) if (!(k in obj)) out.push(`missing ${k}`);
  if (s.additionalProperties === false) for (const k of Object.keys(obj)) if (!(k in (s.properties ?? {}))) out.push(`unexpected ${k}`);
  for (const [k, p] of Object.entries(s.properties ?? {})) {
    if (k in obj && p.pattern && typeof obj[k] === 'string' && !new RegExp(p.pattern).test(obj[k])) out.push(`${k} does not match ${p.pattern}`);
    if (k in obj && p.const !== undefined && obj[k] !== p.const) out.push(`${k} is not ${p.const}`);
  }
  return out;
}

describe('bundleMaterialId', () => {
  test('adds the mat- prefix once', () => {
    expect(bundleMaterialId('clay-brick-general')).toBe('mat-clay-brick-general');
    expect(bundleMaterialId('mat-clay-brick-general')).toBe('mat-clay-brick-general');
  });
});

describe('libraryMaterialToBundle', () => {
  const item = schema('materials').properties.materials.items;

  test('every material in the default library converts to one the materials schema accepts', () => {
    expect(LIB_MATERIALS.length).toBeGreaterThanOrEqual(40);
    for (const m of LIB_MATERIALS) expect(problems(libraryMaterialToBundle(m), item), m.id).toEqual([]);
  });

  test('keeps the name, category and colour, and gives the id its prefix', () => {
    const b = libraryMaterialToBundle(LIB_MATERIALS.find((m) => m.id === 'clay-brick-general'));
    expect(b).toMatchObject({ id: 'mat-clay-brick-general', type: 'Material', name: 'Clay Brick (General Purpose)', category: 'masonry', colour_hex: '#C17A5C' });
  });

  test('moves the technical fields into properties instead of dropping them', () => {
    const b = libraryMaterialToBundle(LIB_MATERIALS.find((m) => m.id === 'clay-brick-general'));
    expect(b.properties).toMatchObject({ carbon_kgCO2e_per_kg: 0.24, density_kg_per_m3: 1700, thermal_conductivity_W_mK: 0.77, source: 'ICE' });
    expect(b).not.toHaveProperty('carbon_kgCO2e_per_kg');
  });

  test('air is in the library and keeps its opacity, so it is drawn see-through', () => {
    const b = libraryMaterialToBundle(LIB_MATERIALS.find((m) => m.id === 'air'));
    expect(b).toMatchObject({ id: 'mat-air', category: 'air', opacity: 0.15 });
    expect(b.properties).not.toHaveProperty('opacity');
    expect(item.properties.opacity).toMatchObject({ type: 'number', minimum: 0, maximum: 1 });
  });

  test('a solid material gets no opacity field', () => {
    expect(libraryMaterialToBundle(LIB_MATERIALS.find((m) => m.id === 'clay-brick-general'))).not.toHaveProperty('opacity');
  });

  test('the input is not mutated', () => {
    const m = Object.freeze({ ...LIB_MATERIALS[0] });
    expect(() => libraryMaterialToBundle(m)).not.toThrow();
  });
});

describe('libraryProfileToBundle with the import mapping', () => {
  const mapped = (name) => libraryProfileToBundle(libProfile(name), { mapMaterial: bundleMaterialId });

  test('layer materials use the converted ids, an air cavity stays unset', () => {
    const b = mapped('cavity-wall');
    expect(b.assembly[0].material_id).toBe('mat-clay-brick-general');
    expect(b.assembly[1].material_id).toBe('mat-unset');
  });

  test('every converted profile validates and refers only to materials the converted library has', () => {
    const ids = new Set(LIB_MATERIALS.map((m) => libraryMaterialToBundle(m).id));
    for (const name of ['cavity-wall', 'solid-wall', 'concrete-slab']) {
      const b = mapped(name);
      expect(problems(b, schema('profile')), name).toEqual([]);
      for (const l of b.assembly) if (l.material_id !== 'mat-unset') expect(ids.has(l.material_id), `${name}: ${l.material_id}`).toBe(true);
    }
  });

  test('without a mapping the ids are left as they were (older bundles keep working)', () => {
    expect(libraryProfileToBundle(libProfile('cavity-wall')).assembly[0].material_id).toBe('clay-brick-general');
  });
});

describe('buildProfileShape — joint material of a repeating region', () => {
  const region = (extra) => ({
    id: 'p', type: 'Profile', width: 0.1, origin: { x: 0, y: 0 },
    assembly: [{
      layer: 1, name: 'Brick', material_id: 'mat-brick', function: 'finish', type: 'region',
      vertices: [{ x: 0, y: 0 }, { x: 0.1, y: 0 }, { x: 0.1, y: 0.065 }, { x: 0, y: 0.065 }],
      ...extra,
    }],
  });

  test('carries joint_material_id as jointMaterialId when the layer repeats', () => {
    const [s] = buildProfileShape(region({ depth_m: 0.215, repeat_x_m: 0.225, repeat_y_m: 0.075, joint_material_id: 'mat-mortar' }), 2);
    expect(s.jointMaterialId).toBe('mat-mortar');
  });

  test('is left off a layer that does not repeat or has no joint material', () => {
    expect('jointMaterialId' in buildProfileShape(region({ joint_material_id: 'mat-mortar' }), 2)[0]).toBe(false);
    expect('jointMaterialId' in buildProfileShape(region({ repeat_y_m: 0.075 }), 2)[0]).toBe(false);
  });
});
