import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildAxoModel } from '../detail-axo/detailAxo.js';
import { applyOverlay } from './overlays.js';
import { changesHtml, carbonHtml, infoHtml, selectedHtml, legendHtml, overlayOptionsHtml, esc } from './reviewInfo.js';

const root = new URL('../../../example/nmb-two-storey.oebf/', import.meta.url);
const read = (p) => JSON.parse(readFileSync(new URL(p, root), 'utf8'));
const detail = read('details/detail-nmb-ew-slab-edge-section.json');
const library = read('materials/library.json').materials;
const profiles = Object.fromEntries(detail.members.map((m) => [m.profile_id, read(`profiles/${m.profile_id}.json`)]));
const model = buildAxoModel(detail, { profiles });

describe('reviewInfo', () => {
  it('works with materials as a Map (the review page) or an object (the workspace)', () => {
    const asMap = new Map(library.map((m) => [m.id, m]));
    const asObject = Object.fromEntries(library.map((m) => [m.id, m]));
    expect(carbonHtml(model, asMap)).toBe(carbonHtml(model, asObject));
    expect(carbonHtml(model, asObject)).toMatch(/<div id="carbon-total" class="use"><strong>\d+(\.\d)? kg CO<sub>2<\/sub>e<\/strong> \([\d.]+ kg CO<sub>2<\/sub>e per m run\)/);
  });

  it('carbon headline: "No carbon data" when no material has a figure, never a bold 0 (#239)', () => {
    const bare = Object.fromEntries(library.map((m) => [m.id, { ...m, properties: { ...m.properties, carbon: undefined } }]));
    const html = carbonHtml(model, bare);
    expect(html).toContain('<strong>No carbon data</strong>');
    expect(html).not.toMatch(/<strong>0 kg/);
    expect(html).not.toContain('partial:');
  });

  it('carbon headline: a total marked partial when only some materials have figures (#239)', () => {
    const used = [...new Set(model.prisms.map((p) => p.materialId))];
    const withFigure = used.filter((id) => library.find((m) => m.id === id)?.properties?.carbon);
    expect(withFigure.length).toBeGreaterThan(1);
    const drop = withFigure[0];
    const some = Object.fromEntries(library.map((m) => [m.id, m.id === drop ? { ...m, properties: { ...m.properties, carbon: undefined } } : m]));
    const html = carbonHtml(model, some);
    expect(html).toMatch(/<strong>[\d.]+ kg CO<sub>2<\/sub>e<\/strong>/);
    expect(html).toMatch(/partial: \d+ of \d+ materials/);
  });

  it('the panel names the detail, where it is drawn, its members and materials, with blocks for the selection and legend', () => {
    const html = infoHtml(detail, model, { materials: new Map(library.map((m) => [m.id, m])), junctions: [{ id: 'j<1>', detail_id: detail.id, location: { axes: ['1', 'A'], level_id: 'gf' } }] });
    expect(html).toContain(`<div id="detail-title">${detail.id}</div>`);
    expect(html).toContain('<code>j&lt;1&gt;</code><br>axes 1 / A, level gf');
    expect(html).toContain('<div id="selected"></div><div id="legend"></div>');
    expect(html).toContain('CLT panel');
    expect(infoHtml(detail, model, { materials: {} })).toContain('No junction in this bundle uses this detail.');
  });

  it('changes: none without an original, a list of differences with one', () => {
    expect(changesHtml(null, detail)).toBe('');
    expect(changesHtml(detail, detail)).toContain('No difference from the original.');
    const edited = { ...detail, description: 'Edited' };
    expect(changesHtml(detail, edited)).toContain('Changes from the original');
    expect(changesHtml(detail, edited, true)).toContain('Showing the original');
  });

  it('describes the selected solid with its strategy tags', () => {
    const materials = new Map(library.map((m) => [m.id, m]));
    const clt = model.prisms.find((p) => p.materialId === 'mat-nmb-clt');
    const html = selectedHtml(clt, { materials, profiles, detail });
    expect(html).toContain('<h3>Selected</h3>');
    expect(html).toContain('CLT panel');
    expect(html).toMatch(/\d+ × \d+ mm/);
    expect(selectedHtml(undefined, { materials })).toBe('');
  });

  it('the legend and the overlay options', () => {
    const materials = new Map(library.map((m) => [m.id, m]));
    const fire = applyOverlay('fire', model, { materials, profiles, detail });
    expect(legendHtml(fire, 'fire')).toContain('Firestop');
    expect(legendHtml(null, '')).toBe('');
    expect(overlayOptionsHtml()).toMatch(/^<option value="">Materials \(no overlay\)<\/option>/);
    expect(overlayOptionsHtml()).toContain('<option value="fire">Fire strategy</option>');
    expect(esc('<a & "b">')).toBe('&lt;a &amp; &quot;b&quot;&gt;');
  });
});
