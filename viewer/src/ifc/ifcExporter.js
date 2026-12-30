/**
 * ifcExporter.js — Export an OEBF bundle to IFC4 STEP text.
 *
 * Usage:
 *   const ifcText = await exportBundleToIfc(adapter);
 *   const ifcText = await exportBundleToIfc(adapter, { partsPerPiece: true });   // a wall of several pieces as parts
 *   // trigger download of ifcText as a .ifc file
 */

import { planPieces, offsetChain, tangent, ringArea, reverseChain, endAngles, runOn, chordPieces } from './ifcWallPlan.js';
import { offsetPath, arcGeom, segKind } from './ifcOffsetPath.js';
import { topPlanes, insertTopBreaks, maxTopAbovePath, profileHeightCaps } from '../geometry/wallTop.js';
import { usesStackedProfile, stackedSlabLayers, slabRegionPieces, slabPolygon, depthToZ } from '../geometry/slabProfile.js';
import { loadMapping, hasMappingEntries, mappedClass, propertySets, quantitySets, typedValue, materialName, productAttributes, isA as isAInPsets } from './ifcPsets.js';
import { exportAttributes, typeClassFor } from './ifcAttributes.js';
import { isGroupFamily, ifc4GroupClass } from './ifcGroups.js';
import { georeferenceEntities, siteReference } from './ifcGeoreference.js';
import { parseStep } from './stepParser.js';
import { arcPoints as shapeArcPoints, sectionFrame } from './ifcShapes.js';
import { layerFor, classificationFor, CLASSIFICATION_NAME, CLASSIFICATION_EDITION, CLASSIFICATION_SOURCE } from './archicadProfile.js';
import { CLASSIFICATION_FIELDS, itemKey } from './ifcClassifications.js';
import { hasEdgeSlopes, roofFaces, faceGradient } from '../geometry/roofSlopes.js';
import { isSlabOpening } from '../loader/loadOpening.js';
import { resolveTopAttach } from '../geometry/topAttach.js';
import { readSpaceInputs, deriveSpaces } from '../spaces/bundleSpaces.js';
import { CONTAINER_TYPES, isContainerIfcType } from './ifcSpatial.js';
import { predefinedTypes } from './predefinedTypes.js';

const WALL_HEIGHT = 2.7; // default wall height (metres)
// A slab opening's solid reaches this far above the slab's top and below its bottom, so that it cuts cleanly through
// both faces (#258), as ifc_openings.SLAB_CUT_MARGIN. It is not read back.
export const SLAB_CUT_MARGIN = 0.01;   // m
// IfcMaterialLayer / IfcMaterialConstituent Category for each OEBF layer function (as ifc_exporter.LAYER_CATEGORY)
const LAYER_CATEGORY = { structure: 'LoadBearing', insulation: 'Insulation', finish: 'Finish', membrane: 'Membrane', service: 'Service' };
const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
/** A layer's IfcMaterialLayer / IfcMaterialConstituent Category in STEP ('$' for none), as ifc_exporter. */
const layerCategory = (layer, matById) => {
  const c = layer.function === 'membrane' || matById[layer.material_id]?.category === 'membrane'
    ? 'Membrane' : LAYER_CATEGORY[layer.function];
  return c ? `'${c}'` : '$';
};

/** A region layer that repeats in courses (#182): a brick or block leaf drawn as units. */
const isCoursed = (l) => l?.type === 'region' && (l.vertices?.length ?? 0) >= 3 && !!(l.repeat_x_m || l.repeat_y_m);

/**
 * { layers, originX }: the layers a wall is written with, each with a thickness, from its left face, and the distance
 * from that face to the path, as ifc_exporter._wall_layers. The band layers (region layers, such as a DPC in one leaf,
 * are not layers of the IFC layer set), with the profile's origin x (else half their width). A profile with no band
 * but coursed regions (#253) is a wall of its courses (#257): each coursed region becomes a layer as thick as its
 * width (regions overlapping across the wall share one layer, with the material of the one furthest left, the widest
 * of those level with it; a gap between them is a layer of no material, as an air cavity is), and the left face is
 * that of the leftmost region. { layers: [], originX: null } for anything else.
 */
export function wallLayers(profile) {
  const assembly = profile?.assembly ?? [];
  const origin = profile?.origin ?? {};
  const bands = assembly.filter(l => l?.type !== 'region' && Number.isFinite(l?.thickness));
  if (bands.length) return { layers: bands, originX: origin.x ?? bands.reduce((s, l) => s + l.thickness, 0) / 2 };
  const spans = assembly.filter(isCoursed)
    .map(l => ({ lo: Math.min(...l.vertices.map(v => v.x)), hi: Math.max(...l.vertices.map(v => v.x)), l }))
    .filter(s => s.hi - s.lo > 1e-9)
    .sort((a, b) => a.lo - b.lo || b.hi - a.hi);
  if (!spans.length) return { layers: [], originX: null };
  const layers = [];
  let right = spans[0].lo;
  for (const { lo, hi, l } of spans) {
    if (layers.length && lo < right - 1e-9) {   // overlaps the layer before: widen it
      if (hi > right) { layers.at(-1).thickness += hi - right; right = hi; }
      continue;
    }
    if (lo > right + 1e-9) layers.push({ name: 'Gap', material_id: 'mat-unset', thickness: lo - right });
    layers.push({ name: l.name, material_id: l.material_id, function: l.function, thickness: hi - lo });
    right = hi;
  }
  const left = spans[0].lo;
  const x = origin.x ?? (profile.width > 0 ? profile.width / 2 : (left + right) / 2);
  return { layers, originX: x - left };
}

/** A beam or column section: region layers and no band, as ifc_exporter's `bool(regions) and not layers` (#315). */
export function isRegionSection(profile) {
  const regions = (profile?.assembly ?? []).filter(l => l?.type === 'region' && (l.vertices?.length ?? 0) >= 3);
  return regions.length > 0 && wallLayers(profile).layers.length === 0;
}

/**
 * Export the current bundle to IFC4 STEP format.
 *
 * Each element and slab carries its OEBF_Element identity set and its properties, mapped through ifc/mapping.json
 * (see ifcPsets.js), as the Python exporter writes them (#248); the mapping's classes and material names are applied
 * too. Openings (wall and slab), objects, the OEBF_Junction_<id> sets and the project's OEBF_Bundle set follow
 * ifc_openings.py and ifc_exporter.py (#282). The reserved keys ifc_description, ifc_object_type, ifc_tag and
 * ifc_type_name of an element, slab, object or space are written as its Description, ObjectType and Tag and as a
 * shared type object (IfcRelDefinesByType), not as properties (#323, ifcAttributes.js).
 *
 * @param {object} adapter  — FsaAdapter or MemoryAdapter
 * @param {object} [options]
 * @param {boolean} [options.partsPerPiece] — write a wall of several pieces (legs, curves, the runs of a sloping wall)
 *   as an IfcWall holding its Axis and layer set, with one IfcBuildingElementPart per piece aggregated under it,
 *   rather than one IfcWall with a multi-item body (#202)
 * @param {'generic'|'archicad'} [options.target] — 'archicad' adds a presentation layer per layer name and the ARCHICAD
 *   Classification to each product, as `oebf export-ifc --target archicad` (#132); an unknown target throws
 * @returns {Promise<string>} IFC STEP file content
 */
export async function exportBundleToIfc(adapter, { partsPerPiece = false, target = 'generic' } = {}) {
  if (target !== 'generic' && target !== 'archicad') throw new Error(`Unknown IFC export target: ${target}`);
  const archicadItems = [];   // { id, ifcClass, props } of each product, for the Archicad profile
  const manifest = await adapter.readJson('manifest.json');

  let model = { elements: [], slabs: [] };
  try { model = await adapter.readJson('model.json'); } catch { /* empty bundle */ }

  let matsLib = { materials: [] };
  try { matsLib = await adapter.readJson('materials/library.json'); } catch { /* no materials */ }
  const matById = Object.fromEntries(matsLib.materials.map(m => [m.id, m]));
  const mapping = await loadMapping(adapter);

  const gen = new IfcGen(mapping);

  // ── Hierarchy ──────────────────────────────────────────────────────────────
  const unitsId   = gen.units();
  const ctxId     = gen.context();
  const projectId = gen.project(manifest.project_name || 'OEBF Project', unitsId, ctxId);
  if (model.georeference) georeferenceEntities(gen, ctxId, model.georeference, encodeStepString);
  // The named sites, buildings and facilities of the hierarchy (#326), nested as there (ifc_exporter._export_spatial_nodes);
  // a bundle with none (editor bundles, older imports with site-main / building-main) gets one IfcSite "Site" and one
  // IfcBuilding "Building"; one with named sites only gets that building only if something needs it (needsBuilding,
  // #387). The first IfcSite carries the georeference's reference point.
  const aggregates = new Map();   // IFC parent id -> [IFC child ids], in order of creation
  const aggregateUnder = (parent, child) => {
    if (!aggregates.has(parent)) aggregates.set(parent, []);
    aggregates.get(parent).push(child);
  };
  gen.classify(projectId, model.hierarchy?.classifications);   // then the spatial nodes, in exportSpatialNodes (#354)
  const { nodes: containers, storeyParent } = exportSpatialNodes(gen, model, projectId, aggregateUnder);
  const all = [...containers.values()];
  let siteId = all.find(c => c.ifcClass === 'IFCSITE')?.id ?? null;
  let buildId = all.find(c => c.type === 'Building')?.id ?? all.find(c => c.ifcClass === 'IFCBUILDING')?.id ?? null;
  const levels = (await bundleLevels(adapter, model)).sort((a, b) => a.elevation - b.elevation);
  if (buildId === null && (siteId === null || needsBuilding(model, levels, containers, storeyParent))) {
    if (siteId === null) {
      siteId = gen.site('Site', model.georeference);
      aggregateUnder(projectId, siteId);
    }
    buildId = gen.building('Building');
    aggregateUnder(siteId, buildId);
  }
  // the lists a bundle of an older import holds for all its sites and buildings (#322), on the first of each (#354)
  if (siteId !== null) gen.classify(siteId, model.site?.classifications);   // no IfcSite in a hierarchy of buildings only
  if (buildId !== null) gen.classify(buildId, model.building?.classifications);   // none: the list is empty (#387)
  // One storey per bundle storey, lowest first, with its elevation and GlobalId; a bundle with no storeys and no named
  // site, building or facility gets one "Ground Floor", one with named nodes gets no storey (#359) (as the Python
  // exporter, ifc_exporter._levels / _assign_storeys). A storey goes under its parent node in the hierarchy, else the
  // first building (there is one if any storey has no parent node, needsBuilding).
  const storeyIds = new Map();   // OEBF storey id -> IFC storey id
  const fallback = levels.length || containers.size ? [] : [{ id: null, elevation: 0.0, name: 'Ground Floor' }];
  for (const lv of levels.length ? levels : fallback) {
    const st = gen.storey(lv.name, lv.elevation, lv.global_id ? { provenance: { global_id: lv.global_id } } : null);
    aggregateUnder(containers.get(storeyParent.get(lv.id))?.id ?? buildId, st);
    storeyIds.set(lv.id, st);
  }
  // no storeys: the first building or facility (#359), else the first site (#387)
  const defaultStorey = storeyIds.values().next().value ?? buildId ?? siteId;
  // where a product may be contained: a storey or a site, building or facility node (#326)
  const places = new Map(storeyIds);
  for (const [nodeId, { id }] of containers) places.set(nodeId, id);
  const members = storeyMembers(model, new Set(containers.keys()));
  // Each product goes to its parent_group_id when that is a storey or a container node, else the node whose children
  // list it in the hierarchy, else the lowest storey, else (no storeys, #359) the first building or facility, else (no
  // building either, #387) the first site
  const storeyOf = (entity, id) =>
    places.get(entity.parent_group_id) ?? places.get(members.get(id)) ?? defaultStorey;

  for (const [parent, children] of aggregates) gen.aggregate(parent, children);

  // defaultStorey may be an unnamed building, which is not in `places` (#359)
  const contained = new Map([...places.values(), defaultStorey].map(s => [s, []]));
  const exported = new Map();   // OEBF id -> IFC product id, for the openings, fillings and junctions that refer back
  const bundled = { elements: {}, slabs: {}, openings: {}, objects: {}, symbols: {}, paths: {}, profileIds: new Set() };   // for OEBF_Bundle
  const archicad = (id, ifcClass, props, doc = null) => {
    archicadItems.push({ id, ifcClass, props: props ?? {}, classifications: doc?.classifications });
    gen.classify(id, doc?.classifications);   // the entity's own classification references (#322)
  };

  // ── Elements ───────────────────────────────────────────────────────────────
  for (const elemId of (model.elements ?? [])) {
    try {
      const raw     = await adapter.readJson(`elements/${elemId}.json`);
      // a top attached to a slab or roof (#305) is clipped as one more top plane; the bundle keeps the element as written
      const elem    = await resolveTopAttach(raw, (rel) => adapter.readJson(rel));
      const path    = await adapter.readJson(`paths/${elem.path_id}.json`);
      let   profile = null;
      try { profile = await adapter.readJson(`profiles/${elem.profile_id}.json`); } catch { /* no profile */ }

      const ifcClass = mappedClass(mapping, elem.ifc_type || 'IfcWall');
      const id = gen.wall(elem, offsetPath(path, elem.start_offset ?? 0, elem.end_offset ?? 0), profile, matById, ctxId,
        { partsPerPiece, ifcClass, wholePath: path });
      if (id) {
        gen.entityPsets(id, ifcClass, elemId, gen.ifcAttributes(id, elem.properties), mapping);
        archicad(id, ifcClass, elem.properties, elem);
        contained.get(storeyOf(elem, elemId)).push(id);
        exported.set(elemId, id);
        bundled.elements[elemId] = raw;
        bundled.paths[elem.path_id] = path;
        bundled.profileIds.add(elem.profile_id);
      }
    } catch (e) {
      console.warn(`IFC export: skipping element ${elemId}: ${e.message}`);
    }
  }

  // ── Slabs ──────────────────────────────────────────────────────────────────
  const exportedSlabs = new Map();   // OEBF slab id -> { id: IFC product id, slab, path: its boundary path }
  for (const slabId of (model.slabs ?? [])) {
    try {
      const slab = await adapter.readJson(`slabs/${slabId}.json`);
      const path = await adapter.readJson(`paths/${slab.boundary_path_id}.json`);
      // a slab laid up from a face-aligned slab profile (#221)
      let profile = null;
      if (slab.profile_id) {
        try { profile = await adapter.readJson(`profiles/${slab.profile_id}.json`); } catch { /* no profile */ }
      }

      // a membrane slab (a DPM laid as its own sheet) is an IfcCovering of type MEMBRANE, as the Python exporter (#127)
      const membrane = slab.function === 'membrane' || matById[slab.material_id]?.category === 'membrane';
      const ifcClass = membrane ? 'IfcCovering' : mappedClass(mapping, slab.ifc_type || 'IfcSlab');
      const kind = { ifcClass, predefined: membrane ? '.MEMBRANE.' : null };
      const id = gen.slab(slab, path, matById, ctxId, profile, kind);
      if (id) {
        exportedSlabs.set(slabId, { id, slab, path });
        gen.entityPsets(id, ifcClass, slabId, gen.ifcAttributes(id, slab.properties), mapping);
        archicad(id, ifcClass, slab.properties, slab);
        contained.get(storeyOf(slab, slabId)).push(id);
        exported.set(slabId, id);
        bundled.slabs[slabId] = slab;
        bundled.paths[slab.boundary_path_id] = path;
        bundled.profileIds.add(slab.profile_id);
      }
    } catch (e) {
      console.warn(`IFC export: skipping slab ${slabId}: ${e.message}`);
    }
  }

  // ── Openings ───────────────────────────────────────────────────────────────
  // As ifc_openings.export_openings_and_objects: a slab opening (#258) is its boundary path extruded through the slab,
  // recorded in OEBF_Bundle so an OEBF import restores the outline as written; a wall opening is a box as wide and
  // high as the opening and as thick as its wall, centred on the wall, read back from its box. Neither is contained
  // in a storey: an opening belongs to the element it voids. Its properties are written as an element's are (#355).
  const openingIds = new Map();   // OEBF opening id -> IFC opening id, for the objects that fill them
  for (const openingId of (model.openings ?? [])) {
    const op = await readOptional(adapter, `openings/${openingId}.json`);
    if (!op) continue;
    let id = null;
    if (isSlabOpening(op)) {
      const host = exportedSlabs.get(op.host_element_id);
      if (!host || !isNum(host.slab.thickness_m)) {
        console.warn(`IFC export: skipping opening ${openingId}: its slab was not exported`);
        continue;
      }
      const path = await readOptional(adapter, `paths/${op.boundary_path_id}.json`);
      id = path ? gen.slabOpening(op, path, host, ctxId) : null;
      if (!id) {
        console.warn(`IFC export: skipping opening ${openingId}: its boundary path is missing or not closed`);
        continue;
      }
      bundled.openings[openingId] = op;
      bundled.paths[op.boundary_path_id] = path;
    } else {
      const hostId = exported.get(op.host_element_id);
      const element = hostId ? await readOptional(adapter, `elements/${op.host_element_id}.json`) : null;
      const path = element ? await readOptional(adapter, `paths/${op.path_id}.json`) : null;
      if (!path) {
        console.warn(`IFC export: skipping opening ${openingId}: its wall was not exported`);
        continue;
      }
      if (![op.path_position, op.width_m, op.height_m].every(isNum)) {
        console.warn(`IFC export: skipping opening ${openingId}: it has no path_position, width_m or height_m`);
        continue;
      }
      const [thickness, across] = await wallAcross(adapter, element);
      const c = pointAlong(path, op.path_position + op.width_m / 2);
      if (!c) {
        console.warn(`IFC export: skipping opening ${openingId}: its path has no length`);
        continue;
      }
      id = gen.placedProduct('IfcOpeningElement', op.description ?? openingId, [c[0], c[1], c[2] + (op.sill_height_m ?? 0)],
        [c[3], c[4]], across, symbolParts({ parameters: { width_m: op.width_m, depth_m: thickness, height_m: op.height_m } }), ctxId, null, op);
      gen.voids(hostId, id);
    }
    gen.entityPsets(id, 'IfcOpeningElement', openingId, gen.ifcAttributes(id, op.properties) ?? {}, mapping);
    archicad(id, 'IfcOpeningElement', op.properties, op);
    openingIds.set(openingId, id);
    exported.set(openingId, id);
  }

  // ── Objects (doors, windows, ties) ──────────────────────────────────────────
  // As ifc_openings.export_openings_and_objects: each instance placed along its path (at its opening's centre and
  // sill when it fills one) with its symbol's parts as its body, an OEBF_Element set (with Instance, 1-based, for an
  // array of more than one) and its parts' materials as a constituent set; the first instance fills the opening.
  // A free-standing object (#316) has no path: each instance stands at its position, the array running along the
  // turned width (cos r, sin r) and up, with its local x along that direction.
  for (const objectId of (model.objects ?? [])) {
    const obj = await readOptional(adapter, `objects/${objectId}.json`);
    if (!obj) continue;
    const free = isObj(obj.position);
    const symbol = await readOptional(adapter, `symbols/${obj.symbol_id}.json`);
    const path = free ? null : await readOptional(adapter, `paths/${obj.path_id}.json`);
    if (!symbol || (!free && !path)) {
      console.warn(`IFC export: skipping object ${objectId}: its symbol or path is missing`);
      continue;
    }
    const parts = symbolParts(symbol, obj.parameter_overrides);
    const mesh = symbolMesh(symbol);   // a mesh symbol (#328) is written as a tessellated body
    const grid = obj.array ?? {};
    const nAlong = Math.trunc(grid.count_along ?? 1), nUp = Math.trunc(grid.count_up ?? 1);
    const stepAlong = Number(grid.spacing_along_m ?? 0), stepUp = Number(grid.spacing_up_m ?? 0);
    let across = 0, instanceAt;   // instanceAt(i, j) -> [point, tangent] or null
    if (free) {
      const { x = 0, y = 0, z = 0 } = obj.position;
      if (![x, y, z].every(isNum)) {
        console.warn(`IFC export: skipping object ${objectId}: its position is not three numbers`);
        continue;
      }
      const r = (Number(obj.rotation_deg ?? 0) * Math.PI) / 180;
      const ux = Math.cos(r), uy = Math.sin(r);
      instanceAt = (i, j) => [[x + i * stepAlong * ux, y + i * stepAlong * uy, z + j * stepUp], [ux, uy]];
    } else {
      const opening = obj.opening_id ? await readOptional(adapter, `openings/${obj.opening_id}.json`) : null;
      const hostElement = obj.host_element_id ? await readOptional(adapter, `elements/${obj.host_element_id}.json`) : null;
      across = hostElement ? (await wallAcross(adapter, hostElement))[1] : 0;
      const baseZ = opening ? (opening.sill_height_m ?? 0) : (obj.base_height_m ?? 0);
      const along0 = opening ? opening.path_position + opening.width_m / 2 : obj.path_position;
      if (!isNum(along0)) {
        console.warn(`IFC export: skipping object ${objectId}: it has no path_position`);
        continue;
      }
      instanceAt = (i, j) => {
        const c = pointAlong(path, along0 + i * stepAlong);
        return c ? [[c[0], c[1], c[2] + baseZ + j * stepUp], [c[3], c[4]]] : null;
      };
    }
    const ifcClass = mappedClass(mapping, obj.ifc_type || symbol.ifc_type || 'IfcBuildingElementProxy');
    const many = nAlong * nUp > 1;
    const name = obj.description ?? objectId;
    const predefined = objectPredefined(objectId, ifcClass, symbol.ifc_predefined_type);
    const cset = gen.partMaterialSet(name, mesh ? [{ name: 'Mesh', material_id: mesh.material_id }] : parts, matById);
    const ids = [];
    let n = 0;
    for (let j = 0; j < nUp; j++) {
      for (let i = 0; i < nAlong; i++) {
        n += 1;
        const at = instanceAt(i, j);
        if (!at) continue;
        const id = gen.placedProduct(ifcClass, name + (many ? ` (${n} of ${nAlong * nUp})` : ''), at[0],
          at[1], across, parts, ctxId, predefined, n === 1 ? obj : null, mesh);
        // its property and quantity sets on every instance, as ifc_openings writes an object's (a wall kept as a
        // mesh, #328, keeps its quantities)
        // Description, ObjectType, Tag and type (#323) as attributes, on every instance; the rest as property sets
        gen.entityPsets(id, ifcClass, objectId, gen.ifcAttributes(id, obj.properties) ?? {}, mapping, many ? { Instance: n } : {});
        archicad(id, ifcClass, obj.properties, obj);
        contained.get(storeyOf(obj, objectId)).push(id);
        ids.push(id);
        if (n === 1) {
          if (openingIds.has(obj.opening_id)) gen.fills(openingIds.get(obj.opening_id), id);
          exported.set(objectId, id);
        }
      }
    }
    if (cset && ids.length) gen.associateMaterial(ids, cset);
    // a free-standing object and its symbol are recorded, so a re-import restores its parts and array (#349)
    if (free && ids.length) {
      bundled.objects[objectId] = obj;
      bundled.symbols[obj.symbol_id] = symbol;
    }
  }

  // ── Assemblies (#324) ──────────────────────────────────────────────────────
  // One product with no shape for each group model.json lists that is not a storey, aggregating its children's
  // products; the parts leave the storey's containment (an element is aggregated or contained, not both)
  // (a container group, #326, is the spatial element itself and is not exported here)
  await exportAssemblies(adapter, model, gen, { exported, contained, storeyIds: places, defaultStorey, mapping, archicad,
    containerIds: new Set(containers.keys()) });

  for (const [storeyId, ids] of contained) gen.contain(storeyId, ids);

  // ── Spaces (#302) ──────────────────────────────────────────────────────────
  // As ifc_exporter._export_spaces: after containment, since a space is aggregated by its storey, not contained in it
  const defaultPlace = storeyIds.size ? 'lowest storey' : buildId === null ? 'first site' : 'first building';   // #359, #387
  await exportSpaces(adapter, model, gen, { storeyIds, defaultStorey, defaultPlace, ctxId, mapping, exported });

  // ── Groups and systems (#325) ──────────────────────────────────────────────
  // After the spaces, which a zone lists: one IfcGroup, IfcSystem, IfcZone... per group-family group, no placement
  await exportGroups(adapter, model, gen, { exported, mapping });

  // ── Classifications of the storeys (#322) ──────────────────────────────────
  for (const [oebfId, ifcId] of storeyIds) {
    if (oebfId) gen.classify(ifcId, (await readOptional(adapter, `groups/${oebfId}.json`))?.classifications);
  }

  // ── Junctions ──────────────────────────────────────────────────────────────
  // One OEBF_Junction_<id> set on each exported member of a junction (ifc_exporter._export_junctions)
  for (const junctionId of (model.junctions ?? [])) {
    const junction = await readOptional(adapter, `junctions/${junctionId}.json`);
    if (!junction || junction.type !== 'Junction') continue;
    const members = (junction.elements ?? []).filter(e => exported.has(e)).map(e => exported.get(e));
    if (!members.length) continue;
    const { props, reals } = junctionProperties(junction);
    for (const id of members) gen.propertySet(id, `OEBF_Junction_${junctionId}`, props, reals);
  }

  // ── OEBF_Bundle ────────────────────────────────────────────────────────────
  gen.bundleSet(projectId, await bundleExtensions(adapter, model, bundled));

  gen.writeClassifications(matById);   // after the property and quantity sets
  if (target === 'archicad') gen.archicadProfile(archicadItems);
  gen.writeTypes();   // the type objects (#323), after the property sets, quantity sets and classifications

  return gen.toString(manifest.project_name || 'model');
}

