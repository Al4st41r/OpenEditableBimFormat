import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildAxoModel } from '../detail-axo/detailAxo.js';
import { buildDetailSvg, styleFor, tint, drawRole, splitAtCutHeight } from './detailSvg.js';
import { hatchKindFor, hatchDefs, patternId } from './hatches.js';
import { NONE_COLOUR } from './overlays.js';

const root = new URL('../../../example/nmb-two-storey.oebf/', import.meta.url);
const read = (p) => JSON.parse(readFileSync(new URL(p, root), 'utf8'));

function loadPilot() {
  const detail = read('details/detail-nmb-ew-slab-edge-section.json');
  const materials = new Map(read('materials/library.json').materials.map((m) => [m.id, m]));
  const profiles = new Map(detail.members.map((m) => [m.profile_id, read(`profiles/${m.profile_id}.json`)]));
  return { detail, materials, profiles };
}

describe('tint', () => {
  it('mixes with white and tolerates a bad colour', () => {
    expect(tint('#000000', 0)).toBe('#ffffff');
    expect(tint('#000000', 1)).toBe('#000000');
    expect(tint('nope')).toBe('#ffffff');
  });
});

describe('hatches', () => {
  it('chooses by category and defaults to none', () => {
    expect(hatchKindFor('timber')).toBe('lines');
    expect(hatchKindFor('insulation')).toBe('zigzag');
    expect(hatchKindFor('membrane')).toBe('none');
    expect(hatchKindFor(undefined)).toBe('none');
  });
  it('writes each pattern once and skips none', () => {
    const d = hatchDefs([{ kind: 'lines', weight: 0.09 }, { kind: 'lines', weight: 0.09 }, { kind: 'none', weight: 0.09 }, { kind: 'zigzag', weight: 0.09 }]);
    expect(d.match(/<pattern /g)).toHaveLength(2);
    expect(d).toContain(`id="${patternId('lines', 0.09)}"`);
  });
});

const BIG = [{ x: 0, y: 0 }, { x: 0.2, y: 0 }, { x: 0.2, y: 0.2 }, { x: 0, y: 0.2 }];

describe('styleFor', () => {
  it('uses the function default weight and the material hatch', () => {
    const s = styleFor({ kind: 'region', materialId: 'm', points: BIG }, { materials: new Map([['m', { category: 'timber', colour_hex: '#d9b36b' }]]) });
    expect(s).toMatchObject({ cut: 0.5, hatch: 0.09, hatchKind: 'lines' }); // timber implies structure
  });
  it('uses a member layer function over the material category', () => {
    const m = new Map([['m', { category: 'timber' }]]);
    expect(styleFor({ kind: 'member', materialId: 'm', function: 'membrane', points: BIG }, { materials: m }).cut).toBe(0.18);
  });
  it('applies a layer outline override from the profile', () => {
    const profiles = new Map([['p', { assembly: [{ outline_mm: 0.5 }, { outline_mm: 0.7 }] }]]);
    expect(styleFor({ kind: 'member', profileId: 'p', layer: 1, materialId: 'x', points: BIG }, { profiles }).cut).toBe(0.7);
  });
});

describe('thin solids', () => {
  const square = (side) => ({ kind: 'region', materialId: 'm', points: [{ x: 0, y: 0 }, { x: side, y: 0 }, { x: side, y: 1 }, { x: 0, y: 1 }] });
  const materials = new Map([['m', { category: 'insulation', colour_hex: '#336699' }]]);
  it('draws a 2 mm layer at 1:5 (0.4 mm on the sheet) as a lighter, unhatched solid', () => {
    const s = styleFor(square(0.002), { materials, k: 200 });
    expect(s).toMatchObject({ thin: true, hatchKind: 'none', cut: 0.18 });
  });
  it('draws a 100 mm layer normally', () => {
    expect(styleFor(square(0.1), { materials, k: 200 })).toMatchObject({ thin: false, hatchKind: 'zigzag', cut: 0.25 });
  });
  it('depends on the scale: the same 5 mm layer is thin at 1:20 but not at 1:2', () => {
    expect(styleFor(square(0.005), { materials, k: 50 }).thin).toBe(true);
    expect(styleFor(square(0.005), { materials, k: 500 }).thin).toBe(false);
  });
});

