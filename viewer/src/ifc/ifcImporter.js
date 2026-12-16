/**
 * ifcImporter.js — Convert IFC STEP text to OEBF entities.
 *
 * Writes path, element, profile, slab, opening and storey group JSON files to the bundle via adapter.
 * Returns { projectName, elementIds, slabIds, openingIds, objectIds, symbolIds, spaceIds, storeys, materials, warnings }.
 *
 * Each IfcBuildingStorey becomes a storey group (groups/<id>.json, as the editor's storey manager writes them) and
 * each element, slab, door and window contained in it takes it as parent_group_id (#299).
 *
 * Elements are read with ifcShapes.js (#169, #181): a wall's path (its Axis, else the centreline of its footprint,
 * else of a faceted body's base, else its bounding box), thickness and height, its half-space clips (bounded or not,
 * an angled end keeping its angle) and its layer set, constituent set or material become a path and a band profile;
 * a beam or column swept from a section, along one or more segments, becomes a path and a profile of regions, each in
 * the material of its profile set entry. A slab extruded from an outline becomes a Slab with a closed boundary; an
 * opening voiding an imported wall (IfcRelVoidsElement), or a box a boolean cuts out of it, becomes an Opening; one
 * voiding an imported slab, or an upright solid a boolean cuts out of it, a slab opening with a closed plan outline
 * (#258), restored as written from OEBF_Bundle.Openings when an OEBF export recorded it. It is
 * tested against the IFC fixtures it shares with the Python importer (fixtures/ifc/, sharedFixtures.test.js). An
 * element whose shape cannot be read keeps the old fallback: a path from its first extrusion (else a 1 m stub) and the
 * placeholder profile. A door or window becomes an Object on its wall with a box Symbol of its own size, as in the
 * Python importer (#189). Each IfcSpace becomes a Space (spaces/<id>.json, #302) with a seed point inside its
 * footprint, on the storey that aggregates it; its boundary is not stored. Not read here: bodies the browser cannot mesh (non-faceted BREPs, swept disks).
 */

import { parseStep } from './stepParser.js';
import { topToJson } from '../geometry/wallTop.js';
import {
  makeReader, placementMatrix, bodyItems, sectionProfile, wallAxis, axisPath, clipPath, footprintAxis, meshAxis, meshPoints, boxAxis,
  slabOutline, bodyPoints, placeOnPath, openingRing, slabCutRings, area,
  layerProfile, constituentProfile, primaryMaterial, profileSetMaterials, layerFunction,
} from './ifcShapes.js';
import { authoringApplication, ArchicadExtras, isArchicad, description } from './archicadImport.js';
import { loadMapping, readPropertySets, oebfIdOf, PropertyRebuilder } from './ifcPsets.js';
import { seedInside, pointInRing } from './seedInside.js';

const IFC_TO_OEBF_TYPE = {
  IFCWALL:              'IfcWall',
  IFCWALLSTANDARDCASE: 'IfcWall',
  IFCSLAB:             'IfcSlab',
  IFCROOF:             'IfcRoof',
  IFCBEAM:             'IfcBeam',
  IFCCOLUMN:           'IfcColumn',
  IFCCOVERING:         'IfcCovering',   // only of type MEMBRANE: a membrane slab (#281)
};

// IFC class names in IFC casing, for provenance.ifc_class (the STEP parser upper-cases them)
const IFC_CASE = {
  IFCWALL: 'IfcWall', IFCWALLSTANDARDCASE: 'IfcWallStandardCase', IFCSLAB: 'IfcSlab', IFCROOF: 'IfcRoof',
  IFCBEAM: 'IfcBeam', IFCCOLUMN: 'IfcColumn', IFCCOVERING: 'IfcCovering', IFCOPENINGELEMENT: 'IfcOpeningElement',
  IFCDOOR: 'IfcDoor', IFCWINDOW: 'IfcWindow', IFCSPACE: 'IfcSpace', IFCBUILDINGELEMENTPROXY: 'IfcBuildingElementProxy',
};
const GLOBAL_ID = /^[0-9A-Za-z_$]{22}$/;

/** Where an entity came from (#287): format, file, then the product's GlobalId and class when it has them. `e` may be null (a boolean cut). */
function _provenance(sourceFile, e) {
  const p = { format: 'ifc', file: String(sourceFile) };
  if (sourceFile.application) p.application = sourceFile.application;   // the authoring application (#132)
  if (e && typeof e.attrs[0] === 'string' && GLOBAL_ID.test(e.attrs[0])) p.global_id = e.attrs[0];
  if (e && IFC_CASE[e.type]) p.ifc_class = IFC_CASE[e.type];
  return p;
}

const HOST_GAP = 0.05;   // how far a door or window that is in no opening may stand off its wall's face, metres
const SLAB_TYPES = new Set(['IFCSLAB', 'IFCROOF', 'IFCCOVERING']);

const PLACEHOLDER_PROFILE  = 'profile-imported-placeholder';
const PLACEHOLDER_MATERIAL = 'mat-imported';
const GREYS = ['#8a8a8a', '#b4b4b4', '#6e6e6e', '#c8c8c8'];

/**
 * Import an IFC file (as text) into the current bundle via adapter.
 *
 * @param {string} text  — IFC STEP file content
 * @param {object} adapter  — FsaAdapter or MemoryAdapter
 * @param {{sourceFile?: string}} [options]  — `sourceFile`: the IFC file's name, recorded in each entity's `provenance` (#287)
 * @returns {Promise<{projectName:string, elementIds:string[], slabIds:string[], openingIds:string[], objectIds:string[],
 *   symbolIds:string[], spaceIds:string[], storeys:{id:string, name:string, z_m:number}[], materials:object[], warnings:string[]}>}
 *   `storeys`: the file's storeys, lowest first, each written as groups/<id>.json (#299); `spaceIds`: the Spaces
 *   written (#302), for model.json spaces[]
 */
