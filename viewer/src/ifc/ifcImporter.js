/**
 * ifcImporter.js — Convert IFC STEP text to OEBF entities.
 *
 * Writes path, element, profile, slab, opening and storey group JSON files to the bundle via adapter.
 * Returns { projectName, elementIds, slabIds, openingIds, objectIds, symbolIds, spaceIds, storeys, materials, warnings, report }.
 *
 * Each IfcBuildingStorey becomes a storey group (groups/<id>.json, as the editor's storey manager writes them) and
 * each element, slab, door and window contained in it takes it as parent_group_id (#299). The spatial structure
 * (#326, docs/plans/2026-12-20-spatial-hierarchy-326.md) goes into model.json `hierarchy`: every IfcSite, IfcBuilding,
 * IfcFacility and IfcFacilityPart as a node with its name and GlobalId, nested as in the file, the storeys under them.
 * Those nodes and the root (the IfcProject) carry their `classifications`; library materials theirs (#354).
 * A material is `mat-<slug of its IfcMaterial name>`, except that one an OEBF export recorded in OEBF_Bundle.Materials
 * under that name (mapped by ifc/mapping.json or not) comes back with its own id and fields (#381).
 * A product whose nearest node is a site, building or facility is in a container group named after it
 * (groups/<node id>.json, listed in model.json groups); one under no node at all in the default storey: the first
 * recorded level (OEBF_Bundle.Levels), else `storey-imported`. `hierarchy` and `containerIds` are returned for a
 * caller that writes model.json itself.
 *
 * Elements are read with ifcShapes.js (#169, #181): a wall's path (its Axis, else the centreline of its footprint,
 * else of a faceted body's base, else its bounding box), thickness and height, its half-space clips (bounded or not,
 * an angled end keeping its angle) and its layer set, constituent set or material become a path and a band profile;
 * a beam or column swept from a section, along one or more segments, becomes a path and a profile of regions, each in
 * the material of its profile set entry. A slab extruded from an outline becomes a Slab with a closed boundary; an
 * opening voiding an imported wall (IfcRelVoidsElement), or a box a boolean cuts out of it, becomes an Opening; one
 * voiding an imported slab, or an upright solid a boolean cuts out of it, a slab opening with a closed plan outline
 * (#258), restored as written from OEBF_Bundle.Openings when an OEBF export recorded it (its properties and
 * classifications rebuilt from the IFC). A body of tilted solids is a Slab with edge slopes, or one with level parts a Slab
 * for each part (#371, #395), else a mesh. An opening keeps its property sets, quantities and attributes (#355). It is
 * tested against the IFC fixtures it shares with the Python importer (fixtures/ifc/, sharedFixtures.test.js). An
 * element whose shape cannot be read keeps the old fallback: a path from its first extrusion (else a 1 m stub) and the
 * placeholder profile; a slab or roof among these keeps its material in a 0.2 m band profile (#330). A door or window
 * becomes an Object on its wall with a box Symbol of its own size, as in the Python importer (#189). Each IfcSpace becomes a Space (spaces/<id>.json, #302) with a seed point inside its
 * footprint, on the storey that aggregates it; its boundary is not stored. Not read here: bodies the browser cannot mesh (non-faceted BREPs, swept disks).
 *
 * As the Python importer (#298, #317): every other element with a body of its own (footings, members, plates, proxies,
 * terminals...) becomes an element swept from its shape with its class as ifc_type; stairs, stair flights, ramps,
 * railings and furniture become free-standing Objects with a box Symbol of their size (#316); an aggregate with no
 * body (IfcStair, IfcCurtainWall, IfcElementAssembly, a roof made of slabs) is folded into its parts. The returned
 * `report` (importReport.js) says what each IfcProduct became: imported, folded or skipped with the reason.
 * An assembly with no body becomes a group of its parts (#324); each IfcGroup, IfcZone or IfcSystem a group of its
 * members (#325, _importGroups); `groupIds` lists both, for model.json groups. importOutcomes.test.js checks it per class against the Python importer's on the buildingSMART files.
 *
 * A file merged into a bundle keeps the bundle's georeference; when its own differs, what it writes is moved into the
 * bundle's frame (#360, geo/bundleMove.js). The shapes are read and measured in the file's own frame and moved only as
 * each entity is written; docs already in the bundle are never moved.
 */

import { readGeoreference } from './ifcGeoreference.js';
import { relation, differsEntry, differsText, moveDoc, moveZ, turnRegions, sameJson } from '../geo/bundleMove.js';
import { remeasure } from '../geo/pathRemeasure.js';
import { parseStep } from './stepParser.js';
import { topToJson } from '../geometry/wallTop.js';
import {
  makeReader, placementMatrix, bodyItems, sectionProfile, wallAxis, axisPath, clipPath, footprintAxis, boxAxis,
  slabOutline, extrudedSolids, placeOnPath, slabCutRings, unreadCuts, area,
  layerProfile, constituentProfile, primaryMaterial, profileSetMaterials, layerFunction,
} from './ifcShapes.js';
import { IfcClassifications, classificationsDoc, dedupe } from './ifcClassifications.js';
import { authoringApplication, ArchicadExtras, isArchicad, description } from './archicadImport.js';
import { productAttributes, loadMapping, readMappingDocument, cleanMapping, mergeMapping, mappingDocument, readPropertySets, readPropertySet, readQuantitySets, unitScales, oebfIdOf, PropertyRebuilder, materialName } from './ifcPsets.js';
import { IfcAttributes, withTypePropertySets } from './ifcAttributes.js';
import { isA, ifcCase, fileSchema } from './ifcClassTree.js';
import { colourIndex, materialColours } from './ifcColours.js';
import { ImportReport, skipReason, productLabel } from './importReport.js';
import { claimObjects, objectPlacement } from './ifcObjectRecords.js';
import { groupClass } from './ifcGroups.js';
import { spatialKind, spatialName, NODE_PREFIX, CONTAINER_TYPES } from './ifcSpatial.js';
import { bodyShape, meshAxis, meshPoints, bodyPoints, allBodyPoints, openingRing, freeBox, meshBody, uprightPrism, isExactBox, isExactTurnedBox, prismSlab, meshSymbolGeometry, spaceSeed, MAX_MESH_TRIANGLES } from './ifcMesh.js';
import { bodyTriangles } from './bodyTriangles.js';
import { readRoof, readRoofParts, readSquareRoof, panelOnSlab, ringsOverlap, runsVertically, isTilted } from '../geometry/roofRead.js';

// The classes read first, each with its subtypes (as IFC_TO_OEBF in ifc_importer.py): STEP type -> OEBF ifc_type
const IFC_TO_OEBF_TYPE = {
  IFCWALL:     'IfcWall',
  IFCSLAB:     'IfcSlab',
  IFCBEAM:     'IfcBeam',
  IFCCOLUMN:   'IfcColumn',
  IFCROOF:     'IfcRoof',
  IFCCOVERING: 'IfcCovering',   // a flat covering is a Slab (a MEMBRANE one a membrane slab, #281); others an IfcCovering element
};

// The OEBF ifc_type an element of another class is imported with (_OEBF_TYPE in ifc_importer.py)
const OEBF_TYPE = {
  IFCWALLSTANDARDCASE: 'IfcWall', IFCWALLELEMENTEDCASE: 'IfcWall', IFCSLABSTANDARDCASE: 'IfcSlab', IFCSLABELEMENTEDCASE: 'IfcSlab',
  IFCBEAMSTANDARDCASE: 'IfcBeam', IFCCOLUMNSTANDARDCASE: 'IfcColumn', IFCMEMBERSTANDARDCASE: 'IfcMember', IFCPLATESTANDARDCASE: 'IfcPlate',
};

// Element classes handled elsewhere: doors and windows with the openings they fill, openings with their hosts
const HANDLED_LATER = ['IfcDoor', 'IfcWindow', 'IfcOpeningElement', 'IfcFeatureElementSubtraction'];

// Products that stand free of any wall (#316): imported as free-standing Objects with a box Symbol of their size
const FREE_STANDING = ['IfcStair', 'IfcStairFlight', 'IfcRamp', 'IfcRampFlight', 'IfcRailing', 'IfcFurnishingElement'];

// Representation items that are curves, not a body (an Axis, a footprint line)
const CURVE_ITEM = /^IFC(POLYLINE|LINE|CIRCLE|ELLIPSE|CLOTHOID|[A-Z]*CURVE)$/;

const GLOBAL_ID = /^[0-9A-Za-z_$]{22}$/;

// the storey of products under no kept spatial node (#326, as DEFAULT_GROUP in ifc_importer.py) when the file
// records no level; else the first recorded one (#339, as Storeys.default)
const DEFAULT_STOREY = 'storey-imported';

/** Where an entity came from (#287): format, file, then the product's GlobalId and class when it has them. `e` may be null (a boolean cut). */
function _provenance(sourceFile, e) {
  const p = { format: 'ifc', file: String(sourceFile) };
  if (sourceFile.application) p.application = sourceFile.application;   // the authoring application (#132)
  if (e && typeof e.attrs[0] === 'string' && GLOBAL_ID.test(e.attrs[0])) p.global_id = e.attrs[0];
  if (e) p.ifc_class = ifcCase(e.type);
  return p;
}

const HOST_GAP = 0.05;   // how far a door or window that is in no opening may stand off its wall's face, metres
const SLAB_TYPES = new Set(['IFCSLAB', 'IFCROOF', 'IFCCOVERING']);

const PLACEHOLDER_PROFILE  = 'profile-imported-placeholder';
const PLACEHOLDER_MATERIAL = 'mat-imported';
const SWEEP_ITEM = /^IFC(\w*AREASOLID(TAPERED)?|SWEPTDISKSOLID\w*)$/;   // IfcSweptAreaSolid and IfcSweptDiskSolid with their subtypes
const PLACEHOLDER_THICKNESS = 0.2;   // metres, the layer given to an unread slab's material (#330)
const GREYS = ['#8a8a8a', '#b4b4b4', '#6e6e6e', '#c8c8c8'];

/**
 * Import an IFC file (as text) into the current bundle via adapter.
 *
 * @param {string} text  — IFC STEP file content
 * @param {object} adapter  — FsaAdapter or MemoryAdapter
 * @param {{sourceFile?: string}} [options]  — `sourceFile`: the IFC file's name, recorded in each entity's `provenance` (#287)
 * @returns {Promise<{projectName:string, elementIds:string[], slabIds:string[], openingIds:string[], objectIds:string[],
 *   symbolIds:string[], spaceIds:string[], storeys:{id:string, name:string, z_m:number}[], materials:object[], warnings:string[],
 *   report:object}>}  `report`: ImportReport.toDict() (#317)
 *   `storeys`: the file's storeys, lowest first, each written as groups/<id>.json (#299); `spaceIds`: the Spaces
 *   written (#302), for model.json spaces[]; `georeference`: the one the bundle ends up with, or null (#360)
 */