describe('buildDetailSvg (pilot detail)', () => {
  const { detail, materials, profiles } = loadPilot();
  const model = buildAxoModel(detail, { profiles });
  const out = buildDetailSvg(model, { materials, profiles, scale: 5 });

  it('draws one fill and one outline per item with stable ids', () => {
    expect(out.svg).toContain('<svg');
    const ids = new Set(model.prisms.map((p) => p.id));
    expect(ids.size).toBe(model.prisms.length);
    for (const id of ids) {
      expect(out.svg).toContain(`data-item="${id}"`);
    }
    expect((out.svg.match(/<polygon class="outline[ "]/g) ?? []).length).toBe(model.prisms.length);
  });

  it('uses sheet millimetres: the viewBox width follows the scale', () => {
    const b = model.bounds;
    const w1 = buildDetailSvg(model, { materials, profiles, scale: 5 }).width;
    const w2 = buildDetailSvg(model, { materials, profiles, scale: 10 }).width;
    expect(w1 - 20).toBeCloseTo((b.maxU - b.minU) * 200, 2);
    expect(w2 - 20).toBeCloseTo((b.maxU - b.minU) * 100, 2);
  });

  it('draws cut outlines at 0.35 mm and no stroke weight outside the pen series', () => {
    const widths = [...out.svg.matchAll(/class="outline[^"]*"[^>]*stroke-width="([\d.]+)"/g)].map((m) => Number(m[1]));
    expect(widths.length).toBeGreaterThan(0);
    for (const w of widths) expect([0.09, 0.13, 0.18, 0.25, 0.35, 0.5, 0.7]).toContain(w);
  });

  it('hatches timber and insulation and references only defined patterns', () => {
    const used = new Set([...out.svg.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]).filter((id) => id !== 'detail-frame'));
    expect(used.size).toBeGreaterThan(0);
    for (const id of used) expect(out.svg).toContain(`<pattern id="${id}"`);
  });

  it('marks the selected item and the hairline mode', () => {
    const sel = buildDetailSvg(model, { materials, profiles, selectedId: model.prisms[0].id, hairline: true });
    expect(sel.svg).toContain('class="detail-2d thin"');
    expect(sel.svg).toContain('class="outline selected"');
  });

  it('marks several selected items: a whole member selected in the workspace (#224)', () => {
    const cut = [...out.svg.matchAll(/class="outline" data-item="([^"]+)"/g)].map((m) => m[1]);
    const ids = cut.slice(0, 3);
    for (const selectedId of [ids, new Set(ids)]) {
      const sel = buildDetailSvg(model, { materials, profiles, selectedId });
      expect(sel.svg.match(/class="outline selected"/g)).toHaveLength(3);
    }
    expect(buildDetailSvg(model, { materials, profiles, selectedId: null }).svg).not.toContain('outline selected');
  });

  it('returns an empty drawing for a model with no solids', () => {
    expect(buildDetailSvg({ prisms: [], bounds: null }).svg).toBe('');
  });
});