export async function importIfcText(text, adapter, { sourceFile: fileName = 'imported.ifc' } = {}) {
  const entities = parseStep(text);
  // the file name, carrying the authoring application the file names to every _provenance call (#132)
  const sourceFile = Object.assign(new String(fileName), { application: authoringApplication(entities) });
  const extras = new ArchicadExtras(entities);
  const reader = makeReader(entities);

  // Project name
  let projectName = 'Imported Project';
  for (const [, e] of entities) {
    if (e.type === 'IFCPROJECT' && typeof e.attrs[2] === 'string') {
      projectName = e.attrs[2];
      break;
    }
  }

  const elementIds = [];
  const slabIds    = [];
  const openingIds = [];
  const materials  = [];
  const warnings   = [];
  const seenMatIds = new Set();
  const addMaterial = (id, name) => {
    if (seenMatIds.has(id)) return;
    seenMatIds.add(id);
    materials.push({ id, type: 'Material', name, category: 'imported', colour_hex: '#888888', ifc_material_name: name, properties: {}, interactions: {} });
  };

  // Collect IfcMaterial entries
  for (const [, e] of entities) {
    if (e.type === 'IFCMATERIAL' && typeof e.attrs[0] === 'string' && e.attrs[0]) addMaterial(`mat-${_slugify(e.attrs[0])}`, e.attrs[0]);
  }

  const profiles = new Profiles(adapter);
  // property sets (#281): the OEBF id an export recorded, and the properties, mapped back through ifc/mapping.json
  const psets = readPropertySets(entities);
  const mapping = await loadMapping(adapter);
  const rebuilt = new PropertyRebuilder(mapping);
  const usedIds = new Set();
  // an Archicad file's proxies classified Wall, Slab, Beam, Column or Roof are read as that class (#312)
  const fromArchicad = isArchicad(entities, psets);
  // presentation layer and classification (#132): a property set value of the same name wins
  const properties = e => ({ imported_from_ifc: true, ...extras.properties(e, e.id), ...rebuilt.properties(psets.get(e.id)) });
  /** The entity's recorded OEBF id, unless this import or the bundle already has it (`dir`); else `fallback`. */
  const idFor = async (e, dir, fallback, label) => {
    const want = oebfIdOf(psets.get(e.id));
    let id = fallback;
    if (want && !usedIds.has(want)) {
      if (await _exists(adapter, `${dir}/${want}.json`)) warnings.push(`${label}: ${dir}/${want}.json is already in the bundle; imported as ${fallback}`);
      else id = want;
    }
    usedIds.add(id);
    return id;
  };
  // storeys (#299): groups/<id>.json for each, and the storey each product is contained in
  const spatial = storeyContainment(reader);
  const storeys = await _writeStoreys(adapter, spatial.storeys);
  const storeyIdOf = (e) => storeys.byEntity.get(spatial.storeyOf(e.id)) ?? '';
  const walls = new Map();   // IFC entity id -> {elemId, path segments}, for openings
  const slabs = new Map();   // IFC entity id -> {slabId, name}, for slab openings (#258)
  const slabCuts = [];       // [{slabId, rings}] upright solids a boolean cut out of a slab (#258)
  const cuts = [];           // [{elemId, boxes}] solids a boolean cut out of a wall

  // Process elements
  for (const [, e] of entities) {
    // the STEP class the product is read as: its own, or for an Archicad proxy the one its classification names
    const kind = IFC_TO_OEBF_TYPE[e.type] ? e.type : (fromArchicad ? extras.proxyType(e, e.id) : null);
    const oebfType = IFC_TO_OEBF_TYPE[kind];
    if (!oebfType) continue;
    // an IfcCovering is read only when it is a membrane, as both exporters write a membrane slab (#127)
    const membrane = kind === 'IFCCOVERING';
    if (membrane && e.attrs[8]?.value !== 'MEMBRANE') continue;

    const globalId = typeof e.attrs[0] === 'string' ? e.attrs[0] : _makeId();
    const name     = description(e, psets.get(e.id), e.type);   // Name, else the Archicad Element ID (#312)
    const label    = `${e.type} ${name}`;

    // IFC Representation is at attr index 6 for IfcElement subtypes
    const repRef = e.attrs[6] || e.attrs[5];

    const baseId = `imp-${_slugify(globalId).slice(0, 22)}`;
    const elemId = await idFor(e, SLAB_TYPES.has(kind) ? 'slabs' : 'elements', baseId, label);
    // a recorded id may meet a path of the bundle's; the GlobalId one replaces its own earlier import, as before
    const pathId = elemId === baseId ? `path-${baseId}` : await _freePathId(adapter, `path-${elemId}`, usedIds);

    if (SLAB_TYPES.has(kind)) {
      let outline = null;
      try {
        const items = bodyItems(reader, e);
        outline = slabOutline(reader, e, items);
        const rings = outline ? slabCutRings(reader, items) : [];
        if (rings.length) slabCuts.push({ slabId: elemId, rings });
      } catch (err) { warnings.push(`${label}: ${err.message}`); }
      if (outline) {
        const pts = outline.points.map(p => [p[0], p[1], 0]);
        await _writePath(adapter, pathId, name, pts.map((a, i) => ({ type: 'line', start: a, end: pts[(i + 1) % pts.length] })), true);
      } else {
        await _writePath(adapter, pathId, name, null, false, _extractPathSegment(entities, repRef));
      }
      await adapter.writeJson(`slabs/${elemId}.json`, {
        $schema:          'oebf://schema/0.1/slab',
        id:               elemId,
        type:             'Slab',
        description:      name,
        ifc_type:         membrane ? 'IfcSlab' : oebfType,
        ...(membrane ? { function: 'membrane' } : {}),
        boundary_path_id: pathId,
        thickness_m:      outline ? _r4(outline.thickness) : 0.2,
        material_id:      outline ? _slabMaterial(reader, e, addMaterial) : '',
        ...(outline ? { elevation_m: _r4(outline.elevation) } : {}),
        parent_group_id:  storeyIdOf(e),
        properties:       properties(e),
        provenance:       _provenance(sourceFile, e),
      });
      slabIds.push(elemId);
      slabs.set(e.id, { slabId: elemId, name });
      continue;
    }

    let shape = null;
    try { shape = _elementShape(reader, e, warnings, label); } catch (err) { warnings.push(`${label}: ${err.message}`); }
    let segments, profileId;
    const caps = { cap_start: 'flat', cap_end: 'flat' };
    if (shape?.regions) {
      segments = shape.segments;
      profileId = await profiles.region(reader, e, shape, addMaterial);
    } else if (shape) {
      const clipped = clipPath(reader, shape.items, shape.segments, shape.height, shape.thickness);
      for (const note of clipped.notes) warnings.push(`${label}: ${note}`);
      segments = clipped.segments;
      for (const end of ['start', 'end']) {
        if (end in clipped.angles) { caps[`cap_${end}`] = 'angled'; caps[`cap_${end}_angle_deg`] = clipped.angles[end]; }
      }
      if (clipped.boxes.length) cuts.push({ elemId, boxes: clipped.boxes });
      if (clipped.tops?.length) {   // sloping clips across the top (#187)
        const straight = segments.length === 1 && segments[0].type === 'line';
        caps.top = topToJson(clipped.tops, segments[0].start, segments.at(-1).end, straight);
      }
      profileId = await profiles.band(reader, e, shape.thickness, clipped.height, addMaterial, shape.centred);
    }
    if (!profileId) profileId = await profiles.placeholder(addMaterial);

    // a wall whose axis comes back to where it began is a loop (#190)
    const loop = !!segments && !shape?.regions && segments.length >= 2 && Math.hypot(...segments[0].start.map((v, k) => v - segments.at(-1).end[k])) < 1e-4;
    if (segments) await _writePath(adapter, pathId, name, segments, loop);
    else await _writePath(adapter, pathId, name, null, false, _extractPathSegment(entities, repRef));
    await adapter.writeJson(`elements/${elemId}.json`, {
      $schema:        'oebf://schema/0.1/element',
      id:             elemId,
      type:           'Element',
      description:    name,
      ifc_type:       oebfType,
      path_id:        pathId,
      profile_id:     profileId,
      sweep_mode:     'perpendicular',
      ...caps,
      start_offset:   0.0,
      end_offset:     0.0,
      parent_group_id: storeyIdOf(e),
      properties:     properties(e),
      provenance:     _provenance(sourceFile, e),
    });
    elementIds.push(elemId);
    if (segments) walls.set(e.id, { elemId, pathId, segments, name, thickness: shape?.thickness ?? 0.2, storeyId: storeyIdOf(e) });
  }

  const objectIds = [], symbolIds = [];
  const bundle = _bundleProps(entities, psets, warnings);
  await _importOpenings(reader, adapter, walls, cuts, openingIds, warnings, objectIds, symbolIds,
    { idFor, properties, sourceFile, slabs, slabCuts, bundle, usedIds, storeyIdOf });
  const spaceIds = await _importSpaces(reader, adapter, warnings, { psets, sourceFile, usedIds, storeyIdOf, storeys: storeys.list });
  // properties from other tools' sets go back to the same sets on export (as ifc_importer writes ifc/mapping.json)
  if (Object.keys(rebuilt.added).length) {
    await adapter.writeJson('ifc/mapping.json', { ...mapping, property_sets: { ...mapping.property_sets, ...rebuilt.added } });
  }
  return { projectName, elementIds, slabIds, openingIds, objectIds, symbolIds, spaceIds, storeys: storeys.list, materials, warnings };
}