export async function importIfcText(text, bundleAdapter, { sourceFile: fileName = 'imported.ifc' } = {}) {
  const entities = parseStep(text);
  // the file name, carrying the authoring application the file names to every _provenance call (#132)
  const sourceFile = Object.assign(new String(fileName), { application: authoringApplication(entities) });
  const extras = new ArchicadExtras(entities);
  const reader = makeReader(entities);
  // classification references (#322), read for every product an entity is written from
  const classes = new IfcClassifications(entities);
  sourceFile.classes = classes;
  // Description, ObjectType, Tag and type name as the ifc_ keys (#323)
  const attributes = new IfcAttributes(entities, fileSchema(text), classes.typeOf);
  sourceFile.attributes = attributes;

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
  // a file of the bundle is never replaced by a different one (#327): every write goes through the guard
  const guard = new WriteGuard(bundleAdapter, warnings);
  const adapter = guard.adapter;
  const seenMatIds = new Set();
  const colourOf = colourIndex(entities);
  const colours = materialColours(entities, fileSchema(text), colourOf);   // material name -> colour from surface styles
  let recordedMats = new Map(), recordedMatIds = new Set();   // OEBF_Bundle.Materials by IFC name, and its ids (#381)
  const numberedIds = new Map();   // name -> the numbered id it was given, its slug id being a recorded material's
  const takenIds = new Set();      // ids no numbered one takes: the slug ids of the file's IfcMaterials
  /** Add the material of IFC name `name`, `id` its slug id; returns the id it has (a recorded one's, #381). */
  const addMaterial = (id, name) => {
    const placeholder = id === PLACEHOLDER_MATERIAL;
    const record = placeholder ? undefined : recordedMats.get(name);
    if (record) {
      if (!seenMatIds.has(record.id)) {
        seenMatIds.add(record.id);
        colourMaterialIds.add(record.id);
        materials.push({ ...record });
      }
      return record.id;
    }
    if (!placeholder && recordedMatIds.has(id)) {   // a different material from the recorded one of this id
      if (!numberedIds.has(name)) {
        let n = 2;
        while (recordedMatIds.has(`${id}-${n}`) || takenIds.has(`${id}-${n}`)) n++;
        numberedIds.set(name, `${id}-${n}`);
        takenIds.add(`${id}-${n}`);
      }
      id = numberedIds.get(name);
    }
    if (seenMatIds.has(id)) return id;
    seenMatIds.add(id);
    const style = placeholder ? null : colours.get(name);
    materials.push({
      id, type: 'Material', name, category: 'imported', colour_hex: style?.colour_hex ?? '#888888',
      ...(style?.opacity !== undefined ? { opacity: style.opacity } : {}),
      ifc_material_name: name, properties: {}, interactions: {},
    });
    return id;
  };
  // a material of the colour a product is drawn in (mat-colour-rrggbb, #377, as ifc_importer._mesh_material), or null
  const colourMaterialIds = new Set();   // not IfcMaterials (or restored, #349, #381), so not in the report's material colours
  const addColourMaterial = (product) => {
    const colour = colourOf.colourOfProduct(product.id);
    if (!colour) return null;
    const { colour_hex: hex, opacity } = colour;
    const id = `mat-colour-${hex.slice(1)}${opacity !== undefined ? `-${_roundHalfEven(opacity * 100)}` : ''}`;
    if (!seenMatIds.has(id)) {
      seenMatIds.add(id);
      colourMaterialIds.add(id);
      const name = `Colour ${hex}`;
      materials.push({
        id, type: 'Material', name: `${name}${opacity !== undefined ? ` at ${opacity} opacity` : ''}`, category: 'imported',
        colour_hex: hex, ...(opacity !== undefined ? { opacity } : {}), ifc_material_name: name, properties: {}, interactions: {},
      });
    }
    return id;
  };

  const profiles = new Profiles(adapter);
  // property sets (#281): the OEBF id an export recorded, and the properties, mapped back through ifc/mapping.json
  // the type object's property sets under the product's own, as get_psets (#323)
  const psets = withTypePropertySets(entities, readPropertySets(entities), attributes.typeOf, (p) => readPropertySet(entities, p));
  const qtos = readQuantitySets(entities, unitScales(entities));
  // the mapping an OEBF export carried (#353) fills in what the bundle's own does not have
  const bundle = _bundleProps(entities, psets, warnings);
  const fileMapping = cleanMapping(bundle.Mapping);
  ({ byName: recordedMats, ids: recordedMatIds } = _recordedMaterials(bundle.Materials, fileMapping));

  // Collect IfcMaterial entries
  const named = [...entities.values()].filter(e => e.type === 'IFCMATERIAL' && typeof e.attrs[0] === 'string' && e.attrs[0]);
  for (const e of named) takenIds.add(`mat-${_slugify(e.attrs[0])}`);
  for (const e of named) addMaterial(`mat-${_slugify(e.attrs[0])}`, e.attrs[0]);
  // their classifications (#354): the IfcMaterials of one id contribute in ascending STEP id; they replace a recorded
  // material's (#381), which is not changed in place
  const classified = new Map();   // material id -> items
  for (const stepId of [...classes.materialAssoc.keys()].sort((a, b) => a - b)) {
    const name = entities.get(stepId).attrs[0];
    const items = classes.material(stepId);
    if (typeof name !== 'string' || !name || !items.length) continue;
    const id = addMaterial(`mat-${_slugify(name)}`, name);
    classified.set(id, dedupe(items.map(i => ({ ...i })), classified.get(id)));
  }
  for (const m of materials) if (classified.has(m.id)) m.classifications = classified.get(m.id);
  const rebuilt = new PropertyRebuilder(mergeMapping(await loadMapping(adapter), fileMapping));
  const usedIds = new Set();
  // an Archicad file's proxies classified Wall, Slab, Beam, Column or Roof are read as that class (#312)
  const fromArchicad = isArchicad(entities, psets);
  // presentation layer and classification (#132): a property set value of the same name wins; the IFC attributes
  // (#323) win over both
  const properties = e => ({
    imported_from_ifc: true, ...extras.properties(e, e.id), ...rebuilt.properties(psets.get(e.id), qtos.get(e.id)), ...attributes.of(e),
  });
  /** `fallback`, or `fallback-2`, `-3`... when this import or the bundle already has that id in `dir`. */
  const freeId = async (dir, fallback) => {
    let id = fallback;
    for (let n = 2; usedIds.has(id) || await _exists(adapter, `${dir}/${id}.json`); n++) id = `${fallback}-${n}`;
    usedIds.add(id);
    return id;
  };
  /**
   * The entity's recorded OEBF id, unless this import or the bundle already has it (`dir`); else `fallback`, or
   * `fallback-2`, `-3`... when this import or the bundle already has that id (#327: a GlobalId that slugifies to the same
   * id, eg one differing only in case). A product whose GlobalId the bundle holds never gets here (`keptOf`).
   */
  const idFor = async (e, dir, fallback, label) => {
    const want = oebfIdOf(psets.get(e.id));
    if (want && !usedIds.has(want)) {
      if (!await _exists(adapter, `${dir}/${want}.json`)) { usedIds.add(want); return want; }
    }
    const id = await freeId(dir, fallback);
    if (want && want !== id && !usedIds.has(want)) warnings.push(`${label}: ${dir}/${want}.json is already in the bundle; imported as ${id}`);
    else if (id !== fallback) warnings.push(`${label}: ${dir}/${fallback}.json is already in the bundle as another entity; imported as ${id}`);
    return id;
  };
  /** The id of the further slabs, or openings, one product gives (#395): `<id>-part-<n>`, or numbered when that is taken. */
  const partId = (dir, id, n) => freeId(dir, `${id}-part-${n}`);
  // storeys (#299): groups/<id>.json for each; the sites, buildings and facilities (#326) as hierarchy nodes; and the
  // node each product is in: a storey, a container group named after a site, building or facility, else the default
  const schema = fileSchema(text);
  const spatial = storeyContainment(reader, schema);
  let existingModel = null;
  try { existingModel = await adapter.readJson('model.json'); } catch { /* the caller writes model.json */ }
  // georeferencing (map conversion, projected CRS, site reference): the bundle's is always kept; a bundle with none
  // takes the file's only when it holds nothing placed. A file that differs is moved into the bundle's frame (#360)
  const fileGeoref = readGeoreference(entities, reader.scale);
  const bundleGeoref = existingModel?.georeference ?? null;
  const placed = ['elements', 'slabs', 'objects', 'openings', 'spaces'].some(k => existingModel?.[k]?.length);
  const georeference = bundleGeoref ?? (placed ? null : fileGeoref);
  let move = null, differs = null;
  if (fileGeoref && (bundleGeoref || placed)) {
    const rel = relation(bundleGeoref, fileGeoref);
    move = rel.move;
    // equal blocks are not reported; blocks that differ are, even when nothing moves
    if (rel.moved || rel.reason || !sameJson(bundleGeoref, fileGeoref)) {
      differs = differsEntry(String(fileName), fileGeoref, rel);
      warnings.push(differsText(differs));
    }
  }
  /** Entity `doc` of `folder` as it goes into the bundle: moved when the file is (#360). */
  const place = (folder, doc, options) => (move ? moveDoc(folder, doc, move, options) : doc);
  // the levels before storeys are matched by name and elevation, the file's and those an export recorded alike
  const levels = _recordedLevels(bundle.Levels).map(l => (move && l.id !== DEFAULT_STOREY ? { ...l, elevation: moveZ(l.elevation, move) } : l));
  if (move) for (const s of spatial.storeys) s.z_m = moveZ(s.z_m, move);
  const defaultStorey = levels[0]?.id ?? DEFAULT_STOREY;
  const reserved = [...levels.map(l => l.id), DEFAULT_STOREY];   // ids no other node or group takes (#326)
  const storeys = await _writeStoreys(adapter, spatial.storeys, levels, classes, existingModel);
  const nodes = await _containerNodes(adapter, spatial, storeys, reserved, reader, existingModel);
  if (move) for (const n of nodes.list) n.z_m = moveZ(n.z_m, move);
  // what the bundle already holds by GlobalId (#327), so a product another import wrote is kept, not written again
  const kept = await BundleIndex.read(adapter, existingModel);
  /** The entity the bundle already holds with `e`'s GlobalId (#327), {id, dir, doc, file}, or null; `dir`/`id` where its own import would write it. */
  const keptOf = (e, dir = null, id = null) => kept.of(e, dir, id);
  /** Report product `e` as kept from an earlier import (#327). */
  const dropDuplicate = (e, k) => report.duplicate(e, k.id, k.file);
  const storeyIdSet = new Set(storeys.list.map(s => s.id));
  let defaultUsed = false;
  const held = new Map();          // node id -> ids of the elements, slabs and objects it holds, in import order
  const containersUsed = new Set();   // container node ids something names as parent_group_id
  /** The id of the nearest kept node above `e` (a storey or a container), or '' when there is none. */
  const nodeIdOf = (e) => {
    const n = spatial.nodeOf(e.id);
    return n == null ? '' : (storeys.byEntity.get(n) ?? nodes.byEntity.get(n)?.id ?? '');
  };
  /** The parent_group_id of product `e`: its nearest node, else the default storey; `fallback` before the default. */
  const storeyIdOf = (e, fallback = '') => {
    const id = nodeIdOf(e) || fallback;
    if (id) { if (!storeyIdSet.has(id)) containersUsed.add(id); return id; }
    defaultUsed = true;
    return defaultStorey;
  };
  /** Record that node `parent` holds product `id` (its children in the hierarchy). */
  const hold = (parent, id) => {
    if (!held.has(parent)) held.set(parent, []);
    if (!held.get(parent).includes(id)) held.get(parent).push(id);
  };
  /** The storey a space is on: its nearest node when that is a storey, else the default. */
  const spaceStoreyOf = (e) => {
    const id = nodeIdOf(e);
    if (storeyIdSet.has(id)) return id;
    defaultUsed = true;
    return defaultStorey;
  };
  const walls = new Map();   // IFC entity id -> {elemId, path segments}, for openings
  const slabs = new Map();   // IFC entity id -> {slabId, name, parts}, for slab openings (#258); parts: see partIds
  const partIds = new Map();   // IFC entity id -> the ids of all its slabs, for a product read as several (#395)
  const slabCuts = [];       // [{slabId, rings}] upright solids a boolean cut out of a slab (#258)
  const cuts = [];           // [{elemId, boxes}] solids a boolean cut out of a wall

  // the import report (#298, #317): what each IfcProduct became, as the Python importer's
  const report = new ImportReport(fileName, schema, warnings);
  if (differs) report.georeferenceDiffers.push(differs);
  for (const n of nodes.list) report.imported(n.entity, 'spatial', n.id);   // sites, buildings, facilities (#326)
  const { partsOf, wholeOf } = _aggregates(reader, schema);
  const hasBody = (e) => {
    try { return bodyItems(reader, e).some(i => !CURVE_ITEM.test(i.item.type)); } catch { return false; }
  };
  const imported = [];       // [entity, OEBF id] of each element and slab written, for folding their parts
  const importedIds = new Map();   // IFC entity id -> OEBF id of the element or slab written
  const objectIds = [], symbolIds = [];
  const freeHosts = new Map();     // IFC entity id -> free-standing object id (#316)
  const freeSymbols = new Map();   // (class, predefined, size) -> symbol id

  const meshSymbols = new Map();   // JSON of (class, mesh) -> mesh symbol id (#328)
  /**
   * Product `e` as a free-standing Object with a mesh Symbol (#328): its faceted body `body` ({triangles, itemType})
   * is not a sweep. True when it was written (or the bundle already holds it, #327); false when no mesh could be made.
   */
  const importMesh = async (e, body, label, name) => {
    const k = await keptOf(e, 'objects', `object-${_slugify(_text(e.attrs[0]) ?? '')}`);
    if (k) {
      dropDuplicate(e, k);
      freeHosts.set(e.id, k.id);
      return true;
    }
    const objectId = await _importMeshObject(reader, adapter, e, body, {
      idFor, properties, sourceFile, storeyIdOf, hold, schema, name, addMaterial, addColourMaterial, meshSymbols, freeSymbols, symbolIds, place,
    });
    if (!objectId) return false;
    warnings.push(`${label}: ${body.why ?? `its body (${body.itemType}) is not a sweep`}; it was kept as a mesh`);
    if (body.uncut) warnings.push(`${label}: ${body.uncut} ${body.uncut === 1 ? 'cut' : 'cuts'} in its body could not be made; left out of its mesh`);
    objectIds.push(objectId);
    freeHosts.set(e.id, objectId);
    imported.push([e, objectId]);
    report.imported(e, 'object', objectId, { mesh: true });
    return true;
  };
  /** The faceted body of `e` as a mesh (meshBody), or null. */
  const meshBodyOf = (e) => {
    try { return meshBody(reader, bodyItems(reader, e)); } catch { return null; }
  };

  // The free-standing objects an OEBF export recorded in OEBF_Bundle (#349): their products are claimed before the
  // class loops, their ids reserved before anything else is given one, and their symbols written first
  const byNumber = [...entities.values()].sort((a, b) => a.id - b.id);
  const claimed = new Set();   // STEP ids of the products of a recorded object: no later path reads them
  const restored = [];         // the recorded objects to write, once the elements are in
  const restoredSymbols = new Map();   // recorded symbol id -> the id it was written as
  let library = null;
  try { library = (await adapter.readJson('materials/library.json')).materials; } catch { /* none */ }
  for (const group of claimObjects(byNumber, psets, bundle, schema)) {
    const lead = group.lead.e;
    const fallback = `object-${_slugify(_text(lead.attrs[0]) ?? '')}`;
    const k = await keptOf(lead, 'objects', group.id) ?? await keptOf(lead, 'objects', fallback);
    let id = k?.id;
    if (k) dropDuplicate(lead, k);   // kept from an earlier import (#327), its instances not imported either
    else {
      id = await idFor(lead, 'objects', fallback, `${lead.type} ${_text(lead.attrs[2]) ?? group.id}`);
      const { id: symbolId, ...symbol } = group.symbol;
      if (!restoredSymbols.has(symbolId)) {
        restoredSymbols.set(symbolId, await _writeSymbol(adapter, symbolId, new Set(restoredSymbols.values()), symbol, symbolIds));
        _restoreMaterials(group.symbol, bundle.Materials, library, { materials, seenMatIds, colourMaterialIds });
      }
      restored.push({ ...group, objectId: id });
    }
    freeHosts.set(lead.id, id);
    for (const { n, e } of group.instances) {
      claimed.add(e.id);
      if (e !== lead) report.folded(e, `object ${id} (instance ${n} of its array)`);
    }
  }

  /**
   * One element or slab. `kind` is the STEP class it is read as (IFC_TO_OEBF_TYPE), or null for an element of another
   * class (#298), which is swept with its own class (OEBF_TYPE) as ifc_type. A slab, roof or covering with a closed
   * outline becomes a Slab; otherwise an element.
   */
  const importElement = async (e, kind) => {
    const oebfType = kind ? IFC_TO_OEBF_TYPE[kind] : (OEBF_TYPE[e.type] ?? ifcCase(e.type));
    const covering = kind === 'IFCCOVERING';
    const membrane = covering && e.attrs[8]?.value === 'MEMBRANE';

    const globalId = typeof e.attrs[0] === 'string' ? e.attrs[0] : _makeId();
    const name     = description(e, psets.get(e.id), e.type);   // Name, else the Archicad Element ID (#312)
    const label    = `${e.type} ${name}`;

    // IFC Representation is at attr index 6 for IfcElement subtypes
    const repRef = e.attrs[6] || e.attrs[5];

    // the slabs its body is read as, [{points, thickness, elevation, slopes?, rings (its openings)}], and what to say of them
    let outlines = null, slabMesh = null, items = null;
    const notes = [];
    if (SLAB_TYPES.has(kind)) {
      try {
        items = bodyItems(reader, e);
        const flat = slabOutline(reader, items, { covering });
        // tilted solids: a roof with edge slopes, or with level ones a slab for each part (#395), when that reproduces
        // them exactly; else a mesh (#371)
        const solids = flat ? [] : extrudedSolids(reader, items);
        const tilted = solids.filter(s => isTilted(s.normal));
        if (flat) outlines = [{ ...flat, rings: slabCutRings(reader, items) }];
        else if (tilted.length) {
          let read = null;
          if (solids.length === items.length && solids.every(s => s.polygonal)) {
            const roof = readRoof(solids);
            read = roof ? [{ ...roof, solids: [...solids.keys()] }] : readRoofParts(solids);
            const square = !read && solids.length === 1 ? readSquareRoof(solids[0]) : null;
            if (square) {
              read = [square];
              notes.push('its edges are cut square to its slope; they were made upright, its top face and volume kept');
            } else if (read?.length > 1) notes.push(`its body has level and tilted parts; it was read as ${read.length} slabs`);
          }
          if (read) {
            outlines = read.map(r => ({
              points: r.outline, thickness: r.thickness, elevation: r.elevation, slopes: r.edge_slopes_deg,
              // a cutter of the whole body makes an opening only in the parts it reaches (#395)
              rings: slabCutRings(reader, r.solids.map(i => items[i])).filter(q => read.length === 1 || ringsOverlap(r.outline, q)),
            }));
          } else if (tilted.length > 1 || runsVertically(tilted[0].run) || panelOnSlab(solids)) {
            const body = bodyTriangles(reader, items);
            if (body && !body.unread.length) slabMesh = { mesh: { ...body, why: 'its body is tilted solids that give no roof' } };
            else if (solids.length === 1) warnings.push(`${label}: its body is not level; it was imported as a swept element`);
          }
        }
        const slanted = outlines ? unreadCuts(reader, items) : 0;
        if (slanted) notes.push(`${slanted} ${slanted === 1 ? 'cut in its body is' : 'cuts in its body are'} not upright; left out of the slab`);
        // a faceted body (#328, #330): a horizontal upright prism with one outline loop is a Slab of that boundary;
        // any other faceted slab (sloping, irregular) is kept as a mesh
        const body = outlines ? null : meshBody(reader, items);
        let prism = null;
        if (body) {
          prism = prismSlab(body.triangles);
          if (!prism) slabMesh = { mesh: body };
        } else if (!outlines && items.length && !items.some(i => SWEEP_ITEM.test(i.item.type))) {
          // a surface model, say, that is such a prism (#377, as ifc_importer._faceted_slab); otherwise an element
          const shape = bodyShape(reader, items);
          if (shape && !shape.unread.length && shape.triangles.length <= MAX_MESH_TRIANGLES) prism = prismSlab(shape.triangles);
        }
        if (prism) outlines = [{ ...prism, rings: [] }];
      } catch (err) { warnings.push(`${label}: ${err.message}`); }
    }
    // not a flat outline: swept as an element (as the Python importer), also when its shape cannot be read at all
    let shape = slabMesh;
    if (!outlines && !shape) {
      try { shape = _elementShape(reader, e, warnings, label); } catch (err) { warnings.push(`${label}: ${err.message}`); }
    }
    // a faceted body no sweep reproduces exactly (#328): a free-standing object with a mesh symbol; when no mesh can be
    // made of it, the old approximation
    if (shape?.mesh) {
      if (await importMesh(e, shape.mesh, label, name)) return;
      shape = null;
      try { shape = _elementShape(reader, e, warnings, label, false); } catch (err) { warnings.push(`${label}: ${err.message}`); }
    }
    // a body of several solids that is neither a slab nor a mesh (#338, #371)
    const solids = SLAB_TYPES.has(kind) && !outlines ? (items ?? []).filter(({ item }) => item.type === 'IFCEXTRUDEDAREASOLID').length : 0;
    if (shape && solids > 1) warnings.push(`${label}: its body is ${solids} solids that are not level; only the first is imported`);
    // _elementShape warns of a body it cannot read; a slab with none at all is warned of here
    if (!outlines && !shape && items?.length === 0) warnings.push(`${label}: it has no body shape; it was given a placeholder path`);

    const baseId = `imp-${_slugify(globalId).slice(0, 22)}`;
    const dir = outlines ? 'slabs' : 'elements';
    // the bundle already holds this product from an earlier import (#327): the first is kept and this one is not
    // written; openings, groups and parts of this import refer to the kept entity
    const k = await keptOf(e, dir, baseId);
    if (k) {
      dropDuplicate(e, k);
      imported.push([e, k.id]);
      importedIds.set(e.id, k.id);
      if (k.dir === 'slabs') {
        const parts = k.parts.length > 1 ? await _keptParts(adapter, k.parts) : null;   // each part of the first import (#395)
        slabs.set(e.id, { slabId: k.id, name, parts });
        if (parts) partIds.set(e.id, parts.map(p => p.slabId));
      }
      else if (k.dir === 'elements' && typeof k.doc.path_id === 'string') {
        let segs = shape?.segments ?? null;
        if (shape && !shape.regions) { try { segs = clipPath(reader, shape.items, shape.segments, shape.height, shape.thickness).segments; } catch { /* the axis */ } }
        // openings are placed on this file's segments, then measured again along the kept path (#388, _onKeptPath)
        let keptPath = null;
        if (segs) { try { keptPath = await adapter.readJson(`paths/${k.doc.path_id}.json`); } catch { /* cannot be measured */ } }
        if (segs) walls.set(e.id, { elemId: k.id, pathId: k.doc.path_id, segments: segs, kept: { path: keptPath }, name, thickness: shape?.thickness ?? 0.2, height: shape?.height, isWall: isA(e.type, 'IFCWALL', schema), storeyId: k.doc.parent_group_id ?? '' });
      }
      return;
    }
    for (const note of notes) warnings.push(`${label}: ${note}`);
    const elemId = await idFor(e, dir, baseId, label);
    const parent = storeyIdOf(e);
    if (outlines) {
      const parts = [];   // [{slabId, ring}], the rings in the bundle's frame
      for (const [n, outline] of outlines.entries()) {
        const slabId = n ? await partId(dir, elemId, n + 1) : elemId;
        const pathId = await _freePathId(adapter, `path-${slabId}`, usedIds);
        hold(parent, slabId);
        if (outline.rings.length) slabCuts.push({ slabId, rings: outline.rings });
        const pts = outline.points.map(p => [p[0], p[1], 0]);
        await _writePath(adapter, pathId, name, pts.map((a, i) => ({ type: 'line', start: a, end: pts[(i + 1) % pts.length] })), { closed: true, place, boundary: true });
        await adapter.writeJson(`slabs/${slabId}.json`, place('slabs', {
          $schema:          'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/slab.schema.json',
          id:               slabId,
          type:             'Slab',
          description:      name,
          ifc_type:         covering ? 'IfcSlab' : oebfType,
          ...(membrane ? { function: 'membrane' } : covering ? { function: 'finish' } : {}),
          boundary_path_id: pathId,
          thickness_m:      _r4(outline.thickness),
          ...(outline.slopes ? { edge_slopes_deg: outline.slopes } : {}),
          material_id:      _slabMaterial(reader, e, addMaterial),   // whatever its body (#330)
          elevation_m:      _r4(outline.elevation),
          parent_group_id:  parent,
          properties:       properties(e),
          provenance:       _provenance(sourceFile, e),
          ...classificationsDoc(classes, e),
        }));
        slabIds.push(slabId);
        parts.push({ slabId, ring: _placedRing(outline.points, place) });
      }
      slabs.set(e.id, { slabId: elemId, name, parts: parts.length > 1 ? parts : null });
      if (parts.length > 1) partIds.set(e.id, parts.map(p => p.slabId));
      imported.push([e, elemId]);
      importedIds.set(e.id, elemId);
      report.imported(e, 'slab', elemId);
      return;
    }

    // never a path of the bundle's or of this import (#327)
    const pathId = await _freePathId(adapter, `path-${elemId}`, usedIds);
    hold(parent, elemId);

    let segments, profileId, bandHeight = null;
    const caps = { cap_start: 'flat', cap_end: 'flat' };
    if (shape?.regions) {
      segments = shape.segments;
      // a column's section lies in world axes, so the move's turn goes into the profile (#360)
      const turned = move && _isVertical(segments)
        ? { ...shape, regions: turnRegions(shape.regions, move, segments[0].end[2] > segments[0].start[2]) } : shape;
      profileId = await profiles.region(reader, e, turned, addMaterial);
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
      bandHeight = clipped.height;
      profileId = await profiles.band(reader, e, shape.thickness, clipped.height, addMaterial, shape.centred);
    }
    // an unread slab or roof keeps its material (#330)
    if (!shape && SLAB_TYPES.has(kind) && (layerProfile(reader, e) || primaryMaterial(reader, e))) {
      profileId = await profiles.band(reader, e, PLACEHOLDER_THICKNESS, null, addMaterial);
    }
    if (!profileId) profileId = await profiles.placeholder(addMaterial);

    // a wall whose axis comes back to where it began is a loop (#190)
    const loop = !!segments && !shape?.regions && segments.length >= 2 && Math.hypot(...segments[0].start.map((v, k) => v - segments.at(-1).end[k])) < 1e-4;
    const raw = segments ? null : _extractPathSegment(entities, repRef);
    if (move && Math.abs(move.turn_deg) > 1e-7 && !shape?.regions && _isVertical(segments ?? [{ start: Object.values(raw.start), end: Object.values(raw.end) }])) {
      warnings.push(`${label}: its path is vertical and its section of layers cannot be turned with the move; it is not turned`);
    }
    await _writePath(adapter, pathId, name, segments, { closed: loop, raw, place });
    await adapter.writeJson(`elements/${elemId}.json`, place('elements', {
      $schema:        'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/element.schema.json',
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
      parent_group_id: parent,
      properties:     properties(e),
      provenance:     _provenance(sourceFile, e),
      ...classificationsDoc(classes, e),
    }));
    elementIds.push(elemId);
    imported.push([e, elemId]);
    importedIds.set(e.id, elemId);
    report.imported(e, 'element', elemId);
    if (segments) walls.set(e.id, { elemId, pathId, segments, name, thickness: shape?.thickness ?? 0.2, height: bandHeight, isWall: isA(e.type, 'IFCWALL', schema), storeyId: parent });
  };

  // The classes read first (walls, slabs, roofs, beams, columns, coverings; an Archicad proxy as the class its
  // classification names, #312). An aggregate with no body of its own (a roof made of slabs) is folded into its parts.
  const done = new Set();
  const assemblies = [];   // wholes with no body whose parts include an element: written as groups (#324)
  const isAssembly = (e, parts) => isA(e.type, 'IfcElement', schema) && !HANDLED_LATER.some(c => isA(e.type, c, schema))
    && parts.some(p => isA(p.type, 'IfcElement', schema));
  // Read class by class, then the classified proxies, each in STEP number order, as the Python importer does (#346): the
  // first product read gets a property key two sets share and a profile id two build-ups share.
  const byKind = new Map(Object.keys(IFC_TO_OEBF_TYPE).map(k => [k, []]));   // kind -> products of the class
  const proxies = new Map();                                                 // kind -> proxies classified as it
  for (const e of byNumber) {
    if (claimed.has(e.id)) continue;
    const own = Object.keys(IFC_TO_OEBF_TYPE).find(k => isA(e.type, k, schema));
    if (own) { byKind.get(own).push(e); continue; }
    const kind = fromArchicad ? extras.proxyType(e, e.id) : null;
    if (!IFC_TO_OEBF_TYPE[kind]) continue;
    if (!proxies.has(kind)) proxies.set(kind, []);
    proxies.get(kind).push(e);
  }
  for (const [kind, e] of [...byKind, ...proxies].flatMap(([k, es]) => es.map(x => [k, x]))) {
    done.add(e.id);
    const parts = partsOf.get(e.id) ?? [];
    if (!hasBody(e) && parts.length) {
      if (isAssembly(e, parts)) assemblies.push(e);
      else report.folded(e, `its ${parts.length} parts`);
      continue;
    }
    await importElement(e, kind);
  }

  // Every other element with a body of its own (#298, as ifc_importer._other_elements): footings, stairs, railings,
  // members, plates, furniture, proxies, terminals... Not a door, window or opening (read with the openings), nor a
  // class skipped by design, nor an aggregate with no body (folded into its parts), nor a part of an element that has
  // a body (folded into it). One with no body at all is skipped.
  const others = [];
  for (const e of byNumber) {
    if (done.has(e.id) || claimed.has(e.id) || !isA(e.type, 'IfcElement', schema) || HANDLED_LATER.some(c => isA(e.type, c, schema))) continue;
    const reason = skipReason(e.type, schema);
    if (reason) { report.skipped(e, reason); continue; }
    const whole = wholeOf.get(e.id);
    if (whole && hasBody(whole)) { report.folded(e, `${ifcCase(whole.type)} ${_text(whole.attrs[2]) ?? _text(whole.attrs[0])}`); continue; }
    if (!hasBody(e)) {
      const parts = partsOf.get(e.id) ?? [];
      if (isAssembly(e, parts)) assemblies.push(e);
      else if (parts.length) report.folded(e, `its ${parts.length} part${parts.length === 1 ? '' : 's'}`);
      else report.skipped(e, 'it has no body shape');
      continue;
    }
    others.push(e);
  }
  for (const e of others) {
    const sets = psets.get(e.id);
    const free = FREE_STANDING.some(c => isA(e.type, c, schema));
    const body = meshBodyOf(e);   // a faceted body (#328)
    const instance = sets?.OEBF_Element?.Instance;
    if ((free || body) && Number.isInteger(instance) && instance > 1) {
      report.skipped(e, `instance ${instance} of an arrayed object an OEBF export wrote; the first instance is re-imported`);
      continue;
    }
    if (free) {
      const k = await keptOf(e, 'objects', `object-${_slugify(_text(e.attrs[0]) ?? '')}`);
      if (k) {   // kept from an earlier import (#327)
        dropDuplicate(e, k);
        freeHosts.set(e.id, k.id);
        continue;
      }
      // a box symbol only when the body is exactly its box; any other faceted body is kept as a mesh (#328)
      const label = `${e.type} ${description(e, sets, e.type)}`;
      if (body && !isExactTurnedBox(body.triangles, _planTurn(reader, e)) && await importMesh(e, body, label, description(e, sets, e.type))) continue;
      const objectId = await _importFreeObject(reader, adapter, e, freeSymbols, symbolIds,
        { idFor, properties, sourceFile, storeyIdOf, hold, schema, name: description(e, sets, e.type), place });
      if (objectId) {
        objectIds.push(objectId);
        freeHosts.set(e.id, objectId);
        report.imported(e, 'object', objectId);
        continue;
      }
    }
    // an OEBF export's element of another class (a duct a system lists, #325) is in OEBF_Bundle.Elements: re-imported
    // from its shape, as a wall is; anything else with an OEBF id was an object
    // a mesh object an OEBF export wrote (#328) is re-imported from its faceted body
    if (oebfIdOf(sets) && !Object.hasOwn(bundle.Elements ?? {}, oebfIdOf(sets)) && !body) {
      report.skipped(e, 'an OEBF export wrote it as an object; only doors and windows in openings and '
        + 'free-standing stairs, ramps, railings and furniture are re-imported');
      continue;
    }
    await importElement(e, null);
  }

  // the recorded objects (#349), held under their storeys after the elements, so those keep their places
  for (const group of restored) {
    const lead = group.lead.e;
    const { placement, moved, arrayKept } = objectPlacement(reader, group);
    if (moved) warnings.push(`object ${group.objectId}: it was moved or turned in another tool since the OEBF export; its position and rotation are taken from the IFC`);
    if (arrayKept) warnings.push(`object ${group.objectId}: its instances in the file are not all where its array puts them; the array in the OEBF record was kept`);
    // a free-standing object has no host; the properties rebuilt from the IFC replace the record's, as a slab opening's
    const { properties: _, host_element_id: _h, path_id: _p, path_position: _a, opening_id: _o, base_height_m: _b, ...record } = group.record;
    const parent = storeyIdOf(lead);
    hold(parent, group.objectId);
    await adapter.writeJson(`objects/${group.objectId}.json`, place('objects', {
      ...record, ...placement, id: group.objectId, symbol_id: restoredSymbols.get(record.symbol_id), parent_group_id: parent,
      ..._openingProperties({ properties }, lead),
      provenance: _provenance(sourceFile, lead),
      ...classificationsDoc(classes, lead),
    }));
    objectIds.push(group.objectId);
    report.imported(lead, 'object', group.objectId, { mesh: group.symbol.geometry_definition === 'mesh' });
  }

  const groupIds = await _importAssemblies(adapter, assemblies, {
    partsOf, wholeOf, childIds: new Map([...importedIds, ...freeHosts].map(([k, id]) => [k, partIds.get(k) ?? [id]])), idFor, properties, sourceFile, storeyIdOf, report, keptOf, guard,
    taken: [...storeys.list.map(s => s.id), ...nodes.list.map(n => n.id), ...reserved],
  });

  await _importOpenings(reader, adapter, walls, cuts, openingIds, warnings, objectIds, symbolIds,
    { idFor, partId, properties, sourceFile, slabs, slabCuts, bundle, usedIds, storeyIdOf, nodeIdOf, hold, report, importedIds, freeHosts, claimed, partsOf, keptOf, dropDuplicate, guard, place, warnings, warnedOpenings: new Set() });
  const spaceIds = await _importSpaces(reader, adapter, warnings, { psets, sourceFile, usedIds, storeyIdOf: spaceStoreyOf, report, keptOf, dropDuplicate, place });
  // IFC groups and systems (#325): after every entity they may list as a member
  const ifcGroupIds = await _importGroups(entities, adapter, {
    idFor, report, sourceFile, classes, keptOf, guard, partIds,
    properties: e => ({ imported_from_ifc: true, ...rebuilt.properties(psets.get(e.id), qtos.get(e.id)), ...attributes.of(e) }),
    taken: new Set([...usedIds, ...storeys.list.map(s => s.id), ...nodes.list.map(n => n.id), ...reserved, ...groupIds, ...elementIds, ...slabIds, ...openingIds, ...objectIds, ...spaceIds]),
  });
  groupIds.push(...ifcGroupIds);
  // the parts of an imported element (a wall written as parts, #202) are in it
  for (const [e, id] of imported) {
    for (const part of partsOf.get(e.id) ?? []) report.folded(part, `${ifcCase(e.type)} ${oebfIdOf(psets.get(e.id)) ?? _text(e.attrs[0]) ?? id}`);
  }
  report.finish(entities);
  // one line for the GlobalIds the bundle already held (#327); the report lists each under duplicates
  const dropped = report.duplicateCount();
  if (dropped.dropped) warnings.push(`${dropped.dropped} product${dropped.dropped === 1 ? ' was' : 's were'} already in the bundle from an earlier import (same GlobalId) and ${dropped.dropped === 1 ? 'was' : 'were'} not written again; the first import is kept`);
  if (dropped.merged) warnings.push(`${dropped.merged} group${dropped.merged === 1 ? ' was' : 's were'} already in the bundle from an earlier import (same GlobalId); the first is kept and takes this file's members`);
  report.setMaterialColours(materials.filter(m => m.id !== PLACEHOLDER_MATERIAL && !colourMaterialIds.has(m.id) && colours.has(m.name))
    .map(m => ({ material: m.name, ...colours.get(m.name) })));
  // properties from other tools' sets go back to the same sets on export (as ifc_importer writes ifc/mapping.json),
  // with what an OEBF export's own mapping adds (#353)
  await _writeMapping(adapter, fileMapping, rebuilt.added, materials, warnings);
  // the default storey (#326): written only when something fell to it, as storeyManager writes a storey group; a
  // recorded level that is one of the file's storeys is listed already (#339)
  const storeyList = [...storeys.list];
  let fallback = null;   // the default storey when no IFC storey is it: {id, name, z_m}
  if (defaultUsed && !storeyList.some(s => s.id === defaultStorey)) {
    const lv = levels[0];
    fallback = { id: defaultStorey, name: lv ? lv.name || lv.id : 'Imported', z_m: lv ? lv.elevation : 0 };
    let g = null;
    try { g = await adapter.readJson(`groups/${defaultStorey}.json`); } catch { /* free */ }
    if (!g) await adapter.writeJson(`groups/${defaultStorey}.json`, {
      $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json', id: defaultStorey, type: 'Group', description: fallback.name, ifc_type: 'IfcBuildingStorey', name: fallback.name, z_m: fallback.z_m,
    });
    const at = storeyList.findIndex(s => s.z_m > fallback.z_m);
    storeyList.splice(at < 0 ? storeyList.length : at, 0, fallback);
  }
  // a site, building or facility that holds a product directly is a container group of its own (#326)
  const containerIds = [];
  for (const n of nodes.list) {
    if (!containersUsed.has(n.id)) continue;
    containerIds.push(n.id);
    if (await _exists(adapter, `groups/${n.id}.json`)) continue;   // the same node, kept from an earlier import (#327)
    await adapter.writeJson(`groups/${n.id}.json`, {
      $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json', id: n.id, type: 'Group', description: n.name, ifc_type: n.ifc_type, name: n.name, z_m: n.z_m,
      provenance: _provenance(sourceFile, n.entity),
    });
  }
  const hierarchy = _hierarchy(spatial, storeys, nodes, held, fallback, classes);
  let model = null;
  try { model = await adapter.readJson('model.json'); } catch { /* the caller writes model.json */ }
  if (model) {
    // the containers (#326), the assembly groups (#324), then the IFC groups (#325) join any groups model.json already
    // lists, none twice
    const added = [...containerIds, ...groupIds];
    const groups = added.length ? { groups: [...new Set([...(Array.isArray(model.groups) ? model.groups : []), ...added])] } : {};
    await adapter.writeJson('model.json', {
      ...model, hierarchy: mergeHierarchy(model.hierarchy, hierarchy),
      ...groups, ...(georeference ? { georeference } : {}),
    });
  }
  return {
    projectName, elementIds, slabIds, openingIds, objectIds, symbolIds, spaceIds, groupIds, containerIds, hierarchy,
    storeys: storeyList, materials, warnings, georeference, report: report.toDict(),
  };
}