describe('overlay fills', () => {
  const { detail, materials, profiles } = loadPilot();
  const model = buildAxoModel(detail, { profiles });
  const ids = model.prisms.map((p) => p.id);

  it('uses an overlay colour for a solid, a no-data pattern for null, and keeps the material tint for the rest', () => {
    const fills = new Map([[ids[0], '#d62728'], [ids[1], null]]);
    const { svg } = buildDetailSvg(model, { materials, profiles, fills });
    expect(svg).toContain('id="overlay-no-data"');
    expect(svg).toContain('fill="url(#overlay-no-data)"');
    expect(svg).toMatch(new RegExp(`data-item="${ids[0]}"[^>]*fill="#[0-9a-f]{6}"`));
    expect(svg).not.toContain(`data-item="${ids[2]}" data-material="" fill="url`);
  });

  it('does not define the no-data pattern when there is no overlay', () => {
    expect(buildDetailSvg(model, { materials, profiles }).svg).not.toContain('overlay-no-data');
  });

  it('draws a thin overlay solid as a heavy line in the overlay colour, and fades "none"', () => {
    const thin = {
      bounds: { minU: 0, maxU: 0.1, minV: 0, maxV: 0.1 },
      prisms: [
        { id: 'a', kind: 'region', materialId: 'm', points: [{ x: 0, y: 0 }, { x: 0.1, y: 0 }, { x: 0.1, y: 0.002 }, { x: 0, y: 0.002 }] },
        { id: 'b', kind: 'region', materialId: 'm', points: [{ x: 0, y: 0.01 }, { x: 0.1, y: 0.01 }, { x: 0.1, y: 0.1 }, { x: 0, y: 0.1 }] },
      ],
    };
    const { svg } = buildDetailSvg(thin, { materials: new Map(), fills: new Map([['a', '#1f77b4'], ['b', NONE_COLOUR]]), scale: 5 });
    expect(svg).toMatch(/class="outline"[^>]*stroke="#1f77b4" stroke-width="0.7"/);
    expect(svg).toMatch(/data-item="b"[^>]*fill="#f6f6f6"/);
  });
});

describe('annotations in the review drawing', () => {
  const marks = [
    { type: 'line', points: [{ x: 0, y: 0 }, { x: 0.3, y: 0 }], style: 'dashed' },
    { type: 'dimension', from: { x: 0, y: 0 }, to: { x: 0.3, y: 0 }, offset_m: 0.5 },
    { type: 'note', at: { x: 0.1, y: 0.1 }, text: 'DPC <lapped> 150', leader_to: { x: 0.05, y: 0.02 } },
  ];
  const render = (annotations) => {
    const { detail, materials, profiles } = loadPilot();
    const model = buildAxoModel({ ...detail, annotations }, { profiles });
    return buildDetailSvg(model, { materials });
  };

  it('carries the annotations through the model and draws them', () => {
    const { svg } = render(marks);
    expect(svg).toContain('class="marks"');
    expect(svg).toContain('stroke-dasharray="3 1.6"');
    expect(svg).toContain('>300<');                      // the dimension text, in mm
    expect(svg).toContain('DPC &lt;lapped&gt; 150');     // text is escaped
  });

  it('draws nothing extra without annotations, and widens the sheet for a far dimension line', () => {
    expect(render(undefined).svg).not.toContain('class="marks"');
    const plain = render(undefined), withDim = render([marks[1]]);
    expect(withDim.height).toBeGreaterThan(plain.height);
  });

  it('draws arcs as SVG arc paths (anticlockwise on the sheet) and circles as circles', () => {
    const { svg } = render([
      { type: 'arc', centre: { x: 0, y: 0 }, radius_m: 0.1, start_deg: 0, end_deg: 90 },
      { type: 'arc', centre: { x: 0, y: 0 }, radius_m: 0.1, start_deg: 0, end_deg: 270, style: 'dashed' },
      { type: 'circle', centre: { x: 0.2, y: 0.2 }, radius_m: 0.05 },
    ]);
    expect(svg).toMatch(/M20,0 A20,20 0 0 0 0,-20/);     // quarter turn: small arc, sweep 0
    expect(svg).toMatch(/A20,20 0 1 0 /);                  // three quarters: large arc
    expect(svg).toContain('<circle cx="40" cy="-40" r="10"');
  });
});

