import { describe, test, expect } from 'vitest';
import {
  elementFieldSpecs, slabFieldSpecs, withMaterialOptions, storeyFieldSpecs, parseFieldValue, applyFieldValue,
  pathSummary, setPathNodeAxis, isStraightPath, storeyHeights, IFC_ELEMENT_TYPES, fieldValue, TOP_START, TOP_END,
  splitEndFields, withProfileMaterial,
} from './entityFields.js';

const element = {
  id: 'element-a', ifc_type: 'IfcWall', description: 'A wall', sweep_mode: 'perpendicular',
  cap_start: 'flat', cap_end: 'flat', start_offset: 0, end_offset: 0,
};
const spec = (specs, key) => specs.find((s) => s.key === key);

describe('field specs', () => {
  test('element fields cover ifc type, description, sweep, caps and offsets', () => {
    const keys = elementFieldSpecs(element).map((s) => s.key);
    expect(keys).toEqual(['ifc_type', 'description', 'sweep_mode', 'cap_start', 'cap_end', 'start_offset', 'end_offset',
      TOP_START, TOP_END]);
  });
  test('the twist rate only appears for twisted sweeps', () => {
    expect(elementFieldSpecs({ ...element, sweep_mode: 'twisted' }).map((s) => s.key)).toContain('twist_per_metre');
    expect(elementFieldSpecs(element).map((s) => s.key)).not.toContain('twist_per_metre');
  });
  test('enum options match the element schema', () => {
    const specs = elementFieldSpecs(element);
    expect(spec(specs, 'sweep_mode').options).toEqual(['perpendicular', 'fixed', 'twisted']);
    expect(spec(specs, 'cap_start').options).toEqual(['flat', 'angled', 'open', 'junction']);
  });
  test('slab fields are ifc type, description, material, thickness and top face', () => {
    expect(slabFieldSpecs().map((s) => s.key)).toEqual(['ifc_type', 'description', 'material_id', 'thickness_m', 'elevation_m']);
  });
  test('a pitched roof shows its slopes as a note, and its elevation is the eaves (#338)', () => {
    const specs = slabFieldSpecs({ id: 's', edge_slopes_deg: [40, null, 40, null] });
    expect(specs.map((s) => s.key)).toEqual(['ifc_type', 'description', 'material_id', 'thickness_m', 'elevation_m', 'edge_slopes_note']);
    expect(spec(specs, 'elevation_m').label).toBe('Eaves Z');
    expect(spec(specs, 'edge_slopes_note')).toMatchObject({ kind: 'note', text: expect.stringContaining('40°, gable, 40°, gable') });
    expect(slabFieldSpecs({ id: 's' })).toEqual(slabFieldSpecs());
  });
  test('slab thickness must be positive; the top face can be below zero', () => {
    const slab = slabFieldSpecs();
    expect(parseFieldValue(spec(slab, 'thickness_m'), '0.25m')).toEqual({ ok: true, value: 0.25 });
    expect(parseFieldValue(spec(slab, 'thickness_m'), '0').ok).toBe(false);
    expect(parseFieldValue(spec(slab, 'thickness_m'), '-20').ok).toBe(false);
    expect(parseFieldValue(spec(slab, 'elevation_m'), '-0.12m')).toEqual({ ok: true, value: -0.12 });
    expect(parseFieldValue(spec(slab, 'elevation_m'), 'high').ok).toBe(false);
  });
  test('the slab material is offered by name, in name order, with the id as the value (#178)', () => {
    const materials = {
      'mat-dense-aggregate': { id: 'mat-dense-aggregate', name: 'Dense aggregate block' },
      'mat-brick':           { id: 'mat-brick', name: 'Common brick' },
      'mat-unnamed':         { id: 'mat-unnamed' },
    };
    const specs = withMaterialOptions(slabFieldSpecs(), materials);
    const mat = spec(specs, 'material_id');
    expect(mat.options).toEqual(['mat-brick', 'mat-dense-aggregate', 'mat-unnamed']);
    expect(mat.options.map((v) => mat.labels[v])).toEqual(['Common brick', 'Dense aggregate block', 'mat-unnamed']);
    // the id is what is validated and stored
    expect(parseFieldValue(mat, 'mat-brick')).toEqual({ ok: true, value: 'mat-brick' });
    expect(parseFieldValue(mat, 'Common brick').ok).toBe(false);
    // the other fields are untouched
    expect(spec(specs, 'thickness_m')).toEqual(spec(slabFieldSpecs(), 'thickness_m'));
  });
  test('a slab laid up from a profile shows its material read-only, with a note (#249 follow-up)', () => {
    const specs = withProfileMaterial(withMaterialOptions(slabFieldSpecs(), {}), 'fl-top');
    expect(spec(specs, 'material_id')).toMatchObject({ readOnly: true });
    const i = specs.findIndex((s) => s.key === 'material_id');
    expect(specs[i + 1]).toMatchObject({ kind: 'note' });
    expect(specs[i + 1].text).toMatch(/set by the profile \(fl-top\)/);
    expect(spec(specs, 'thickness_m')).toEqual(spec(slabFieldSpecs(), 'thickness_m'));
    // no profile: the specs are unchanged
    expect(withProfileMaterial(slabFieldSpecs(), undefined)).toEqual(slabFieldSpecs());
  });
  test('storey fields are name and elevation', () => {
    expect(storeyFieldSpecs().map((s) => s.key)).toEqual(['name', 'z_m']);
  });
  test('the IFC type list includes the common building types', () => {
    expect(IFC_ELEMENT_TYPES).toEqual(expect.arrayContaining(['IfcWall', 'IfcSlab', 'IfcBeam', 'IfcColumn']));
  });
});