/**
 * The (name, number) of an IfcSpace, as ifc_importer._space_names: an OEBF export (OEBF_Element.OebfId set) writes the
 * room name in Name and the number in LongName; other tools follow the IFC convention of the number in Name and the
 * room name in LongName. No LongName: Name is the name, and there is no number.
 */
export function spaceNames(e, oebfId) {
  const text = (v) => (typeof v === 'string' ? v.trim() : '');
  const name = text(e.attrs[2]), longName = text(e.attrs[7]);
  if (oebfId) return [name || longName || 'Space', longName || null];
  if (longName) return [longName, name && name !== longName ? name : null];
  return [name || 'Space', null];
}

/**
 * Each IfcSpace as a Space (#302, as ifc_importer._import_spaces): spaces/<id>.json with the room's name and number,
 * the storey that aggregates (or contains) it, and a seed point inside its footprint (seedInside.js). The boundary is
 * not stored: readers derive it from the walls. The id is the recorded OEBF id, else `space-<name>`, made unique in
 * this import and against the bundle's spaces. A space whose footprint cannot be read is skipped with a warning; so is
 * one in no storey when the file has none (else it takes the lowest storey). Returns the space ids written.
 */
async function _importSpaces(reader, adapter, warnings, { psets, sourceFile, usedIds, storeyIdOf, storeys }) {
  const out = [];
  for (const [, e] of reader.entities) {
    if (e.type !== 'IFCSPACE') continue;
    const sets = psets.get(e.id);
    const oebfId = oebfIdOf(sets);
    const [name, number] = spaceNames(e, oebfId);
    const label = `IfcSpace ${typeof e.attrs[2] === 'string' && e.attrs[2] ? e.attrs[2] : `#${e.id}`}`;
    let ring = null;
    try { ring = e.attrs[6] ? openingRing(reader, e) : null; } catch { /* skipped below */ }
    const seed = ring ? seedInside(ring) : null;
    if (!seed) {
      warnings.push(`skipped ${label}: its footprint could not be read, so it has no seed point`);
      continue;
    }
    let [sx, sy] = [_r4(seed[0]), _r4(seed[1])];
    if (!pointInRing([sx, sy], ring)) [sx, sy] = seed;   // rounding to 0.1 mm must not move it out
    const storeyId = storeyIdOf(e) || storeys[0]?.id;
    if (!storeyId) {
      warnings.push(`skipped ${label}: it is in no storey`);
      continue;
    }
    const base = oebfId ?? `space-${_slugify(name) || _slugify(typeof e.attrs[0] === 'string' ? e.attrs[0] : _makeId())}`;
    let id = base;
    for (let n = 2; usedIds.has(id) || await _exists(adapter, `spaces/${id}.json`); n++) id = `${base}-${n}`;
    usedIds.add(id);
    const props = {};
    for (const [k, v] of Object.entries(sets?.OEBF_Properties ?? {})) {
      if (k !== 'id' && ['string', 'number', 'boolean'].includes(typeof v)) props[k] = v;
    }
    if (number !== null) props.number = number;
    const doc = { $schema: 'oebf://schema/0.1/space', id, type: 'Space', name, storey_id: storeyId, seed: { x: sx, y: sy } };
    if (typeof e.attrs[3] === 'string' && e.attrs[3]) doc.description = e.attrs[3];
    if (Object.keys(props).length) doc.properties = props;
    doc.provenance = _provenance(sourceFile, e);
    await adapter.writeJson(`spaces/${id}.json`, doc);
    out.push(id);
  }
  return out;
}