describe('reference lines and clip in the review drawing', () => {
  const render = (extra) => {
    const { detail, materials, profiles } = loadPilot();
    return buildDetailSvg(buildAxoModel({ ...detail, ...extra }, { profiles }), { materials });
  };

  it('draws the implied lines by default, labelled, and no fade without a clip', () => {
    const { svg } = render({});
    expect(svg).toContain('>FFL<');
    expect(svg).not.toContain('clip-fade');
  });
  it('draws named lines, and fades outside the clip box with an inner cut-out', () => {
    const { svg } = render({ reference_lines: [{ kind: 'custom', name: 'Cill <1>', axis: 'x', offset_m: 0.1 }], clip: { x_max_m: 0.3, y_min_m: -0.3 } });
    expect(svg).toContain('Cill &lt;1&gt;');
    expect(svg).not.toContain('>FFL<');
    expect(svg).toContain('class="clip-fade"');
    expect(svg).toContain('fill-rule="evenodd"');
    expect(svg).toContain('stroke-dasharray="3 1.6"');
  });
  it('never makes the sheet larger than the whole drawing', () => {
    const plain = render({}), clipped = render({ clip: { x_max_m: 0.3 } });
    expect(clipped.width).toBeLessThanOrEqual(plain.width);
  });
});

describe('courses in the plan drawing', () => {
  const square = (x) => [{ x, y: 0 }, { x: x + 0.1, y: 0 }, { x: x + 0.1, y: 0.1 }, { x, y: 0.1 }];
  const model = { plane: 'plan', extrusion: 1, prisms: [
    { id: 'a', kind: 'member', materialId: 'm', points: square(0), w0: 0, w1: 0.06, course: 0 },
    { id: 'b', kind: 'member', materialId: 'm', points: square(0.05), w0: 0.07, w1: 0.13, course: 1 },
  ], bounds: { minU: 0, maxU: 0.15, minV: 0, maxV: 0.1 }, annotations: [], clip: null, refLines: [] };

  it('draws the first course only', () => {
    const { svg } = buildDetailSvg(model, {});
    expect(svg).toContain('data-item="a"');
    expect(svg).not.toContain('data-item="b"');
  });
});

describe('buildDetailSvg with a clip box', () => {
  const sq = (x, y, s) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
  const model = (clip) => ({
    plane: 'plan', extrusion: 1, warnings: [], skipped: [], refLines: [], annotations: [], clip,
    prisms: [{ id: 'item-0', kind: 'region', role: 'region 0', materialId: 'm', points: sq(0, 0, 4), w0: 0, w1: 1 }],
    bounds: { minU: 0, maxU: 4, minV: 0, maxV: 4 },
  });
  it('fits the unclipped zone, not the whole drawing', () => {
    const whole = buildDetailSvg(model(null));
    const clipped = buildDetailSvg(model({ x_max_m: 1, y_max_m: 2 }));
    expect(clipped.width).toBeLessThan(whole.width);
    expect(clipped.height).toBeLessThan(whole.height);
  });
  it('falls back to the whole drawing when the clip box misses it', () => {
    expect(buildDetailSvg(model({ x_min_m: 10 })).width).toBe(buildDetailSvg(model(null)).width);
  });
});