/**
 * One IFC product per group of model.json `groups` that is not a storey (#324, docs/plans/2026-12-19-ifc-assemblies.md):
 * of the group's ifc_type when that is an IfcElement class, else an IfcElementAssembly; no shape; in the group's
 * storey (parent_group_id, else the storey of its first child; with no storeys, a site, building or facility, #359).
 * One IfcRelAggregates takes the products of its children, which leave the containment lists. A child belongs to the
 * first group that lists it.
 */
async function exportAssemblies(adapter, model, gen, { exported, contained, storeyIds, defaultStorey, mapping, archicad,
  containerIds = new Set() }) {
  const docs = new Map();
  for (const groupId of (model.groups ?? [])) {
    const doc = await readOptional(adapter, `groups/${groupId}.json`);
    if (!doc || doc.ifc_type === 'IfcBuildingStorey' || isGroupFamily(doc.ifc_type)) continue;   // a system or zone: exportGroups
    if (isContainerGroup(groupId, doc, containerIds)) continue;   // a site, building or facility (#326)
    docs.set(groupId, doc);
  }
  if (!docs.size) return;
  const products = new Map();   // group id -> IFC product id
  for (const [groupId, doc] of docs) {
    const cls = productAttributes(doc.ifc_type) && isElement(doc.ifc_type) ? productAttributes(doc.ifc_type).name : 'IfcElementAssembly';
    const value = String(doc.ifc_predefined_type ?? '').toUpperCase();
    const predefined = predefinedTypes(cls).includes(value) ? value : null;
    const id = gen.assembly(cls, doc.name, predefined, doc);
    gen.entityPsets(id, cls, groupId, gen.ifcAttributes(id, doc.properties), mapping);
    archicad(id, cls, doc.properties, doc);
    products.set(groupId, id);
    exported.set(groupId, id);
  }
  // each child's product, in `children` order; a child already taken by an earlier group is left out
  const taken = new Set(), childrenOf = new Map();
  for (const [groupId, doc] of docs) {
    const ids = [];
    for (const child of Array.isArray(doc.children) ? doc.children : []) {
      const id = exported.get(child);
      if (id === undefined || id === products.get(groupId) || taken.has(id)) continue;
      taken.add(id);
      ids.push(id);
    }
    childrenOf.set(groupId, ids);
  }
  // the storey of a group: parent_group_id, else its first child's storey, else the default
  const storeyOfProduct = (ifcId) => { for (const [storey, ids] of contained) if (ids.includes(ifcId)) return storey; return null; };
  const byProduct = new Map([...products].map(([g, id]) => [id, g]));
  const resolving = new Set();
  const storeyOfGroup = (groupId) => {
    const own = storeyIds.get(docs.get(groupId).parent_group_id);
    if (own) return own;
    if (resolving.has(groupId)) return defaultStorey;
    resolving.add(groupId);
    let found = null;
    for (const child of childrenOf.get(groupId)) {
      found = byProduct.has(child) ? storeyOfGroup(byProduct.get(child)) : storeyOfProduct(child);
      if (found) break;
    }
    resolving.delete(groupId);
    return found ?? defaultStorey;
  };
  for (const [groupId, id] of products) gen.placeAssembly(id, storeyOfGroup(groupId));
  for (const [groupId, id] of products) {
    const ids = childrenOf.get(groupId);
    if (ids.length) gen.aggregate(id, ids);
  }
  // an aggregated product is not also contained: the top-level groups are contained in their storeys
  for (const [storey, ids] of contained) contained.set(storey, ids.filter(i => !taken.has(i)));
  for (const [groupId, id] of products) if (!taken.has(id)) contained.get(storeyOfGroup(groupId)).push(id);
}

const isElement = (cls) => isAInPsets(cls, 'IfcElement');

/**
 * A container group (#326, as ifc_exporter._is_container_group): the group of a site, building or facility node, which
 * is that spatial element in the IFC, not a product or a group.
 */
function isContainerGroup(groupId, doc, containerIds) {
  return containerIds.has(groupId) || isContainerIfcType(doc.ifc_type);
}

/**
 * [[node id, node type]] of the named Site, Building, Facility and FacilityPart nodes of the hierarchy (#326), in
 * hierarchy order (ifc_exporter._container_nodes). A node with no name (site-main / building-main of an older import)
 * is not one.
 */
export function spatialContainerNodes(model) {
  const out = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (CONTAINER_TYPES.includes(node.type) && node.name && typeof node.id === 'string') out.push([node.id, node.type]);
    for (const child of Array.isArray(node.children) ? node.children : []) walk(child);
  };
  walk(model.hierarchy);
  return out;
}

/**
 * One spatial element per named Site, Building, Facility and FacilityPart node of the hierarchy (#326, as
 * ifc_exporter._export_spatial_nodes), with its name and GlobalId, aggregated (through `aggregateUnder`) under the
 * nearest such node above it, else the project. IFC4 has no facility classes: a Facility is an IfcBuilding with
 * ObjectType its ifc_type, a FacilityPart one with CompositionType PARTIAL as well. The first IfcSite carries the
 * georeference's reference point. Returns { nodes: Map(node id -> { id, type, ifcClass }), storeyParent: Map(storey
 * id -> id of the nearest node above it) }.
 */
function exportSpatialNodes(gen, model, projectId, aggregateUnder) {
  const nodes = new Map(), storeyParent = new Map();
  let georef = model.georeference ?? null;
  const walk = (node, parentId) => {
    if (!node || typeof node !== 'object') return;
    let nodeId = parentId;
    const kind = node.type;
    if (CONTAINER_TYPES.includes(kind) && node.name && typeof node.id === 'string' && !nodes.has(node.id)) {
      const doc = { provenance: { global_id: node.global_id } };
      let id, ifcClass;
      if (kind === 'Site') {
        id = gen.site(String(node.name), georef, doc);
        georef = null;
        ifcClass = 'IFCSITE';
      } else {
        const facility = kind === 'Facility' || kind === 'FacilityPart';
        const objectType = facility
          ? String(node.ifc_type || (kind === 'Facility' ? 'IfcFacility' : 'IfcFacilityPart')) : null;
        id = gen.building(String(node.name), { doc, objectType, partial: kind === 'FacilityPart' });
        ifcClass = 'IFCBUILDING';
      }
      aggregateUnder(nodes.get(parentId)?.id ?? projectId, id);
      gen.classify(id, node.classifications);
      nodes.set(node.id, { id, type: kind, ifcClass });
      nodeId = node.id;
    } else if (kind === 'Storey' && typeof node.id === 'string' && parentId && !storeyParent.has(node.id)) {
      storeyParent.set(node.id, parentId);
    }
    for (const child of Array.isArray(node.children) ? node.children : []) walk(child, nodeId);
  };
  walk(model.hierarchy, null);
  return { nodes, storeyParent };
}

/**
 * Whether a bundle with named sites but no named building or facility still needs an IfcBuilding "Building" (#387, as
 * ifc_exporter._needs_building): a storey of `levels` has no parent node to go under, the hierarchy holds an unnamed
 * Building, Facility or FacilityPart node, or model.building has classifications, which must have an entity to go on.
 */
function needsBuilding(model, levels, containers, storeyParent) {
  if (levels.some(lv => !containers.has(storeyParent.get(lv.id)))) return true;
  const classifications = model.building?.classifications;
  if (Array.isArray(classifications) && classifications.length) return true;
  const holdsBuilding = node => isObj(node) && (['Building', 'Facility', 'FacilityPart'].includes(node.type)
    || (Array.isArray(node.children) && node.children.some(holdsBuilding)));
  return holdsBuilding(model.hierarchy);
}

/**
 * One IFC4 group entity per group of model.json `groups` whose ifc_type is in the group family (#325,
 * docs/plans/2026-12-20-ifc-groups.md; ifcGroups.ifc4GroupClass): no placement, representation or containment;
 * Name, Description, ObjectType, LongName and PredefinedType (when a value of the class's enumeration); its property
 * sets, classifications and OEBF_Element OebfId. Every group entity is made first, then one IfcRelAssignsToGroup per
 * group with the IFC objects of its exported children in `children` order, so a group may list one written after it.
 */