describe('parseFieldValue', () => {
  const specs = elementFieldSpecs({ ...element, sweep_mode: 'twisted' });
  test('text is trimmed; empty description is allowed', () => {
    expect(parseFieldValue(spec(specs, 'description'), '  hi ')).toEqual({ ok: true, value: 'hi' });
    expect(parseFieldValue(spec(specs, 'description'), '')).toEqual({ ok: true, value: '' });
  });
  test('ifc type must start with Ifc', () => {
    expect(parseFieldValue(spec(specs, 'ifc_type'), 'Wall').ok).toBe(false);
    expect(parseFieldValue(spec(specs, 'ifc_type'), 'IfcBeam')).toEqual({ ok: true, value: 'IfcBeam' });
  });
  test('enum values outside the options are refused', () => {
    expect(parseFieldValue(spec(specs, 'sweep_mode'), 'spiral').ok).toBe(false);
    expect(parseFieldValue(spec(specs, 'sweep_mode'), 'fixed').value).toBe('fixed');
  });
  test('lengths use the dimension parser and the display unit', () => {
    expect(parseFieldValue(spec(specs, 'start_offset'), '250', { unit: 'mm' })).toEqual({ ok: true, value: 0.25 });
    expect(parseFieldValue(spec(specs, 'start_offset'), '1.5m', { unit: 'mm' }).value).toBeCloseTo(1.5);
    expect(parseFieldValue(spec(specs, 'end_offset'), '-0.2', { unit: 'm' }).value).toBeCloseTo(-0.2);
    expect(parseFieldValue(spec(specs, 'start_offset'), 'abc').ok).toBe(false);
  });
  test('plain numbers', () => {
    expect(parseFieldValue(spec(specs, 'twist_per_metre'), '12.5')).toEqual({ ok: true, value: 12.5 });
    expect(parseFieldValue(spec(specs, 'twist_per_metre'), 'x').ok).toBe(false);
  });
  test('storey elevation can be negative; name cannot be empty', () => {
    const s = storeyFieldSpecs();
    expect(parseFieldValue(spec(s, 'z_m'), '-3000', { unit: 'mm' }).value).toBeCloseTo(-3);
    expect(parseFieldValue(spec(s, 'name'), '  ').ok).toBe(false);
  });
});