describe('seen lines', () => {
  const sq = (x, y, sz) => [{ x, y }, { x: x + sz, y }, { x: x + sz, y: y + sz }, { x, y: y + sz }];
  const prisms = [
    { id: 'cut', kind: 'region', materialId: 'm', points: sq(0, 0, 1), w0: -0.5, w1: 0.5 },
    { id: 'beyond', kind: 'region', materialId: 'm', points: sq(2, 0, 0.5), w0: -0.5, w1: -0.1 },
    { id: 'beyond-2', kind: 'region', materialId: 'm', points: sq(2, 0, 0.5), w0: -1, w1: -0.6 },
    { id: 'front', kind: 'region', materialId: 'm', points: sq(4, 0, 0.5), w0: 0.1, w1: 0.5 },
  ];
  const model = { plane: 'section', extrusion: 1, warnings: [], skipped: [], refLines: [], annotations: [], prisms, bounds: { minU: 0, maxU: 4.5, minV: 0, maxV: 1 } };

  it('sorts solids into cut, seen beyond and hidden in front', () => {
    expect(prisms.map((p) => drawRole(p, 'section'))).toEqual(['cut', 'seen', 'seen', 'hidden']);
    expect(drawRole({ course: 1, w0: 0.1, w1: 0.2 }, 'plan')).toBe('hidden');
    expect(drawRole({ w0: 0, w1: 1 }, 'plan')).toBe('cut');
  });
  it('cuts a plan at its cut height: below is seen, above is hidden (#167)', () => {
    expect(drawRole({ course: 0, w0: 0, w1: 0.065 }, 'plan', 1)).toBe('seen');
    expect(drawRole({ course: 13, w0: 0.975, w1: 1.04 }, 'plan', 1)).toBe('cut');
    expect(drawRole({ course: 14, w0: 1.05, w1: 1.115 }, 'plan', 1)).toBe('hidden');
    expect(drawRole({ w0: 0, w1: 2.7 }, 'plan', 1)).toBe('cut');
    expect(drawRole({ w0: 0, w1: 0.5 }, 'plan', 1)).toBe('seen');     // a low upstand is seen below the cut
    expect(drawRole({ course: 0, w0: 0, w1: 0.065 }, 'plan', null)).toBe('cut');
  });
  it('draws the courses below a plan cut as seen lines (#167)', () => {
    const detail = {
      id: 'd', plane: 'plan', cut_height_m: 0.3,
      members: [{ role: 'leaf', kind: 'wall', profile_id: 'p1', extent: 'forward', placement: { offset_x_m: 0, offset_y_m: 0, rotation_deg: 0 } }],
      geometry: { extrusion_m: 1, regions: [] },
    };
    const brick = { id: 'p1', origin: { x: 0, y: 0 }, width: 0.1025, height_limit_m: 1, assembly: [{ layer: 1, name: 'brick', type: 'region', material_id: 'mb', function: 'structure',
      vertices: [{ x: 0, y: 0 }, { x: 0.1025, y: 0 }, { x: 0.1025, y: 0.065 }, { x: 0, y: 0.065 }], depth_m: 0.215, repeat_x_m: 0.225, repeat_y_m: 0.075, offset_x_m: 0.1125 }] };
    const model = buildAxoModel(detail, { profiles: new Map([['p1', brick]]) });
    expect(model.cutHeight).toBe(0.3);
    const roles = model.prisms.map((p) => drawRole(p, 'plan', model.cutHeight));
    expect(roles).toContain('seen');
    expect(roles).toContain('hidden');
    const { svg } = buildDetailSvg(model, { materials: new Map([['mb', { category: 'masonry' }]]) });
    expect(svg.match(/class="seen"/g)?.length).toBeGreaterThan(0);
    // without a cut height the plan shows the first course cut and nothing seen
    const flat = buildAxoModel({ ...detail, cut_height_m: undefined }, { profiles: new Map([['p1', brick]]) });
    expect(flat.cutHeight).toBeNull();
    expect(buildDetailSvg(flat, {}).svg).not.toContain('class="seen"');
  });
  it('draws a seen solid once, as an outline at the seen weight, under the cut solids', () => {
    const { svg } = buildDetailSvg(model, {});
    const seen = svg.match(/<polygon class="seen"[^>]*>/g);
    expect(seen).toHaveLength(1);                         // the two beyond share one shape
    expect(seen[0]).toContain('stroke-width="0.18"');
    expect(seen[0]).toContain('fill="none"');
    expect(svg.indexOf('class="seen-lines"')).toBeLessThan(svg.indexOf('class="fills"'));
    expect(svg).not.toContain('data-item="beyond"');       // not drawn as cut
    expect(svg).not.toContain('front');
  });
  it('takes the seen weight from the profile', () => {
    const m = { ...model, prisms: [prisms[0], { ...prisms[1], kind: 'member', profileId: 'p', layer: 0 }] };
    const { svg } = buildDetailSvg(m, { profiles: new Map([['p', { lineweights: { seen: 0.25 }, assembly: [{}] }]]) });
    expect(svg).toMatch(/class="seen"[^>]*stroke-width="0\.25"/);
  });
});