async function exportGroups(adapter, model, gen, { exported, mapping }) {
  const written = [];   // [group id, doc, IFC id]
  for (const groupId of (model.groups ?? [])) {
    const doc = await readOptional(adapter, `groups/${groupId}.json`);
    if (!doc || !isGroupFamily(doc.ifc_type) || exported.has(groupId)) continue;
    const cls = ifc4GroupClass(doc.ifc_type);
    const props = isObj(doc.properties) ? doc.properties : {};
    const predefined = String(doc.ifc_predefined_type ?? '').toUpperCase();
    const id = gen.group(cls, doc, {
      longName: typeof props.ifc_long_name === 'string' && props.ifc_long_name ? props.ifc_long_name : null,
      predefined: cls.values?.includes(predefined) ? predefined : null,
    });
    const { ifc_long_name: _, ...rest } = gen.ifcAttributes(id, props);   // Description, ObjectType; LongName is written above
    gen.entityPsets(id, cls.name, groupId, rest, mapping);
    gen.classify(id, doc.classifications);
    exported.set(groupId, id);
    written.push([groupId, doc, id]);
  }
  for (const [, doc, id] of written) {
    const ids = [];
    for (const child of Array.isArray(doc.children) ? doc.children : []) {
      const c = exported.get(child);
      if (c !== undefined && c !== id && !ids.includes(c)) ids.push(c);
    }
    if (ids.length) gen.assignToGroup(id, ids);
  }
}

const isNum = v => typeof v === 'number' && Number.isFinite(v);
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

const SPACE_PROBLEM = { 'not-enclosed': 'the walls of its storey do not enclose its seed', 'seed-in-wall': 'its seed lies inside a wall' };
const round6 = v => Math.round(v * 1e6) / 1e6;

/**
 * One IfcSpace per space model.json lists (#302), as ifc_exporter._export_spaces: aggregated by its storey
 * (IfcRelAggregates; by the first building or facility when the bundle has no storeys, #359, or the first site when it
 * has no building either, #387; `defaultPlace` names which, for the warning), placed at the storey's elevation. The
 * boundary is derived from the walls of the storey
 * (spaces/bundleSpaces.js), never read from the bundle: the body is the net boundary extruded to the storey height
 * (the next storey's elevation, else 2.7 m), with Qto_SpaceBaseQuantities (NetFloorArea, NetPerimeter, and
 * GrossFloorArea when there is a gross boundary). Name is the space name and LongName its properties.number; the other
 * properties go into property sets as an element's do, after its OEBF_Element identity set. A space the walls do not
 * enclose, or whose seed is in a wall (or whose boundary was not derived), is written with no body or quantities, and a
 * warning; it is placed at (seed.x, seed.y, elevation) with OEBF_Element.SeedAtPlacement true, so that an import can
 * recover the seed (#358). A seed that is not two finite numbers is left at the origin, unmarked. Returns the IFC ids.
 */
async function exportSpaces(adapter, model, gen, { storeyIds, defaultStorey, defaultPlace, ctxId, mapping, exported }) {
  if (!Array.isArray(model.spaces) || !model.spaces.length) return [];
  const inputs = await readSpaceInputs((rel) => adapter.readJson(rel), model);
  const read = new Map(inputs.spaces.map((s) => [s.id, s]));
  const derived = new Map();
  try {
    for (const d of deriveSpaces(inputs)) derived.set(d.space.id, d);
  } catch (e) {
    console.warn(`IFC export: the space boundaries could not be derived: ${e.message}`);
  }
  const out = [];
  for (const spaceId of model.spaces) {
    const space = read.get(spaceId);
    if (!isObj(space) || !isObj(space.seed)) {
      console.warn(`IFC export: skipping space ${spaceId}: its file is missing or has no seed`);
      continue;
    }
    const d = derived.get(spaceId) ?? { status: 'not derived', elevation_m: null };
    const { number, ...props } = isObj(space.properties) ? space.properties : {};
    let storey = storeyIds.get(space.storey_id);
    if (storey === undefined) {
      console.warn(`IFC export: space ${spaceId}: storey "${space.storey_id}" is not exported; the space is placed in the ${defaultPlace}`);
      storey = defaultStorey;
    }
    const { x, y } = space.seed;
    const seed = d.status !== 'ok' && Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
    const id = gen.space(space, {
      name: space.name || spaceId,
      longName: number === undefined || number === null ? null : String(number),
      elevation: d.elevation_m ?? 0,
      boundary: d.status === 'ok' ? d.boundary : null,
      height: d.height_m,
      seed,
      ctxId,
    });
    gen.aggregate(storey, [id]);
    if (d.status === 'ok') {
      const q = { NetFloorArea: round6(d.net_area_m2), NetPerimeter: round6(d.net_perimeter_m) };
      if (d.gross_area_m2 !== null && d.gross_area_m2 !== undefined) q.GrossFloorArea = round6(d.gross_area_m2);
      gen.quantitySet(id, 'Qto_SpaceBaseQuantities', q);
    } else {
      console.warn(`IFC export: space ${spaceId} is exported with no body or quantities: ${SPACE_PROBLEM[d.status] ?? d.status}`);
    }
    gen.entityPsets(id, 'IfcSpace', spaceId, gen.ifcAttributes(id, props), mapping, seed ? { SeedAtPlacement: true } : {});
    gen.classify(id, space.classifications);
    exported?.set(spaceId, id);   // for the zones that list it (#325)
    out.push(id);
  }
  return out;
}

/** A bundle file's JSON, or null when it is missing or cannot be read. */
async function readOptional(adapter, path) {
  try { return await adapter.readJson(path); } catch { return null; }
}

/**
 * { props, reals }: a junction's OEBF_Junction_<id> properties, as ifc_exporter._junction_properties, and the names
 * written as IFCREAL whatever their value (Python casts them to float, so 0 is 0., not an integer).
 */
export function junctionProperties(junction) {
  const props = {
    JunctionId: junction.id,
    Rule: junction.rule ?? 'butt',
    Priority: (junction.priority ?? []).join(','),
    Elements: (junction.elements ?? []).join(','),
  };
  const reals = new Set();
  if (junction.detail_id) props.DetailId = junction.detail_id;
  const loc = junction.location;
  if (loc) {
    Object.assign(props, {
      GridId: loc.grid_id, AxisA: loc.axes?.[0], AxisB: loc.axes?.[1],
      LevelId: loc.level_id, LevelOffsetM: Number(loc.level_offset_m ?? 0),
    });
    reals.add('LevelOffsetM');
  }
  if (junction.detail_mirrored === true) props.Mirrored = true;
  for (const [name, value] of Object.entries(junction.detail_overrides ?? {})) {
    props[`Override_${name}`] = Number(value);
    reals.add(`Override_${name}`);
  }
  return { props, reals };
}

/**
 * The project's OEBF_Bundle values, as ifc_exporter._export_bundle_extensions: the details, grids and storeys, the
 * exported elements, slabs and slab openings with their paths, the profiles (with their SVG) that elements, slabs and
 * details use (members and regions' stands_for), and the materials, then ifc/mapping.json (#353). Each key only when it has
 * something in it. `bundled` holds what the export wrote; its `objects` and `symbols` (#349: the exported free-standing
 * objects and the symbols they name; hosted objects are not recorded) may be left out.
 */
export async function bundleExtensions(adapter, model, bundled) {
  const details = {};
  for (const id of model.details ?? []) {
    const d = await readOptional(adapter, `details/${id}.json`);
    if (d) details[id] = d;
  }
  const grids = [];
  for (const id of model.grids ?? []) {
    const g = await readOptional(adapter, `grids/${id}.json`);
    if (g) grids.push(g);
  }
  const levels = await bundleLevels(adapter, model);
  const profileIds = new Set(bundled.profileIds);
  for (const d of Object.values(details)) {
    for (const m of d.members ?? []) profileIds.add(m?.profile_id);
    // a region may stand for a layer of a profile no member or element uses (#343)
    for (const r of d.geometry?.regions ?? []) profileIds.add(r?.stands_for?.profile_id);
  }
  const profiles = {};
  for (const id of [...profileIds].filter(Boolean).sort()) {
    const json = await readOptional(adapter, `profiles/${id}.json`);
    if (!json) continue;
    let svg = null;
    try { svg = adapter.readRaw ? await adapter.readRaw(`profiles/${id}.svg`) : null; } catch { /* no SVG */ }
    profiles[id] = { json, svg: typeof svg === 'string' ? svg : null };
  }
  const materials = (await readOptional(adapter, 'materials/library.json'))?.materials ?? [];
  const out = {};
  for (const [key, value] of [['Details', details], ['Grids', grids], ['Levels', levels], ['Elements', bundled.elements],
    ['Slabs', bundled.slabs], ['Openings', bundled.openings], ['Objects', bundled.objects ?? {}], ['Symbols', bundled.symbols ?? {}],
    ['Paths', bundled.paths], ['Profiles', profiles],
    ['Materials', materials]]) {
    if (Array.isArray(value) ? value.length : Object.keys(value).length) out[key] = value;
  }
  // the mapping as it is on disk, so a re-import can send each property back to the same place (#353)
  const mapping = await readOptional(adapter, 'ifc/mapping.json');
  if (hasMappingEntries(mapping)) out.Mapping = mapping;
  return out;
}

/**
 * A symbol's `ifc_predefined_type` (#385) as the object's class can hold it, upper-cased: a value of the class's
 * PredefinedType enumeration, or USERDEFINED or NOTDEFINED. Else null, with a warning. A class that is not an IFC4
 * product is checked as the IfcBuildingElementProxy it is written as.
 */
function objectPredefined(objectId, ifcClass, raw) {
  const value = String(raw ?? '').trim().toUpperCase();
  if (!value) return null;
  const attrs = productAttributes(ifcClass) ?? productAttributes('IfcBuildingElementProxy');
  if (predefinedTypes(attrs.name).includes(value)
    || (attrs.predefined >= 0 && (value === 'USERDEFINED' || value === 'NOTDEFINED'))) return value;
  console.warn(`IFC export: object ${objectId}: ${attrs.name} has no PredefinedType ${value}; left out`);
  return null;
}

/** [wall thickness, offset of its centre from the path] from a host element's profile (ifc_openings._wall_across). */
async function wallAcross(adapter, element) {
  const profile = (await readOptional(adapter, `profiles/${element.profile_id}.json`)) ?? {};
  const total = (profile.assembly ?? []).filter(l => l?.type !== 'region').reduce((s, l) => s + (l.thickness ?? 0), 0);
  if (!(total > 0)) return [0.3, 0];
  const originX = profile.origin?.x ?? total / 2;
  return [total, -(originX - total / 2)];
}

/**
 * [x, y, z, tangent x, tangent y] at a distance along the path, measured along each arc with its rise (#394) and along
 * the straight chord of every other segment (a spline from its first point to its last; an arc without a mid point or
 * with its three points in line is its chord). An arc's z runs evenly from start.z to end.z (mid.z is not used). The
 * tangent is a unit vector in plan, in the direction of travel; a vertical segment has the previous segment's, else
 * (1, 0). Clamped to the last point past the end; null for a path of no length (ifc_openings.point_along).
 */
export function pointAlong(path, distance) {
  let remaining = distance, last = null, tx = 1, ty = 0;
  for (const seg of path?.segments ?? []) {
    const s = seg.start ?? seg.points?.[0], e = seg.end ?? seg.points?.at(-1);
    if (!s || !e) continue;
    const z0 = s.z ?? 0, z1 = e.z ?? 0;
    const arc = seg.start && seg.end && segKind(seg) === 'arc' ? arcGeom(seg) : null;
    const dx = e.x - s.x, dy = e.y - s.y, dz = z1 - z0;
    const length = arc ? arc.length : Math.hypot(dx, dy, dz);
    if (length < 1e-9) continue;
    const t = Math.min(remaining / length, 1);
    if (arc) {
      const a = arc.a0 + arc.sweep * t, turn = Math.sign(arc.sweep);
      tx = -Math.sin(a) * turn;
      ty = Math.cos(a) * turn;
      last = [arc.c[0] + arc.r * Math.cos(a), arc.c[1] + arc.r * Math.sin(a), z0 + dz * t, tx, ty];
    } else {
      const plan = Math.hypot(dx, dy);
      if (plan >= 1e-9) { tx = dx / plan; ty = dy / plan; }
      last = [s.x + dx * t, s.y + dy * t, z0 + dz * t, tx, ty];
    }
    if (remaining <= length) return last;
    remaining -= length;
  }
  return last;
}

/**
 * The shapes of a symbol in its own frame (x along the wall, y across it, z up, origin at the centre of the bottom
 * face): a 'parts' symbol's list, else one box from width_m, depth_m and height_m (ifc_openings.symbol_parts).
 */
export function symbolParts(symbol, overrides = null) {
  if (symbol.geometry_definition === 'parts' && symbol.parts?.length) return symbol.parts;
  const p = { ...(symbol.parameters ?? {}), ...(overrides ?? {}) };
  const width = p.width_m ?? 0.1, depth = p.depth_m ?? 0.1, height = p.height_m ?? 1.0;
  return [{ shape: 'box', size_m: { x: width, y: depth, z: height }, offset_m: { x: 0, y: 0, z: height / 2 } }];
}

/**
 * A mesh symbol's mesh (#328: vertices [[x, y, z]] in the symbol's frame, 0-based anticlockwise triangles), or null
 * when the symbol is not a mesh or its mesh has no usable triangle.
 */
export function symbolMesh(symbol) {
  if (symbol?.geometry_definition !== 'mesh') return null;
  const { vertices, triangles } = symbol.mesh ?? {};
  if (!Array.isArray(vertices) || !Array.isArray(triangles) || !vertices.length) return null;
  const ok = v => Array.isArray(v) && v.length === 3 && v.every(isNum);
  if (!vertices.every(ok)) return null;
  const tris = triangles.filter(t => Array.isArray(t) && t.length === 3
    && t.every(i => Number.isInteger(i) && i >= 0 && i < vertices.length));
  return tris.length ? { ...symbol.mesh, triangles: tris } : null;
}

/** True when every edge of `triangles` is used exactly once each way round (a closed, consistently turned shell). */
function meshClosed(triangles) {
  const edges = new Map();
  for (const [a, b, c] of triangles) {
    for (const [p, q] of [[a, b], [b, c], [c, a]]) edges.set(`${p},${q}`, (edges.get(`${p},${q}`) ?? 0) + 1);
  }
  for (const [k, n] of edges) {
    const [p, q] = k.split(',');
    if (n !== 1 || edges.get(`${q},${p}`) !== 1) return false;
  }
  return true;
}

/**
 * The bundle's storeys as [{ id, elevation, name }]: the hierarchy's Storey nodes with an elevation, then the storey
 * groups listed in model.storeys (editor bundles) with z_m or elevation_m. Unsorted.
 */
export async function bundleLevels(adapter, model) {
  const out = [];
  const seen = new Set();
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'Storey' && isNum(node.elevation) && !seen.has(node.id)) {
      seen.add(node.id);
      const lv = { id: node.id, elevation: node.elevation, name: node.description || node.id };
      if (typeof node.global_id === 'string') lv.global_id = node.global_id;   // #326
      out.push(lv);
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(model.hierarchy);
  for (const storeyId of model.storeys ?? []) {
    let g = null;
    try { g = await adapter.readJson(`groups/${storeyId}.json`); } catch { continue; }
    const height = g && (isNum(g.z_m) ? g.z_m : g.elevation_m);
    if (g && g.ifc_type === 'IfcBuildingStorey' && isNum(height) && !seen.has(g.id)) {
      seen.add(g.id);
      out.push({ id: g.id, elevation: height, name: g.name || g.id });
    }
  }
  return out;
}

/**
 * Map of entity id -> storey id, from the children of each Storey in the hierarchy (the first Storey wins); with
 * `containers` (node ids of sites, buildings and facilities, #326), the children of those nodes map to the node id.
 */
export function storeyMembers(model, containers = new Set()) {
  const out = new Map();
  const walk = (node, storeyId = null) => {
    if (node && typeof node === 'object') {
      const sid = node.type === 'Storey' || containers.has(node.id) ? node.id : storeyId;
      for (const child of node.children ?? []) walk(child, sid);
    } else if (typeof node === 'string' && storeyId && !out.has(node)) {
      out.set(node, storeyId);
    }
  };
  walk(model.hierarchy);
  return out;
}

// ── IFC entity generator ───────────────────────────────────────────────────

/** The items of a `classifications` list: the known string fields of each, the system_ ones only with `system`. */
function _items(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const item = {};
    for (const k of CLASSIFICATION_FIELDS) {
      if (typeof raw?.[k] === 'string' && raw[k] && !(k.startsWith('system_') && !item.system)) item[k] = raw[k];
    }
    if (Object.keys(item).length) out.push(item);
  }
  return out;
}

/**
 * The keys of all the lists, each once, keeping every list's own order where the lists agree: an importer reads a
 * material's items in the order of their relationships (#354).
 */
function _mergedOrder(lists) {
  const out = [];
  let rest = lists.filter(l => l.length);
  while (rest.length) {
    const next = (rest.find(l => rest.every(o => o.indexOf(l[0]) <= 0)) ?? rest[0])[0];
    out.push(next);
    rest = rest.map(l => l.filter(k => k !== next)).filter(l => l.length);
  }
  return out;
}

