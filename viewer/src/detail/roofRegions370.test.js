/**
 * The NMB two-storey example's roof junctions (#370): the roof build-up sits on top of the walls below, so a section
 * detail must not cut its regions at the walls' profile height_limit_m.
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDetails } from './loadDetails.js';

const BUNDLE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/nmb-two-storey.oebf');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(BUNDLE, rel), 'utf8'));

const model = readJson('model.json');
const grids = model.grids.map((id) => readJson(`grids/${id}.json`));
const junctions = model.junctions.map((id) => readJson(`junctions/${id}.json`));
const details = await loadDetails({ readJson, model, junctions, grids });
const roof = junctions.filter((j) => j.detail_id && j.location?.level_id === 'storey-roof');

describe('nmb-two-storey: roof junctions keep every region of their detail (#370)', () => {
  test('there are junctions with a detail at the roof', () => {
    expect(roof.length).toBeGreaterThan(0);
  });

  test.each(roof.map((j) => [j.id, j]))('%s has every region material and none left out', (_id, j) => {
    const detail = details.find((d) => d.id === j.detail_id);
    const wanted = new Set((detail.geometry?.regions ?? []).map((r) => r.material_id));
    const got = new Set((j.detailGeometry?.faces ?? []).map((f) => f.material_id));
    expect([...wanted].filter((m) => !got.has(m))).toEqual([]);
    expect((j.detailWarnings ?? []).filter((w) => /left out/.test(w))).toEqual([]);
  });
});
