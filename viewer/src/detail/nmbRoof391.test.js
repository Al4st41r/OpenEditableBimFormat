/**
 * #391: the NMB flat roof is NMB-RF-01, a lightweight timber roof. CLT panels (RF-02) are for pitched roofs only.
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BUNDLE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/nmb-two-storey.oebf');
const read = (file) => JSON.parse(fs.readFileSync(path.join(BUNDLE, file), 'utf8'));
const buildup = read('slabs/slab-roof-buildup.json');
const structure = read('slabs/slab-roof-structure.json');
const layers = read('profiles/profile-nmb-rf-01.json').assembly;

describe('NMB flat roof (#391)', () => {
  test.each([[1, buildup], [2, structure]])('layer %i of profile-nmb-rf-01 matches its slab', (layer, slab) => {
    const { material_id, thickness } = layers.find((l) => l.layer === layer);
    expect(slab.material_id).toBe(material_id);
    expect(slab.thickness_m).toBe(thickness);
    expect(slab.description).toMatch(/^NMB-RF-01/);
    expect(slab.edge_slopes_deg).toBeUndefined();
  });

  test('the structure meets the underside of the build-up', () => {
    expect(structure.elevation_m).toBeCloseTo(buildup.elevation_m - buildup.thickness_m, 6);
  });

  test('the model lists the renamed slab', () => {
    const { slabs } = read('model.json');
    expect(slabs).toContain('slab-roof-structure');
    expect(slabs).not.toContain('slab-roof-clt');
  });
});