class IfcGen {
  constructor(mapping = null) {
    this.mapping = mapping;
    this._materialCache = new Map();   // material id -> IFCMATERIAL id, shared by the objects' constituent sets
    this._usedGuids = new Set();   // every GlobalId written in this export (#295)
    this._lines  = [];
    this._classified = new Map();   // item key -> { item, ids }, in order of first appearance (#322)
    this._materialIds = new Map();   // library material id -> the IFCMATERIALs written for it (#354)
    this._nextId = 1;
    this._types  = new Map();   // id -> entity type, for a part's representation type
    this._storeyPlacements = new Map();   // storey id -> its IFCLOCALPLACEMENT id, for the assemblies placed in it (#324)
    this._placements = new Map();   // product id -> its IFCLOCALPLACEMENT id, for a feature placed relative to its host
    this._lineAt = new Map();   // id -> [index in _lines, attributes], so a product's attributes can be set later (#323)
    this._typed = new Map();    // "type class\u0000name" -> { typeClass, name, ids }, in order of first appearance (#323)
  }

  _id()          { return this._nextId++; }
  _ref(id)       { return `#${id}`; }
  _refs(ids)     { return `(${ids.map(i => '#' + i).join(',')})` || '()'; }

  _emit(id, type, ...attrs) {
    this._types.set(id, type);
    this._lineAt.set(id, [this._lines.length, attrs]);
    this._lines.push(`#${id}=${type}(${attrs.join(',')});`);
    return id;
  }

  /** Sets attribute `index` of an entity already written to `value` (STEP text). */
  _setAttribute(id, index, value) {
    const [at, attrs] = this._lineAt.get(id);
    while (attrs.length <= index) attrs.push('$');
    attrs[index] = value;
    this._lines[at] = `#${id}=${this._types.get(id)}(${attrs.join(',')});`;
  }

  // ── Geometric helpers ────────────────────────────────────────────────────

  pt3(x, y, z) {
    return this._emit(this._id(), 'IFCCARTESIANPOINT', `(${_f(x)},${_f(y)},${_f(z)})`);
  }

  pt2(x, y) {
    return this._emit(this._id(), 'IFCCARTESIANPOINT', `(${_f(x)},${_f(y)})`);
  }

  dir3(x, y, z) {
    return this._emit(this._id(), 'IFCDIRECTION', `(${_f(x)},${_f(y)},${_f(z)})`);
  }

  axis2place3d(locId, axisId = null, refDirId = null) {
    return this._emit(this._id(), 'IFCAXIS2PLACEMENT3D',
      this._ref(locId),
      axisId   ? this._ref(axisId)   : '$',
      refDirId ? this._ref(refDirId) : '$',
    );
  }

  axis2place2d(locId, dirId = null) {
    return this._emit(this._id(), 'IFCAXIS2PLACEMENT2D',
      this._ref(locId),
      dirId ? this._ref(dirId) : '$',
    );
  }

  /** A fresh GlobalId, recorded so that no later one (fresh or reused from provenance) repeats it. */
  _newGuid() {
    let g;
    do { g = _guid(); } while (this._usedGuids.has(g));
    this._usedGuids.add(g);
    return g;
  }

  /**
   * The GlobalId of a product built from bundle entity `doc` (#295): its provenance.global_id when that is a valid
   * 22-character IFC GlobalId not already used in this export, else a fresh one. A copy that kept its provenance
   * therefore gets a fresh id, the first one in export order keeping the original.
   */
  _productGuid(doc) {
    const g = doc?.provenance?.global_id;
    if (typeof g === 'string' && /^[0-9A-Za-z_$]{22}$/.test(g) && !this._usedGuids.has(g)) {
      this._usedGuids.add(g);
      return g;
    }
    return this._newGuid();
  }

  localPlace(placeId) {
    return this._emit(this._id(), 'IFCLOCALPLACEMENT', '$', this._ref(placeId));
  }

  // ── Top-level entities ───────────────────────────────────────────────────

  units() {
    const si = this._emit(this._id(), 'IFCSIUNIT', '*', '.LENGTHUNIT.', '$', '.METRE.');
    const area = this._emit(this._id(), 'IFCSIUNIT', '*', '.AREAUNIT.', '$', '.SQUARE_METRE.');
    const volume = this._emit(this._id(), 'IFCSIUNIT', '*', '.VOLUMEUNIT.', '$', '.CUBIC_METRE.');
    return this._emit(this._id(), 'IFCUNITASSIGNMENT', this._refs([si, area, volume]));
  }

  context() {
    const loc    = this.pt3(0, 0, 0);
    const place  = this.axis2place3d(loc);
    return this._emit(this._id(), 'IFCGEOMETRICREPRESENTATIONCONTEXT',
      '$', "'Model'", '3', '1.E-05', this._ref(place), '$');
  }

  project(name, unitsId, ctxId) {
    return this._emit(this._id(), 'IFCPROJECT',
      `'${this._newGuid()}'`, '$', `'${encodeStepString(name)}'`, '$', '$', '$', '$',
      `(${this._ref(ctxId)})`, this._ref(unitsId));
  }

  /** An IfcSite; GlobalId from `doc`'s provenance (a hierarchy node's global_id, #326), else a fresh one. */
  site(name, georef = null, doc = null) {
    const [lat, lon, elev] = georef ? siteReference(georef) : ['$', '$', '$'];
    const loc   = this.pt3(0, 0, 0);
    const pl    = this.axis2place3d(loc);
    const lp    = this.localPlace(pl);
    const id = this._emit(this._id(), 'IFCSITE',
      `'${this._productGuid(doc)}'`, '$', `'${encodeStepString(name)}'`, '$', '$',
      this._ref(lp), '$', '$', '.ELEMENT.', lat, lon, elev, '$', '$');
    this._storeyPlacements.set(id, lp);   // an assembly may be placed in it (#326)
    return id;
  }

  /**
   * An IfcBuilding; GlobalId from `doc`'s provenance, else a fresh one. A facility (#326) has ObjectType `objectType`
   * (its ifc_type); a facility part is also PARTIAL.
   */
  building(name, { doc = null, objectType = null, partial = false } = {}) {
    const loc = this.pt3(0, 0, 0);
    const pl  = this.axis2place3d(loc);
    const lp  = this.localPlace(pl);
    const id = this._emit(this._id(), 'IFCBUILDING',
      `'${this._productGuid(doc)}'`, '$', `'${encodeStepString(name)}'`, '$',
      objectType ? `'${encodeStepString(objectType)}'` : '$',
      this._ref(lp), '$', '$', partial ? '.PARTIAL.' : '.ELEMENT.', '$', '$', '$');
    this._storeyPlacements.set(id, lp);   // an assembly may be placed in it (#326)
    return id;
  }

  /** An IfcBuildingStorey; GlobalId from `doc`'s provenance (the storey node's global_id, #326), else a fresh one. */
  storey(name, elev, doc = null) {
    const loc = this.pt3(0, 0, elev);
    const pl  = this.axis2place3d(loc);
    const lp  = this.localPlace(pl);
    const id = this._emit(this._id(), 'IFCBUILDINGSTOREY',
      `'${this._productGuid(doc)}'`, '$', `'${encodeStepString(name)}'`, '$', '$',
      this._ref(lp), '$', '$', '.ELEMENT.', `${_f(elev)}`);
    this._storeyPlacements.set(id, lp);
    return id;
  }

  /**
   * An assembly's product (#324): class `cls` (an IfcElement class of IFC4), no representation, no placement yet
   * (placeAssembly sets it once its storey is known); GlobalId from `doc`'s provenance, Name from `name`.
   */
  assembly(cls, name, predefined, doc) {
    const attrs = productAttributes(cls);
    const values = [`'${this._productGuid(doc)}'`, '$', typeof name === 'string' && name ? `'${encodeStepString(name)}'` : '$', '$', '$', '$', '$'];
    while (values.length < attrs.count) values.push('$');
    if (predefined && attrs.predefined >= 0) values[attrs.predefined] = `.${predefined}.`;
    return this._emit(this._id(), attrs.name.toUpperCase(), ...values);
  }

  /** Places assembly product `id` at the origin of storey `storeyId`: an IfcLocalPlacement relative to the storey's. */
  placeAssembly(id, storeyId) {
    const place = this.axis2place3d(this.pt3(0, 0, 0));
    const lp = this._emit(this._id(), 'IFCLOCALPLACEMENT', this._ref(this._storeyPlacements.get(storeyId)), this._ref(place));
    this._setAttribute(id, 5, this._ref(lp));
    this._placements.set(id, lp);
  }

  /**
   * A group entity (#325) of IFC4 class `cls` (ifcGroups.ifc4GroupClass: name, count, longName and predefined
   * indices): GlobalId from `doc`'s provenance, Name from doc.name, LongName and PredefinedType when given, every
   * other attribute $ (ifcAttributes sets Description and ObjectType).
   */
  group(cls, doc, { longName = null, predefined = null } = {}) {
    const values = [`'${this._productGuid(doc)}'`, '$', typeof doc.name === 'string' && doc.name ? `'${encodeStepString(doc.name)}'` : '$'];
    while (values.length < cls.count) values.push('$');
    if (longName && cls.longName != null) values[cls.longName] = `'${encodeStepString(longName)}'`;
    if (predefined && cls.predefined != null) values[cls.predefined] = `.${predefined}.`;
    return this._emit(this._id(), cls.name.toUpperCase(), ...values);
  }

  /** IFC4 IfcRelAssignsToGroup: GlobalId, OwnerHistory, Name, Description, RelatedObjects, RelatedObjectsType, RelatingGroup. */
  assignToGroup(groupId, ids) {
    return this._emit(this._id(), 'IFCRELASSIGNSTOGROUP', `'${this._newGuid()}'`, '$', '$', '$', this._refs(ids), '$', this._ref(groupId));
  }

  aggregate(parentId, childIds) {
    return this._emit(this._id(), 'IFCRELAGGREGATES',
      `'${this._newGuid()}'`, '$', '$', '$',
      this._ref(parentId), this._refs(childIds));
  }

  contain(storeyId, productIds) {
    if (!productIds.length) return;
    return this._emit(this._id(), 'IFCRELCONTAINEDINSPATIALSTRUCTURE',
      `'${this._newGuid()}'`, '$', "'Physical model'", '$',
      this._refs(productIds), this._ref(storeyId));
  }

  // ── Element geometry ─────────────────────────────────────────────────────

  /** The reference context of Axis representations (a plan view), made on first use. */
  axisContext() {
    if (this._axisCtx == null) {
      const place = this.axis2place3d(this.pt3(0, 0, 0));
      this._axisCtx = this._emit(this._id(), 'IFCGEOMETRICREPRESENTATIONCONTEXT',
        '$', "'Plan'", '2', '1.E-05', this._ref(place), '$');
    }
    return this._axisCtx;
  }

  /**
   * A plan curve through segments ({type, start, end, mid?}, [x, y]): an IFCPOLYLINE when they are all lines, else an
   * IFCINDEXEDPOLYCURVE with arc segments. `closed` makes it a loop (a polyline repeats its first point). With
   * dims 3 the points are [x, y, z] (the Axis of a wall that rises or falls, #198).
   */
  planCurve(segments, closed = false, dims = 2) {
    const pts = [segments[0].start];
    const index = [];
    for (const seg of segments) {
      if (seg.type === 'arc') {
        pts.push(seg.mid, seg.end);
        index.push(['IFCARCINDEX', [pts.length - 2, pts.length - 1, pts.length]]);
      } else {
        pts.push(seg.end);
        index.push(['IFCLINEINDEX', [pts.length - 1, pts.length]]);
      }
    }
    if (closed) {
      pts.pop();
      index.at(-1)[1][index.at(-1)[1].length - 1] = 1;
    }
    if (index.every(([kind]) => kind === 'IFCLINEINDEX')) {
      const ids = pts.map(p => (dims === 3 ? this.pt3(p[0], p[1], p[2]) : this.pt2(p[0], p[1])));
      return this._emit(this._id(), 'IFCPOLYLINE', this._refs(closed ? [...ids, ids[0]] : ids));
    }
    const list = this._emit(this._id(), `IFCCARTESIANPOINTLIST${dims}D`,
      `(${pts.map(p => `(${p.slice(0, dims).map(_f).join(',')})`).join(',')})`);
    return this._emit(this._id(), 'IFCINDEXEDPOLYCURVE', this._ref(list),
      `(${index.map(([kind, idx]) => `${kind}((${idx.join(',')}))`).join(',')})`, '.F.');
  }

  /**
   * The body cut at each angled end by a vertical half-space (IFCBOOLEANCLIPPINGRESULT), as ifc_exporter._clip_ends.
   * `ends` is a list of {point: [x, y], out: [x, y], angle}: the path's end point and its outward direction in plan in
   * the element's frame, and the angle in degrees; the cut face's outward normal is the outward direction turned
   * anticlockwise by the angle. The half-space (AgreementFlag FALSE) is on the side the normal points to and is removed.
   * An end with a `bound` (a closed plan outline, segments as planCurve takes) is cut only inside that outline, by an
   * IFCPOLYGONALBOUNDEDHALFSPACE: on a wall of several pieces the cut stays on the end piece and cannot reach the next
   * leg (#202).
   */
  clipEnds(body, ends) {
    for (const { point, out, angle = 0, bound = null } of ends) {
      const a = angle * Math.PI / 180;
      const normal = [out[0] * Math.cos(a) - out[1] * Math.sin(a), out[0] * Math.sin(a) + out[1] * Math.cos(a), 0];
      const plane = this._emit(this._id(), 'IFCPLANE',
        this._ref(this.axis2place3d(this.pt3(point[0], point[1], 0), this.dir3(...normal), this.dir3(0, 0, 1))));
      const half = bound
        ? this._emit(this._id(), 'IFCPOLYGONALBOUNDEDHALFSPACE', this._ref(plane), '.F.',
          this._ref(this.axis2place3d(this.pt3(0, 0, 0))), this._ref(this.planCurve(bound, true)))
        : this._emit(this._id(), 'IFCHALFSPACESOLID', this._ref(plane), '.F.');
      body = this._emit(this._id(), 'IFCBOOLEANCLIPPINGRESULT', '.DIFFERENCE.', this._ref(body), this._ref(half));
    }
    return body;
  }

  /**
   * The body clipped by the half-space above each top plane (#187), after any angled-end clips. The world planes
   * (wallTop.topPlanes) are turned into the element's frame: origin `o`, X along (tx, ty) in plan, Z up.
   */
  clipTop(body, tops, o, tx, ty) {
    const local = (v) => [v[0] * tx + v[1] * ty, -v[0] * ty + v[1] * tx, v[2]];
    for (const { point, n, boundary } of tops) {
      const p = local([point[0] - o[0], point[1] - o[1], point[2] - o[2]]);
      const nl = local(n);
      // RefDirection: any direction in the plane
      let ref = Math.abs(nl[2]) < 0.9 ? [nl[1], -nl[0], 0] : [0, nl[2], -nl[1]];
      const k = Math.hypot(...ref);
      ref = ref.map(v => v / k);
      const plane = this._emit(this._id(), 'IFCPLANE',
        this._ref(this.axis2place3d(this.pt3(...p), this.dir3(...nl), this.dir3(...ref))));
      // a plane with a plan boundary (#222): a bounded half-space whose Position is the element's frame (Z up), so
      // its boundary prism runs straight up and down
      const bound = boundary?.length >= 3 ? boundary.map(([x, y]) => local([x - o[0], y - o[1], 0]).slice(0, 2)) : null;
      const half = bound
        ? this._emit(this._id(), 'IFCPOLYGONALBOUNDEDHALFSPACE', this._ref(plane), '.F.',
          this._ref(this.axis2place3d(this.pt3(0, 0, 0))),
          this._ref(this.planCurve(bound.map((p, i) => ({ type: 'line', start: p, end: bound[(i + 1) % bound.length] })), true)))
        : this._emit(this._id(), 'IFCHALFSPACESOLID', this._ref(plane), '.F.');
      body = this._emit(this._id(), 'IFCBOOLEANCLIPPINGRESULT', '.DIFFERENCE.', this._ref(body), this._ref(half));
    }
    return body;
  }