/**
 * The file's storeys and what each product is contained in (#299, as ifc_importer): `storeys` is
 * [{entity, name, z_m}] lowest first (stable), z_m the world Z of the storey's placement, else its Elevation, else 0;
 * `storeyOf(entityId)` is the IFC id of the storey a product is in, or null. A product goes up its
 * IfcRelContainedInSpatialStructure, then up IfcRelAggregates (an IfcSpace to its storey, a slab in an IfcRoof to
 * the roof's storey) to the nearest IfcBuildingStorey.
 */
export function storeyContainment(reader) {
  const contained = new Map(), parentOf = new Map();
  const storeys = [];
  for (const [, e] of reader.entities) {
    if (e.type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE' && e.attrs[5]?.type === 'ref') {
      for (const r of e.attrs[4] ?? []) if (r?.type === 'ref' && !contained.has(r.id)) contained.set(r.id, e.attrs[5].id);
    } else if (e.type === 'IFCRELAGGREGATES' && e.attrs[4]?.type === 'ref') {
      for (const r of e.attrs[5] ?? []) if (r?.type === 'ref' && !parentOf.has(r.id)) parentOf.set(r.id, e.attrs[4].id);
    } else if (e.type === 'IFCBUILDINGSTOREY') {
      const name = typeof e.attrs[2] === 'string' && e.attrs[2].trim() ? e.attrs[2].trim() : 'Storey';
      let z = 0;
      if (reader.get(e.attrs[5])?.type === 'IFCLOCALPLACEMENT') z = placementMatrix(reader, e.attrs[5])[2][3];
      else if (typeof e.attrs[9] === 'number') z = e.attrs[9] * reader.scale;
      storeys.push({ entity: e, name, z_m: _r4(z) });
    }
  }
  storeys.sort((a, b) => a.z_m - b.z_m);
  const memo = new Map();
  const up = (id, seen) => {
    if (id == null || seen.has(id)) return null;
    seen.add(id);
    if (reader.entities.get(id)?.type === 'IFCBUILDINGSTOREY') return id;
    return up(contained.get(id), seen) ?? up(parentOf.get(id), seen);
  };
  const storeyOf = (id) => {
    if (!memo.has(id)) { const seen = new Set([id]); memo.set(id, up(contained.get(id), seen) ?? up(parentOf.get(id), seen)); }
    return memo.get(id);
  };
  return { storeys, storeyOf };
}

/**
 * Write each storey as groups/<id>.json (`storey-<name>`, as storeyManager._writeStorey); a storey group the bundle
 * already has with the same name and elevation (to 1 mm) is reused, so importing a file again does not repeat its
 * storeys; another file of that id moves the new one to `-2`, `-3`... Returns {list: [{id, name, z_m}], byEntity}.
 */
async function _writeStoreys(adapter, storeys) {
  const list = [], byEntity = new Map(), taken = new Set();
  for (const s of storeys) {
    const base = `storey-${_slugify(s.name) || 'unnamed'}`;
    let id = base;
    for (let n = 2; ; n++) {
      if (!taken.has(id)) {
        let g = null;
        try { g = await adapter.readJson(`groups/${id}.json`); } catch { /* free */ }
        if (!g) {
          await adapter.writeJson(`groups/${id}.json`, {
            $schema: 'oebf://schema/0.1/group', id, type: 'Group', description: s.name, ifc_type: 'IfcBuildingStorey', name: s.name, z_m: s.z_m,
          });
          break;
        }
        const z = g.z_m ?? g.elevation_m;
        if (g.ifc_type === 'IfcBuildingStorey' && (g.name ?? g.description) === s.name && typeof z === 'number' && Math.abs(z - s.z_m) <= 0.001) break;
      }
      id = `${base}-${n}`;
    }
    taken.add(id);
    byEntity.set(s.entity.id, id);
    list.push({ id, name: s.name, z_m: s.z_m });
  }
  return { list, byEntity };
}

/**
 * Openings: each IfcRelVoidsElement whose wall was imported, placed along the wall's path from the opening's box
 * (the filler's class, a door or window, is kept as its ifc_type), and each box a boolean cut out of a wall.
 */