describe('seen lines in the shipped terraced-house details (#167)', () => {
  const th = new URL('../../../example/terraced-house.oebf/', import.meta.url);
  const readTh = (p) => JSON.parse(readFileSync(new URL(p, th), 'utf8'));
  const draw = (id) => {
    const detail = readTh(`details/${id}.json`);
    const profiles = new Map(detail.members.map((m) => [m.profile_id, readTh(`profiles/${m.profile_id}.json`)]));
    const model = buildAxoModel(detail, { profiles });
    expect(model.warnings).toEqual([]);
    return { model, svg: buildDetailSvg(model, { profiles }).svg };
  };
  it('the coursed cavity wall section shows the bricks and blocks beyond the joints it cuts', () => {
    const { model, svg } = draw('detail-wall-cavity-section');
    expect(model.prisms.some((p) => drawRole(p, 'section') === 'seen' && p.profileId === 'profile-brick-leaf-coursed')).toBe(true);
    expect(model.prisms.some((p) => drawRole(p, 'section') === 'seen' && p.profileId === 'profile-block-leaf-coursed')).toBe(true);
    expect(svg.match(/class="seen"/g)?.length).toBeGreaterThan(0);
  });
  it('the corner plan is cut at 1 m and shows the courses below as seen lines', () => {
    const { model, svg } = draw('detail-corner-cavity-butt');
    expect(model.cutHeight).toBe(1);
    expect(svg.match(/class="seen"/g)?.length).toBeGreaterThan(0);
  });
});

describe('a region outline weight', () => {
  const pts = [{ x: 0, y: 0 }, { x: 0.2, y: 0 }, { x: 0.2, y: 0.2 }, { x: 0, y: 0.2 }];
  const materials = new Map([['m', { category: 'insulation' }]]);
  it('overrides the weight its material category implies', () => {
    expect(styleFor({ kind: 'region', materialId: 'm', points: pts }, { materials }).cut).toBe(0.25);
    expect(styleFor({ kind: 'region', materialId: 'm', points: pts, outlineMm: 0.7 }, { materials }).cut).toBe(0.7);
  });
  it('is carried from the detail region to the drawing', () => {
    const detail = { id: 'd', plane: 'plan', geometry: { extrusion_m: 0.3, regions: [{ material_id: 'm', outline_mm: 0.13, vertices: pts }] } };
    const model = buildAxoModel(detail, { profiles: new Map() });
    expect(model.prisms[0].outlineMm).toBe(0.13);
    expect(buildDetailSvg(model, { materials }).svg).toMatch(/class="outline"[^>]*stroke-width="0\.13"/);
  });
});