  wall(elem, pathData, profile, matById, ctxId, { partsPerPiece = false, ifcClass = null, wholePath = null } = {}) {
    // a beam or column: regions and no bands, swept as one solid per region (#315)
    if (isRegionSection(profile)) return this._regionSection(elem, pathData, profile, matById, ctxId, ifcClass);
    const pieces = planPieces(pathData);
    if (!pieces.length) {
      console.warn(`IFC export: skipping ${elem.description || elem.id}: its path has no length in plan`);
      return null;
    }
    const angles = endAngles(elem);

    // the layers across the wall: its bands, or the courses of a profile of coursed regions only (#257)
    const walled = wallLayers(profile);
    const layers = walled.layers;
    const totalWidth = layers.length ? layers.reduce((sum, l) => sum + l.thickness, 0)
      : profile?.assembly?.reduce((sum, l) => sum + (l.thickness ?? 0), 0) ?? 0.3;
    let wallHeight   = profile?.height_limit_m ?? WALL_HEIGHT;
    const originX    = walled.originX ?? profile?.origin?.x ?? (totalWidth / 2);

    // a sloping top (#187) sets the height: the body reaches its highest point and is clipped to it, as
    // ifc_exporter._clip_top
    const pts = [pieces[0].start, ...pieces.map(pc => pc.end)].map(([x, y, z]) => ({ x, y, z }));
    // the sloping top stays on the whole path, before any offset (as ifc_exporter._top_planes)
    const wholePieces = wholePath && wholePath !== pathData ? planPieces(wholePath) : pieces;
    const wholePts = wholePieces.length ? [wholePieces[0].start, ...wholePieces.map(pc => pc.end)].map(([x, y, z]) => ({ x, y, z })) : pts;
    let tops = topPlanes(elem.top, wholePts);
    if (tops.length) {
      const reach = Math.max(Math.abs(originX), Math.abs(totalWidth - originX));
      const above = maxTopAbovePath(tops, insertTopBreaks(pts, tops), reach);
      if (tops.some(t => !t.boundary)) {
        if (above > -Infinity) wallHeight = Math.max(above + 0.01, 0.01);
      } else if (above > wallHeight) {
        // bounded planes only, rising above the profile height (#253): the body reaches them, and the parts of the wall
        // outside every boundary are held at the profile height by level bounded clips (an IFC clip cannot take the
        // complement of a polygon)
        const chords = pieces.flatMap(chordPieces);
        const along = [chords[0].start, ...chords.map(pc => pc.end)].map(([x, y, z]) => ({ x, y, z }));
        tops = [...tops, ...profileHeightCaps(tops, along, wallHeight, reach + 0.01)];
        wallHeight = above + 0.01;
      }
      // only bounded planes under the profile height (#222): the body keeps its profile height
    }

    let lp, bodies, axisRep = null, clipped = false;
    if (pieces.length === 1 && pieces[0].type === 'line') {
      ({ lp, body: bodies } = this._straightBody(pieces[0], totalWidth, wallHeight, originX, angles));
      bodies = [bodies];
      clipped = Object.keys(angles).length > 0;
    } else {
      ({ lp, bodies, axisRep, clipped } = this._footprintBody(elem, pathData, pieces, totalWidth, wallHeight, originX, angles, partsPerPiece));
    }
    if (tops.length) {
      // every body's placement is in plan at the path's first point, X along its first tangent
      const o = pieces[0].start, [tx, ty] = tangent(pieces[0], 'start');
      bodies = bodies.map(b => this.clipTop(b, tops, o, tx, ty));
      clipped = true;
    }

    // Shape representations: the body, and for a wall that is not one straight line its path as the Axis. With
    // parts per piece the bodies go to the parts and the wall keeps only its Axis.
    const asParts = partsPerPiece && bodies.length > 1;
    const shapeReps = asParts ? [] : [this._emit(this._id(), 'IFCSHAPEREPRESENTATION',
      this._ref(ctxId), "'Body'", clipped ? "'Clipping'" : "'SweptSolid'", this._refs(bodies))];
    if (axisRep) shapeReps.push(axisRep);
    const prodShape = shapeReps.length ? this._emit(this._id(), 'IFCPRODUCTDEFINITIONSHAPE',
      '$', '$', this._refs(shapeReps)) : null;

    // Wall entity
    const name     = elem.description || 'Wall';
    const stepType = (ifcClass || elem.ifc_type || 'IfcWall').toUpperCase();
    const wallId   = this._emit(this._id(), stepType,
      `'${this._productGuid(elem)}'`, '$', `'${encodeStepString(name)}'`, '$', '$',
      this._ref(lp), prodShape ? this._ref(prodShape) : '$', '$', '.NOTDEFINED.');

    // Parts: each body in the wall's own frame (a placement relative to the wall's), aggregated by the wall (#202)
    const partIds = !asParts ? [] : bodies.map((body, i) => {
      const plp = this._emit(this._id(), 'IFCLOCALPLACEMENT', this._ref(lp), this._ref(this.axis2place3d(this.pt3(0, 0, 0))));
      const kind = this._types.get(body) === 'IFCEXTRUDEDAREASOLID' ? "'SweptSolid'" : "'Clipping'";
      const shape = this._emit(this._id(), 'IFCPRODUCTDEFINITIONSHAPE', '$', '$', `(${this._ref(
        this._emit(this._id(), 'IFCSHAPEREPRESENTATION', this._ref(ctxId), "'Body'", kind, `(${this._ref(body)})`))})`);
      return this._emit(this._id(), 'IFCBUILDINGELEMENTPART',
        `'${this._newGuid()}'`, '$', `'${encodeStepString(`${name} piece ${i + 1}`)}'`, '$', '$',
        this._ref(plp), this._ref(shape), '$', '.NOTDEFINED.');
    });
    if (partIds.length) this.aggregate(wallId, partIds);

    // Material layer set
    if (layers.length) {
      const layerIds = layers.map(layer => {
        const matId   = this._ifcMaterial(layer.material_id, this.materialName(layer.material_id, matById));
        return this._emit(this._id(), 'IFCMATERIALLAYER',
          this._ref(matId), `${_f(layer.thickness)}`, '$',
          `'${encodeStepString(layer.name)}'`, '$', layerCategory(layer, matById), '$');
      });
      const layerSet = this._emit(this._id(), 'IFCMATERIALLAYERSET',
        this._refs(layerIds), `'${encodeStepString(profile?.description || profile?.id || elem.description || 'Wall')}'`, '$');
      // OEBF layers run from the left of the path to its right, the first one's left face originX from the path;
      // the wall's local Y points left, so the set's base sits originX along +Y and the layers stack towards -Y (#180).
      const usage = this._emit(this._id(), 'IFCMATERIALLAYERSETUSAGE',
        this._ref(layerSet), '.AXIS2.', '.NEGATIVE.', `${_f(originX)}`, '$');
      this._emit(this._id(), 'IFCRELASSOCIATESMATERIAL',
        `'${this._newGuid()}'`, '$', '$', '$',
        `(${this._ref(wallId)})`, this._ref(usage));
      // a part runs its own way, so it takes the layer set itself rather than the wall's usage
      if (partIds.length) {
        this._emit(this._id(), 'IFCRELASSOCIATESMATERIAL', `'${this._newGuid()}'`, '$', '$', '$', this._refs(partIds), this._ref(layerSet));
      }
    }

    return wallId;
  }

  /**
   * A beam or column (a profile of regions, no bands) as one extruded solid per region for each straight run of the
   * path (an arc as chords), placed so profile x and y fall where the viewer puts them (sectionFrame), with the
   * regions' materials as an IFCMATERIALPROFILESET, as ifc_exporter._assign_region_body and _assign_profile_set
   * (#315). The element sits at the path's start, unturned, so a vertical path (a column) works too.
   */
  _regionSection(elem, pathData, profile, matById, ctxId, ifcClass = null) {
    const P = (p) => [Number(p.x), Number(p.y), Number(p.z ?? 0)];
    const runs = [];
    for (const seg of pathData.segments ?? []) {
      let pts;
      if (seg.type === 'arc' && seg.mid) {
        const [a, m, b] = [P(seg.start), P(seg.mid), P(seg.end)];
        const flat = shapeArcPoints(a.slice(0, 2), m.slice(0, 2), b.slice(0, 2));
        const n = flat.length - 1;
        pts = flat.map(([x, y], i) => [x, y, a[2] + (b[2] - a[2]) * i / Math.max(n, 1)]);
      } else if (seg.points?.length) pts = seg.points.map(P);
      else pts = [P(seg.start), P(seg.end)];
      for (let i = 0; i + 1 < pts.length; i++) {
        if (Math.hypot(...pts[i + 1].map((c, k) => c - pts[i][k])) > 1e-9) runs.push([pts[i], pts[i + 1]]);
      }
    }
    if (!runs.length) runs.push([[0, 0, 0], [1, 0, 0]]);
    const origin = runs[0][0];

    // each region as a closed polyline profile, shared by every run
    const originX = profile.origin?.x ?? 0;
    const made = [];
    for (const layer of profile.assembly.filter(l => l?.type === 'region' && (l.vertices?.length ?? 0) >= 3)) {
      const ring = layer.vertices.map(v => this.pt2(v.x - originX, v.y));
      const curve = this._emit(this._id(), 'IFCPOLYLINE', this._refs([...ring, ring[0]]));
      const name = layer.name == null ? '$' : `'${encodeStepString(layer.name)}'`;
      made.push({ layer, profile: this._emit(this._id(), 'IFCARBITRARYCLOSEDPROFILEDEF', '.AREA.', name, this._ref(curve)) });
    }

    const lp = this.localPlace(this.axis2place3d(this.pt3(...origin)));
    const items = [];
    const sub = (u, v) => u.map((c, k) => c - v[k]);
    const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    for (const [a, b] of runs) {
      const d = sub(b, a), length = Math.hypot(...d), t = d.map(c => c / length);
      const [across, up] = sectionFrame(t);
      const normal = [across[1] * up[2] - across[2] * up[1], across[2] * up[0] - across[0] * up[2], across[0] * up[1] - across[1] * up[0]];
      const sense = dot(normal, t) > 0 ? 1 : -1;
      const position = this.axis2place3d(this.pt3(...sub(a, origin)), this.dir3(...normal), this.dir3(...across));
      const extruded = this.dir3(0, 0, sense);
      for (const { profile: prof } of made) {
        items.push(this._emit(this._id(), 'IFCEXTRUDEDAREASOLID', this._ref(prof), this._ref(position), this._ref(extruded), _f(length)));
      }
    }
    const rep = this._emit(this._id(), 'IFCSHAPEREPRESENTATION', this._ref(ctxId), "'Body'", "'SweptSolid'", this._refs(items));
    const shape = this._emit(this._id(), 'IFCPRODUCTDEFINITIONSHAPE', '$', '$', this._refs([rep]));

    const name = elem.description || 'Element';
    const stepType = (ifcClass || elem.ifc_type || 'IfcBeam').toUpperCase();
    const id = this._emit(this._id(), stepType,
      `'${this._productGuid(elem)}'`, '$', `'${encodeStepString(name)}'`, '$', '$',
      this._ref(lp), this._ref(shape), '$', '.NOTDEFINED.');

    // one IFCMATERIALPROFILE per region that has a material, the IFCMATERIALs shared by id
    const materials = new Map(), entries = [];
    for (const { layer, profile: prof } of made) {
      const mid = layer.material_id;
      if (!mid) continue;
      if (!materials.has(mid)) {
        materials.set(mid, this._ifcMaterial(mid, this.materialName(mid, matById)));
      }
      const lname = layer.name == null ? '$' : `'${encodeStepString(layer.name)}'`;
      entries.push(this._emit(this._id(), 'IFCMATERIALPROFILE', lname, '$', this._ref(materials.get(mid)), this._ref(prof), '$', '$'));
    }
    if (entries.length) {
      const set = this._emit(this._id(), 'IFCMATERIALPROFILESET', `'${encodeStepString(name)}'`, '$', this._refs(entries), '$');
      const usage = this._emit(this._id(), 'IFCMATERIALPROFILESETUSAGE', this._ref(set), '$', '$');
      this._emit(this._id(), 'IFCRELASSOCIATESMATERIAL', `'${this._newGuid()}'`, '$', '$', '$', this._refs([id]), this._ref(usage));
    }
    return id;
  }

  /**
   * One straight piece: the section swept along it. The element's frame is in plan (X along the path's plan
   * direction, Z up); a path that rises or falls is swept along its slope (a sheared extrusion), the section staying
   * upright, so the base follows the path as in the viewer (#190). An angled end runs the solid on past the path's end
   * far enough to reach the cut and cuts it with a vertical half-space through the end point (#198, as
   * ifc_exporter._assign_body_geometry). Returns {lp, body}.
   */
  _straightBody(piece, totalWidth, wallHeight, originX, angles = {}) {
    const [s, e] = [piece.start, piece.end];
    const dx = e[0] - s[0], dy = e[1] - s[1], dz = e[2] - s[2];
    const plan = Math.hypot(dx, dy);
    const length = Math.hypot(dx, dy, dz);
    const stretch = length / plan;   // distance along the path per metre in plan
    const slope = dz / plan;         // rise per metre in plan

    const place3d = this.axis2place3d(this.pt3(s[0], s[1], s[2]), this.dir3(0, 0, 1), this.dir3(dx / plan, dy / plan, 0));
    const lp = this.localPlace(place3d);

    // Rectangle profile in local YZ plane (perpendicular to wall length): the solid's Position turns its Z (the
    // extrusion) along local X and its X (profile x) along local Y, to the left of the path. OEBF profile x runs to
    // the right, so the band's centre sits at originX - totalWidth / 2 along local Y. (Before #169 the Position was
    // left unturned and the section was extruded within its own plane: a flat wall.)
    const yOff      = originX - totalWidth / 2;
    const profPlace = this.axis2place2d(this.pt2(yOff, wallHeight / 2));
    const rectProf  = this._emit(this._id(), 'IFCRECTANGLEPROFILEDEF',
      '.AREA.', '$', this._ref(profPlace), `${_f(totalWidth)}`, `${_f(wallHeight)}`);

    // Extruded solid along local X (wall length), in the solid's frame along the plan direction and up the slope
    const reach = Math.abs(yOff) + totalWidth / 2;   // the furthest face from the path
    const extra = {};
    for (const [end, a] of Object.entries(angles)) extra[end] = reach * Math.abs(Math.tan(a * Math.PI / 180));
    const x0 = -(extra.start ?? 0);
    const solidPlace = this.axis2place3d(this.pt3(x0, 0, x0 * slope), this.dir3(1, 0, 0), this.dir3(0, 1, 0));
    const extrudeDir = this.dir3(0, slope / stretch, 1 / stretch);
    let body = this._emit(this._id(), 'IFCEXTRUDEDAREASOLID',
      this._ref(rectProf), this._ref(solidPlace), this._ref(extrudeDir), `${_f((plan + (extra.start ?? 0) + (extra.end ?? 0)) * stretch)}`);
    body = this.clipEnds(body, Object.entries(angles).map(([end, angle]) =>
      (end === 'end' ? { point: [plan, 0], out: [1, 0], angle } : { point: [0, 0], out: [-1, 0], angle })));
    return { lp, body };
  }