async function _importOpenings(reader, adapter, walls, cuts, openingIds, warnings, objectIds = [], symbolIds = [], ctx) {
  const fillers = new Map();   // opening entity id -> IFC class of what fills it
  const fillerEntities = new Map();   // opening entity id -> the doors and windows that fill it
  const symbols = new Map();   // size key -> symbol id
  const placedFillers = new Set();
  for (const [, e] of reader.entities) {
    if (e.type !== 'IFCRELFILLSELEMENT') continue;
    const filler = reader.get(e.attrs[5]);
    if (filler && (filler.type === 'IFCDOOR' || filler.type === 'IFCWINDOW')) {
      fillers.set(e.attrs[4]?.id, filler.type === 'IFCDOOR' ? 'IfcDoor' : 'IfcWindow');
      fillerEntities.set(e.attrs[4]?.id, [...(fillerEntities.get(e.attrs[4]?.id) ?? []), filler]);
    }
  }
  const write = async (id, name, wall, placed, ifcType, product) => {
    const doc = {
      $schema: 'oebf://schema/0.1/opening', id, type: 'Opening', description: name || 'Opening',
      host_element_id: wall.elemId, path_id: wall.pathId,
      path_position: _r4(placed.position), width_m: _r4(placed.width), height_m: _r4(placed.height), sill_height_m: _r4(Math.max(placed.sill, 0)),
    };
    if (ifcType) doc.ifc_type = ifcType;
    doc.provenance = _provenance(ctx.sourceFile, product);
    await adapter.writeJson(`openings/${id}.json`, doc);
    openingIds.push(id);
  };
  for (const [, e] of reader.entities) {
    if (e.type !== 'IFCRELVOIDSELEMENT') continue;
    const slab = ctx.slabs?.get(e.attrs[4]?.id);
    const voiding = reader.get(e.attrs[5]);
    if (slab && voiding) {
      for (const filler of fillerEntities.get(voiding.id) ?? []) {
        warnings.push(`${filler.type} ${typeof filler.attrs[2] === 'string' ? filler.attrs[2] : ''} fills an opening in slab ${slab.slabId}; doors and windows in slabs are not imported yet`);
        placedFillers.add(filler.id);
      }
      await _importSlabVoid(reader, adapter, voiding, slab, fillers.get(voiding.id), openingIds, warnings, ctx);
      continue;
    }
    const wall = walls.get(e.attrs[4]?.id);
    const opening = voiding;
    if (!wall || !opening) continue;
    const label = typeof opening.attrs[2] === 'string' ? opening.attrs[2] : null;
    let placed = null;
    try { const pts = bodyPoints(reader, opening); placed = pts && placeOnPath(pts, wall.segments); } catch { /* skipped below */ }
    if (!placed || placed.width < 1e-3 || placed.height < 1e-3) {
      warnings.push(`skipped opening ${label ?? opening.attrs[0]}: its shape is not a box the importer can place`);
      continue;
    }
    const baseId = `opening-${_slugify(typeof opening.attrs[0] === 'string' ? opening.attrs[0] : _makeId())}`;
    const id = await ctx.idFor(opening, 'openings', baseId, `IFCOPENINGELEMENT ${label ?? ''}`);
    await write(id, label, wall, placed, fillers.get(opening.id), opening);
    for (const filler of fillerEntities.get(opening.id) ?? []) {
      if (await _writeFiller(reader, adapter, filler, id, placed, wall, symbols, objectIds, symbolIds, ctx)) placedFillers.add(filler.id);
    }
  }
  for (const { elemId, boxes } of cuts) {
    const wall = [...walls.values()].find(w => w.elemId === elemId);
    for (const [n, pts] of boxes.entries()) {
      const placed = placeOnPath(pts, wall.segments);
      if (!placed || placed.width < 1e-3 || placed.height < 1e-3 || placed.gap > 1e-3) {
        warnings.push(`skipped a cut in ${elemId}: it is not a box on the wall the importer can place`);
        continue;
      }
      await write(`opening-${elemId}-cut-${n + 1}`.slice(0, 120), `Cut ${n + 1} in ${wall.name}`, wall, placed, null);
    }
  }
  for (const { slabId, rings } of ctx.slabCuts ?? []) {
    for (const [n, ring] of rings.entries()) {
      const id = `opening-${slabId}-cut-${n + 1}`.slice(0, 120);
      ctx.usedIds?.add(id);
      await _writeSlabOpening(adapter, id, `Cut ${n + 1} in slab ${slabId}`, slabId, ring, null, _provenance(ctx.sourceFile, null));
      openingIds.push(id);
    }
  }
  // a door or window that is in no opening is hung on the wall it stands in, without an opening
  for (const [, filler] of reader.entities) {
    if ((filler.type !== 'IFCDOOR' && filler.type !== 'IFCWINDOW') || placedFillers.has(filler.id)) continue;
    let host = null;
    try {
      const pts = bodyPoints(reader, filler);
      for (const wall of walls.values()) {
        const placed = pts && placeOnPath(pts, wall.segments);
        if (!placed || placed.width < 1e-3 || placed.height < 1e-3 || placed.gap > HOST_GAP) continue;
        if (placed.offset > wall.thickness / 2 + HOST_GAP) continue;
        if (!host || placed.offset < host.placed.offset) host = { wall, placed };
      }
    } catch { /* no host below */ }
    if (!host) {
      warnings.push(`skipped ${filler.type} ${typeof filler.attrs[2] === 'string' ? filler.attrs[2] : ''}: it is in no opening and stands in no imported wall, so it has no host`);
      continue;
    }
    await _writeFiller(reader, adapter, filler, null, host.placed, host.wall, symbols, objectIds, symbolIds, ctx);
  }
}

const SLUG = /^[a-z0-9][a-z0-9-]*$/;

/**
 * The project's OEBF_Bundle set decoded (#106): { key: parsed JSON } for the keys the browser reads (Openings and
 * Paths, #258); a key that is not valid JSON is left out with a warning.
 */
function _bundleProps(entities, psets, warnings) {
  const project = [...entities.values()].find(e => e.type === 'IFCPROJECT');
  const props = (project && psets.get(project.id)?.OEBF_Bundle) ?? {};
  const out = {};
  for (const key of ['Openings', 'Paths']) {
    if (typeof props[key] !== 'string' || !props[key]) continue;
    try { out[key] = JSON.parse(props[key]); } catch { warnings.push(`OEBF_Bundle.${key} is not valid JSON; ignored`); }
  }
  return out;
}

/**
 * An IfcRelVoidsElement whose host was imported as a Slab (#258, as ifc_importer._import_slab_void): the slab opening
 * an OEBF export recorded in OEBF_Bundle when it is there for this slab, else one read from the opening's shape (its
 * first upright extruded solid, else the plan hull of its body). Skipped with a warning when neither can be read.
 */
async function _importSlabVoid(reader, adapter, opening, slab, fillerClass, openingIds, warnings, ctx) {
  const label = typeof opening.attrs[2] === 'string' ? opening.attrs[2] : null;
  const baseId = `opening-${_slugify(typeof opening.attrs[0] === 'string' ? opening.attrs[0] : _makeId())}`;
  const id = await ctx.idFor(opening, 'openings', baseId, `IFCOPENINGELEMENT ${label ?? ''}`);
  const provenance = _provenance(ctx.sourceFile, opening);
  const doc = ctx.bundle?.Openings?.[id];
  const path = doc && ctx.bundle?.Paths?.[doc.boundary_path_id];
  if (doc?.id === id && doc.host_element_id === slab.slabId && path && SLUG.test(String(path.id ?? '')) && path.id === doc.boundary_path_id) {
    await adapter.writeJson(`paths/${path.id}.json`, path);
    await adapter.writeJson(`openings/${id}.json`, { ...doc, provenance });
    openingIds.push(id);
    return;
  }
  let ring = null;
  try { ring = openingRing(reader, opening); } catch { /* warned below */ }
  if (!ring) {
    warnings.push(`skipped opening ${label ?? opening.attrs[0]} in slab ${slab.slabId}: its plan outline cannot be read`);
    return;
  }
  await _writeSlabOpening(adapter, id, label, slab.slabId, ring, fillerClass, provenance);
  openingIds.push(id);
}

/** A slab opening and its closed boundary path, `ring` in world plan metres, written anticlockwise (as ifc_importer._write_slab_opening). */
async function _writeSlabOpening(adapter, id, name, slabId, ring, ifcType, provenance) {
  if (area(ring) < 0) ring = [...ring].reverse();
  const pathId = `path-${id}`.slice(0, 128);
  await adapter.writeJson(`paths/${pathId}.json`, {
    $schema: 'oebf://schema/0.1/path', id: pathId, type: 'Path', description: `Imported outline of ${name || id}`, closed: true,
    segments: ring.map((a, i) => ({ type: 'line', start: _pt(a), end: _pt(ring[(i + 1) % ring.length]) })),
    tags: ['imported', 'opening'],
  });
  const doc = { $schema: 'oebf://schema/0.1/opening', id, type: 'Opening', description: name || 'Opening', host_element_id: slabId, boundary_path_id: pathId };
  if (ifcType) doc.ifc_type = ifcType;
  if (provenance) doc.provenance = provenance;
  await adapter.writeJson(`openings/${id}.json`, doc);
}