describe('sloping plan tops and the cut height (#257)', () => {
  const rectPts = (x0, y0, x1, y1) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  const planModel = (prisms, cutHeight = 1) => ({ plane: 'plan', extrusion: 3, cutHeight, warnings: [], skipped: [], refLines: [], annotations: [], prisms, bounds: { minU: 0, maxU: 2, minV: 0, maxV: 0.2 } });
  // a wall 2 m long and 0.2 m thick whose top falls from 1.5 at x = 0 to 0.5 at x = 2: at the 1 m cut at x = 1
  const sloping = { id: 'item-0', kind: 'member', materialId: 'm', points: rectPts(0, 0, 2, 0.2), w0: 0, w1: 1.5, topPlane: { c0: 1.5, cx: -0.5, cy: 0 } };
  const xsOf = (pts) => pts.map((p) => p.x);

  it('splits a piece whose top slopes through the cut height: cut where the top is at or above it, seen below', () => {
    const parts = splitAtCutHeight(sloping, 1);
    expect(parts).toHaveLength(2);
    const [cut, seen] = parts;
    expect(Math.max(...xsOf(cut.points))).toBeCloseTo(1, 12);
    expect(Math.min(...xsOf(seen.points))).toBeCloseTo(1, 12);
    expect(drawRole(cut, 'plan', 1)).toBe('cut');
    expect(drawRole(seen, 'plan', 1)).toBe('seen');
    expect(cut.id).toBe('item-0');
    expect(seen.id).toBe('item-0');
  });
  it('leaves a piece wholly below the cut seen, one wholly above hidden, and a level prism alone', () => {
    const low = { ...sloping, w1: 0.8, topPlane: { c0: 0.8, cx: -0.1, cy: 0 } };
    expect(splitAtCutHeight(low, 1)).toEqual([low]);
    expect(drawRole(low, 'plan', 1)).toBe('seen');
    const high = { ...sloping, w0: 1.1 };
    expect(splitAtCutHeight(high, 1)).toEqual([high]);
    const level = { ...sloping, topPlane: undefined };
    expect(splitAtCutHeight(level, 1)).toEqual([level]);
    // a top that only touches the cut height at a corner is seen, not cut
    const touching = { ...sloping, w1: 1, topPlane: { c0: 1, cx: -0.25, cy: 0 } };
    expect(splitAtCutHeight(touching, 1).map((p) => drawRole(p, 'plan', 1))).toEqual(['seen']);
  });
  it('draws a sloping piece partly cut and partly seen in the 2D plan', () => {
    const { svg } = buildDetailSvg(planModel([sloping]), { materials: new Map([['m', { category: 'timber' }]]) });
    const fill = svg.match(/<polygon data-item="item-0"[^>]*points="([^"]+)"/);
    const xs = fill[1].split(' ').map((p) => Number(p.split(',')[0]));
    expect(Math.max(...xs)).toBeCloseTo(200, 6);                 // the cut fill stops at x = 1 m (200 sheet mm at 1:5)
    expect(svg).toMatch(/<polygon class="seen" data-seen="item-0"/);
    const seen = svg.match(/<polygon class="seen"[^>]*points="([^"]+)"/)[1].split(' ').map((p) => Number(p.split(',')[0]));
    expect(Math.min(...seen)).toBeCloseTo(200, 6);
    expect(Math.max(...seen)).toBeCloseTo(400, 6);
  });
  it('draws a sloping piece wholly below the cut as seen only', () => {
    const low = { ...sloping, w1: 0.8, topPlane: { c0: 0.8, cx: -0.1, cy: 0 } };
    const { svg } = buildDetailSvg(planModel([low]), {});
    expect(svg).not.toContain('data-item="item-0"');
    expect(svg.match(/class="seen"/g)).toHaveLength(1);
  });
  it('outlines the pieces of one member as one shape, with no split line between them', () => {
    // a ridge at x = 1: item-0 rises to it, item-0.1 falls from it; both above the cut
    const a = { id: 'item-0', kind: 'member', materialId: 'm', points: rectPts(0, 0, 1, 0.2), w0: 0, w1: 2.5, topPlane: { c0: 2, cx: 0.5, cy: 0 } };
    const b = { id: 'item-0.1', kind: 'member', materialId: 'm', points: rectPts(1, 0, 2, 0.2), w0: 0, w1: 2.5, topPlane: { c0: 3, cx: -0.5, cy: 0 } };
    const { svg } = buildDetailSvg(planModel([a, b]), {});
    const outlines = [...svg.matchAll(/<path class="outline" data-item="([^"]+)" d="([^"]+)"/g)];
    expect(outlines.map((m) => m[1]).sort()).toEqual(['item-0', 'item-0.1']);
    // no outline runs along x = 1 (200 sheet mm): each piece draws three sides, as one line
    for (const [, , d] of outlines) {
      expect(d.match(/M/g)).toHaveLength(1);
      expect(d.split(/[ML]/).filter(Boolean)).toHaveLength(4);
      const pts = d.split(/[ML]/).filter(Boolean).map((p) => p.split(',').map(Number));
      const atRidge = pts.filter(([x]) => Math.abs(x - 200) < 1e-6);
      expect(atRidge).toHaveLength(2);       // the line ends there, it does not run along it
      expect(pts[0][0] === 200 && pts[pts.length - 1][0] === 200).toBe(true);
    }
    // the fills stay one per piece, so each piece can still be selected
    expect(svg.match(/<polygon data-item=/g)).toHaveLength(2);
    // other prisms with no pieces keep their whole polygon outline
    expect(buildDetailSvg(planModel([a]), {}).svg).toMatch(/<polygon class="outline" data-item="item-0"/);
  });
  it('keeps the line where a member passes from cut to seen, and merges the seen pieces', () => {
    // item-0 is cut over x < 1 and seen beyond; item-0.1 is wholly seen: the seen part of item-0 and item-0.1 read as one
    const a = { ...sloping };
    const b = { id: 'item-0.1', kind: 'member', materialId: 'm', points: rectPts(2, 0, 3, 0.2), w0: 0, w1: 0.5, topPlane: { c0: 1.5, cx: -0.5, cy: 0 } };
    const { svg } = buildDetailSvg(planModel([a, b]), {});
    const cutOutline = svg.match(/<polygon class="outline" data-item="item-0"[^>]*points="([^"]+)"/);
    expect(cutOutline).not.toBeNull();     // the cut part is the only cut piece: a whole outline, closed at x = 1
    const seen = [...svg.matchAll(/<path class="seen" data-seen="([^"]+)" d="([^"]+)"/g)];
    expect(seen.map((m) => m[1]).sort()).toEqual(['item-0', 'item-0.1']);
    for (const [, , d] of seen) {
      const xs = d.split(/[ML]/).filter(Boolean).map((p) => Number(p.split(',')[0]));
      // nothing drawn along x = 2 m (400 sheet mm), where the seen pieces meet
      expect(xs.filter((x) => Math.abs(x - 400) < 1e-6)).toHaveLength(2);
    }
  });
  it('splits a member sloped by memberTops in buildAxoModel and draws no split line between its pieces', () => {
    const detail = {
      id: 'd', plane: 'plan', cut_height_m: 1,
      members: [{ role: 'leaf', kind: 'wall', profile_id: 'p1', extent: 'forward', placement: { offset_x_m: 0, offset_y_m: 0, rotation_deg: 0 } }],
      geometry: { extrusion_m: 3, regions: [] },
    };
    const profile = { id: 'p1', origin: { x: 0, y: 0 }, width: 0.2, height_limit_m: 2.4, assembly: [{ layer: 1, name: 'leaf', thickness: 0.2, material_id: 'm', function: 'structure' }] };
    // a gable over the 3 m run: the top is 0.5 at both ends and 2 at x = 1.5
    const planes = [{ c0: 0.5, cx: 1, cy: 0 }, { c0: 3.5, cx: -1, cy: 0 }];
    const model = buildAxoModel(detail, { profiles: new Map([['p1', profile]]), memberTops: new Map([['leaf', { heightM: 2, planes }]]) });
    const ids = model.prisms.map((p) => p.id);
    expect(ids.some((id) => /\.\d+$/.test(id))).toBe(true);   // split at the ridge
    const { svg } = buildDetailSvg(model, {});
    // cut between x = 0.5 and 2.5 (where the top is at or above 1 m), seen beyond
    const cutXs = [...svg.matchAll(/<polygon data-item="[^"]+"[^>]*points="([^"]+)"/g)].flatMap((m) => m[1].split(' ').map((p) => Number(p.split(',')[0])));
    expect(Math.min(...cutXs)).toBeCloseTo(100, 6);
    expect(Math.max(...cutXs)).toBeCloseTo(500, 6);
    expect(svg.match(/class="seen"/g)?.length).toBeGreaterThan(0);
    // no cut outline runs across the wall at the ridge (x = 1.5 m, 300 sheet mm)
    const outlineD = [...svg.matchAll(/class="outline" data-item="[^"]+" d="([^"]+)"/g)].map((m) => m[1]);
    expect(outlineD.length).toBeGreaterThan(1);
    for (const d of outlineD) {
      const pts = d.replace(/Z$/, '').split(/[ML]/).filter(Boolean).map((p) => p.split(',').map(Number));
      for (let i = 0; i + 1 < pts.length; i++) {
        const across = Math.abs(pts[i][0] - 300) < 1e-6 && Math.abs(pts[i + 1][0] - 300) < 1e-6;
        expect(across).toBe(false);
      }
    }
  });
});
