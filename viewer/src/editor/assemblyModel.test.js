import { describe, it, expect } from 'vitest';
import Ajv from 'ajv';
import groupSchema from '../../../spec/schema/group.schema.json';
import {
  isAssembly, assembliesOf, parentAssembly, assemblyTree, leafParts, createProblem, addProblem, newAssembly,
  nextAssemblyId, withAssemblyCreated, withPartsAdded, withPartRemoved, withIdUnlisted, withAssemblyDissolved,
  withAssemblyField,
} from './assemblyModel.js';

const g = (id, children = [], ifcType = 'IfcElementAssembly') => ({
  $schema: 'oebf://schema/0.1/group', id, type: 'Group', description: id, ifc_type: ifcType, children,
});
const map = (...docs) => new Map(docs.map((d) => [d.id, d]));
const freeze = (o) => {
  if (o instanceof Map) o.forEach(freeze);
  else if (o && typeof o === 'object') { Object.values(o).forEach(freeze); Object.freeze(o); }
  return o;
};
const nested = () => freeze(map(g('roof', ['a', 'truss', 'd']), g('truss', ['b', 'c'])));
const allIds = (nodes) => nodes.flatMap((n) => [n.id, ...allIds(n.children ?? [])]);

describe('which groups are assemblies', () => {
  it('leaves out storeys, systems, containers and other documents', () => {
    expect(isAssembly(g('a'))).toBe(true);
    expect(isAssembly(g('a', [], 'IfcRoof'))).toBe(true);
    for (const t of ['IfcBuildingStorey', 'IfcSystem', 'IfcZone', 'IfcBuilding', 'IfcSite', 'IfcBridge']) {
      expect(isAssembly(g('a', [], t))).toBe(false);
    }
    expect(isAssembly(g('a'), new Set(['a']))).toBe(false);
    for (const doc of [null, undefined, {}]) expect(isAssembly(doc)).toBe(false);
  });
  it('keeps order', () => {
    const groups = map(g('s', [], 'IfcBuildingStorey'), g('z'), g('b'), g('a'));
    expect([...assembliesOf(groups, new Set(['b'])).keys()]).toEqual(['z', 'a']);
  });
});

describe('tree', () => {
  it('finds the first parent, ignoring a group listing itself', () => {
    const a = map(g('x', ['x', 'p']), g('y', ['p']));
    expect(parentAssembly(a, 'p')).toBe('x');
    expect(parentAssembly(a, 'x')).toBeNull();
  });
  it('nests, and gives a shared child to the first group', () => {
    expect(assemblyTree(nested())).toEqual([{ id: 'roof', children: [
      { id: 'a', assembly: false },
      { id: 'truss', assembly: true, children: [{ id: 'b', assembly: false }, { id: 'c', assembly: false }] },
      { id: 'd', assembly: false },
    ] }]);
    expect(assemblyTree(map(g('x', ['p', 'p']), g('y', ['p'])))).toEqual(
      [{ id: 'x', children: [{ id: 'p', assembly: false }] }, { id: 'y', children: [] }]);
  });
  it('shows every assembly once despite cycles', () => {
    const a = map(g('under', ['p']), g('x', ['y', 'under']), g('y', ['x']), g('self', ['self']));
    const tree = assemblyTree(a);
    expect(tree.map((n) => n.id)).toEqual(['self', 'x']);
    expect(allIds(tree).sort()).toEqual(['p', 'self', 'under', 'x', 'y']);
  });
  it('lists leaf parts once, cycle-safe', () => {
    expect(leafParts(nested(), 'roof')).toEqual(['a', 'b', 'c', 'd']);
    expect(leafParts(map(g('x', ['p', 'y']), g('y', ['x', 'p', 'q'])), 'x')).toEqual(['p', 'q']);
    expect(leafParts(nested(), 'none')).toEqual([]);
  });
});

describe('problems', () => {
  it('for creating', () => {
    expect(createProblem(nested(), [])).toMatch(/Select/);
    expect(createProblem(nested(), ['b', 'a'])).toMatch(/same assembly/);
    expect(createProblem(nested(), ['b', 'loose'])).toMatch(/same assembly/);
    expect(createProblem(nested(), ['b', 'c'])).toBeNull();
    expect(createProblem(nested(), ['loose', 'roof'])).toBeNull();
  });
  it('for adding', () => {
    expect(addProblem(nested(), 'truss', ['truss'])).toMatch(/itself/);
    expect(addProblem(nested(), 'truss', ['roof'])).toMatch(/nested/);
    expect(addProblem(nested(), 'truss', ['b', 'c'])).toMatch(/nothing to add/);
    expect(addProblem(nested(), 'truss', [])).toMatch(/nothing to add/);
    expect(addProblem(nested(), 'truss', ['b', 'a'])).toBeNull();
  });
});

describe('new assembly', () => {
  it('is schema-valid, with optional keys only when given', () => {
    const validate = new Ajv({ strict: false }).compile(groupSchema);
    const bare = newAssembly({ id: 'group-t', name: 'T', ifcType: 'IfcElementAssembly', children: ['a'] });
    expect(validate(bare)).toBe(true);
    expect(bare).toMatchObject({ description: 'T', name: 'T', properties: {} });
    expect(bare).not.toHaveProperty('ifc_predefined_type');
    expect(bare).not.toHaveProperty('parent_group_id');
    const full = newAssembly({ id: 'group-t', name: 'T', ifcType: 'IfcRoof', predefinedType: 'GABLE_ROOF', storeyId: 's', children: [] });
    expect(validate(full)).toBe(true);
    expect(full).toMatchObject({ ifc_predefined_type: 'GABLE_ROOF', parent_group_id: 's' });
  });
  it('gets a free id', () => {
    expect(nextAssemblyId([], 'Truss A!')).toBe('group-truss-a');
    expect(nextAssemblyId(['group-truss', 'group-truss-2'], 'Truss')).toBe('group-truss-3');
    expect(nextAssemblyId([], '--')).toBe('group-assembly');
  });
});