  /**
   * A wall on several pieces or a curve: its plan outline (the path's two faces, mitred at each corner, an arc's
   * faces as concentric arcs) extruded up by the wall's height, as other tools write walls, plus an Axis
   * representation holding the path itself. A closed path (a loop) is an outline with a hole. The element is placed at
   * the path's start with its X along the first piece. Angled ends are cut by half-spaces as on a straight wall; a
   * curved end is cut on its end tangent, its faces run on along that tangent to reach the cut. A path that is not
   * level goes to _slopingBody (#198). With `perPiece` each piece is extruded on its own, the band between its two
   * mitres (a curved end's run-on piece with its piece), for parts per piece (#202). Returns {lp, bodies, axisRep, clipped}.
   */
  _footprintBody(elem, pathData, pieces, totalWidth, wallHeight, originX, angles = {}, perPiece = false) {
    angles = { ...angles };
    pieces = [...pieces];
    const meets = dist2(pieces[0].start, pieces.at(-1).end) < 1e-9;
    const closed = (!!pathData.closed && pieces.length >= 2) || (meets && pieces.length >= 3);
    if (closed && !meets) pieces.push({ type: 'line', start: pieces.at(-1).end, end: pieces[0].start });
    if (closed && Object.keys(angles).length) {
      console.warn(`IFC export: ${elem.description || elem.id}: the angled ends were left out: its path is a closed loop`);
      angles = {};
    }
    const zs = pieces.flatMap(p => [p.start[2], p.end[2]]);
    if (Math.max(...zs) - Math.min(...zs) > 1e-6) {
      return this._slopingBody(pieces, closed, angles, totalWidth, wallHeight, originX);
    }
    const p0 = pieces[0].start;
    const [tx, ty] = tangent(pieces[0], 'start');
    const toLocal = (p) => [(p[0] - p0[0]) * tx + (p[1] - p0[1]) * ty, -(p[0] - p0[0]) * ty + (p[1] - p0[1]) * tx];
    const local = pieces.map(pc => ({ ...pc, start: toLocal(pc.start), end: toLocal(pc.end), ...(pc.mid ? { mid: toLocal(pc.mid) } : {}) }));
    const lp = this.localPlace(this.axis2place3d(this.pt3(p0[0], p0[1], p0[2]), this.dir3(0, 0, 1), this.dir3(tx, ty, 0)));

    // an angled end: a line's end runs on along itself; a curved end gets a straight piece along its end tangent
    const reach = Math.max(Math.abs(originX), Math.abs(totalWidth - originX));
    const chain = [...local], extend = {}, runOnPieces = {};
    for (const [end, a] of Object.entries(angles)) {
      const e = reach * Math.abs(Math.tan(a * Math.PI / 180));
      const piece = end === 'start' ? local[0] : local.at(-1);
      if (piece.type === 'line') { extend[end] = e; continue; }
      const t = tangent(piece, end);
      const q = piece[end];
      runOnPieces[end] = 1;
      if (end === 'start') chain.unshift({ type: 'line', start: [q[0] - t[0] * e, q[1] - t[1] * e], end: q });
      else chain.push({ type: 'line', start: q, end: [q[0] + t[0] * e, q[1] + t[1] * e] });
    }
    // profile x runs to the right of the path, so the left face is originX to the left and the right face the rest
    const leftFace = offsetChain(chain, originX, closed, extend);
    const rightFace = offsetChain(chain, originX - totalWidth, closed, extend);
    const extrude = (prof) => this._emit(this._id(), 'IFCEXTRUDEDAREASOLID',
      this._ref(prof), this._ref(this.axis2place3d(this.pt3(0, 0, 0))), this._ref(this.dir3(0, 0, 1)), `${_f(wallHeight)}`);
    const band = (from = 0, to = chain.length) => this._emit(this._id(), 'IFCARBITRARYCLOSEDPROFILEDEF', '.AREA.', '$',
      this._ref(this.planCurve(bandOutline(leftFace.slice(from, to), rightFace.slice(from, to)), true)));
    const cutAt = (end, bound = null) => {
      const piece = end === 'start' ? local[0] : local.at(-1);
      const t = tangent(piece, end);
      return { point: piece[end], out: end === 'start' ? [-t[0], -t[1]] : t, angle: angles[end], bound };
    };
    let bodies;
    if (perPiece && local.length > 1) {
      // [from, to) in the chain for each piece: a curved end's run-on piece goes with the piece it runs on from
      const shift = runOnPieces.start ?? 0;
      const ranges = local.map((_, i) => [i + shift, i + 1 + shift]);
      ranges[0][0] = 0;
      ranges.at(-1)[1] = chain.length;
      bodies = ranges.map(([from, to], i) => {
        const ends = Object.keys(angles).filter(end => (end === 'start' ? i === 0 : i === local.length - 1));
        return this.clipEnds(extrude(band(from, to)), ends.map(end => cutAt(end)));
      });
    } else {
      let profile;
      if (closed) {
        // the larger ring is the outline, the other the hole
        const [outer, inner] = Math.abs(ringArea(leftFace)) >= Math.abs(ringArea(rightFace)) ? [leftFace, rightFace] : [rightFace, leftFace];
        profile = this._emit(this._id(), 'IFCARBITRARYPROFILEDEFWITHVOIDS', '.AREA.', '$',
          this._ref(this.planCurve(outer, true)), this._refs([this.planCurve(inner, true)]));
      } else {
        profile = band();
      }
      // on a wall of several pieces an angled end's cut is bounded to the end piece (its run-on piece too, for a
      // curved end): the band a little wider than the wall between the free end and the mitre at the piece's other
      // end (#202)
      const bounds = {};
      if (local.length > 1) {
        const margin = 0.05;
        const wide = { ...extend };
        for (const end of Object.keys(angles)) wide[end] = (extend[end] ?? 0) + margin;
        const bigLeft = offsetChain(chain, reach + margin, closed, wide);
        const bigRight = offsetChain(chain, -(reach + margin), closed, wide);
        for (const end of Object.keys(angles)) {
          const n = 1 + (runOnPieces[end] ?? 0);
          const at = end === 'start' ? [0, n] : [chain.length - n, chain.length];
          bounds[end] = bandOutline(bigLeft.slice(...at), bigRight.slice(...at));
        }
      }
      bodies = [this.clipEnds(extrude(profile), Object.keys(angles).map(end => cutAt(end, bounds[end])))];
    }
    const axisRep = this._emit(this._id(), 'IFCSHAPEREPRESENTATION',
      this._ref(this.axisContext()), "'Axis'", "'Curve2D'", `(${this._ref(this.planCurve(local, closed))})`);
    return { lp, bodies, axisRep, clipped: Object.keys(angles).length > 0 };
  }

  /**
   * A wall on several legs or a curve whose path rises or falls (#198), as ifc_exporter._assign_sloping_body: one
   * IFCEXTRUDEDAREASOLID per straight piece (an arc as chords of 5 degrees), each swept along its own slope with its
   * section upright, run on past each joint to its mitre plane and cut there by a vertical half-space whose normal
   * bisects the two directions, so neighbours meet with no gap or overlap. The ends take the angled cuts of a straight
   * wall. The Axis is the path in three dimensions. One IFCWALL with a multi-item Body rather than an
   * IFCBUILDINGELEMENTPART per piece: one object, one layer set, one set of properties.
   * Returns {lp, bodies, axisRep, clipped}.
   */
  _slopingBody(pieces, closed, angles, totalWidth, wallHeight, originX) {
    const p0 = pieces[0].start;
    const [tx, ty] = tangent(pieces[0], 'start');
    const toLocal = (p) => [(p[0] - p0[0]) * tx + (p[1] - p0[1]) * ty, -(p[0] - p0[0]) * ty + (p[1] - p0[1]) * tx, p[2] - p0[2]];
    const local = pieces.map(pc => ({ ...pc, start: toLocal(pc.start), end: toLocal(pc.end), ...(pc.mid ? { mid: toLocal(pc.mid) } : {}) }));
    const lp = this.localPlace(this.axis2place3d(this.pt3(p0[0], p0[1], p0[2]), this.dir3(0, 0, 1), this.dir3(tx, ty, 0)));

    const reach = Math.max(Math.abs(originX), Math.abs(totalWidth - originX));
    const yOff = originX - totalWidth / 2;
    const runs = local.flatMap(chordPieces);
    const n = runs.length;
    const unit2 = (v) => { const h = Math.hypot(v[0], v[1]); return h > 1e-12 ? [v[0] / h, v[1] / h] : [1, 0]; };
    const dirs = runs.map(r => unit2([r.end[0] - r.start[0], r.end[1] - r.start[1]]));
    // an end cap's outward direction is the true tangent of the path's first or last piece (an arc's, not its chord's)
    const t0 = tangent(local[0], 'start');
    const capDir = { start: [-t0[0], -t0[1]], end: tangent(local.at(-1), 'end') };
    const cutNormal = (end) => {
      const a = angles[end] * Math.PI / 180, o = capDir[end];
      return [o[0] * Math.cos(a) - o[1] * Math.sin(a), o[0] * Math.sin(a) + o[1] * Math.cos(a)];
    };
    const mitreNormal = (j) => {
      const a = dirs[j], b = dirs[(j + 1) % n];
      const m = [a[0] + b[0], a[1] + b[1]];
      return Math.hypot(m[0], m[1]) > 1e-6 ? unit2(m) : a;
    };

    const bodies = [];
    runs.forEach((run, i) => {
      const t = dirs[i];
      const back = [-t[0], -t[1]];
      const cuts = [];
      const on = { start: 0, end: 0 };
      for (const [end, free] of [['start', i === 0 && !closed], ['end', i === n - 1 && !closed]]) {
        let nrm;
        if (free) {
          if (!(end in angles)) continue;
          nrm = cutNormal(end);
        } else if (end === 'end') {
          nrm = mitreNormal(i);
        } else {
          const m = mitreNormal((i - 1 + n) % n);
          nrm = [-m[0], -m[1]];
        }
        cuts.push({ point: run[end], out: nrm, angle: 0 });
        on[end] = runOn(end === 'end' ? t : back, nrm, reach);
      }
      const length = Math.hypot(run.end[0] - run.start[0], run.end[1] - run.start[1]);
      const slope = (run.end[2] - run.start[2]) / length;
      const stretch = Math.sqrt(1 + slope * slope);
      const x0 = -on.start;
      const profile = this._emit(this._id(), 'IFCRECTANGLEPROFILEDEF', '.AREA.', '$',
        this._ref(this.axis2place2d(this.pt2(yOff, wallHeight / 2))), `${_f(totalWidth)}`, `${_f(wallHeight)}`);
      // the piece's own frame: Z along its plan direction, X to its left, Y up; the base starts `on.start` before it
      const place = this.axis2place3d(this.pt3(run.start[0] + t[0] * x0, run.start[1] + t[1] * x0, run.start[2] + slope * x0),
        this.dir3(t[0], t[1], 0), this.dir3(-t[1], t[0], 0));
      const solid = this._emit(this._id(), 'IFCEXTRUDEDAREASOLID', this._ref(profile), this._ref(place),
        this._ref(this.dir3(0, slope / stretch, 1 / stretch)), `${_f((length + on.start + on.end) * stretch)}`);
      bodies.push(this.clipEnds(solid, cuts));
    });
    const axisRep = this._emit(this._id(), 'IFCSHAPEREPRESENTATION',
      this._ref(this.axisContext()), "'Axis'", "'Curve3D'", `(${this._ref(this.planCurve(local, closed, 3))})`);
    return { lp, bodies, axisRep, clipped: true };
  }

  /**
   * The solids of a roof slab with edge slopes (#338), one IFCEXTRUDEDAREASOLID per face of roofFaces: the face's true
   * shape in its own tilted plane (Position: Axis the plane's upward normal, RefDirection level along the eaves),
   * extruded straight down by `thickness`. ExtrudedDirection is in the solid's own axes, so down is (0, -y, -z) there.
   * `z` is the eaves' height in the slab's placement.
   */
  _roofSolids(faces, z, thickness) {
    return faces.map(({ poly }) => {
      const g = faceGradient(poly), steep = Math.hypot(g.x, g.y), l = Math.hypot(steep, 1);
      const o = poly[0], ux = g.x / steep, uy = g.y / steep;   // up the slope, in plan
      const ring = poly.map(p => {
        const dx = p.x - o.x, dy = p.y - o.y;
        return this.pt2(dx * uy - dy * ux, (dx * ux + dy * uy) * l);
      });
      const area = this._emit(this._id(), 'IFCARBITRARYCLOSEDPROFILEDEF', '.AREA.', '$',
        this._ref(this._emit(this._id(), 'IFCPOLYLINE', this._refs([...ring, ring[0]]))));
      const place = this.axis2place3d(this.pt3(o.x, o.y, z + o.rise), this.dir3(-g.x / l, -g.y / l, 1 / l), this.dir3(uy, -ux, 0));
      return this._emit(this._id(), 'IFCEXTRUDEDAREASOLID', this._ref(area), this._ref(place),
        this._ref(this.dir3(0, -steep / l, -1 / l)), _f(thickness));
    });
  }

  /**
   * The product of a slab. PredefinedType is `kind.predefined`, else ROOF for a pitched slab and FLOOR for a flat one
   * where the class's enumeration has the value, else $ (#371).
   */
  _slabProduct(stepType, slabData, lp, prodShape, kind, pitched) {
    const attrs = productAttributes(stepType);
    const value = pitched ? 'ROOF' : 'FLOOR';
    const predefined = kind.predefined ?? (predefinedTypes(stepType).includes(value) ? `.${value}.` : '$');
    const values = [`'${this._productGuid(slabData)}'`, '$', `'${encodeStepString(slabData.description || 'Slab')}'`,
      '$', '$', this._ref(lp), this._ref(prodShape)];
    // a class with no PredefinedType may have fewer than nine attributes (IfcCivilElement)
    while (values.length < Math.min(attrs?.count ?? 9, 9)) values.push('$');
    if (predefined !== '$') {
      const at = attrs?.predefined >= 0 ? attrs.predefined : 8;
      while (values.length <= at) values.push('$');
      values[at] = predefined;
    }
    return this._emit(this._id(), stepType, ...values);
  }

  /** A slab: its outline extruded down by its thickness, or with edge slopes (#338) one tilted solid per roof face. */
  slab(slabData, pathData, matById, ctxId, profile = null, kind = {}) {
    const elevation = slabData.elevation_m ?? 0;
    const thickness = slabData.thickness_m ?? 0.2;

    const pts = pathData.segments
      ?.filter(s => s.type === 'line')
      ?.map(s => s.start) ?? [];
    if (pts.length < 3) return null;

    // Object placement at slab elevation
    const originPt = this.pt3(0, 0, elevation);
    const place3d  = this.axis2place3d(originPt);
    const lp       = this.localPlace(place3d);

    const roof = hasEdgeSlopes(slabData) ? roofFaces(slabData, pathData) : null;
    if (roof?.error) console.warn(`IFC export: slab ${slabData.id}: edge slopes give no roof (${roof.error}); exported flat`);
    const faces = roof?.faces ?? null;

    if (usesStackedProfile(slabData, profile)) {
      const id = this._stackedSlab(slabData, pathData, profile, matById, ctxId, lp, kind, faces);
      if (id) { this._placements.set(id, lp); return id; }
    }

    let solids;
    if (faces) {
      solids = this._roofSolids(faces, 0, thickness);
    } else {
      // Boundary polyline (closed)
      const ptIds = pts.map(p => this.pt2(p.x, p.y));
      ptIds.push(ptIds[0]); // close the loop
      const polyline = this._emit(this._id(), 'IFCPOLYLINE', this._refs(ptIds));
      const slabProf = this._emit(this._id(), 'IFCARBITRARYCLOSEDPROFILEDEF',
        '.AREA.', '$', this._ref(polyline));

      // Extrude downward
      const solidOrigin = this.pt3(0, 0, 0);
      const solidPlace  = this.axis2place3d(solidOrigin);
      const extrudeDir  = this.dir3(0, 0, -1);
      solids = [this._emit(this._id(), 'IFCEXTRUDEDAREASOLID',
        this._ref(slabProf), this._ref(solidPlace), this._ref(extrudeDir), `${_f(thickness)}`)];
    }

    // Shape representation
    const shapeRep = this._emit(this._id(), 'IFCSHAPEREPRESENTATION',
      this._ref(ctxId), "'Body'", "'SweptSolid'", this._refs(solids));
    const prodShape = this._emit(this._id(), 'IFCPRODUCTDEFINITIONSHAPE',
      '$', '$', `(${this._ref(shapeRep)})`);

    // Slab entity
    const stepType = (kind.ifcClass || slabData.ifc_type || 'IfcSlab').toUpperCase();
    const slabId   = this._slabProduct(stepType, slabData, lp, prodShape, kind, !!faces);
    this._placements.set(slabId, lp);

    // Material
    if (matById[slabData.material_id]) {
      const matId = this._ifcMaterial(slabData.material_id, this.materialName(slabData.material_id, matById));
      this._emit(this._id(), 'IFCRELASSOCIATESMATERIAL',
        `'${this._newGuid()}'`, '$', '$', '$',
        `(${this._ref(slabId)})`, this._ref(matId));
    }

    return slabId;
  }