/**
 * Add the imported mapping entries to ifc/mapping.json (#353), keeping all that is in it. A file that is there but
 * cannot be read is left as it is.
 */
async function _writeMapping(adapter, fileMapping, added, materials, warnings) {
  const { doc, unreadable } = await readMappingDocument(adapter);
  if (unreadable) {
    warnings.push('ifc/mapping.json cannot be read as a JSON object; it was left as it is and no mapping entries were added');
    return;
  }
  let library = null;
  try { library = await adapter.readJson('materials/library.json'); } catch { /* the caller writes it */ }
  const materialIds = new Set([...(Array.isArray(library?.materials) ? library.materials : []), ...materials].map(m => m?.id));
  const next = mappingDocument(doc, fileMapping, added, materialIds);
  if (next) await adapter.writeJson('ifc/mapping.json', next);
}

/**
 * The model.json hierarchy of an import (#326, as ifc_importer.Storeys.hierarchy): the kept nodes nested as in the
 * file under the project, node children first (in file order), then the ids of the products each holds (`held`); the
 * default storey, when used and not one of the file's (`fallback`), at the root after the nodes.
 */
function _hierarchy(spatial, storeys, nodes, held, fallback, classes) {
  const name = _text(spatial.project?.attrs[2]);
  const root = {
    type: 'Project', id: 'project-root', description: name ?? 'Imported', ...classificationsDoc(classes, spatial.project),
    children: [],
  };
  const zOf = new Map(storeys.list.map(s => [s.id, s.z_m]));
  const out = new Map();   // STEP id -> node doc
  for (const n of spatial.nodes) {
    const node = n.type === 'Storey' ? null : nodes.byEntity.get(n.entity.id);
    const id = n.type === 'Storey' ? storeys.byEntity.get(n.entity.id) : node?.id;
    if (!id) continue;
    const label = n.type === 'Storey' ? storeys.list.find(s => s.id === id).name : node.name;
    const gid = _text(n.entity.attrs[0]);
    out.set(n.entity.id, {
      type: n.type, id, name: label, description: label, ifc_type: n.ifc_type, ...(gid ? { global_id: gid } : {}),
      // a storey's classifications are on its group, not its node
      ...(n.type === 'Storey' ? { elevation: zOf.get(id) } : classificationsDoc(classes, n.entity)), children: [],
    });
  }
  for (const n of spatial.nodes) {
    const doc = out.get(n.entity.id);
    if (doc) (out.get(n.parent) ?? root).children.push(doc);
  }
  if (fallback) {
    const doc = { type: 'Storey', id: fallback.id, name: fallback.name, description: fallback.name, elevation: fallback.z_m, children: [] };
    out.set(null, doc);
    root.children.push(doc);
  }
  for (const doc of out.values()) doc.children.push(...(held.get(doc.id) ?? []));
  return root;
}