describe('creating', () => {
  it('takes the parts\' place in their parent, ordered after it and before child groups', () => {
    const groups = freeze(map(g('other'), g('roof', ['a', 'truss', 'b', 'sub']), g('truss', ['c']), g('sub'),
      g('sys', ['truss'], 'IfcSystem')));
    const model = freeze({ groups: ['other', 'roof', 'truss', 'sub', 'sys'] });
    const doc = g('new', ['sub', 'truss']);
    const out = withAssemblyCreated(model, groups, doc);
    expect([...out.changed.keys()]).toEqual(['new', 'roof']);
    expect(out.changed.get('roof').children).toEqual(['a', 'new', 'b']);
    expect(out.model.groups).toEqual(['other', 'roof', 'new', 'truss', 'sub', 'sys']);
  });
  it('appends when nothing is grouped', () => {
    const out = withAssemblyCreated(freeze({ groups: ['x'] }), freeze(map(g('x'))), g('new', ['a']));
    expect(out.model.groups).toEqual(['x', 'new']);
    expect([...out.changed.keys()]).toEqual(['new']);
    expect(withAssemblyCreated({}, new Map(), g('new', ['a'])).model.groups).toEqual(['new']);
  });
});

describe('adding and removing', () => {
  it('moves parts, keeping order, and leaves IFC groups alone', () => {
    const groups = freeze(map(g('x', ['a', 'b']), g('y', ['c']), g('sys', ['a'], 'IfcSystem')));
    const out = withPartsAdded(freeze({ groups: ['x', 'y', 'sys'] }), groups, 'y', ['c', 'a', 'a']);
    expect([...out.changed.keys()]).toEqual(['x', 'y']);
    expect(out.changed.get('x').children).toEqual(['b']);
    expect(out.changed.get('y').children).toEqual(['c', 'a']);
    expect(withPartsAdded({ groups: [] }, groups, 'y', ['c']).changed.size).toBe(0);
  });
  it('keeps parents before nested groups', () => {
    const groups = freeze(map(g('sub', ['subsub']), g('other'), g('subsub'), g('target'), g('last')));
    const model = freeze({ groups: ['sub', 'other', 'subsub', 'target', 'last'] });
    const out = withPartsAdded(model, groups, 'target', ['sub']);
    expect(out.model.groups).toEqual(['other', 'target', 'sub', 'subsub', 'last']);
  });
  it('removes from assemblies only, or from every group', () => {
    const groups = freeze(map(g('x', ['a', 'b']), g('sys', ['a'], 'IfcSystem'), g('y', ['b'])));
    expect([...withPartRemoved(groups, 'a').keys()]).toEqual(['x']);
    expect([...withIdUnlisted(groups, 'a').keys()]).toEqual(['x', 'sys']);
    expect(withIdUnlisted(groups, 'a').get('sys').children).toEqual([]);
  });
});

describe('dissolving', () => {
  it('puts nested parts in place in the parent and in systems', () => {
    const groups = freeze(map(g('roof', ['a', 'truss', 'd', 'b']), g('truss', ['b', 'c']), g('sys', ['truss', 'z'], 'IfcSystem')));
    const model = freeze({
      groups: ['roof', 'truss', 'sys'],
      hierarchy: { type: 'Project', children: [{ type: 'Storey', children: ['truss', 'a'] }] },
    });
    const out = withAssemblyDissolved(model, groups, 'truss');
    expect(out.changed.get('roof').children).toEqual(['a', 'b', 'c', 'd']);
    expect(out.changed.get('sys').children).toEqual(['b', 'c', 'z']);
    expect(out.changed.has('truss')).toBe(false);
    expect(out.model.groups).toEqual(['roof', 'sys']);
    expect(out.model.hierarchy.children[0].children).toEqual(['a']);
  });
  it('can leave no groups', () => {
    const out = withAssemblyDissolved({ groups: ['x'] }, map(g('x', ['a'])), 'x');
    expect(out.model).toEqual({ groups: [] });
    expect(out.changed.size).toBe(0);
  });
});

describe('fields', () => {
  const doc = freeze({ ...g('x'), name: 'Old', description: 'Old', ifc_predefined_type: 'TRUSS', parent_group_id: 's' });
  it('name carries a matching or empty description', () => {
    expect(withAssemblyField(doc, 'name', 'New')).toMatchObject({ name: 'New', description: 'New' });
    expect(withAssemblyField({ ...doc, description: 'Own' }, 'name', 'New').description).toBe('Own');
    expect(withAssemblyField({ ...doc, description: '' }, 'name', 'New').description).toBe('New');
    expect(withAssemblyField(doc, 'name', '  ')).toEqual(doc);
    expect(withAssemblyField(doc, 'description', 'D').description).toBe('D');
  });
  it('class change drops a predefined type it does not have', () => {
    expect(withAssemblyField(doc, 'ifc_type', 'IfcRoof', ['GABLE_ROOF'])).not.toHaveProperty('ifc_predefined_type');
    expect(withAssemblyField(doc, 'ifc_type', 'IfcBeam', ['TRUSS']).ifc_predefined_type).toBe('TRUSS');
  });
  it('empty values remove optional keys', () => {
    expect(withAssemblyField(doc, 'ifc_predefined_type', null)).not.toHaveProperty('ifc_predefined_type');
    expect(withAssemblyField(doc, 'parent_group_id', '')).not.toHaveProperty('parent_group_id');
    expect(withAssemblyField(doc, 'parent_group_id', 't').parent_group_id).toBe('t');
  });
});