describe('applyFieldValue', () => {
  test('returns a new entity with the field set', () => {
    const next = applyFieldValue(element, 'description', 'New');
    expect(next.description).toBe('New');
    expect(element.description).toBe('A wall');
  });
  test('a zero offset stays a number, not removed', () => {
    expect(applyFieldValue(element, 'start_offset', 0).start_offset).toBe(0);
  });
});

describe('pathSummary', () => {
  const line = (a, b) => ({ type: 'line', start: { x: a[0], y: a[1], z: a[2] ?? 0 }, end: { x: b[0], y: b[1], z: b[2] ?? 0 } });
  test('length and nodes of an open polyline', () => {
    const s = pathSummary({ closed: false, segments: [line([0, 0], [3, 0]), line([3, 0], [3, 4])] });
    expect(s.length).toBeCloseTo(7);
    expect(s.nodes.map((n) => [n.x, n.y])).toEqual([[0, 0], [3, 0], [3, 4]]);
    expect(s.nodes.map((n) => n.segIdx + n.role)).toEqual(['0start', '1start', '1end']);
  });
  test('a closed path does not repeat its first node', () => {
    const s = pathSummary({ closed: true, segments: [line([0, 0], [2, 0]), line([2, 0], [2, 2]), line([2, 2], [0, 0])] });
    expect(s.nodes).toHaveLength(3);
    expect(s.length).toBeCloseTo(2 + 2 + Math.SQRT2 * 2);
  });
  test('an empty path is length zero', () => {
    expect(pathSummary({ closed: false, segments: [] })).toEqual({ length: 0, nodes: [] });
  });
});

describe('setPathNodeAxis', () => {
  test('moves the shared node of both neighbouring segments', () => {
    const segs = [
      { type: 'line', start: { x: 0, y: 0, z: 0 }, end: { x: 3, y: 0, z: 0 } },
      { type: 'line', start: { x: 3, y: 0, z: 0 }, end: { x: 3, y: 4, z: 0 } },
    ];
    const path = { closed: false, segments: segs };
    const node = pathSummary(path).nodes[1];
    setPathNodeAxis(path, node, 'x', 5);
    expect(segs[0].end.x).toBe(5);
    expect(segs[1].start.x).toBe(5);
  });
  test('closing node of a closed path also moves the first segment start', () => {
    const segs = [
      { type: 'line', start: { x: 0, y: 0, z: 0 }, end: { x: 2, y: 0, z: 0 } },
      { type: 'line', start: { x: 2, y: 0, z: 0 }, end: { x: 0, y: 0, z: 0 } },
    ];
    const path = { closed: true, segments: segs };
    setPathNodeAxis(path, pathSummary(path).nodes[0], 'y', 1);
    expect(segs[0].start.y).toBe(1);
    expect(segs[1].end.y).toBe(1);
  });
});

describe('storeyHeights', () => {
  test('height runs up to the next storey; the top storey has none', () => {
    const h = storeyHeights([{ id: 'b', z_m: 3 }, { id: 'a', z_m: 0 }, { id: 'c', z_m: 5.5 }]);
    expect(h.get('a')).toBeCloseTo(3);
    expect(h.get('b')).toBeCloseTo(2.5);
    expect(h.get('c')).toBeNull();
  });
});