/**
 * The bundle's hierarchy with an import's merged in (#326): a node the bundle already has (by id, anywhere) takes the
 * imported fields (but keeps its GlobalId, #327, and its elevation, #388) and children, none twice; a new node is added
 * under its imported parent.
 * The root and a node already there keep their classifications and take the new ones, none twice (#354). No bundle
 * hierarchy: the imported one.
 */
export function mergeHierarchy(existing, imported) {
  if (!existing || typeof existing !== 'object') return structuredClone(imported);
  const root = structuredClone(existing);
  const find = (node, id) => {
    if (!node || typeof node !== 'object') return null;
    if (node.id === id) return node;
    for (const c of node.children ?? []) { const hit = find(c, id); if (hit) return hit; }
    return null;
  };
  const merge = (target, from) => {
    if (from.classifications?.length) target.classifications = dedupe(from.classifications, [...(target.classifications ?? [])]);
    if (!Array.isArray(target.children)) target.children = [];
    for (const c of from.children ?? []) {
      if (typeof c === 'string') {
        if (!target.children.includes(c)) target.children.push(c);
        continue;
      }
      if (!c || typeof c !== 'object') continue;
      const { children, classifications, ...fields } = c;   // the lists are united by merge, not replaced
      let node = find(root, c.id);
      // a node already there keeps its GlobalId: the first import's (#327), so a later file can still find it by it;
      // and its elevation, which is that of the storey group kept (#388)
      if (node) {
        Object.assign(node, fields, typeof node.global_id === 'string' ? { global_id: node.global_id } : {},
          typeof node.elevation === 'number' ? { elevation: node.elevation } : {});
      }
      else { node = { ...fields, ...(classifications ? { classifications: [] } : {}), children: [] }; target.children.push(node); }
      merge(node, c);
    }
  };
  merge(root, imported);
  return root;
}

/**
 * The sites, buildings, facilities and facility parts of the file (#326) with their node ids: prefix + slug of the
 * name, else `unnamed`, made unique with `-2`, `-3`... against the storeys, the `reserved` ids, the other nodes, and a
 * group file or a hierarchy node of the bundle that is not the same node (same ifc_type and name), so a re-import
 * gives the same ids. Returns {list: [{id, type, name, ifc_type, entity, z_m}], byEntity}.
 */
async function _containerNodes(adapter, spatial, storeys, reserved, reader, model) {
  const list = [], byEntity = new Map();
  const taken = new Set([...storeys.list.map(s => s.id), ...reserved]);
  const findNode = (node, id) => {
    if (!node || typeof node !== 'object') return null;
    if (node.id === id) return node;
    for (const c of node.children ?? []) { const hit = findNode(c, id); if (hit) return hit; }
    return null;
  };
  // the bundle's nodes by GlobalId (#327): an earlier import's site, building or facility of the same GlobalId is reused
  const byGlobalId = new Map();
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (CONTAINER_TYPES.includes(node.type) && typeof node.global_id === 'string' && typeof node.id === 'string' && !byGlobalId.has(node.global_id)) byGlobalId.set(node.global_id, node.id);
    for (const c of Array.isArray(node.children) ? node.children : []) walk(c);
  };
  walk(model?.hierarchy);
  for (const n of spatial.nodes) {
    if (!CONTAINER_TYPES.includes(n.type)) continue;
    const base = `${NODE_PREFIX[n.type]}${_slugify(n.name) || 'unnamed'}`;
    const known = byGlobalId.get(_text(n.entity.attrs[0]));
    let id = known && !taken.has(known) ? known : base;
    for (let k = 2; id !== known; k++) {
      if (!taken.has(id)) {
        let g = null;
        try { g = await adapter.readJson(`groups/${id}.json`); } catch { /* free */ }
        const h = findNode(model?.hierarchy, id);
        const same = (d) => !d || (d.ifc_type === n.ifc_type && (d.name ?? d.description) === n.name);
        if (same(g) && same(h)) break;
      }
      id = `${base}-${k}`;
    }
    taken.add(id);
    let z = 0;
    try { if (reader.get(n.entity.attrs[5])?.type === 'IFCLOCALPLACEMENT') z = placementMatrix(reader, n.entity.attrs[5])[2][3]; } catch { /* 0 */ }
    const node = { id, type: n.type, name: n.name, ifc_type: n.ifc_type, entity: n.entity, z_m: _r6(z) + 0 };
    list.push(node);
    byEntity.set(n.entity.id, node);
  }
  return { list, byEntity };
}

const _text = (v) => (typeof v === 'string' && v ? v : null);

/** PredefinedType of an assembly's whole (IFC2X3 IfcRoof: ShapeType), or null when `$`, NOTDEFINED or USERDEFINED. */
function _predefinedType(e) {
  const at = productAttributes(e.type)?.predefined;
  const raw = at == null ? null : e.attrs[at]?.value;
  return typeof raw === 'string' && raw !== 'NOTDEFINED' && raw !== 'USERDEFINED' ? raw : null;
}