  /**
   * A slab laid up from a stacked slab profile (#221, as slab_profile.assign_stacked_slab_body), placed by `lp` at
   * (0, 0, elevation_m): one IFCEXTRUDEDAREASOLID per band (the outline extruded down from the band's upper face by
   * its thickness) and one per region piece (the region's section as an IFCARBITRARYCLOSEDPROFILEDEF, its x along the
   * profile axis and y up, extruded along the span from the piece's start to its end). Materials: a profile of bands
   * only takes an IFCMATERIALLAYERSETUSAGE across the slab (AXIS3, stacking from the origin face); one with regions an
   * IFCMATERIALCONSTITUENTSET, one constituent per layer, each tied to its solids by an IFCSHAPEASPECT of the same name.
   * With `faces` (roofFaces, #338) each band is one tilted solid per roof face instead, its depth measured vertically.
   * Returns the slab's id, or null (writing nothing) when the profile gives no solid.
   */
  _stackedSlab(slabData, pathData, profile, matById, ctxId, lp, kind = {}, faces = null) {
    const elevation = slabData.elevation_m ?? 0;
    const polygon = slabPolygon(pathData);
    const layers = stackedSlabLayers(slabData, profile);
    const { axis, span, pieces, warnings } = slabRegionPieces(slabData, polygon, profile);
    for (const w of warnings) console.warn(`IFC export: ${w}`);
    if (polygon.length < 3 || !(layers.bands.length || pieces.length)) return null;

    const byLayer = new Map();   // assembly index -> [solid ids]
    const add = (layer, id) => { if (!byLayer.has(layer)) byLayer.set(layer, []); byLayer.get(layer).push(id); };
    let outline = null;
    if (!faces) {
      const ring = polygon.map(p => this.pt2(p.x, p.y));
      outline = this._emit(this._id(), 'IFCARBITRARYCLOSEDPROFILEDEF', '.AREA.', '$',
        this._ref(this._emit(this._id(), 'IFCPOLYLINE', this._refs([...ring, ring[0]]))));
    }
    const down = this.dir3(0, 0, -1);
    for (const b of layers.bands) {
      const za = depthToZ(layers, b.d0), zb = depthToZ(layers, b.d1);
      if (faces) {
        for (const solid of this._roofSolids(faces, Math.max(za, zb) - elevation, Math.abs(zb - za))) add(b.layer, solid);
        continue;
      }
      add(b.layer, this._emit(this._id(), 'IFCEXTRUDEDAREASOLID', this._ref(outline),
        this._ref(this.axis2place3d(this.pt3(0, 0, Math.max(za, zb) - elevation))), this._ref(down), `${_f(Math.abs(zb - za))}`));
    }
    // a piece's frame: local X along the axis, local Z against the span, so local Y (Z x X) is up and the section
    // stands as drawn; extruding along local -Z runs it along the span
    const againstSpan = this.dir3(-span.x, -span.y, 0);
    const alongAxis = this.dir3(axis.x, axis.y, 0);
    const sections = new Map();
    for (const pc of pieces) {
      if (!sections.has(pc.layer)) {
        const ids = pc.section.map(v => this.pt2(v.x, v.y));
        const name = profile.assembly[pc.layer]?.name;
        sections.set(pc.layer, this._emit(this._id(), 'IFCARBITRARYCLOSEDPROFILEDEF', '.AREA.', name ? `'${encodeStepString(name)}'` : '$',
          this._ref(this._emit(this._id(), 'IFCPOLYLINE', this._refs([...ids, ids[0]])))));
      }
      const place = this.axis2place3d(this.pt3(pc.start.x, pc.start.y, pc.start.z - elevation), againstSpan, alongAxis);
      const length = Math.hypot(pc.end.x - pc.start.x, pc.end.y - pc.start.y);
      add(pc.layer, this._emit(this._id(), 'IFCEXTRUDEDAREASOLID', this._ref(sections.get(pc.layer)), this._ref(place),
        this._ref(down), `${_f(length)}`));
    }

    const order = [...byLayer.keys()].sort((a, b) => a - b);
    const shapeRep = this._emit(this._id(), 'IFCSHAPEREPRESENTATION', this._ref(ctxId), "'Body'", "'SweptSolid'",
      this._refs(order.flatMap(i => byLayer.get(i))));
    const prodShape = this._emit(this._id(), 'IFCPRODUCTDEFINITIONSHAPE', '$', '$', `(${this._ref(shapeRep)})`);
    const stepType = (kind.ifcClass || slabData.ifc_type || 'IfcSlab').toUpperCase();
    const slabId = this._slabProduct(stepType, slabData, lp, prodShape, kind, !!faces);

    const mats = new Map();
    const material = (mid) => {
      if (!mats.has(mid)) mats.set(mid, this._ifcMaterial(mid, this.materialName(mid, matById) || 'Material'));
      return mats.get(mid);
    };
    const category = (layer) => layerCategory(layer, matById);
    const setName = `'${encodeStepString(profile.description || profile.id || 'Slab')}'`;
    let relating;
    if (!pieces.length) {
      const layerIds = layers.bands.map(b => {
        const layer = profile.assembly[b.layer];
        return this._emit(this._id(), 'IFCMATERIALLAYER', this._ref(material(b.materialId)), `${_f(b.d1 - b.d0)}`, '$',
          layer.name ? `'${encodeStepString(layer.name)}'` : '$', '$', category(layer), '$');
      });
      const layerSet = this._emit(this._id(), 'IFCMATERIALLAYERSET', this._refs(layerIds), setName, '$');
      relating = this._emit(this._id(), 'IFCMATERIALLAYERSETUSAGE', this._ref(layerSet), '.AXIS3.',
        layers.down < 0 ? '.NEGATIVE.' : '.POSITIVE.', `${_f(layers.originZ - elevation)}`, '$');
    } else {
      const used = new Set();
      const constituents = order.map(i => {
        const layer = profile.assembly[i];
        let name = layer.name || `Layer ${i + 1}`;
        for (let n = 2, base = name; used.has(name); n++) name = `${base} (${n})`;
        used.add(name);
        const part = this._emit(this._id(), 'IFCSHAPEREPRESENTATION', this._ref(ctxId), "'Body'", "'SweptSolid'",
          this._refs(byLayer.get(i)));
        this._emit(this._id(), 'IFCSHAPEASPECT', `(${this._ref(part)})`, `'${encodeStepString(name)}'`, '$', '.T.', this._ref(prodShape));
        return this._emit(this._id(), 'IFCMATERIALCONSTITUENT', `'${encodeStepString(name)}'`, '$', this._ref(material(layer.material_id)),
          '$', category(layer));
      });
      relating = this._emit(this._id(), 'IFCMATERIALCONSTITUENTSET', setName, '$', this._refs(constituents));
    }
    this._emit(this._id(), 'IFCRELASSOCIATESMATERIAL', `'${this._newGuid()}'`, '$', '$', '$', `(${this._ref(slabId)})`, this._ref(relating));
    return slabId;
  }

  /**
   * A slab opening (#258), as ifc_openings._export_slab_opening: an IFCOPENINGELEMENT (.OPENING.) whose body is the
   * boundary path in plan (an IFCARBITRARYCLOSEDPROFILEDEF of a polyline, or an indexed poly curve with arcs) extruded
   * straight down from SLAB_CUT_MARGIN above the slab's top (the highest ridge of a slab with edge slopes, #338) to
   * the margin below its bottom, and an
   * IFCRELVOIDSELEMENT from the host's product. Its world placement is (0, 0, top + margin), written relative to the
   * host's placement (the slab sits at (0, 0, elevation_m)). `host` is { id, slab, path }. Returns the opening's id, or null
   * (writing nothing) when the path is not a closed outline.
   */
  slabOpening(op, pathData, host, ctxId) {
    const pieces = planPieces(pathData);
    if (pieces.length < 2 || dist2(pieces[0].start, pieces.at(-1).end) > 1e-6) return null;
    const elevation = host.slab.elevation_m ?? 0;
    const rise = hasEdgeSlopes(host.slab) ? roofFaces(host.slab, host.path).rise ?? 0 : 0;
    const hostPlace = this._placements.get(host.id);
    const lp = this._emit(this._id(), 'IFCLOCALPLACEMENT', hostPlace ? this._ref(hostPlace) : '$',
      this._ref(this.axis2place3d(this.pt3(0, 0, (hostPlace ? 0 : elevation) + rise + SLAB_CUT_MARGIN))));
    const profile = this._emit(this._id(), 'IFCARBITRARYCLOSEDPROFILEDEF', '.AREA.', '$', this._ref(this.planCurve(pieces, true)));
    const solid = this._emit(this._id(), 'IFCEXTRUDEDAREASOLID', this._ref(profile), this._ref(this.axis2place3d(this.pt3(0, 0, 0))),
      this._ref(this.dir3(0, 0, -1)), _f(host.slab.thickness_m + rise + 2 * SLAB_CUT_MARGIN));
    const rep = this._emit(this._id(), 'IFCSHAPEREPRESENTATION', this._ref(ctxId), "'Body'", "'SweptSolid'", `(${this._ref(solid)})`);
    const shape = this._emit(this._id(), 'IFCPRODUCTDEFINITIONSHAPE', '$', '$', `(${this._ref(rep)})`);
    const id = this._emit(this._id(), 'IFCOPENINGELEMENT', `'${this._productGuid(op)}'`, '$', `'${encodeStepString(op.description || op.id)}'`,
      '$', '$', this._ref(lp), this._ref(shape), '$', '.OPENING.');
    this._emit(this._id(), 'IFCRELVOIDSELEMENT', `'${this._newGuid()}'`, '$', '$', '$', this._ref(host.id), this._ref(id));
    return id;
  }

  // ── Openings and objects ─────────────────────────────────────────────────

  /**
   * A product of class `cls` placed at `base` (the centre of its bottom face, on the path) facing along `tangent`
   * ([x, y] in plan), shifted `across` to the left of it, with `parts` (ifc_openings.symbol_parts) as its SweptSolid
   * body, as ifc_openings._body. `predefined` (checked, objectPredefined) goes in the class's PredefinedType. A class
   * that is not a concrete IFC4 product is written as an IfcBuildingElementProxy, with a warning. `doc` is the bundle entity the
   * product comes from; its provenance GlobalId is reused (#295). With `mesh` (symbolMesh, #328) the body is that mesh
   * as an IFCTRIANGULATEDFACESET ('Tessellation') in the same placement instead of the parts.
   */
  placedProduct(cls, name, base, tangent, across, parts, ctxId, predefined = null, doc = null, mesh = null) {
    let attrs = productAttributes(cls);
    if (!attrs) {
      console.warn(`IFC export: ${name}: ${cls} is not an IFC4 product class; written as an IfcBuildingElementProxy`);
      attrs = productAttributes('IfcBuildingElementProxy');
    }
    const [tx, ty] = tangent, nx = -ty, ny = tx;
    const place = this.axis2place3d(this.pt3(base[0] + nx * across, base[1] + ny * across, base[2]),
      this.dir3(0, 0, 1), this.dir3(tx, ty, 0));
    const lp = this.localPlace(place);
    const rep = mesh
      ? this._emit(this._id(), 'IFCSHAPEREPRESENTATION', this._ref(ctxId), "'Body'", "'Tessellation'",
        `(${this._ref(this._meshSolid(mesh))})`)
      : this._emit(this._id(), 'IFCSHAPEREPRESENTATION', this._ref(ctxId), "'Body'", "'SweptSolid'",
        this._refs(parts.map(p => this._partSolid(p))));
    const shape = this._emit(this._id(), 'IFCPRODUCTDEFINITIONSHAPE', '$', '$', `(${this._ref(rep)})`);
    const values = [`'${this._productGuid(doc)}'`, '$', `'${encodeStepString(name)}'`, '$', '$', this._ref(lp), this._ref(shape)];
    while (values.length < attrs.count) values.push('$');
    if (predefined && attrs.predefined >= 0) values[attrs.predefined] = `.${predefined}.`;
    const id = this._emit(this._id(), attrs.name.toUpperCase(), ...values);
    this._placements.set(id, lp);
    return id;
  }

  /**
   * A mesh symbol's mesh (#328) as an IFCTRIANGULATEDFACESET in the symbol's frame: an IFCCARTESIANPOINTLIST3D of its
   * vertices and its triangles as 1-based CoordIndex, Closed .T. when every edge is shared by two triangles, else $.
   * (IFC4 IfcTriangulatedFaceSet: Coordinates, Normals, Closed, CoordIndex, PnIndex.)
   */
  _meshSolid(mesh) {
    const coords = this._emit(this._id(), 'IFCCARTESIANPOINTLIST3D',
      `(${mesh.vertices.map(v => `(${v.map(_f).join(',')})`).join(',')})`);
    const index = `(${mesh.triangles.map(t => `(${t.map(i => i + 1).join(',')})`).join(',')})`;
    return this._emit(this._id(), 'IFCTRIANGULATEDFACESET', this._ref(coords), '$',
      meshClosed(mesh.triangles) ? '.T.' : '$', index, '$');
  }

  /** One symbol part as an IFCEXTRUDEDAREASOLID in the symbol's frame: a box or a cylinder (ifc_openings._solid). */
  _partSolid(part) {
    const o = part.offset_m ?? {};
    const cx = Number(o.x ?? 0), cy = Number(o.y ?? 0), cz = Number(o.z ?? 0);
    const up = this.dir3(0, 0, 1);
    if (part.shape === 'cylinder') {
      const axis = part.axis ?? 'z';
      const radius = Number(part.radius_m), length = Number(part.length_m);
      const d = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[axis] ?? [0, 0, 1];
      const ref = axis !== 'z' ? [0, 0, 1] : [1, 0, 0];
      const profile = this._emit(this._id(), 'IFCCIRCLEPROFILEDEF', '.AREA.', '$', '$', _f(radius));
      const place = this.axis2place3d(this.pt3(cx - d[0] * length / 2, cy - d[1] * length / 2, cz - d[2] * length / 2),
        this.dir3(...d), this.dir3(...ref));
      return this._emit(this._id(), 'IFCEXTRUDEDAREASOLID', this._ref(profile), this._ref(place), this._ref(up), _f(length));
    }
    const s = part.size_m ?? {};
    const sx = Number(s.x ?? 0.1), sy = Number(s.y ?? 0.1), sz = Number(s.z ?? 0.1);
    const profile = this._emit(this._id(), 'IFCRECTANGLEPROFILEDEF', '.AREA.', '$',
      this._ref(this.axis2place2d(this.pt2(0, 0))), _f(sx), _f(sy));
    const place = this.axis2place3d(this.pt3(cx, cy, cz - sz / 2));
    return this._emit(this._id(), 'IFCEXTRUDEDAREASOLID', this._ref(profile), this._ref(place), this._ref(up), _f(sz));
  }

  /**
   * An IFCSPACE (#302) for bundle space `doc`, its GlobalId from the space's provenance (#295), placed at
   * (0, 0, elevation), or at (seed.x, seed.y, elevation) when `seed` is given (a space with no body, #358). With a
   * `boundary` ([{x, y}], the net boundary, anticlockwise) its body is that outline extruded up by `height`; without,
   * it has no representation. CompositionType ELEMENT, as IfcOpenShell writes it.
   */
  space(doc, { name, longName = null, elevation = 0, boundary = null, height = 0, seed = null, ctxId }) {
    const lp = this.localPlace(this.axis2place3d(this.pt3(seed?.x ?? 0, seed?.y ?? 0, elevation)));
    let shape = null;
    if (boundary?.length >= 3) {
      const ids = boundary.map(p => this.pt2(p.x, p.y));
      const curve = this._emit(this._id(), 'IFCPOLYLINE', this._refs([...ids, ids[0]]));
      const area = this._emit(this._id(), 'IFCARBITRARYCLOSEDPROFILEDEF', '.AREA.', '$', this._ref(curve));
      const solid = this._emit(this._id(), 'IFCEXTRUDEDAREASOLID', this._ref(area), this._ref(this.axis2place3d(this.pt3(0, 0, 0))),
        this._ref(this.dir3(0, 0, 1)), _f(height));
      const rep = this._emit(this._id(), 'IFCSHAPEREPRESENTATION', this._ref(ctxId), "'Body'", "'SweptSolid'", `(${this._ref(solid)})`);
      shape = this._emit(this._id(), 'IFCPRODUCTDEFINITIONSHAPE', '$', '$', `(${this._ref(rep)})`);
    }
    // IFC4 IfcSpace: GlobalId, OwnerHistory, Name, Description, ObjectType, ObjectPlacement, Representation, LongName,
    // CompositionType, PredefinedType, ElevationWithFlooring
    const id = this._emit(this._id(), 'IFCSPACE', `'${this._productGuid(doc)}'`, '$', `'${encodeStepString(name)}'`,
      doc.description ? `'${encodeStepString(doc.description)}'` : '$', '$', this._ref(lp), shape ? this._ref(shape) : '$',
      longName === null ? '$' : `'${encodeStepString(longName)}'`, '.ELEMENT.', '$', '$');
    this._placements.set(id, lp);
    return id;
  }

  /**
   * An IFCELEMENTQUANTITY named `name` on `productId`: each name ending in Area as an IFCQUANTITYAREA, ending in
   * Volume as an IFCQUANTITYVOLUME, anything else as an IFCQUANTITYLENGTH (the Qto_SpaceBaseQuantities kinds). `kinds`
   * ({ name: 'length' | 'area' | 'volume' | 'count' | 'weight' | 'time' }) names a quantity's kind outright.
   */
  quantitySet(productId, name, values, kinds = null) {
    const ids = Object.entries(values).map(([q, v]) => {
      const type = kinds?.[q] ? QUANTITY_TYPES[kinds[q]]
        : /Area$/.test(q) ? 'IFCQUANTITYAREA' : /Volume$/.test(q) ? 'IFCQUANTITYVOLUME' : 'IFCQUANTITYLENGTH';
      // IFC4 IfcQuantityArea / Length / Volume: Name, Description, Unit, Value, Formula
      return this._emit(this._id(), type, `'${encodeStepString(q)}'`, '$', '$', _f(v), '$');
    });
    if (!ids.length) return null;
    const qto = this._emit(this._id(), 'IFCELEMENTQUANTITY', `'${this._newGuid()}'`, '$', `'${encodeStepString(name)}'`, '$', '$', this._refs(ids));
    this._emit(this._id(), 'IFCRELDEFINESBYPROPERTIES', `'${this._newGuid()}'`, '$', '$', '$', `(${this._ref(productId)})`, this._ref(qto));
    return qto;
  }

  /** IFCRELVOIDSELEMENT: `openingId` cuts `hostId`. */
  voids(hostId, openingId) {
    return this._emit(this._id(), 'IFCRELVOIDSELEMENT', `'${this._newGuid()}'`, '$', '$', '$', this._ref(hostId), this._ref(openingId));
  }

  /** IFCRELFILLSELEMENT: `elementId` (a door or window) fills `openingId`. */
  fills(openingId, elementId) {
    return this._emit(this._id(), 'IFCRELFILLSELEMENT', `'${this._newGuid()}'`, '$', '$', '$', this._ref(openingId), this._ref(elementId));
  }

  /** An IFCMATERIAL, recorded against its library material for that material's classifications (#354). */
  _ifcMaterial(materialId, name) {
    const id = this._emit(this._id(), 'IFCMATERIAL', `'${encodeStepString(name)}'`, '$', '$');
    if (!this._materialIds.has(materialId)) this._materialIds.set(materialId, []);
    this._materialIds.get(materialId).push(id);
    return id;
  }