/**
 * A door or window as an Object on its wall, with a box Symbol of its own size (as the Python importer's
 * _import_filler). Without an opening, `box` is where the filler itself stands and its height above the path is kept.
 * Returns true when written.
 */
async function _writeFiller(reader, adapter, filler, openingId, box, wall, symbols, objectIds, symbolIds, ctx) {
  let own = null;
  try { const pts = bodyPoints(reader, filler); own = pts && placeOnPath(pts, wall.segments); } catch { /* the sizes below */ }
  const attr = (n) => (typeof filler.attrs[n] === 'number' ? filler.attrs[n] * (reader.scale ?? 1) : 0);
  const width = own?.width || attr(9) || box.width;
  const height = own?.height || attr(8) || box.height;
  const depth = own?.depth || 0.1;
  const ifcClass = filler.type === 'IFCDOOR' ? 'IfcDoor' : 'IfcWindow';
  const rawPre = typeof filler.attrs[10] === 'string' ? filler.attrs[10] : '';
  const predefined = rawPre && rawPre !== 'NOTDEFINED' ? rawPre : null;
  const mm = (v) => Math.round(v * 1000);
  const key = [ifcClass, predefined, mm(width), mm(depth), mm(height)].join('|');
  if (!symbols.has(key)) {
    const kind = ifcClass === 'IfcDoor' ? 'door' : 'window';
    let symbolId = `symbol-imported-${kind}-${mm(width)}x${mm(height)}`;
    if ([...symbols.values()].includes(symbolId)) symbolId += `-${mm(depth)}`;
    symbols.set(key, symbolId);
    await adapter.writeJson(`symbols/${symbolId}.json`, {
      $schema: 'oebf://schema/0.1/symbol', id: symbolId, type: 'Symbol',
      description: `Imported ${kind}, ${mm(width)} x ${mm(height)} mm`,
      ifc_type: ifcClass, parameters: { width_m: _r4(width), depth_m: _r4(depth), height_m: _r4(height) },
      geometry_definition: 'box',
      ...(predefined ? { ifc_predefined_type: predefined } : {}),
    });
    symbolIds.push(symbolId);
  }
  const name = typeof filler.attrs[2] === 'string' && filler.attrs[2] ? filler.attrs[2] : ifcClass;
  const baseObjectId = `object-${_slugify(typeof filler.attrs[0] === 'string' ? filler.attrs[0] : _makeId())}`;
  const objectId = await ctx.idFor(filler, 'objects', baseObjectId, `${filler.type} ${name}`);
  await adapter.writeJson(`objects/${objectId}.json`, {
    $schema: 'oebf://schema/0.1/object', id: objectId, type: 'Object',
    description: name, ifc_type: ifcClass,
    symbol_id: symbols.get(key), host_element_id: wall.elemId, path_id: wall.pathId,
    path_position: _r4(box.position + box.width / 2),
    ...(openingId ? { opening_id: openingId } : { base_height_m: _r4(Math.max(box.sill, 0)) }),
    parameter_overrides: {}, parent_group_id: ctx.storeyIdOf?.(filler) || wall.storeyId || '',
    properties: ctx.properties(filler),
    provenance: _provenance(ctx.sourceFile, filler),
  });
  objectIds.push(objectId);
  return true;
}

/** A slab has one material: its thickest layer's, else its single material, else the placeholder. */
function _slabMaterial(reader, product, addMaterial) {
  const lp = layerProfile(reader, product);
  const name = lp ? lp.layers.reduce((a, b) => (b.thickness > a.thickness ? b : a)).material_name : primaryMaterial(reader, product);
  if (name && _slugify(name)) return _materialId(name, addMaterial);
  addMaterial(PLACEHOLDER_MATERIAL, 'Imported (placeholder)');
  return PLACEHOLDER_MATERIAL;
}

/**
 * How the element is swept (as the Python importer's _element_shape): {segments, regions, sources, note} for a
 * section, else {segments, thickness, height, items, centred} for a wall; null when the shape cannot be read.
 */
function _elementShape(reader, product, warnings, label) {
  const items = bodyItems(reader, product);
  const section = sectionProfile(reader, product, items);
  if (section?.regions.length) return section;
  const axis = wallAxis(reader, items);
  const drawn = axisPath(reader, product);
  const footprint = axis ? null : footprintAxis(reader, items);
  let thickness = (axis ?? footprint)?.thickness ?? null;
  let height = (axis ?? footprint)?.height ?? null;
  let segments = drawn ?? (axis ? (axis.segments ?? [{ type: 'line', start: axis.start, end: axis.end }]) : null) ?? footprint?.segments ?? null;
  // a path read from the middle of the body is the wall's centreline, so its build-up is centred on it
  let centred = !drawn && (!!axis?.upright || (!axis && segments != null));
  const solids = items.filter(i => i.item.type === 'IFCEXTRUDEDAREASOLID');
  if (items.length && (segments == null || (thickness == null && !solids.length))) {
    const outline = segments == null ? meshAxis(reader, items) : null;
    if (outline) {
      ({ segments, thickness, height } = outline);
      centred = true;
      warnings.push(`${label}: its body (${items[0].item.type}) was read from the outline of its base`);
    } else {
      const points = meshPoints(reader, items);
      const box = points ? boxAxis(points) : null;
      if (box) {
        if (segments == null) {
          segments = [{ type: 'line', start: box.start, end: box.end }];
          centred = true;
          warnings.push(`${label}: its body (${items[0].item.type}) was read as its plan bounding box`);
        }
        thickness = thickness ?? box.thickness;
        height = height ?? box.height;
      }
    }
  }
  if (!segments) {
    if (items.length) {
      const needsEngine = items.some(i => /^IFC(ADVANCEDBREP|SWEPTDISKSOLID|BOOLEANRESULT|CSGSOLID)/.test(i.item.type));
      warnings.push(`${label}: its shape (${items[0].item.type}) could not be read; it was given a placeholder path`
        + (needsEngine ? ' (curved and swept bodies need a geometry engine, which the browser lacks: import the file with the Python tool, uv run oebf ifc-import)' : ''));
    }
    return null;
  }
  return { segments, thickness, height, items, centred };
}