/**
 * Each assembly (#324: an IfcElement with no body that aggregates elements, docs/plans/2026-12-19-ifc-assemblies.md) as
 * groups/<id>.json with its imported parts and nested assemblies as children, in the order of the IfcRelAggregates.
 * Returns the group ids, parents before the groups nested in them.
 */
async function _importAssemblies(adapter, assemblies, ctx) {
  if (!assemblies.length) return [];
  const { partsOf, wholeOf, childIds, idFor, properties, sourceFile, storeyIdOf, report } = ctx;
  const taken = new Set(ctx.taken);
  const groupOf = new Map();   // IFC entity id -> group id
  const keptGroups = new Map();   // IFC entity id -> the bundle's group of the same GlobalId (#327)
  for (const e of assemblies) {
    const name = _text(e.attrs[2]);
    const base = `group-${_slugify(_text(e.attrs[0]) ?? name ?? _makeId())}`;
    const k = await ctx.keptOf?.(e, 'groups', base);
    if (k?.dir === 'groups') {
      keptGroups.set(e.id, k);
      taken.add(k.id);
      groupOf.set(e.id, k.id);
      continue;
    }
    let id = await idFor(e, 'groups', base, `${e.type} ${name ?? ''}`.trim());
    for (let n = 2; taken.has(id) || await _exists(adapter, `groups/${id}.json`); n++) id = `${base}-${n}`;
    taken.add(id);
    groupOf.set(e.id, id);
  }
  // parents first: walk down from the assemblies that are not part of another one
  const ordered = [], seen = new Set();
  const visit = (e) => {
    if (seen.has(e.id)) return;
    seen.add(e.id);
    ordered.push(e);
    for (const p of partsOf.get(e.id) ?? []) if (groupOf.has(p.id)) visit(p);
  };
  for (const e of assemblies) if (!groupOf.has(wholeOf.get(e.id)?.id)) visit(e);
  for (const e of assemblies) visit(e);   // any left over (a cycle)
  for (const e of ordered) {
    const id = groupOf.get(e.id);
    const name = _text(e.attrs[2]);
    const children = [];
    for (const p of partsOf.get(e.id) ?? []) {
      for (const child of groupOf.has(p.id) ? [groupOf.get(p.id)] : childIds.get(p.id) ?? []) {
        if (child && !children.includes(child)) children.push(child);
      }
    }
    const k = keptGroups.get(e.id);
    if (k) {   // the first import's group is kept and takes this import's parts too (#327)
      const added = await _addChildren(adapter, ctx.guard, k, children);
      report.imported(e, 'group', id);
      report.duplicate(e, id, k.file, added);
      continue;
    }
    const predefined = _predefinedType(e);
    const parent = storeyIdOf(e);
    await adapter.writeJson(`groups/${id}.json`, {
      $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json', id, type: 'Group',
      description: name ?? ifcCase(e.type),
      ifc_type: ifcCase(e.type),
      ...(name ? { name } : {}),
      ...(predefined ? { ifc_predefined_type: predefined } : {}),
      parent_group_id: parent,
      children,
      properties: properties(e),
      provenance: _provenance(sourceFile, e),
      ...classificationsDoc(sourceFile.classes, e),
    });
    report.imported(e, 'group', id);
  }
  return ordered.map(e => groupOf.get(e.id));
}

/**
 * Each IFC group and system (#325, docs/plans/2026-12-20-ifc-groups.md; the classes of ifcGroups.js) as
 * groups/<id>.json, in file order: its imported members as children, in the order of the IfcRelAssignsToGroup (and
 * IfcRelAssignsToGroupByFactor) RelatedObjects, relations by ascending STEP id, none twice; no parent_group_id (a
 * system may span storeys). A group with no imported member is still written. Each is reported as imported, with the
 * count of members found and kept. `taken` holds every id the import has given so far. Returns the group ids.
 */
async function _importGroups(entities, adapter, { idFor, report, sourceFile, classes, properties, taken, keptOf, guard, partIds }) {
  const groups = [...entities.values()].filter(e => groupClass(e.type));
  if (!groups.length) return [];
  const members = new Map(groups.map(e => [e.id, []]));   // group STEP id -> member STEP ids, in order, none twice
  const rels = [...entities.values()].filter(e => e.type === 'IFCRELASSIGNSTOGROUP' || e.type === 'IFCRELASSIGNSTOGROUPBYFACTOR')
    .sort((a, b) => a.id - b.id);
  for (const rel of rels) {
    const list = members.get(rel.attrs[6]?.id);
    if (!list) continue;
    for (const ref of Array.isArray(rel.attrs[4]) ? rel.attrs[4] : []) {
      if (ref?.id != null && ref.id !== rel.attrs[6].id && !list.includes(ref.id)) list.push(ref.id);
    }
  }
  const groupOf = new Map();   // group STEP id -> group id
  const keptGroups = new Map();   // group STEP id -> the bundle's group of the same GlobalId (#327)
  for (const e of groups) {
    const name = _text(e.attrs[2]);
    const base = `group-${_slugify(_text(e.attrs[0]) ?? name ?? _makeId())}`;
    const k = await keptOf?.(e, 'groups', base);
    if (k?.dir === 'groups') {
      keptGroups.set(e.id, k);
      taken.add(k.id);
      groupOf.set(e.id, k.id);
      continue;
    }
    let id = await idFor(e, 'groups', base, `${groupClass(e.type).name} ${name ?? ''}`.trim());
    if (taken.has(id)) {
      id = base;
      for (let n = 2; taken.has(id) || await _exists(adapter, `groups/${id}.json`); n++) id = `${base}-${n}`;
    }
    taken.add(id);
    groupOf.set(e.id, id);
  }
  for (const e of groups) {
    const cls = groupClass(e.type);
    const id = groupOf.get(e.id);
    const name = _text(e.attrs[2]);
    const children = [];
    let found = 0;   // members kept: one read as several slabs counts once (#395)
    for (const m of members.get(e.id)) {
      const child = groupOf.get(m) ?? report.importedId(m);
      if (!child || child === id || children.includes(child)) continue;
      children.push(child, ...(partIds?.get(m) ?? []).filter(p => p !== child && !children.includes(p)));
      found++;
    }
    const k = keptGroups.get(e.id);
    if (k) {   // the first import's group is kept and takes this import's members too (#327)
      const added = await _addChildren(adapter, guard, k, children);
      report.importedGroup(e, cls.name, id, members.get(e.id).length, found);
      report.duplicate(e, id, k.file, added);
      continue;
    }
    const raw = cls.predefined == null ? null : e.attrs[cls.predefined];
    const predefined = raw?.type === 'enum' && raw.value !== 'NOTDEFINED' && raw.value !== 'USERDEFINED' ? raw.value : null;
    const longName = cls.longName == null ? null : _text(e.attrs[cls.longName]);
    await adapter.writeJson(`groups/${id}.json`, {
      $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json', id, type: 'Group',
      description: name ?? cls.name,
      ifc_type: cls.name,
      ...(name ? { name } : {}),
      ...(predefined ? { ifc_predefined_type: predefined } : {}),
      children,
      properties: { ...properties(e), ...(longName ? { ifc_long_name: longName } : {}) },
      provenance: { ..._provenance(sourceFile, e), ifc_class: cls.name },
      ...classificationsDoc(classes, e),
    });
    report.importedGroup(e, cls.name, id, members.get(e.id).length, found);
  }
  return groups.map(e => groupOf.get(e.id));
}

/** Add `children` to the bundle's group `kept` ({id, doc}), none twice (#327); returns how many were added. */
async function _addChildren(adapter, guard, kept, children) {
  const have = Array.isArray(kept.doc.children) ? kept.doc.children : [];
  const extra = children.filter(c => c !== kept.id && !have.includes(c));
  if (!extra.length) return 0;
  kept.doc = { ...kept.doc, children: [...have, ...extra] };
  guard?.allow(`groups/${kept.id}.json`);
  await adapter.writeJson(`groups/${kept.id}.json`, kept.doc);
  return extra.length;
}

/**
 * The aggregation of elements (IfcRelAggregates): `partsOf` IFC entity id -> its parts (any product), `wholeOf` part id
 * -> the element it is a part of (as ifc_importer._parts and _whole).
 */
function _aggregates(reader, schema) {
  const partsOf = new Map(), wholeOf = new Map();
  for (const [, rel] of reader.entities) {
    if (rel.type !== 'IFCRELAGGREGATES') continue;
    const whole = reader.get(rel.attrs[4]);
    if (!whole) continue;
    const parts = (rel.attrs[5] ?? []).map(reader.get).filter(Boolean);
    if (!parts.length) continue;
    partsOf.set(whole.id, (partsOf.get(whole.id) ?? []).concat(parts));
    if (isA(whole.type, 'IfcElement', schema)) for (const p of parts) if (!wholeOf.has(p.id)) wholeOf.set(p.id, whole);
  }
  return { partsOf, wholeOf };
}

/** 'IfcStairFlight' -> 'stair-flight'. */
function _classKind(ifcClass) {
  return ifcClass.replace(/^Ifc/, '').replace(/(?!^)(?=[A-Z])/g, '-').toLowerCase();
}

/** Degrees anticlockwise from +X of the product's placement X axis seen from above; 0 when it has none or it is upright. */
function _planTurn(reader, e) {
  try {
    const m = placementMatrix(reader, e.attrs[5]);
    const [x, y] = [m[0][0], m[1][0]];
    if (Math.hypot(x, y) < 1e-6) return 0;
    const turn = Math.round(Math.atan2(y, x) * 180 / Math.PI * 1e4) / 1e4;
    return Math.abs(turn) < 1e-4 ? 0 : turn + 0;
  } catch {
    return 0;
  }
}

// freeBox (the box round a body in its turned plan frame) is in ifcMesh.js, re-exported here
export { freeBox };

/**
 * A stair, ramp, railing or piece of furniture as a free-standing Object (#316, as ifc_importer._import_free_object)
 * with a box Symbol of its own size, read from its body in the product's own plan frame. Returns the object id, or
 * null when its body gives no box (it is then imported as an element).
 */
async function _importFreeObject(reader, adapter, e, symbols, symbolIds, ctx) {
  let points = null;
  try { points = allBodyPoints(reader, bodyItems(reader, e)); } catch { /* no box */ }
  if (!points || points.length < 2) return null;
  const turn = _planTurn(reader, e);
  const { position, width, depth, height } = freeBox(points, turn);
  if (Math.min(width, depth, height) < 1e-3) return null;
  const ifcClass = ifcCase(e.type);
  // PredefinedType: attribute 12 of an IFC4 stair flight (after its riser and tread counts), 8 of the others; IFC2X3
  // has none on these classes (attribute 8 there is a stair's or ramp's ShapeType)
  const at = e.type === 'IFCSTAIRFLIGHT' ? 12 : 8;
  const raw = !String(ctx.schema ?? '').startsWith('IFC2X3') ? e.attrs[at]?.value : null;
  const predefined = typeof raw === 'string' && raw !== 'NOTDEFINED' && raw !== 'USERDEFINED' ? raw : null;
  const mm = (v) => Math.round(v * 1000);
  const [w, d, h] = [mm(width), mm(depth), mm(height)];
  const key = [ifcClass, predefined, w, d, h].join('|');
  if (!symbols.has(key)) {
    const kind = _classKind(ifcClass);
    const taken = new Set(symbols.values());
    let symbolId = `symbol-imported-${kind}-${w}x${d}x${h}`;
    if (taken.has(symbolId) && predefined) symbolId += `-${_slugify(predefined)}`;
    for (let n = 2, base = symbolId; taken.has(symbolId); n++) symbolId = `${base}-${n}`;
    symbolId = await _writeSymbol(adapter, symbolId, taken, {
      $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/symbol.schema.json', type: 'Symbol',
      description: `Imported ${kind.replace(/-/g, ' ')}, ${w} x ${d} x ${h} mm`,
      ifc_type: ifcClass,
      parameters: { width_m: _r4(width), depth_m: _r4(depth), height_m: _r4(height) },
      geometry_definition: 'box',
      ...(predefined ? { ifc_predefined_type: predefined } : {}),
    }, symbolIds);
    symbols.set(key, symbolId);
  }
  const name = _text(e.attrs[2]) ?? ctx.name ?? ifcClass;
  const objectId = await ctx.idFor(e, 'objects', `object-${_slugify(_text(e.attrs[0]) ?? _makeId())}`, `${e.type} ${name}`);
  const parent = ctx.storeyIdOf(e);
  ctx.hold?.(parent, objectId);
  await adapter.writeJson(`objects/${objectId}.json`, ctx.place('objects', {
    $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/object.schema.json', id: objectId, type: 'Object',
    description: name, ifc_type: ifcClass,
    symbol_id: symbols.get(key), position, rotation_deg: turn,
    parameter_overrides: {},
    parent_group_id: parent,
    properties: ctx.properties(e),
    provenance: _provenance(ctx.sourceFile, e),
    ...classificationsDoc(ctx.sourceFile.classes, e),
  }));
  return objectId;
}

/**
 * Product `e` as a free-standing Object with a mesh Symbol (#328, as ifc_importer's mesh objects): the object stands at
 * the bottom centre of its body's box in the product's plan-turned frame, turned rotation_deg (the placement's plan
 * turn); the symbol's vertices are relative to that point in that frame (ifcMesh.meshSymbolGeometry) and its material
 * is the product's, as a slab gets it. Identical meshes of one class share a symbol `symbol-mesh-<kind>-<n>`. Returns
 * the object id, or null when the body leaves no triangles.
 */