  /** The IFC material name for a material id: the mapping's, else the library's ifc_material_name, else its name, else the id (#282, #315). */
  materialName(materialId, matById) {
    return materialName(this.mapping, materialId, matById[materialId]);
  }

  /**
   * An IFCMATERIALCONSTITUENTSET named `name` with one constituent (named after its part, else its shape) per part
   * whose material is in the library, so each part keeps its material (ifc_openings._part_material_set); null when no
   * part names one. The IFCMATERIALs are shared across objects.
   */
  partMaterialSet(name, parts, matById) {
    const named = parts.filter(p => matById[p.material_id]);
    if (!named.length) return null;
    const constituents = named.map(p => {
      const mid = p.material_id;
      if (!this._materialCache.has(mid)) {
        this._materialCache.set(mid, this._ifcMaterial(mid, this.materialName(mid, matById)));
      }
      return this._emit(this._id(), 'IFCMATERIALCONSTITUENT', `'${encodeStepString(p.name || p.shape)}'`, '$',
        this._ref(this._materialCache.get(mid)), '$', '$');
    });
    return this._emit(this._id(), 'IFCMATERIALCONSTITUENTSET', `'${encodeStepString(name)}'`, '$', this._refs(constituents));
  }

  /** IFCRELASSOCIATESMATERIAL from `productIds` to a material definition. */
  associateMaterial(productIds, materialId) {
    return this._emit(this._id(), 'IFCRELASSOCIATESMATERIAL', `'${this._newGuid()}'`, '$', '$', '$', this._refs(productIds), this._ref(materialId));
  }

  // ── Property sets ────────────────────────────────────────────────────────

  /**
   * The project's OEBF_Bundle set (#106): each key's value as JSON in an IFCTEXT, as ifc_exporter
   * _export_bundle_extensions writes it (see bundleExtensions). Nothing when there are no values.
   */
  bundleSet(projectId, values) {
    if (!Object.keys(values).length) return null;
    const ids = Object.entries(values).map(([key, value]) => this._emit(this._id(), 'IFCPROPERTYSINGLEVALUE',
      `'${encodeStepString(key)}'`, '$', `IFCTEXT('${encodeStepString(JSON.stringify(value))}')`, '$'));
    const pset = this._emit(this._id(), 'IFCPROPERTYSET', `'${this._newGuid()}'`, '$', "'OEBF_Bundle'", '$', this._refs(ids));
    this._emit(this._id(), 'IFCRELDEFINESBYPROPERTIES', `'${this._newGuid()}'`, '$', '$', '$', `(${this._ref(projectId)})`, this._ref(pset));
    return pset;
  }

  /**
   * An IFCPROPERTYSET of IFCPROPERTYSINGLEVALUEs on `productId`, tied to it by an IFCRELDEFINESBYPROPERTIES. `props`
   * is { name: value }; each value is typed for its set (ifcPsets.typedValue), except that the names in `reals` are
   * always IFCREAL (a value Python casts to float).
   */
  propertySet(productId, name, props, reals = null) {
    const ids = Object.entries(props).map(([prop, value]) => {
      const { type, kind, value: v } = reals?.has(prop) && isNum(Number(value))
        ? { type: 'IfcReal', kind: 'd', value: Number(value) } : typedValue(name, prop, value);
      return this._emit(this._id(), 'IFCPROPERTYSINGLEVALUE', `'${encodeStepString(prop)}'`, '$',
        `${type.toUpperCase()}(${_stepValue(v, kind)})`, '$');
    });
    if (!ids.length) return null;
    const pset = this._emit(this._id(), 'IFCPROPERTYSET', `'${this._newGuid()}'`, '$', `'${encodeStepString(name)}'`, '$', this._refs(ids));
    this._emit(this._id(), 'IFCRELDEFINESBYPROPERTIES', `'${this._newGuid()}'`, '$', '$', '$', `(${this._ref(productId)})`, this._ref(pset));
    return pset;
  }

  /**
   * The IFC attributes of product `id` from its entity's `properties` (#323, exportAttributes): ifc_description,
   * ifc_object_type and ifc_tag set Description, ObjectType and Tag; ifc_type_name records the product for a type
   * object of its class's type class (writeTypes). Returns the rest of the properties, for the property sets.
   */
  ifcAttributes(id, properties) {
    const stepType = this._types.get(id);
    const cls = productAttributes(stepType)?.name ?? stepType;
    const { attributes, properties: rest } = exportAttributes(cls, properties);
    const str = v => `'${encodeStepString(v)}'`;
    if (attributes.description !== undefined) this._setAttribute(id, 3, str(attributes.description));
    if (attributes.objectType !== undefined) this._setAttribute(id, 4, str(attributes.objectType));
    if (attributes.tag !== undefined) this._setAttribute(id, 7, str(attributes.tag));
    if (attributes.typeName !== undefined) {
      const typeClass = typeClassFor(cls);
      const key = `${typeClass.name}\u0000${attributes.typeName}`;
      if (!this._typed.has(key)) this._typed.set(key, { typeClass, name: attributes.typeName, ids: [] });
      this._typed.get(key).ids.push(id);
    }
    return rest;
  }

  /**
   * One type object per (type class, name) recorded by ifcAttributes, in order of first appearance, with a new
   * GlobalId, the name, every other attribute $ (a required enumeration .NOTDEFINED.) and no property sets; and one
   * IFCRELDEFINESBYTYPE relating it to its products. Writes nothing when none was recorded.
   */
  writeTypes() {
    for (const { typeClass, name, ids } of this._typed.values()) {
      const values = [`'${this._newGuid()}'`, '$', `'${encodeStepString(name)}'`];
      while (values.length < typeClass.count) values.push('$');
      for (const i of typeClass.notDefined) values[i] = '.NOTDEFINED.';
      const type = this._emit(this._id(), typeClass.name.toUpperCase(), ...values);
      // IFC4 IfcRelDefinesByType: GlobalId, OwnerHistory, Name, Description, RelatedObjects, RelatingType
      this._emit(this._id(), 'IFCRELDEFINESBYTYPE', `'${this._newGuid()}'`, '$', '$', '$', this._refs(ids), this._ref(type));
    }
  }

  /**
   * The OEBF_Element identity set, then the entity's properties as ifcPsets.propertySets places them (#248).
   * `identity` adds to OEBF_Element (the Instance of an arrayed object, the SeedAtPlacement of a space).
   */
  entityPsets(productId, ifcClass, oebfId, properties, mapping, identity = {}) {
    this.propertySet(productId, 'OEBF_Element', { OebfId: oebfId, ...identity });
    // property sets, then the source quantity sets (IfcElementQuantity), then OEBF_Properties
    const sets = propertySets(ifcClass, properties, mapping);
    const rest = sets.at(-1)?.[0] === 'OEBF_Properties' ? sets.pop() : null;
    for (const [name, props] of sets) this.propertySet(productId, name, props);
    for (const [name, list] of quantitySets(properties, mapping)) {
      this.quantitySet(productId, name, Object.fromEntries(list.map(q => [q.name, q.value])),
        Object.fromEntries(list.map(q => [q.name, q.quantity])));
    }
    if (rest) this.propertySet(productId, rest[0], rest[1]);
  }

  // ── Output ───────────────────────────────────────────────────────────────

  /**
   * The Archicad profile (#132): one IFCPRESENTATIONLAYERASSIGNMENT per layer name, listing the Body shape
   * representations of its products (and of the parts of a wall written with parts per piece), and the ARCHICAD
   * Classification with one reference and one IFCRELASSOCIATESCLASSIFICATION per item.
   * @param {{id:number, ifcClass:string, props:object}[]} items
   */
  /**
   * Records the classification items of an IFC object (`list`: the entity's `classifications`); writeClassifications
   * writes them.
   */
  classify(id, list) {
    for (const item of _items(list)) {
      const key = itemKey(item);
      if (!this._classified.has(key)) this._classified.set(key, { item, ids: [] });
      const entry = this._classified.get(key);
      if (!entry.ids.includes(id)) entry.ids.push(id);
    }
  }

  /**
   * One IFCCLASSIFICATION per distinct set of the five system fields and one IFCCLASSIFICATIONREFERENCE per distinct
   * item. Objects take an IFCRELASSOCIATESCLASSIFICATION per item, in order of first appearance (#322); materials an
   * IFCEXTERNALREFERENCERELATIONSHIP per item (#354). Writes nothing when nothing is classified.
   * @param {object} matById  the library materials by id
   */
  writeClassifications(matById) {
    const str = v => (v ? `'${encodeStepString(v)}'` : '$');
    const systems = new Map();      // system fields -> IFCCLASSIFICATION id
    const references = new Map();   // item key -> IFCCLASSIFICATIONREFERENCE id
    const reference = (item) => {
      const key = itemKey(item);
      if (references.has(key)) return references.get(key);
      let source = '$';
      if (item.system) {
        const fields = [item.system_source, item.system_edition, item.system_edition_date, item.system, item.system_uri];
        const system = JSON.stringify(fields.map(v => v ?? null));
        if (!systems.has(system)) {
          // IFC4 IfcClassification: Source, Edition, EditionDate, Name, Description, Location, ReferenceTokens
          const [from, edition, date, name, uri] = fields.map(str);
          systems.set(system, this._emit(this._id(), 'IFCCLASSIFICATION', from, edition, date, name, '$', uri, '$'));
        }
        source = this._ref(systems.get(system));
      }
      // IFC4 IfcClassificationReference: Location, Identification, Name, ReferencedSource, Description, Sort
      references.set(key, this._emit(this._id(), 'IFCCLASSIFICATIONREFERENCE', str(item.uri), str(item.identification),
        str(item.name), source, '$', '$'));
      return references.get(key);
    };
    for (const { item, ids } of this._classified.values()) {
      const ref = reference(item);
      this._emit(this._id(), 'IFCRELASSOCIATESCLASSIFICATION', `'${this._newGuid()}'`, '$', '$', '$', this._refs(ids), this._ref(ref));
    }
    const materials = new Map();   // item key -> { item, ids }
    const lists = [];              // each written material's item keys, in its order
    for (const [materialId, ids] of this._materialIds) {
      const items = _items(matById[materialId]?.classifications);
      lists.push([...new Set(items.map(itemKey))]);
      for (const item of items) {
        const key = itemKey(item);
        if (!materials.has(key)) materials.set(key, { item, ids: new Set() });
        for (const id of ids) materials.get(key).ids.add(id);
      }
    }
    for (const key of _mergedOrder(lists)) {
      const { item, ids } = materials.get(key);
      this._emit(this._id(), 'IFCEXTERNALREFERENCERELATIONSHIP', '$', '$', this._ref(reference(item)), this._refs([...ids]));
    }
  }

  archicadProfile(items) {
    const byId = parseStep(`DATA;${this._lines.join('\n')}\nENDSEC;`);
    const partsOf = new Map();   // product id -> ids of the parts aggregated under it
    for (const e of byId.values()) {
      if (e.type !== 'IFCRELAGGREGATES') continue;
      const parent = e.attrs[4]?.id;
      if (!items.some(i => i.id === parent)) continue;
      partsOf.set(parent, (partsOf.get(parent) ?? []).concat(e.attrs[5].map(r => r.id)));
    }
    const bodies = pid => {
      const prodShape = byId.get(byId.get(pid)?.attrs[6]?.id);
      return (prodShape?.attrs[2] ?? []).filter(r => byId.get(r.id)?.attrs[1] === 'Body').map(r => r.id);
    };
    const layers = new Map();    // layer name -> [representation id]
    const classes = new Map();   // item -> [product id]
    const push = (map, key, ...ids) => map.set(key, (map.get(key) ?? []).concat(ids));
    for (const { id, ifcClass, props, classifications } of items) {
      // an entity that holds an ARCHICAD classification item has it from the generic step (#322)
      const held = (Array.isArray(classifications) ? classifications : []).some(c => /archicad/i.test(c?.system ?? ''));
      const layer = layerFor(ifcClass, props);
      for (const pid of [id, ...(partsOf.get(id) ?? [])]) {
        push(layers, layer, ...bodies(pid));
        const item = held ? null : classificationFor(ifcClass, props);
        if (item) push(classes, item, pid);
      }
    }
    // IFC4 IfcPresentationLayerAssignment: Name, Description, AssignedItems, Identifier
    for (const [name, reps] of layers) {
      if (reps.length) this._emit(this._id(), 'IFCPRESENTATIONLAYERASSIGNMENT', `'${encodeStepString(name)}'`, '$', this._refs(reps), '$');
    }
    if (!classes.size) return;
    // IFC4 IfcClassification: Source, Edition, EditionDate, Name, Description, Specification, ReferenceTokens
    const system = this._emit(this._id(), 'IFCCLASSIFICATION', `'${CLASSIFICATION_SOURCE}'`, `'${CLASSIFICATION_EDITION}'`,
      '$', `'${CLASSIFICATION_NAME}'`, '$', '$', '$');
    for (const [item, ids] of classes) {
      const text = `'${encodeStepString(item)}'`;
      // IFC4 IfcClassificationReference: Location, Identification, Name, ReferencedSource, Description, Sort
      const ref = this._emit(this._id(), 'IFCCLASSIFICATIONREFERENCE', '$', text, text, this._ref(system), '$', '$');
      // IFC4 IfcRelAssociatesClassification: GlobalId, OwnerHistory, Name, Description, RelatedObjects, RelatingClassification
      this._emit(this._id(), 'IFCRELASSOCIATESCLASSIFICATION', `'${this._newGuid()}'`, '$', '$', '$', this._refs(ids), this._ref(ref));
    }
  }

  toString(projectName) {
    const now = new Date().toISOString().replace('T', 'T').slice(0, 19);
    return [
      'ISO-10303-21;',
      'HEADER;',
      `FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');`,
      `FILE_NAME('${encodeStepString(projectName)}.ifc','${now}',(''),(''),'OEBF Model editor','OEBF v0.3','');`,
      `FILE_SCHEMA(('IFC4'));`,
      'ENDSEC;',
      'DATA;',
      ...this._lines,
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\n');
  }
}

// ── Utility functions ──────────────────────────────────────────────────────

/** The closed outline of a band between a left face and a right face (segment chains running the same way). */
function bandOutline(leftFace, rightFace) {
  const back = reverseChain(rightFace);
  return [...leftFace, { type: 'line', start: leftFace.at(-1).end, end: back[0].start }, ...back,
    { type: 'line', start: back.at(-1).end, end: leftFace[0].start }];
}

const IFC_GUID_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';

function _guid() {
  const bytes = new Uint8Array(16);
  (typeof crypto !== 'undefined' ? crypto : { getRandomValues: b => { for (let i = 0; i < b.length; i++) b[i] = Math.floor(Math.random() * 256); } }).getRandomValues(bytes);
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let result = '';
  for (let i = 0; i < 22; i++) {
    result = IFC_GUID_CHARS[Number(n % 64n)] + result;
    n /= 64n;
  }
  return result;
}

/** The IFC entity for a source quantity's kind (ifc-mapping quantity). */
const QUANTITY_TYPES = { length: 'IFCQUANTITYLENGTH', area: 'IFCQUANTITYAREA', volume: 'IFCQUANTITYVOLUME',
  count: 'IFCQUANTITYCOUNT', weight: 'IFCQUANTITYWEIGHT', time: 'IFCQUANTITYTIME' };

/**
 * A STEP real: rounded to 12 decimals, so geometry (a sloping top's plane, #222) comes back exactly, written in its
 * shortest form with trailing zeros trimmed and always a decimal point.
 */
function _f(n) {
  if (n == null || isNaN(n)) return '0.';
  const f = Number(parseFloat(n).toFixed(12));
  if (f === 0) return '0.';
  let s = String(f);
  if (/e/i.test(s)) s = f.toFixed(12).replace(/0+$/, '');
  return s.includes('.') ? s : `${s}.`;
}

/** A property value in STEP by its kind (ifcPsets.typedValue): text quoted and encoded, a boolean or logical .T. or
 * .F., an integer as digits, a real always with a decimal point. */
function _stepValue(v, kind) {
  if (kind === 'b' || kind === 'l') return v ? '.T.' : '.F.';
  if (kind === 'i') return String(Math.trunc(v));
  if (kind === 'd') return _f(v);
  return `'${encodeStepString(v)}'`;
}

/**
 * A STEP string's contents (ISO 10303-21): a quote doubled, a backslash doubled, and every character outside printable
 * ASCII written as \X2\hhhh\X0\ (UTF-16 code units, so a character beyond the BMP becomes its surrogate pair, which
 * IfcOpenShell and other readers accept), not raw UTF-8, which readers take as ISO 8859-1 (#247).
 */
export function encodeStepString(s) {
  return String(s ?? '')
    .replace(/'/g, "''")
    .replace(/\\/g, '\\\\')
    .replace(/[^\x20-\x7e]+/g, run =>
      `\\X2\\${Array.from({ length: run.length }, (_, i) => run.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0')).join('')}\\X0\\`);
}