/** Write a path of segments ({type, start, end, mid?}, [x, y, z]), or of one ready-made segment `raw`. */
async function _writePath(adapter, pathId, name, segments, closed = false, raw = null) {
  await adapter.writeJson(`paths/${pathId}.json`, {
    $schema:     'oebf://schema/0.1/path',
    id:          pathId,
    type:        'Path',
    description: `Imported ${closed ? 'boundary' : 'path'} for ${name}`,
    closed,
    segments:    raw ? [raw] : segments.map(s => ({ type: s.type, start: _pt(s.start), ...(s.mid ? { mid: _pt(s.mid) } : {}), end: _pt(s.end) })),
    tags:        ['imported'],
  });
}

/** The profiles an import writes, shared between elements of the same build-up; ids never overwrite the bundle's. */
class Profiles {
  constructor(adapter) {
    this.adapter = adapter;
    this.bySignature = new Map();
    this.written = new Set();
  }

  async _free(base) {
    for (let n = 1; ; n++) {
      const id = n === 1 ? base : `${base}-${n}`;
      if (this.written.has(id)) continue;
      let exists = false;
      try { await this.adapter.readJson(`profiles/${id}.json`); exists = true; } catch { /* free */ }
      if (!exists) return id;
    }
  }

  async _write(id, doc, svg) {
    this.written.add(id);
    await this.adapter.writeJson(`profiles/${id}.json`, doc);
    if (typeof this.adapter.writeRaw === 'function') await this.adapter.writeRaw(`profiles/${id}.svg`, svg);
  }