async function _importMeshObject(reader, adapter, e, body, ctx) {
  const turn = _planTurn(reader, e);
  const geom = meshSymbolGeometry(body.triangles, turn);
  if (!geom || Math.max(geom.width, geom.depth, geom.height) < 1e-3) return null;
  const ifcClass = ifcCase(e.type);
  const mesh = { ...geom.mesh, material_id: _meshMaterial(reader, e, ctx) };
  const predefined = String(ctx.schema ?? '').startsWith('IFC2X3') ? null : _predefinedType(e);
  const key = JSON.stringify([ifcClass, predefined, mesh]);
  if (!ctx.meshSymbols.has(key)) {
    const kind = _classKind(ifcClass);
    const taken = new Set([...ctx.meshSymbols.values(), ...ctx.freeSymbols.values()]);
    let symbolId = `symbol-mesh-${kind}-1`;
    for (let n = 2; taken.has(symbolId); n++) symbolId = `symbol-mesh-${kind}-${n}`;
    const mm = (v) => Math.round(v * 1000);
    symbolId = await _writeSymbol(adapter, symbolId, taken, {
      $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/symbol.schema.json', type: 'Symbol',
      description: `Imported ${kind.replace(/-/g, ' ')} mesh, ${mm(geom.width)} x ${mm(geom.depth)} x ${mm(geom.height)} mm, ${mesh.triangles.length} triangles`,
      ifc_type: ifcClass,
      parameters: { width_m: _r4(geom.width), depth_m: _r4(geom.depth), height_m: _r4(geom.height) },
      geometry_definition: 'mesh',
      mesh,
      ...(predefined ? { ifc_predefined_type: predefined } : {}),
    }, ctx.symbolIds);
    ctx.meshSymbols.set(key, symbolId);
  }
  const name = _text(e.attrs[2]) ?? ctx.name ?? ifcClass;
  const objectId = await ctx.idFor(e, 'objects', `object-${_slugify(_text(e.attrs[0]) ?? _makeId())}`, `${e.type} ${name}`);
  const parent = ctx.storeyIdOf(e);
  ctx.hold?.(parent, objectId);
  await adapter.writeJson(`objects/${objectId}.json`, ctx.place('objects', {
    $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/object.schema.json', id: objectId, type: 'Object',
    description: name, ifc_type: ifcClass,
    symbol_id: ctx.meshSymbols.get(key), position: geom.position, rotation_deg: turn,
    parameter_overrides: {},
    parent_group_id: parent,
    properties: ctx.properties(e),
    provenance: _provenance(ctx.sourceFile, e),
    ...classificationsDoc(ctx.sourceFile.classes, e),
  }));
  return objectId;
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
 * this import and against the bundle's spaces. A space whose footprint cannot be read takes its seed from the world XY
 * of its placement when an OEBF export marked it so (OEBF_Element.SeedAtPlacement true, #358), else is skipped with a
 * warning. A space whose nearest node is not a storey goes to the default storey (#326; `storeyIdOf`). Returns the space ids written.
 */
async function _importSpaces(reader, adapter, warnings, { psets, sourceFile, usedIds, storeyIdOf, report, keptOf, dropDuplicate, place }) {
  const skip = (e, label, reason) => (report ? report.skipped(e, reason) : warnings.push(`skipped ${label}: ${reason}`));
  const out = [];
  for (const [, e] of reader.entities) {
    if (e.type !== 'IFCSPACE') continue;
    const k = await keptOf?.(e);
    if (k) { dropDuplicate(e, k); continue; }   // kept from an earlier import (#327)
    const sets = psets.get(e.id);
    const oebfId = oebfIdOf(sets);
    const [name, number] = spaceNames(e, oebfId);
    const label = `IfcSpace ${typeof e.attrs[2] === 'string' && e.attrs[2] ? e.attrs[2] : `#${e.id}`}`;
    let found = null;
    try { found = e.attrs[6] ? spaceSeed(reader, e) : null; } catch { /* no footprint */ }
    let sx, sy;
    if (found) {
      [sx, sy] = [_r4(found.seed[0]), _r4(found.seed[1])];
      if (!found.inside([sx, sy])) [sx, sy] = found.seed;   // rounding to 0.1 mm must not move it out
    } else if (sets?.OEBF_Element?.SeedAtPlacement === true && reader.get(e.attrs[5])?.type === 'IFCLOCALPLACEMENT') {
      const m = placementMatrix(reader, e.attrs[5]);
      [sx, sy] = [_r6(m[0][3]), _r6(m[1][3])];
    } else {
      skip(e, label, 'its footprint could not be read, so it has no seed point');
      continue;
    }
    const storeyId = storeyIdOf(e);
    const base = oebfId ?? `space-${_slugify(name) || _slugify(typeof e.attrs[0] === 'string' ? e.attrs[0] : _makeId())}`;
    let id = base;
    for (let n = 2; usedIds.has(id) || await _exists(adapter, `spaces/${id}.json`); n++) id = `${base}-${n}`;
    usedIds.add(id);
    const props = {};
    for (const [k, v] of Object.entries(sets?.OEBF_Properties ?? {})) {
      if (k !== 'id' && ['string', 'number', 'boolean'].includes(typeof v)) props[k] = v;
    }
    if (number !== null) props.number = number;
    Object.assign(props, sourceFile.attributes?.of(e));   // ObjectType and type name (#323); Description is description
    const doc = { $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/space.schema.json', id, type: 'Space', name, storey_id: storeyId, seed: { x: sx, y: sy } };
    if (typeof e.attrs[3] === 'string' && e.attrs[3]) doc.description = e.attrs[3];
    if (Object.keys(props).length) doc.properties = props;
    doc.provenance = _provenance(sourceFile, e);
    Object.assign(doc, classificationsDoc(sourceFile.classes, e));
    await adapter.writeJson(`spaces/${id}.json`, place('spaces', doc));
    out.push(id);
    report?.imported(e, 'space', id);
  }
  return out;
}

/**
 * The file's spatial structure and what each product is contained in (#299, #326, as ifc_importer.Storeys): `storeys` is
 * [{entity, name, z_m}] lowest first (stable), z_m the world Z of the storey's placement, else its Elevation, else 0;
 * `nodes` is [{entity, type, ifc_type, name, parent}] for every IfcBuildingStorey, IfcSite, IfcBuilding, IfcFacility
 * and IfcFacilityPart (ifcSpatial.spatialKind), in file order (a walk down IfcRelAggregates from the project,
 * relations by ascending STEP id), `parent` the STEP id of the nearest kept node it is aggregated into, else null (the
 * project). `nodeOf(entityId)` is the STEP id of the nearest kept node above a product, or null; `storeyOf(entityId)`
 * the nearest IfcBuildingStorey, or null. A product goes up its IfcRelContainedInSpatialStructure, then up
 * IfcRelAggregates (an IfcSpace to its storey, a slab in an IfcRoof to the roof's storey).
 */
export function storeyContainment(reader, schema = null) {
  const contained = new Map(), parentOf = new Map(), childrenOf = new Map();
  const storeys = [], kept = new Map(), rels = [], projects = [];
  for (const [, e] of reader.entities) {
    if (e.type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE' && e.attrs[5]?.type === 'ref') {
      for (const r of e.attrs[4] ?? []) if (r?.type === 'ref' && !contained.has(r.id)) contained.set(r.id, e.attrs[5].id);
    } else if (e.type === 'IFCRELAGGREGATES' && e.attrs[4]?.type === 'ref') {
      rels.push(e);
    } else if (e.type === 'IFCPROJECT') {
      projects.push(e);
    } else if (e.type === 'IFCBUILDINGSTOREY') {
      const name = typeof e.attrs[2] === 'string' && e.attrs[2].trim() ? e.attrs[2].trim() : 'Storey';
      let z = 0;
      if (reader.get(e.attrs[5])?.type === 'IFCLOCALPLACEMENT') z = placementMatrix(reader, e.attrs[5])[2][3];
      else if (typeof e.attrs[9] === 'number') z = e.attrs[9] * reader.scale;
      storeys.push({ entity: e, name, z_m: _r4(z) });
    }
    const kind = spatialKind(e, schema);
    if (kind) kept.set(e.id, { entity: e, type: kind[0], ifc_type: kind[1], name: kind[0] === 'Storey' ? null : spatialName(e, kind[1]) });
  }
  rels.sort((a, b) => a.id - b.id);
  for (const rel of rels) {
    const whole = rel.attrs[4].id;
    for (const r of rel.attrs[5] ?? []) {
      if (r?.type !== 'ref') continue;
      if (!parentOf.has(r.id)) parentOf.set(r.id, whole);
      if (!childrenOf.has(whole)) childrenOf.set(whole, []);
      childrenOf.get(whole).push(r.id);
    }
  }
  storeys.sort((a, b) => a.z_m - b.z_m);
  // file order: depth first down the aggregation from each project
  const order = new Map();
  const stack = projects.map(p => p.id).reverse();
  while (stack.length) {
    const id = stack.pop();
    if (order.has(id)) continue;
    order.set(id, order.size);
    const kids = childrenOf.get(id) ?? [];
    for (let i = kids.length - 1; i >= 0; i--) if (!order.has(kids[i])) stack.push(kids[i]);
  }
  const rank = (id) => order.get(id) ?? order.size + id;
  const nodeParent = (id) => {
    const seen = new Set([id]);
    let n = parentOf.get(id);
    while (n != null && !seen.has(n)) {
      seen.add(n);
      if (kept.has(n)) return n;
      n = parentOf.get(n) ?? contained.get(n);
    }
    return null;
  };
  const nodes = [...kept.values()].sort((a, b) => rank(a.entity.id) - rank(b.entity.id))
    .map(n => ({ ...n, parent: nodeParent(n.entity.id) }));
  const nearest = (stop) => {
    const memo = new Map();
    const up = (id, seen) => {
      if (id == null || seen.has(id)) return null;
      seen.add(id);
      if (stop(id)) return id;
      return up(contained.get(id), seen) ?? up(parentOf.get(id), seen);
    };
    return (id) => {
      if (!memo.has(id)) { const seen = new Set([id]); memo.set(id, up(contained.get(id), seen) ?? up(parentOf.get(id), seen)); }
      return memo.get(id);
    };
  };
  const storeyOf = nearest(id => reader.entities.get(id)?.type === 'IFCBUILDINGSTOREY');
  const nodeOf = nearest(id => kept.has(id));
  const project = projects[0] ?? null;
  return { storeys, nodes, storeyOf, nodeOf, project };
}

/** The valid storeys an OEBF export recorded in OEBF_Bundle.Levels (as ifc_importer.Storeys). */
function _recordedLevels(levels) {
  return (Array.isArray(levels) ? levels : []).filter(lv => lv && typeof lv.id === 'string' && SLUG.test(lv.id) && typeof lv.elevation === 'number');
}

/** The level of a storey group kept from an earlier import (#388), else `z`, this file's. */
function _keptZ(group, z) {
  const kept = group?.z_m ?? group?.elevation_m;
  return typeof kept === 'number' ? kept : z;
}

/**
 * Write each storey as groups/<id>.json (`storey-<name>`, as storeyManager._writeStorey); a storey group the bundle
 * already has with the same name and elevation (to 1 mm) is reused, so importing a file again does not repeat its
 * storeys; another file of that id moves the new one to `-2`, `-3`... A storey group that is kept is listed at its own
 * level, not this file's (#388). Returns {list: [{id, name, z_m}], byEntity}.
 */
async function _writeStoreys(adapter, storeys, recorded = [], classes = null, model = null) {
  const list = [], byEntity = new Map(), taken = new Set([DEFAULT_STOREY]);   // the default storey's id is reserved (#326)
  // the storeys of the bundle's hierarchy by GlobalId (#327): an earlier import's storey of the same GlobalId is reused
  const byGlobalId = new Map();
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.type === 'Storey' && typeof n.global_id === 'string' && typeof n.id === 'string' && !byGlobalId.has(n.global_id)) byGlobalId.set(n.global_id, n.id);
    for (const c of Array.isArray(n.children) ? n.children : []) walk(c);
  };
  walk(model?.hierarchy);
  // levels an OEBF export recorded (OEBF_Bundle.Levels): a storey of the same name and elevation (1 mm) is that level
  // again, so a round trip keeps the storey ids (#299). A new storey takes none of the recorded ids.
  const reserved = new Set(recorded.map(l => l.id));
  const matched = new Set();
  for (const s of storeys) {
    const lv = recorded.find(l => !matched.has(l.id) && (l.name || l.id) === s.name && Math.abs(l.elevation - s.z_m) < 1e-3);
    if (lv) {
      matched.add(lv.id);
      let g = null;
      try { g = await adapter.readJson(`groups/${lv.id}.json`); } catch { /* free */ }
      if (!g) await adapter.writeJson(`groups/${lv.id}.json`, {
        $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json', id: lv.id, type: 'Group', description: s.name, ifc_type: 'IfcBuildingStorey', name: s.name, z_m: s.z_m,
        ...classificationsDoc(classes, s.entity),
      });
      taken.add(lv.id);
      byEntity.set(s.entity.id, lv.id);
      list.push({ id: lv.id, name: s.name, z_m: _keptZ(g, s.z_m) });
      continue;
    }
    const same = byGlobalId.get(_text(s.entity.attrs[0]));
    if (same && !taken.has(same)) {
      let g;
      try { g = await adapter.readJson(`groups/${same}.json`); } catch { /* gone: a new storey below */ }
      if (g !== undefined) {
        taken.add(same);
        byEntity.set(s.entity.id, same);
        list.push({ id: same, name: s.name, z_m: _keptZ(g, s.z_m) });
        continue;
      }
    }
    const base = `storey-${_slugify(s.name) || 'unnamed'}`;
    let id = base;
    for (let n = 2; ; n++) {
      if (!taken.has(id) && !reserved.has(id)) {
        let g = null;
        try { g = await adapter.readJson(`groups/${id}.json`); } catch { /* free */ }
        if (!g) {
          await adapter.writeJson(`groups/${id}.json`, {
            $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json', id, type: 'Group', description: s.name, ifc_type: 'IfcBuildingStorey', name: s.name, z_m: s.z_m,
            ...classificationsDoc(classes, s.entity),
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
 * (the filler's class, a door or window, is kept as its ifc_type) with the IfcOpeningElement's properties (#355), and
 * each box a boolean cut out of a wall (no product, so no properties).
 */
async function _importOpenings(reader, adapter, walls, cuts, openingIds, warnings, objectIds = [], symbolIds = [], ctx) {
  const report = ctx.report;
  const skip = (e, reason, detail = null, legacy = null) => (report ? report.skipped(e, reason, detail) : warnings.push(legacy));
  const fillers = new Map();   // opening entity id -> IFC class of what fills it
  const fillerEntities = new Map();   // opening entity id -> the doors and windows that fill it
  const symbols = new Map();   // size key -> symbol id
  const placedFillers = new Set();
  for (const [, e] of reader.entities) {
    if (e.type !== 'IFCRELFILLSELEMENT') continue;
    const filler = reader.get(e.attrs[5]);
    if (filler && !ctx.claimed?.has(filler.id) && (filler.type === 'IFCDOOR' || filler.type === 'IFCWINDOW')) {
      fillers.set(e.attrs[4]?.id, filler.type === 'IFCDOOR' ? 'IfcDoor' : 'IfcWindow');
      fillerEntities.set(e.attrs[4]?.id, [...(fillerEntities.get(e.attrs[4]?.id) ?? []), filler]);
    }
  }
  const write = async (id, name, wall, placed, ifcType, product) => {
    const doc = {
      $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/opening.schema.json', id, type: 'Opening', description: name || 'Opening',
      host_element_id: wall.elemId, path_id: wall.pathId,
      path_position: _r4(placed.position), width_m: _r4(placed.width), height_m: _r4(placed.height), sill_height_m: _r4(Math.max(placed.sill, 0)),
    };
    if (ifcType) doc.ifc_type = ifcType;
    doc.provenance = _provenance(ctx.sourceFile, product);
    Object.assign(doc, _openingProperties(ctx, product), classificationsDoc(ctx.sourceFile.classes, product));
    await adapter.writeJson(`openings/${id}.json`, _onKeptPath('openings', ctx.place('openings', doc), wall, ctx));
    openingIds.push(id);
    if (product) report?.imported(product, 'opening', id);
  };
  const byNumber = [...reader.entities.values()].sort((a, b) => a.id - b.id);   // as the Python importer reads them (#346)
  for (const e of byNumber) {
    if (e.type !== 'IFCRELVOIDSELEMENT') continue;
    const voiding = reader.get(e.attrs[5]);
    if (ctx.claimed?.has(voiding?.id)) continue;
    let hostId = e.attrs[4]?.id;
    const freeId = ctx.freeHosts?.get(hostId);
    if (freeId && voiding) {   // a recess or sink hole in furniture (#316): the object is a box, so it holds the void
      const as = ctx.claimed?.has(hostId) ? 'its recorded symbol' : 'a box';
      report?.folded(voiding, `free-standing object ${freeId} (${as}; the void is not cut)`);
      continue;
    }
    if (ctx.importedIds && !ctx.importedIds.has(hostId)) {
      // a host folded into its parts (a roof made of one slab, #298) lends the cut to its part
      const inParts = (ctx.partsOf?.get(hostId) ?? []).filter(p => ctx.importedIds.has(p.id));
      if (inParts.length === 1) hostId = inParts[0].id;
      else {
        if (voiding) {
          const host = reader.entities.get(hostId);
          skip(voiding, 'the element it cuts was not imported', host ? productLabel(host) : null);
        }
        continue;
      }
    }
    const slab = ctx.slabs?.get(hostId);
    if (slab && voiding) {
      for (const filler of fillerEntities.get(voiding.id) ?? []) {
        skip(filler, 'it fills an opening in a slab; doors and windows in slabs are not imported yet', `slab ${slab.slabId}`,
          `${filler.type} ${typeof filler.attrs[2] === 'string' ? filler.attrs[2] : ''} fills an opening in slab ${slab.slabId}; doors and windows in slabs are not imported yet`);
        placedFillers.add(filler.id);
      }
      await _importSlabVoid(reader, adapter, voiding, slab, fillers.get(voiding.id), openingIds, warnings, ctx);
      continue;
    }
    const wall = walls.get(hostId);
    const opening = voiding;
    if (opening && !wall && ctx.importedIds) skip(opening, 'the element it cuts could not be read back', ctx.importedIds.get(hostId));
    if (!wall || !opening) continue;
    const label = typeof opening.attrs[2] === 'string' ? opening.attrs[2] : null;
    let placed = null;
    try { const pts = bodyPoints(reader, opening); placed = pts && placeOnPath(pts, wall.segments); } catch { /* skipped below */ }
    if (!placed || placed.width < 1e-3 || placed.height < 1e-3) {
      skip(opening, 'its shape is not a box the importer can place', null, `skipped opening ${label ?? opening.attrs[0]}: its shape is not a box the importer can place`);
      continue;
    }
    const baseId = `opening-${_slugify(typeof opening.attrs[0] === 'string' ? opening.attrs[0] : _makeId())}`;
    const k = await ctx.keptOf?.(opening, 'openings', baseId);
    let id;
    if (k) {   // kept from an earlier import (#327): its doors and windows are hung in the kept opening
      ctx.dropDuplicate(opening, k);
      id = k.id;
    } else {
      id = await ctx.idFor(opening, 'openings', baseId, `IFCOPENINGELEMENT ${label ?? ''}`);
      await write(id, label, wall, placed, fillers.get(opening.id), opening);
    }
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
      await _writeSlabOpening(adapter, id, `Cut ${n + 1} in slab ${slabId}`, slabId, ring, null, _provenance(ctx.sourceFile, null), {}, ctx.usedIds, ctx.place);
      openingIds.push(id);
    }
  }
  // a door or window that is in no opening is hung on the wall it stands in, without an opening: of the walls standing
  // over one another on several storeys, the one its middle is level with, then the nearest in plan (#346)
  for (const filler of ['IFCDOOR', 'IFCWINDOW'].flatMap(type => byNumber.filter(e => e.type === type))) {
    if (placedFillers.has(filler.id) || ctx.claimed?.has(filler.id)) continue;
    let host = null;
    try {
      const pts = bodyPoints(reader, filler);
      for (const wall of walls.values()) {
        if (!wall.isWall) continue;
        const placed = pts && placeOnPath(pts, wall.segments);
        if (!placed || placed.width < 1e-3 || placed.height < 1e-3 || placed.gap > HOST_GAP) continue;
        if (placed.offset > wall.thickness / 2 + HOST_GAP) continue;
        const middle = placed.sill + placed.height / 2;
        const level = Math.round(Math.max(0, -middle, middle - (wall.height || Infinity)) * 1000);
        const offset = _r4(placed.offset);
        if (!host || level < host.level || (level === host.level && offset < host.offset)) host = { wall, placed, level, offset };
      }
    } catch { /* no host below */ }
    if (!host) {
      skip(filler, 'it is in no opening and stands in no imported wall, so it has no host', null,
        `skipped ${filler.type} ${typeof filler.attrs[2] === 'string' ? filler.attrs[2] : ''}: it is in no opening and stands in no imported wall, so it has no host`);
      continue;
    }
    await _writeFiller(reader, adapter, filler, null, host.placed, host.wall, symbols, objectIds, symbolIds, ctx);
  }
}

const SLUG = /^[a-z0-9][a-z0-9-]*$/;

/**
 * { properties } of an opening's IFC product (#355): what an object has, less imported_from_ifc (its provenance says
 * so); {} when there is no product or nothing is left. Call it only for an opening being written: it adds mapping entries.
 */
function _openingProperties(ctx, product) {
  if (!product) return {};
  const { imported_from_ifc: _, ...properties } = ctx.properties(product);
  return Object.keys(properties).length ? { properties } : {};
}

/**
 * The project's OEBF_Bundle set decoded (#106): { key: parsed JSON } for the keys the browser reads (Openings and
 * Paths, #258; Mapping, #353; Objects and Symbols, #349; Materials, #349 and #381); a key that is not valid JSON is left
 * out with a warning.
 */
function _bundleProps(entities, psets, warnings) {
  const project = [...entities.values()].find(e => e.type === 'IFCPROJECT');
  const props = (project && psets.get(project.id)?.OEBF_Bundle) ?? {};
  const out = {};
  for (const key of ['Openings', 'Paths', 'Levels', 'Elements', 'Mapping', 'Objects', 'Symbols', 'Materials']) {
    if (typeof props[key] !== 'string' || !props[key]) continue;
    try { out[key] = JSON.parse(props[key]); } catch { warnings.push(`OEBF_Bundle.${key} is not valid JSON; ignored`); }
  }
  return out;
}

/**
 * An IfcRelVoidsElement whose host was imported as a Slab (#258, as ifc_importer._import_slab_void): the slab opening
 * an OEBF export recorded in OEBF_Bundle when it is there for this slab, with the IFC's properties in place of the
 * record's (#355), else one read from the opening's shape (its first upright extruded solid, else the plan hull of its
 * body). Skipped with a warning when neither can be read. A host read as several slabs (#395) has an opening in each one the
 * shape overlaps in plan, the further ones `<id>-part-2`, `-3`...; in the first when it overlaps none.
 */
async function _importSlabVoid(reader, adapter, opening, slab, fillerClass, openingIds, warnings, ctx) {
  const label = typeof opening.attrs[2] === 'string' ? opening.attrs[2] : null;
  const baseId = `opening-${_slugify(typeof opening.attrs[0] === 'string' ? opening.attrs[0] : _makeId())}`;
  const k = await ctx.keptOf?.(opening, 'openings', baseId);
  if (k) { ctx.dropDuplicate(opening, k); return; }   // kept from an earlier import (#327)
  const id = await ctx.idFor(opening, 'openings', baseId, `IFCOPENINGELEMENT ${label ?? ''}`);
  const provenance = _provenance(ctx.sourceFile, opening);
  const classified = classificationsDoc(ctx.sourceFile.classes, opening);
  const doc = ctx.bundle?.Openings?.[id];
  const path = doc && ctx.bundle?.Paths?.[doc.boundary_path_id];
  if (doc?.id === id && doc.host_element_id === slab.slabId && path && SLUG.test(String(path.id ?? '')) && path.id === doc.boundary_path_id) {
    await adapter.writeJson(`paths/${path.id}.json`, ctx.place('paths', path, { boundary: true }));
    // the properties rebuilt from the IFC replace the record's (#355), as its classifications do (#322)
    const { properties: _, ...record } = doc;
    await adapter.writeJson(`openings/${id}.json`, ctx.place('openings', { ...record, ..._openingProperties(ctx, opening), provenance, ...classified }));
    openingIds.push(id);
    ctx.report?.imported(opening, 'opening', id);
    return;
  }
  let ring = null;
  try { ring = openingRing(reader, opening); } catch { /* warned below */ }
  if (!ring) {
    if (ctx.report) ctx.report.skipped(opening, 'its plan outline in the slab cannot be read', `slab ${slab.slabId}`);
    else warnings.push(`skipped opening ${label ?? opening.attrs[0]} in slab ${slab.slabId}: its plan outline cannot be read`);
    return;
  }
  const extra = { ..._openingProperties(ctx, opening), ...classified };
  const placed = slab.parts ? _placedRing(ring, ctx.place) : null;
  const over = (slab.parts ?? []).filter(p => p.ring && ringsOverlap(p.ring, placed)).map(p => p.slabId);
  for (const [n, slabId] of (over.length ? over : [slab.slabId]).entries()) {
    const openingId = n ? await ctx.partId('openings', id, n + 1) : id;
    await _writeSlabOpening(adapter, openingId, label, slabId, ring, fillerClass, provenance, extra, ctx.usedIds, ctx.place);
    openingIds.push(openingId);
  }
  ctx.report?.imported(opening, 'opening', id);
}

/** Plan ring `ring` [[x, y]] of the file in the bundle's frame (`place`, #360). */
function _placedRing(ring, place) {
  return place('paths', { segments: ring.map(p => ({ start: _pt(p) })) }, { boundary: true }).segments.map(s => [s.start.x, s.start.y]);
}

/** [{slabId, ring}] of the slabs an earlier import read one product as (BundleIndex), the ring null when it cannot be read. */
async function _keptParts(adapter, parts) {
  const out = [];
  for (const { id, doc } of parts) {
    let ring = null;
    try { ring = (await adapter.readJson(`paths/${doc.boundary_path_id}.json`)).segments.map(s => [s.start.x, s.start.y]); } catch { /* not known */ }
    out.push({ slabId: id, ring });
  }
  return out;
}

/** A slab opening and its closed boundary path, `ring` in world plan metres, written anticlockwise (as ifc_importer._write_slab_opening). */
async function _writeSlabOpening(adapter, id, name, slabId, ring, ifcType, provenance, extra = {}, usedIds = null, place = (folder, doc) => doc) {
  if (area(ring) < 0) ring = [...ring].reverse();
  // never a path of the bundle's (#327)
  const pathId = usedIds ? await _freePathId(adapter, `path-${id}`.slice(0, 120), usedIds) : `path-${id}`.slice(0, 128);
  await adapter.writeJson(`paths/${pathId}.json`, place('paths', {
    $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/path.schema.json', id: pathId, type: 'Path', description: `Imported outline of ${name || id}`, closed: true,
    segments: ring.map((a, i) => ({ type: 'line', start: _pt(a), end: _pt(ring[(i + 1) % ring.length]) })),
    tags: ['imported', 'opening'],
  }, { boundary: true }));
  const doc = { $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/opening.schema.json', id, type: 'Opening', description: name || 'Opening', host_element_id: slabId, boundary_path_id: pathId };
  if (ifcType) doc.ifc_type = ifcType;
  if (provenance) doc.provenance = provenance;
  Object.assign(doc, extra);
  await adapter.writeJson(`openings/${id}.json`, doc);
}

/**
 * A door or window as an Object on its wall, with a box Symbol of its own size (as the Python importer's
 * _import_filler). Without an opening, `box` is where the filler itself stands and its height above the path is kept.
 * Returns true when written.
 */
async function _writeFiller(reader, adapter, filler, openingId, box, wall, symbols, objectIds, symbolIds, ctx) {
  const baseObjectId = `object-${_slugify(typeof filler.attrs[0] === 'string' ? filler.attrs[0] : _makeId())}`;
  const k = await ctx.keptOf?.(filler, 'objects', baseObjectId);
  if (k) { ctx.dropDuplicate(filler, k); return true; }   // kept from an earlier import (#327)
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
    symbolId = await _writeSymbol(adapter, symbolId, new Set(symbols.values()), {
      $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/symbol.schema.json', type: 'Symbol',
      description: `Imported ${kind}, ${mm(width)} x ${mm(height)} mm`,
      ifc_type: ifcClass, parameters: { width_m: _r4(width), depth_m: _r4(depth), height_m: _r4(height) },
      geometry_definition: 'box',
      ...(predefined ? { ifc_predefined_type: predefined } : {}),
    }, symbolIds);
    symbols.set(key, symbolId);
  }
  const name = typeof filler.attrs[2] === 'string' && filler.attrs[2] ? filler.attrs[2] : ifcClass;
  const objectId = await ctx.idFor(filler, 'objects', baseObjectId, `${filler.type} ${name}`);
  const parent = ctx.storeyIdOf ? ctx.storeyIdOf(filler, wall.storeyId) : (wall.storeyId || '');
  ctx.hold?.(parent, objectId);
  const doc = ctx.place('objects', {
    $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/object.schema.json', id: objectId, type: 'Object',
    description: name, ifc_type: ifcClass,
    symbol_id: symbols.get(key), host_element_id: wall.elemId, path_id: wall.pathId,
    path_position: _r4(box.position + box.width / 2),
    ...(openingId ? { opening_id: openingId } : { base_height_m: _r4(Math.max(box.sill, 0)) }),
    parameter_overrides: {}, parent_group_id: parent,
    properties: ctx.properties(filler),
    provenance: _provenance(ctx.sourceFile, filler),
    ...classificationsDoc(ctx.sourceFile.classes, filler),
  });
  await adapter.writeJson(`objects/${objectId}.json`, _onKeptPath('objects', doc, wall, ctx));
  objectIds.push(objectId);
  ctx.report?.imported(filler, 'object', objectId);
  return true;
}

/**
 * Write symbol `doc` as `id`, or reuse the bundle's symbol of that id when it is the same (#327: a door of the same size
 * from another file); a different symbol of that id moves this one to `id-2`, `-3`... `taken`: ids this import gave
 * other symbols. Returns the id; a symbol written is added to `symbolIds`.
 */
async function _writeSymbol(adapter, id, taken, doc, symbolIds) {
  for (let n = 2, base = id; ; id = `${base}-${n++}`) {
    if (taken.has(id)) continue;
    const full = { $schema: doc.$schema, id, ...doc };
    let have = null;
    try { have = await adapter.readJson(`symbols/${id}.json`); } catch { /* free */ }
    // in any order of keys (#349): a recorded symbol need not list them as the bundle's does
    if (have && sameJson(have, JSON.parse(JSON.stringify(full)))) return id;
    if (have) continue;
    await adapter.writeJson(`symbols/${id}.json`, full);
    symbolIds.push(id);
    return id;
  }
}

/**
 * The materials an OEBF export recorded (OEBF_Bundle.Materials, #381): {byName, ids}. `byName` is IFC name -> record,
 * first by the name the export wrote (`mapping`, the file's), then, for one the mapping does not name, by its own name;
 * the first record wins.
 */
function _recordedMaterials(recorded, mapping) {
  const list = (Array.isArray(recorded) ? recorded : []).filter(m => m && typeof m === 'object' && typeof m.id === 'string' && m.id);
  const byName = new Map();
  const add = (name, m) => { if (typeof name === 'string' && name && !byName.has(name)) byName.set(name, m); };
  for (const m of list) add(materialName(mapping, m.id, m), m);
  for (const m of list) if (!mapping.materials[m.id]) add(m.name, m);
  return { byName, ids: new Set(list.map(m => m.id)) };
}

/**
 * The materials a restored symbol's parts and mesh name (#349), as the export recorded them, unless the bundle's
 * library has them. Those with an IfcMaterial are already restored (#381); the placeholder gives way to its record.
 */
function _restoreMaterials(symbol, recorded, library, { materials, seenMatIds, colourMaterialIds }) {
  const parts = Array.isArray(symbol.parts) ? symbol.parts : [];
  for (const id of [...parts, symbol.mesh].map(p => p?.material_id)) {
    if (typeof id !== 'string' || colourMaterialIds.has(id)) continue;
    if (Array.isArray(library) && library.some(m => m?.id === id)) continue;
    const material = Array.isArray(recorded) ? recorded.find(m => m?.id === id) : null;
    if (!material) continue;
    seenMatIds.add(id);
    colourMaterialIds.add(id);
    const at = materials.findIndex(m => m.id === id);
    if (at < 0) materials.push({ ...material });
    else materials[at] = { ...material };
  }
}

/** The one material a product names: its thickest layer's, else its single material. */
function _oneMaterialName(reader, product) {
  const lp = layerProfile(reader, product);
  return lp ? lp.layers.reduce((a, b) => (b.thickness > a.thickness ? b : a)).material_name : primaryMaterial(reader, product);
}

/** The material of a mesh (#377): the product's (as a slab's), else one of the colour it is drawn in, else a slab's. */
function _meshMaterial(reader, product, { addMaterial, addColourMaterial }) {
  const name = _oneMaterialName(reader, product);
  return (name && _slugify(name) ? null : addColourMaterial(product)) ?? _slabMaterial(reader, product, addMaterial);
}

/** As Python's int(round(x)): a half goes to the even number. */
function _roundHalfEven(x) {
  const f = Math.floor(x);
  return x - f === 0.5 ? f + Math.abs(f % 2) : Math.round(x);
}

/** A slab has one material: its thickest layer's, else its single material, else the placeholder. */
function _slabMaterial(reader, product, addMaterial) {
  const name = _oneMaterialName(reader, product);
  if (name && _slugify(name)) return _materialId(name, addMaterial);
  addMaterial(PLACEHOLDER_MATERIAL, 'Imported (placeholder)');
  return PLACEHOLDER_MATERIAL;
}

/**
 * How the element is swept (as the Python importer's _element_shape): {segments, regions, sources, note} for a
 * section, else {segments, thickness, height, items, centred} for a wall; {mesh: {triangles, itemType}} for a faceted
 * body that no sweep reproduces exactly (#328, imported as a mesh object); null when the shape cannot be read.
 * `meshOk` false keeps the old approximations for a faceted body.
 */
function _elementShape(reader, product, warnings, label, meshOk = true) {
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
  // an approximation made without some items says so (#377)
  const warnUnread = () => {
    const unread = bodyShape(reader, items)?.unread;
    if (unread?.length) {
      warnings.push(`${label}: ${unread.join(', ')} in its body cannot be read here; its shape was read without ${unread.length > 1 ? 'them' : 'it'} `
        + '(the Python tool, uv run oebf ifc-import, reads the whole body)');
    }
  };
  if (items.length && (segments == null || (thickness == null && !solids.length))) {
    // a faceted body (#328): the approximation is kept, with no warning, only when it is exact; otherwise the body is
    // kept as a mesh ({mesh}). Another body (or one of more than MAX_MESH_TRIANGLES) is approximated as before
    const body = segments == null && meshOk ? meshBody(reader, items) : null;
    const outline = segments == null ? meshAxis(reader, items) : null;
    if (outline) {
      if (body && !uprightPrism(body.triangles)) return { mesh: body };
      ({ segments, thickness, height } = outline);
      centred = true;
      warnUnread();
      if (!body) warnings.push(`${label}: its body (${items[0].item.type}) was read from the outline of its base`);
    } else {
      const points = meshPoints(reader, items);
      const box = points ? boxAxis(points) : null;
      if (box) {
        if (segments == null) {
          if (body && !isExactBox(body.triangles)) return { mesh: body };
          segments = [{ type: 'line', start: box.start, end: box.end }];
          centred = true;
          if (!body) warnings.push(`${label}: its body (${items[0].item.type}) was read as its plan bounding box`);
        }
        thickness = thickness ?? box.thickness;
        height = height ?? box.height;
        warnUnread();
      } else if (body) {
        return { mesh: body };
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

/**
 * Opening or object `doc`, already moved into the bundle's frame, measured along the path kept from the first file when
 * its wall is one kept from it (#388): its path_position is so far along this file's version of the wall. A warning
 * when it cannot be (it keeps its numbers) or lies beyond the end of the kept path; a door or window in an opening that
 * was warned of is not warned of again.
 */
function _onKeptPath(folder, doc, wall, ctx) {
  if (!wall.kept) return doc;
  const from = ctx.place('paths', { segments: _pathSegments(wall.segments) });
  const res = wall.kept.path ? remeasure(folder, doc, from, wall.kept.path) : null;
  if ((!res || res.beyond) && !ctx.warnedOpenings.has(doc.opening_id)) {
    if (folder === 'openings') ctx.warnedOpenings.add(doc.id);
    ctx.warnings.push(`${folder === 'openings' ? 'opening' : doc.ifc_type} ${doc.description} (${doc.id}): ${res
      ? 'it lies beyond the end of the wall kept from the first file'
      : 'its place along the wall kept from the first file could not be measured; its distances are those along this file\'s wall'}`);
  }
  return res?.doc ?? doc;
}

/** Segments ({type, start, end, mid?}, [x, y, z]) as a path's. */
function _pathSegments(segments) {
  return segments.map(s => ({ type: s.type, start: _pt(s.start), ...(s.mid ? { mid: _pt(s.mid) } : {}), end: _pt(s.end) }));
}

/** Whether every segment ([x, y, z] ends) runs straight up or down, as sweep.js _computeFrames judges it. */
function _isVertical(segments) {
  return segments.every(({ start: a, end: b }) => {
    const plan = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return plan < 1e-6 * Math.hypot(plan, b[2] - a[2]);
  });
}

/**
 * Write a path of segments ({type, start, end, mid?}, [x, y, z]), or of one ready-made segment `raw`. `place` moves it
 * (#360), in plan only when it is a `boundary` (a loop wall is closed but is not one).
 */
async function _writePath(adapter, pathId, name, segments, { closed = false, raw = null, place = (folder, doc) => doc, boundary = false } = {}) {
  await adapter.writeJson(`paths/${pathId}.json`, place('paths', {
    $schema:     'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/path.schema.json',
    id:          pathId,
    type:        'Path',
    description: `Imported ${closed ? 'boundary' : 'path'} for ${name}`,
    closed,
    segments:    raw ? [raw] : _pathSegments(segments),
    tags:        ['imported'],
  }, { boundary }));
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
    const ids = lp.layers.map(l => _materialId(l.material_name, addMaterial));   // two names of one slug may differ (#381)
    const sig = 'band|' + lp.layers.map((l, i) => `${ids[i]}:${l.thickness}`).join('|') + `|o${originX}` + (height ? `|h${height}` : '');
    if (this.bySignature.has(sig)) return this.bySignature.get(sig);
    const id = await this._free(`profile-imported-${_slugify(lp.name) || _slugify(lp.layers[0].material_name) || 'layers'}`);
    this.bySignature.set(sig, id);
    const doc = {
      $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/profile.schema.json', id, type: 'Profile',
      description: `Rebuilt from the IFC material layer set${lp.name ? ` '${lp.name}'` : ''}`,
      svg_file: `profiles/${id}.svg`, width, origin: { x: originX, y: 0 }, alignment: 'center',
      assembly: lp.layers.map((l, i) => ({
        layer: i + 1, name: l.name, material_id: ids[i], thickness: l.thickness,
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
      $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/profile.schema.json', id, type: 'Profile',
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
        $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/profile.schema.json', id: PLACEHOLDER_PROFILE, type: 'Profile',
        description: 'Placeholder for elements imported from IFC; replace with the real build-up',
        svg_file: `profiles/${PLACEHOLDER_PROFILE}.svg`, width: 0.2, origin: { x: 0.1, y: 0 }, alignment: 'center',
        assembly: [{ layer: 1, name: 'Imported', material_id: PLACEHOLDER_MATERIAL, thickness: 0.2, function: 'structure' }],
      }, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0.2 2.7"><rect width="0.2" height="2.7" fill="#888888"/></svg>\n');
    }
    return PLACEHOLDER_PROFILE;
  }
}

function _materialId(name, addMaterial) {
  return addMaterial(`mat-${_slugify(name)}`, name);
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

// The entity folders whose files may carry an IFC GlobalId in provenance.global_id (#327)
const INDEXED_DIRS = ['elements', 'slabs', 'objects', 'openings', 'spaces', 'groups'];
const PART = /-part-(\d+)(-\d+)?$/;   // the end of the id of a product's further slabs or openings (#395)

/**
 * What the bundle holds by GlobalId before an import (#327): each entity file of INDEXED_DIRS (those listDir finds and
 * those model.json lists) whose provenance names an IFC GlobalId, the first of each kept. `of(e, dir, id)` is the
 * entry {id, dir, doc, file, parts} for product `e`'s GlobalId, else null; given `dir` and `id` (where its own import writes
 * it) a file the index did not see is read there too, so a bundle with no listDir and no model.json is still checked.
 * `parts` is [{id, doc}] of all the entities the product was read as (#395), the entry being the first of them.
 */
class BundleIndex {
  constructor(adapter) {
    this.adapter = adapter;
    this.byGlobalId = new Map();
  }

  static async read(adapter, model) {
    const index = new BundleIndex(adapter);
    for (const dir of INDEXED_DIRS) {
      const ids = new Set((Array.isArray(model?.[dir]) ? model[dir] : []).filter(id => typeof id === 'string'));
      if (typeof adapter.listDir === 'function') {
        try { for (const n of await adapter.listDir(dir)) if (n.endsWith('.json')) ids.add(n.slice(0, -5)); } catch { /* no folder */ }
      }
      for (const id of ids) {
        let doc = null;
        try { doc = await adapter.readJson(`${dir}/${id}.json`); } catch { continue; }
        index._add(dir, id, doc);
      }
    }
    return index;
  }

  _add(dir, id, doc) {
    const p = doc?.provenance;
    if (!p || typeof p.global_id !== 'string' || (p.format && p.format !== 'ifc')) return;
    const own = typeof doc.id === 'string' ? doc.id : id;
    const entry = { id: own, dir, doc, file: typeof p.file === 'string' ? p.file : null, parts: [{ id: own, doc }] };
    const have = this.byGlobalId.get(p.global_id);
    if (!have) { this.byGlobalId.set(p.global_id, entry); return; }
    const root = (of) => of.replace(PART, ''), number = (of) => Number(PART.exec(of)?.[1] ?? 1);
    if (have.dir !== dir || root(have.id) !== root(own) || have.parts.some(q => q.id === own)) return;
    const parts = [...have.parts, ...entry.parts].sort((a, b) => number(a.id) - number(b.id));
    Object.assign(have, parts[0].id === own ? entry : {}, { parts });
  }

  async of(e, dir = null, id = null) {
    const gid = _text(e?.attrs?.[0]);
    if (!gid || !GLOBAL_ID.test(gid)) return null;
    if (!this.byGlobalId.has(gid) && dir && id) {
      try {
        for (let n = 1; ; n++) {   // the product's entity, then its parts
          const at = n === 1 ? id : `${id}-part-${n}`, doc = await this.adapter.readJson(`${dir}/${at}.json`);
          if (doc?.provenance?.global_id !== gid) break;
          this._add(dir, at, doc);
        }
      } catch { /* not there */ }
    }
    return this.byGlobalId.get(gid) ?? null;
  }
}

/**
 * Every write of an import goes through `adapter` (#327): a file the bundle already holds is never replaced unless the
 * import wrote it itself or `allow`ed it (model.json and ifc/mapping.json, which the importer merges, and a kept group
 * taking new children). A refused write of different content adds a warning; the importer picks free ids first, so
 * this is the last line of defence, not the way ids are chosen.
 */
class WriteGuard {
  constructor(base, warnings) {
    this.base = base;
    this.warnings = warnings;
    this.mine = new Set();
    this.allowed = new Set(['model.json', 'ifc/mapping.json']);
    const adapter = { readJson: (p) => base.readJson(p), writeJson: (p, d) => this._write(p, d) };
    for (const k of ['writeRaw', 'readRaw', 'listDir', 'deleteFile']) if (typeof base[k] === 'function') adapter[k] = base[k].bind(base);
    if (base.type !== undefined) adapter.type = base.type;
    this.adapter = adapter;
  }

  allow(path) { this.allowed.add(path); }

  async _write(path, data) {
    if (!this.mine.has(path) && !this.allowed.has(path)) {
      let have;
      try { have = await this.base.readJson(path); } catch { /* free */ }
      if (have !== undefined) {
        if (JSON.stringify(have) !== JSON.stringify(data)) this.warnings.push(`${path} is already in the bundle; the import kept it and did not write its own`);
        return;
      }
    }
    this.mine.add(path);
    await this.base.writeJson(path, data);
  }
}

function _makeId()    { return Math.random().toString(36).slice(2, 10); }
function _slugify(s)  { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40); }