describe('sloping top fields (#187)', () => {
  const sloped = { ...element, top: { type: 'plane', height_at_start_m: 2.4, height_at_end_m: 5.1 } };
  test('the start/end heights are shown, and hidden for a top given by point and normal or as a list', () => {
    expect(fieldValue(sloped, TOP_START)).toBe(2.4);
    expect(fieldValue(sloped, TOP_END)).toBe(5.1);
    expect(fieldValue(element, TOP_START)).toBeUndefined();
    const other = { ...element, top: { type: 'plane', point: { x: 0, y: 0, z: 2 }, normal: { x: 0, y: 0, z: 1 } } };
    expect(elementFieldSpecs(other).map(s => s.key)).not.toContain(TOP_START);
    expect(elementFieldSpecs({ ...element, top: [sloped.top, sloped.top] }).map(s => s.key)).not.toContain(TOP_END);
  });
  test('an empty height clears the top; one height on a wall with none gives a level top', () => {
    const s = elementFieldSpecs(element).find(x => x.key === TOP_START);
    expect(parseFieldValue(s, '  ')).toEqual({ ok: true, value: null });
    expect(applyFieldValue(sloped, TOP_END, null)).not.toHaveProperty('top');
    expect(applyFieldValue(element, TOP_START, 3).top).toEqual({ type: 'plane', height_at_start_m: 3, height_at_end_m: 3 });
    expect(applyFieldValue(sloped, TOP_END, 6).top).toEqual({ type: 'plane', height_at_start_m: 2.4, height_at_end_m: 6 });
    expect(applyFieldValue(sloped, TOP_END, 6)).not.toHaveProperty(TOP_END);
  });
});

describe('sloping top on a bent path (#222)', () => {
  const L = (a, b) => ({ type: 'line', start: { x: a[0], y: a[1], z: 0 }, end: { x: b[0], y: b[1], z: 0 } });
  const straight = { segments: [L([0, 0], [2, 1]), L([2, 1], [6, 3])] };
  const bent = { segments: [L([0, 0], [4, 0]), L([4, 0], [4, 3])] };
  const sloped = { ...element, top: { type: 'plane', height_at_start_m: 2.4, height_at_end_m: 5.1 } };
  test('isStraightPath accepts collinear legs and rejects bends, arcs and closed paths', () => {
    expect(isStraightPath(straight)).toBe(true);
    expect(isStraightPath({ segments: [L([0, 0], [1, 0])] })).toBe(true);
    expect(isStraightPath(bent)).toBe(false);
    expect(isStraightPath({ segments: [{ type: 'arc', start: { x: 0, y: 0 }, end: { x: 1, y: 0 } }] })).toBe(false);
    expect(isStraightPath({ closed: true, segments: straight.segments })).toBe(false);
    expect(isStraightPath(undefined)).toBe(false);
  });
  test('a straight path offers the fields; a bent one gives a note instead', () => {
    expect(elementFieldSpecs(element, straight).map(s => s.key)).toContain(TOP_START);
    const keys = elementFieldSpecs(element, bent).map(s => s.key);
    expect(keys).not.toContain(TOP_START);
    expect(keys).toContain('top_bent_note');
  });
  test('an existing start/end top on a bent path stays visible, read only, with a warning', () => {
    const specs = elementFieldSpecs(sloped, bent);
    expect(specs.find(s => s.key === TOP_START).readOnly).toBe(true);
    expect(specs.find(s => s.kind === 'note').text).toMatch(/Warning/);
  });
});

describe('splitEndFields (#270)', () => {
  test('caps, offsets and the top go in ends; the rest in main, each in order', () => {
    const { main, ends } = splitEndFields(elementFieldSpecs({ ...element, sweep_mode: 'twisted' }));
    expect(main.map((s) => s.key)).toEqual(['ifc_type', 'description', 'sweep_mode', 'twist_per_metre']);
    expect(ends.map((s) => s.key)).toEqual(['cap_start', 'cap_end', 'start_offset', 'end_offset', TOP_START, TOP_END]);
  });

  test('a slab has no end fields', () => {
    const { main, ends } = splitEndFields(slabFieldSpecs());
    expect(ends).toEqual([]);
    expect(main).toEqual(slabFieldSpecs());
  });
});

describe('top_attach note (#305)', () => {
  test('an element with top_attach shows a note in the Ends and top section', () => {
    const specs = elementFieldSpecs({ sweep_mode: 'perpendicular', top_attach: 'slab-roof' });
    const note = specs.find((s) => s.key === 'top_attach_note');
    expect(note.kind).toBe('note');
    expect(note.text).toContain('slab-roof');
    expect(splitEndFields(specs).ends).toContain(note);
    expect(elementFieldSpecs({ sweep_mode: 'perpendicular' }).some((s) => s.key === 'top_attach_note')).toBe(false);
  });
});