  /**
   * A band profile from the layer set, else one layer of the element's material, else the placeholder material.
   * `centred`: the path is the wall's middle, so the build-up is centred on it whatever the layer set's offset says.
   */
  async band(reader, product, thickness, height, addMaterial, centred = false) {
    let lp = layerProfile(reader, product) ?? constituentProfile(reader, product, thickness);
    if (lp && centred) lp = { ...lp, origin: null };
    if (!lp && thickness) {
      const name = primaryMaterial(reader, product);
      lp = { name: name ?? 'unknown-material', origin: null, layers: [{ name: name ?? 'Imported', material_name: name ?? 'Imported', thickness: _r6(thickness) }] };
      if (!name) addMaterial(PLACEHOLDER_MATERIAL, 'Imported (placeholder)');
    }
    if (!lp) return null;
    height = height > 0 ? Math.round(height * 1e4) / 1e4 : null;
    const width = _r6(lp.layers.reduce((s, l) => s + l.thickness, 0));
    const originX = _r6(lp.origin == null ? width / 2 : Math.min(Math.max(lp.origin, 0), width));
    const sig = 'band|' + lp.layers.map(l => `${_slugify(l.material_name)}:${l.thickness}`).join('|') + `|o${originX}` + (height ? `|h${height}` : '');
    if (this.bySignature.has(sig)) return this.bySignature.get(sig);
    const id = await this._free(`profile-imported-${_slugify(lp.name) || _slugify(lp.layers[0].material_name) || 'layers'}`);
    this.bySignature.set(sig, id);
    const doc = {
      $schema: 'oebf://schema/0.1/profile', id, type: 'Profile',
      description: `Rebuilt from the IFC material layer set${lp.name ? ` '${lp.name}'` : ''}`,
      svg_file: `profiles/${id}.svg`, width, origin: { x: originX, y: 0 }, alignment: 'center',
      assembly: lp.layers.map((l, i) => ({
        layer: i + 1, name: l.name, material_id: _materialId(l.material_name, addMaterial), thickness: l.thickness,
        function: layerFunction(`${l.name} ${l.material_name}`),
      })),
    };
    if (height) doc.height_limit_m = height;
    const tall = height ?? 2.7;
    let x = 0;
    const rects = lp.layers.map((l, i) => {
      const r = `<rect x="${_r6(x)}" y="0" width="${l.thickness}" height="${tall}" fill="${GREYS[i % GREYS.length]}" stroke="#333" stroke-width="0.003"/>`;
      x += l.thickness;
      return r;
    });
    await this._write(id, doc, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${tall}">\n  ${rects.join('\n  ')}\n</svg>\n`);
    return id;
  }

  /** A profile of regions (a section), each region in the material of its profile set entry or the element's. */
  async region(reader, product, shape, addMaterial) {
    const fallback = primaryMaterial(reader, product);
    const bySource = profileSetMaterials(reader, product);
    const mats = shape.regions.map((_, i) => {
      const got = bySource.get(shape.sources?.[i]);
      const name = got?.material ?? fallback;
      return { id: name ? _materialId(name, addMaterial) : PLACEHOLDER_MATERIAL, name: name ?? 'Imported', label: got?.name ?? null };
    });
    if (mats.some(m => m.id === PLACEHOLDER_MATERIAL)) addMaterial(PLACEHOLDER_MATERIAL, 'Imported (placeholder)');
    const sig = 'region|' + mats.map(m => m.id).join('|') + '|' + shape.regions.map(r => r.map(([x, y]) => `${x.toFixed(4)}:${y.toFixed(4)}`).join(',')).join(';');
    if (this.bySignature.has(sig)) return this.bySignature.get(sig);
    const label = _slugify(typeof product.attrs[2] === 'string' ? product.attrs[2] : '') || _slugify(product.type.slice(3));
    const id = await this._free(`profile-imported-section-${label}`.slice(0, 60).replace(/-+$/, ''));
    this.bySignature.set(sig, id);
    const xs = shape.regions.flat().map(p => p[0]);
    const ys = shape.regions.flat().map(p => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const one = shape.regions.length === 1;
    const doc = {
      $schema: 'oebf://schema/0.1/profile', id, type: 'Profile',
      description: 'Rebuilt from the IFC section' + (shape.note ? ` (${shape.note})` : ''),
      svg_file: `profiles/${id}.svg`, width: _r6(Math.max(x1 - x0, 1e-6)), height: _r6(y1 - y0),
      origin: { x: 0, y: 0 }, alignment: 'center',
      assembly: shape.regions.map((r, i) => ({
        layer: i + 1, name: one ? (mats[i].label ?? mats[i].name) : `${mats[i].label ?? mats[i].name} ${i + 1}`, material_id: mats[i].id,
        function: layerFunction(`${mats[i].label ?? ''} ${mats[i].name}`), type: 'region', vertices: r.map(([x, y]) => ({ x, y })),
      })),
    };
    const polys = shape.regions.map(r => `<polygon points="${r.map(([x, y]) => `${_r6(x - x0)},${_r6(y1 - y)}`).join(' ')}" fill="#8a8a8a" stroke="#333" stroke-width="0.003"/>`);
    await this._write(id, doc, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${_r6(x1 - x0)} ${_r6(y1 - y0)}">\n  ${polys.join('\n  ')}\n</svg>\n`);
    return id;
  }

  /** The placeholder profile, written when an element needs it and the bundle has none. */
  async placeholder(addMaterial) {
    if (this.written.has(PLACEHOLDER_PROFILE)) return PLACEHOLDER_PROFILE;
    let exists = false;
    try { await this.adapter.readJson(`profiles/${PLACEHOLDER_PROFILE}.json`); exists = true; } catch { /* write it */ }
    this.written.add(PLACEHOLDER_PROFILE);
    if (!exists) {
      addMaterial(PLACEHOLDER_MATERIAL, 'Imported (placeholder)');
      await this._write(PLACEHOLDER_PROFILE, {
        $schema: 'oebf://schema/0.1/profile', id: PLACEHOLDER_PROFILE, type: 'Profile',
        description: 'Placeholder for elements imported from IFC; replace with the real build-up',
        svg_file: `profiles/${PLACEHOLDER_PROFILE}.svg`, width: 0.2, origin: { x: 0.1, y: 0 }, alignment: 'center',
        assembly: [{ layer: 1, name: 'Imported', material_id: PLACEHOLDER_MATERIAL, thickness: 0.2, function: 'structure' }],
      }, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0.2 2.7"><rect width="0.2" height="2.7" fill="#888888"/></svg>\n');
    }
    return PLACEHOLDER_PROFILE;
  }
}

function _materialId(name, addMaterial) {
  const id = `mat-${_slugify(name)}`;
  addMaterial(id, name);
  return id;
}

function _pt(p) { return { x: _r4(p[0]), y: _r4(p[1]), z: _r4(p[2] ?? 0) }; }
function _r6(n) { return Math.round(n * 1e6) / 1e6; }

/**
 * Traverse the IFC entity graph from a Representation ref to extract a path segment.
 * Falls back to a 1 m stub along X if geometry cannot be extracted.
 */
function _extractPathSegment(entities, repRef) {
  const fallback = {
    type:  'line',
    start: { x: 0, y: 0, z: 0 },
    end:   { x: 1, y: 0, z: 0 },
  };

  try {
    if (!repRef || typeof repRef !== 'object' || repRef.type !== 'ref') return fallback;

    // repRef → IfcProductDefinitionShape
    const prodShape = entities.get(repRef.id);
    if (!prodShape) return fallback;

    // IfcProductDefinitionShape: Name(0), Description(1), Representations(2)
    const reps = prodShape.attrs[2];
    if (!Array.isArray(reps)) return fallback;

    for (const repItemRef of reps) {
      if (!repItemRef || repItemRef.type !== 'ref') continue;
      const shapeRep = entities.get(repItemRef.id); // IfcShapeRepresentation
      if (!shapeRep) continue;

      // IfcShapeRepresentation: ContextOfItems(0), RepresentationIdentifier(1),
      //                         RepresentationType(2), Items(3)
      const items = shapeRep.attrs[3];
      if (!Array.isArray(items)) continue;

      for (const itemRef of items) {
        if (!itemRef || itemRef.type !== 'ref') continue;
        const solid = entities.get(itemRef.id);
        if (!solid || solid.type !== 'IFCEXTRUDEDAREASOLID') continue;

        // IfcExtrudedAreaSolid: SweptArea(0), Position(1), ExtrudedDirection(2), Depth(3)
        const depth = typeof solid.attrs[3] === 'number' ? solid.attrs[3] : 1.0;

        // Start position from Position (IfcAxis2Placement3D)
        let sx = 0, sy = 0, sz = 0;
        const posRef = solid.attrs[1];
        if (posRef && posRef.type === 'ref') {
          const placement = entities.get(posRef.id);
          if (placement) {
            const locRef = placement.attrs[0];
            if (locRef && locRef.type === 'ref') {
              const pt = entities.get(locRef.id);
              if (pt) {
                const coords = pt.attrs[0];
                if (Array.isArray(coords)) {
                  sx = typeof coords[0] === 'number' ? coords[0] : 0;
                  sy = typeof coords[1] === 'number' ? coords[1] : 0;
                  sz = typeof coords[2] === 'number' ? coords[2] : 0;
                }
              }
            }
          }
        }

        // Direction from ExtrudedDirection (IfcDirection)
        let dx = 1, dy = 0, dz = 0;
        const dirRef = solid.attrs[2];
        if (dirRef && dirRef.type === 'ref') {
          const dir = entities.get(dirRef.id);
          if (dir) {
            const ratios = dir.attrs[0];
            if (Array.isArray(ratios)) {
              dx = typeof ratios[0] === 'number' ? ratios[0] : 1;
              dy = typeof ratios[1] === 'number' ? ratios[1] : 0;
              dz = typeof ratios[2] === 'number' ? ratios[2] : 0;
            }
          }
        }

        return {
          type:  'line',
          start: { x: _r4(sx),           y: _r4(sy),           z: _r4(sz) },
          end:   { x: _r4(sx + dx*depth), y: _r4(sy + dy*depth), z: _r4(sz + dz*depth) },
        };
      }
    }
  } catch { /* fall through to fallback */ }

  return fallback;
}

function _r4(n)       { return Math.round(n * 10000) / 10000; }
async function _exists(adapter, path) {
  try { await adapter.readJson(path); return true; } catch { return false; }
}

/** `id`, or `id-2`, `id-3`… when this import or the bundle already has a path of that id. */
async function _freePathId(adapter, id, used) {
  let out = id;
  for (let n = 2; used.has(out) || await _exists(adapter, `paths/${out}.json`); n++) out = `${id}-${n}`;
  used.add(out);
  return out;
}

function _makeId()    { return Math.random().toString(36).slice(2, 10); }
function _slugify(s)  { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40); }
