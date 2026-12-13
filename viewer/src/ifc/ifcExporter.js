/**
 * ifcExporter.js — Export an OEBF bundle to IFC4 STEP text.
 *
 * Usage:
 *   const ifcText = await exportBundleToIfc(adapter);
 *   const ifcText = await exportBundleToIfc(adapter, { partsPerPiece: true });   // a wall of several pieces as parts
 *   // trigger download of ifcText as a .ifc file
 */

import { planPieces, offsetChain, tangent, ringArea, reverseChain, endAngles, runOn, chordPieces } from './ifcWallPlan.js';
import { topPlanes, insertTopBreaks, maxTopAbovePath, profileHeightCaps } from '../geometry/wallTop.js';
import { usesStackedProfile, stackedSlabLayers, slabRegionPieces, slabPolygon, depthToZ } from '../geometry/slabProfile.js';
import { loadMapping, mappedClass, propertySets, typedValue } from './ifcPsets.js';
import { parseStep } from './stepParser.js';
import { layerFor, classificationFor, CLASSIFICATION_NAME, CLASSIFICATION_EDITION, CLASSIFICATION_SOURCE } from './archicadProfile.js';
import { isSlabOpening } from '../loader/loadOpening.js';

const WALL_HEIGHT = 2.7; // default wall height (metres)
// A slab opening's solid reaches this far above the slab's top and below its bottom, so that it cuts cleanly through
// both faces (#258), as ifc_openings.SLAB_CUT_MARGIN. It is not read back.
export const SLAB_CUT_MARGIN = 0.01;   // m
// IfcMaterialLayer / IfcMaterialConstituent Category for each OEBF layer function (as ifc_exporter.LAYER_CATEGORY)
const LAYER_CATEGORY = { structure: 'LoadBearing', insulation: 'Insulation', finish: 'Finish', membrane: 'Membrane', service: 'Service' };
const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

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

/**
 * Export the current bundle to IFC4 STEP format.
 *
 * Each element and slab carries its OEBF_Element identity set and its properties, mapped through ifc/mapping.json
 * (see ifcPsets.js), as the Python exporter writes them (#248); the mapping's classes are applied too.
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

  const gen = new IfcGen();

  // ── Hierarchy ──────────────────────────────────────────────────────────────
  const unitsId   = gen.units();
  const ctxId     = gen.context();
  const projectId = gen.project(manifest.project_name || 'OEBF Project', unitsId, ctxId);
  const siteId    = gen.site('Site');
  const buildId   = gen.building('Building');
  // One storey per bundle storey, lowest first, with its elevation; a bundle with none gets one "Ground Floor"
  // (as the Python exporter, ifc_exporter._levels / _assign_storeys)
  const levels = (await bundleLevels(adapter, model)).sort((a, b) => a.elevation - b.elevation);
  const storeyIds = new Map();   // OEBF storey id -> IFC storey id
  for (const lv of levels.length ? levels : [{ id: null, elevation: 0.0, name: 'Ground Floor' }]) {
    storeyIds.set(lv.id, gen.storey(lv.name, lv.elevation));
  }
  const defaultStorey = storeyIds.values().next().value;
  const members = storeyMembers(model);
  // Each product goes to its parent_group_id when that is a storey, else the Storey whose children list it in the
  // hierarchy, else the lowest storey
  const storeyOf = (entity, id) =>
    storeyIds.get(entity.parent_group_id) ?? storeyIds.get(members.get(id)) ?? defaultStorey;

  gen.aggregate(projectId, [siteId]);
  gen.aggregate(siteId,    [buildId]);
  gen.aggregate(buildId,   [...storeyIds.values()]);

  const contained = new Map([...storeyIds.values()].map(s => [s, []]));

  // ── Elements ───────────────────────────────────────────────────────────────
  for (const elemId of (model.elements ?? [])) {
    try {
      const elem    = await adapter.readJson(`elements/${elemId}.json`);
      const path    = await adapter.readJson(`paths/${elem.path_id}.json`);
      let   profile = null;
      try { profile = await adapter.readJson(`profiles/${elem.profile_id}.json`); } catch { /* no profile */ }

      const ifcClass = mappedClass(mapping, elem.ifc_type || 'IfcWall');
      const id = gen.wall(elem, path, profile, matById, ctxId, { partsPerPiece, ifcClass });
      if (id) {
        gen.entityPsets(id, ifcClass, elemId, elem.properties, mapping);
        archicadItems.push({ id, ifcClass, props: elem.properties });
        contained.get(storeyOf(elem, elemId)).push(id);
      }
    } catch (e) {
      console.warn(`IFC export: skipping element ${elemId}: ${e.message}`);
    }
  }

  // ── Slabs ──────────────────────────────────────────────────────────────────
  const exportedSlabs = new Map();   // OEBF slab id -> { id: IFC product id, slab }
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
      const kind = { ifcClass, predefined: membrane ? '.MEMBRANE.' : '$.FLOOR.$' };
      const id = gen.slab(slab, path, matById, ctxId, profile, kind);
      if (id) {
        exportedSlabs.set(slabId, { id, slab });
        gen.entityPsets(id, ifcClass, slabId, slab.properties, mapping);
        archicadItems.push({ id, ifcClass, props: slab.properties });
        contained.get(storeyOf(slab, slabId)).push(id);
      }
    } catch (e) {
      console.warn(`IFC export: skipping slab ${slabId}: ${e.message}`);
    }
  }

  // ── Openings (#258) ────────────────────────────────────────────────────────
  // Slab openings only: wall openings are not written by the browser exporter yet (#282). Each slab opening and its
  // boundary path also go into the project's OEBF_Bundle set (keys Openings and Paths, as ifc_exporter
  // _export_bundle_extensions), so an OEBF import restores the outline as written.
  const bundleOpenings = {}, bundlePaths = {};
  for (const openingId of (model.openings ?? [])) {
    let op;
    try { op = await adapter.readJson(`openings/${openingId}.json`); } catch { continue; }
    if (!isSlabOpening(op)) continue;
    const host = exportedSlabs.get(op.host_element_id);
    if (!host || !isNum(host.slab.thickness_m)) {
      console.warn(`IFC export: skipping opening ${openingId}: its slab was not exported`);
      continue;
    }
    let path = null;
    try { path = await adapter.readJson(`paths/${op.boundary_path_id}.json`); } catch { /* warned below */ }
    const id = path ? gen.slabOpening(op, path, host, ctxId) : null;
    if (!id) {
      console.warn(`IFC export: skipping opening ${openingId}: its boundary path is missing or not closed`);
      continue;
    }
    gen.propertySet(id, 'OEBF_Element', { OebfId: openingId });
    bundleOpenings[openingId] = op;
    bundlePaths[op.boundary_path_id] = path;
  }
  if (Object.keys(bundleOpenings).length) gen.bundleSet(projectId, { Openings: bundleOpenings, Paths: bundlePaths });

  for (const [storeyId, ids] of contained) gen.contain(storeyId, ids);

  if (target === 'archicad') gen.archicadProfile(archicadItems);

  return gen.toString(manifest.project_name || 'model');
}

const isNum = v => typeof v === 'number' && Number.isFinite(v);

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
      out.push({ id: node.id, elevation: node.elevation, name: node.description || node.id });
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

/** Map of entity id -> storey id, from the children of each Storey in the hierarchy (the first Storey wins). */
export function storeyMembers(model) {
  const out = new Map();
  const walk = (node, storeyId = null) => {
    if (node && typeof node === 'object') {
      const sid = node.type === 'Storey' ? node.id : storeyId;
      for (const child of node.children ?? []) walk(child, sid);
    } else if (typeof node === 'string' && storeyId && !out.has(node)) {
      out.set(node, storeyId);
    }
  };
  walk(model.hierarchy);
  return out;
}

// ── IFC entity generator ───────────────────────────────────────────────────

class IfcGen {
  constructor() {
    this._lines  = [];
    this._nextId = 1;
    this._types  = new Map();   // id -> entity type, for a part's representation type
    this._placements = new Map();   // product id -> its IFCLOCALPLACEMENT id, for a feature placed relative to its host
  }

  _id()          { return this._nextId++; }
  _ref(id)       { return `#${id}`; }
  _refs(ids)     { return `(${ids.map(i => '#' + i).join(',')})` || '()'; }

  _emit(id, type, ...attrs) {
    this._types.set(id, type);
    this._lines.push(`#${id}=${type}(${attrs.join(',')});`);
    return id;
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

  localPlace(placeId) {
    return this._emit(this._id(), 'IFCLOCALPLACEMENT', '$', this._ref(placeId));
  }

  // ── Top-level entities ───────────────────────────────────────────────────

  units() {
    const si = this._emit(this._id(), 'IFCSIUNIT', '*', '.LENGTHUNIT.', '$', '.METRE.');
    return this._emit(this._id(), 'IFCUNITASSIGNMENT', `(${this._ref(si)})`);
  }

  context() {
    const loc    = this.pt3(0, 0, 0);
    const place  = this.axis2place3d(loc);
    return this._emit(this._id(), 'IFCGEOMETRICREPRESENTATIONCONTEXT',
      '$', "'Model'", '3', '1.E-05', this._ref(place), '$');
  }

  project(name, unitsId, ctxId) {
    return this._emit(this._id(), 'IFCPROJECT',
      `'${_guid()}'`, '$', `'${encodeStepString(name)}'`, '$', '$', '$', '$',
      `(${this._ref(ctxId)})`, this._ref(unitsId));
  }

  site(name) {
    const loc   = this.pt3(0, 0, 0);
    const pl    = this.axis2place3d(loc);
    const lp    = this.localPlace(pl);
    return this._emit(this._id(), 'IFCSITE',
      `'${_guid()}'`, '$', `'${encodeStepString(name)}'`, '$', '$',
      this._ref(lp), '$', '$', '.ELEMENT.', '$', '$', '$', '$');
  }

  building(name) {
    const loc = this.pt3(0, 0, 0);
    const pl  = this.axis2place3d(loc);
    const lp  = this.localPlace(pl);
    return this._emit(this._id(), 'IFCBUILDING',
      `'${_guid()}'`, '$', `'${encodeStepString(name)}'`, '$', '$',
      this._ref(lp), '$', '$', '.ELEMENT.', '$', '$', '$');
  }

  storey(name, elev) {
    const loc = this.pt3(0, 0, elev);
    const pl  = this.axis2place3d(loc);
    const lp  = this.localPlace(pl);
    return this._emit(this._id(), 'IFCBUILDINGSTOREY',
      `'${_guid()}'`, '$', `'${encodeStepString(name)}'`, '$', '$',
      this._ref(lp), '$', '$', '.ELEMENT.', `${_f(elev)}`);
  }

  aggregate(parentId, childIds) {
    return this._emit(this._id(), 'IFCRELAGGREGATES',
      `'${_guid()}'`, '$', '$', '$',
      this._ref(parentId), this._refs(childIds));
  }

  contain(storeyId, productIds) {
    if (!productIds.length) return;
    return this._emit(this._id(), 'IFCRELCONTAINEDINSPATIALSTRUCTURE',
      `'${_guid()}'`, '$', "'Physical model'", '$',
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

  wall(elem, pathData, profile, matById, ctxId, { partsPerPiece = false, ifcClass = null } = {}) {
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
    let tops = topPlanes(elem.top, pts);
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
      `'${_guid()}'`, '$', `'${encodeStepString(name)}'`, '$', '$',
      this._ref(lp), prodShape ? this._ref(prodShape) : '$', '$', '$.NOTDEFINED.$');

    // Parts: each body in the wall's own frame (a placement relative to the wall's), aggregated by the wall (#202)
    const partIds = !asParts ? [] : bodies.map((body, i) => {
      const plp = this._emit(this._id(), 'IFCLOCALPLACEMENT', this._ref(lp), this._ref(this.axis2place3d(this.pt3(0, 0, 0))));
      const kind = this._types.get(body) === 'IFCEXTRUDEDAREASOLID' ? "'SweptSolid'" : "'Clipping'";
      const shape = this._emit(this._id(), 'IFCPRODUCTDEFINITIONSHAPE', '$', '$', `(${this._ref(
        this._emit(this._id(), 'IFCSHAPEREPRESENTATION', this._ref(ctxId), "'Body'", kind, `(${this._ref(body)})`))})`);
      return this._emit(this._id(), 'IFCBUILDINGELEMENTPART',
        `'${_guid()}'`, '$', `'${encodeStepString(`${name} piece ${i + 1}`)}'`, '$', '$',
        this._ref(plp), this._ref(shape), '$', '.NOTDEFINED.');
    });
    if (partIds.length) this.aggregate(wallId, partIds);

    // Material layer set
    if (layers.length) {
      const layerIds = layers.map(layer => {
        const matInfo = matById[layer.material_id] ?? {};
        const matId   = this._emit(this._id(), 'IFCMATERIAL',
          `'${encodeStepString(matInfo.name || layer.material_id)}'`, '$', '$');
        return this._emit(this._id(), 'IFCMATERIALLAYER',
          this._ref(matId), `${_f(layer.thickness)}`, '$',
          `'${encodeStepString(layer.name)}'`, '$', '$', '$');
      });
      const layerSet = this._emit(this._id(), 'IFCMATERIALLAYERSET',
        this._refs(layerIds), `'${encodeStepString(profile?.description || profile?.id || elem.description || 'Wall')}'`, '$');
      // OEBF layers run from the left of the path to its right, the first one's left face originX from the path;
      // the wall's local Y points left, so the set's base sits originX along +Y and the layers stack towards -Y (#180).
      const usage = this._emit(this._id(), 'IFCMATERIALLAYERSETUSAGE',
        this._ref(layerSet), '.AXIS2.', '.NEGATIVE.', `${_f(originX)}`, '$');
      this._emit(this._id(), 'IFCRELASSOCIATESMATERIAL',
        `'${_guid()}'`, '$', '$', '$',
        `(${this._ref(wallId)})`, this._ref(usage));
      // a part runs its own way, so it takes the layer set itself rather than the wall's usage
      if (partIds.length) {
        this._emit(this._id(), 'IFCRELASSOCIATESMATERIAL', `'${_guid()}'`, '$', '$', '$', this._refs(partIds), this._ref(layerSet));
      }
    }

    return wallId;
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

    if (usesStackedProfile(slabData, profile)) {
      const id = this._stackedSlab(slabData, pathData, profile, matById, ctxId, lp, kind);
      if (id) { this._placements.set(id, lp); return id; }
    }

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
    const solid = this._emit(this._id(), 'IFCEXTRUDEDAREASOLID',
      this._ref(slabProf), this._ref(solidPlace), this._ref(extrudeDir), `${_f(thickness)}`);

    // Shape representation
    const shapeRep = this._emit(this._id(), 'IFCSHAPEREPRESENTATION',
      this._ref(ctxId), "'Body'", "'SweptSolid'", `(${this._ref(solid)})`);
    const prodShape = this._emit(this._id(), 'IFCPRODUCTDEFINITIONSHAPE',
      '$', '$', `(${this._ref(shapeRep)})`);

    // Slab entity
    const stepType = (kind.ifcClass || slabData.ifc_type || 'IfcSlab').toUpperCase();
    const slabId   = this._emit(this._id(), stepType,
      `'${_guid()}'`, '$', `'${encodeStepString(slabData.description || 'Slab')}'`, '$', '$',
      this._ref(lp), this._ref(prodShape), '$', kind.predefined ?? '$.FLOOR.$');
    this._placements.set(slabId, lp);

    // Material
    const matInfo = matById[slabData.material_id] ?? {};
    if (matInfo.name) {
      const matId = this._emit(this._id(), 'IFCMATERIAL',
        `'${encodeStepString(matInfo.name)}'`, '$', '$');
      this._emit(this._id(), 'IFCRELASSOCIATESMATERIAL',
        `'${_guid()}'`, '$', '$', '$',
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
   * Returns the slab's id, or null (writing nothing) when the profile gives no solid.
   */
  _stackedSlab(slabData, pathData, profile, matById, ctxId, lp, kind = {}) {
    const elevation = slabData.elevation_m ?? 0;
    const polygon = slabPolygon(pathData);
    const layers = stackedSlabLayers(slabData, profile);
    const { axis, span, pieces, warnings } = slabRegionPieces(slabData, polygon, profile);
    for (const w of warnings) console.warn(`IFC export: ${w}`);
    if (polygon.length < 3 || !(layers.bands.length || pieces.length)) return null;

    const byLayer = new Map();   // assembly index -> [solid ids]
    const add = (layer, id) => { if (!byLayer.has(layer)) byLayer.set(layer, []); byLayer.get(layer).push(id); };
    const ring = polygon.map(p => this.pt2(p.x, p.y));
    const outline = this._emit(this._id(), 'IFCARBITRARYCLOSEDPROFILEDEF', '.AREA.', '$',
      this._ref(this._emit(this._id(), 'IFCPOLYLINE', this._refs([...ring, ring[0]]))));
    const down = this.dir3(0, 0, -1);
    for (const b of layers.bands) {
      const za = depthToZ(layers, b.d0), zb = depthToZ(layers, b.d1);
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
    const slabId = this._emit(this._id(), stepType,
      `'${_guid()}'`, '$', `'${encodeStepString(slabData.description || 'Slab')}'`, '$', '$',
      this._ref(lp), this._ref(prodShape), '$', kind.predefined ?? '$.FLOOR.$');

    const mats = new Map();
    const material = (mid) => {
      if (!mats.has(mid)) mats.set(mid, this._emit(this._id(), 'IFCMATERIAL', `'${encodeStepString(matById[mid]?.name || mid || 'Material')}'`, '$', '$'));
      return mats.get(mid);
    };
    const category = (layer) => {
      const c = layer.function === 'membrane' || matById[layer.material_id]?.category === 'membrane'
        ? 'Membrane' : LAYER_CATEGORY[layer.function];
      return c ? `'${c}'` : '$';
    };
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
    this._emit(this._id(), 'IFCRELASSOCIATESMATERIAL', `'${_guid()}'`, '$', '$', '$', `(${this._ref(slabId)})`, this._ref(relating));
    return slabId;
  }

  /**
   * A slab opening (#258), as ifc_openings._export_slab_opening: an IFCOPENINGELEMENT (.OPENING.) whose body is the
   * boundary path in plan (an IFCARBITRARYCLOSEDPROFILEDEF of a polyline, or an indexed poly curve with arcs) extruded
   * straight down from SLAB_CUT_MARGIN above the slab's top by its thickness plus twice the margin, and an
   * IFCRELVOIDSELEMENT from the host's product. Its world placement is (0, 0, top + margin), written relative to the
   * host's placement (the slab sits at (0, 0, elevation_m)). `host` is { id, slab }. Returns the opening's id, or null
   * (writing nothing) when the path is not a closed outline.
   */
  slabOpening(op, pathData, host, ctxId) {
    const pieces = planPieces(pathData);
    if (pieces.length < 2 || dist2(pieces[0].start, pieces.at(-1).end) > 1e-6) return null;
    const elevation = host.slab.elevation_m ?? 0;
    const hostPlace = this._placements.get(host.id);
    const lp = this._emit(this._id(), 'IFCLOCALPLACEMENT', hostPlace ? this._ref(hostPlace) : '$',
      this._ref(this.axis2place3d(this.pt3(0, 0, (hostPlace ? 0 : elevation) + SLAB_CUT_MARGIN))));
    const profile = this._emit(this._id(), 'IFCARBITRARYCLOSEDPROFILEDEF', '.AREA.', '$', this._ref(this.planCurve(pieces, true)));
    const solid = this._emit(this._id(), 'IFCEXTRUDEDAREASOLID', this._ref(profile), this._ref(this.axis2place3d(this.pt3(0, 0, 0))),
      this._ref(this.dir3(0, 0, -1)), _f(host.slab.thickness_m + 2 * SLAB_CUT_MARGIN));
    const rep = this._emit(this._id(), 'IFCSHAPEREPRESENTATION', this._ref(ctxId), "'Body'", "'SweptSolid'", `(${this._ref(solid)})`);
    const shape = this._emit(this._id(), 'IFCPRODUCTDEFINITIONSHAPE', '$', '$', `(${this._ref(rep)})`);
    const id = this._emit(this._id(), 'IFCOPENINGELEMENT', `'${_guid()}'`, '$', `'${encodeStepString(op.description || op.id)}'`,
      '$', '$', this._ref(lp), this._ref(shape), '$', '.OPENING.');
    this._emit(this._id(), 'IFCRELVOIDSELEMENT', `'${_guid()}'`, '$', '$', '$', this._ref(host.id), this._ref(id));
    return id;
  }

  // ── Property sets ────────────────────────────────────────────────────────

  /**
   * The project's OEBF_Bundle set (#106): each key's value as JSON in an IFCTEXT, as ifc_exporter
   * _export_bundle_extensions writes it. The browser records only what it needs (slab openings and their paths, #258);
   * the Python importer reads each key on its own.
   */
  bundleSet(projectId, values) {
    const ids = Object.entries(values).map(([key, value]) => this._emit(this._id(), 'IFCPROPERTYSINGLEVALUE',
      `'${encodeStepString(key)}'`, '$', `IFCTEXT('${encodeStepString(JSON.stringify(value))}')`, '$'));
    const pset = this._emit(this._id(), 'IFCPROPERTYSET', `'${_guid()}'`, '$', "'OEBF_Bundle'", '$', this._refs(ids));
    this._emit(this._id(), 'IFCRELDEFINESBYPROPERTIES', `'${_guid()}'`, '$', '$', '$', `(${this._ref(projectId)})`, this._ref(pset));
    return pset;
  }

  /**
   * An IFCPROPERTYSET of IFCPROPERTYSINGLEVALUEs on `productId`, tied to it by an IFCRELDEFINESBYPROPERTIES. `props`
   * is { name: value }; each value is typed for its set (ifcPsets.typedValue).
   */
  propertySet(productId, name, props) {
    const ids = Object.entries(props).map(([prop, value]) => {
      const { type, kind, value: v } = typedValue(name, prop, value);
      return this._emit(this._id(), 'IFCPROPERTYSINGLEVALUE', `'${encodeStepString(prop)}'`, '$',
        `${type.toUpperCase()}(${_stepValue(v, kind)})`, '$');
    });
    if (!ids.length) return null;
    const pset = this._emit(this._id(), 'IFCPROPERTYSET', `'${_guid()}'`, '$', `'${encodeStepString(name)}'`, '$', this._refs(ids));
    this._emit(this._id(), 'IFCRELDEFINESBYPROPERTIES', `'${_guid()}'`, '$', '$', '$', `(${this._ref(productId)})`, this._ref(pset));
    return pset;
  }

  /** The OEBF_Element identity set, then the entity's properties as ifcPsets.propertySets places them (#248). */
  entityPsets(productId, ifcClass, oebfId, properties, mapping) {
    this.propertySet(productId, 'OEBF_Element', { OebfId: oebfId });
    for (const [name, props] of propertySets(ifcClass, properties, mapping)) this.propertySet(productId, name, props);
  }

  // ── Output ───────────────────────────────────────────────────────────────

  /**
   * The Archicad profile (#132): one IFCPRESENTATIONLAYERASSIGNMENT per layer name, listing the Body shape
   * representations of its products (and of the parts of a wall written with parts per piece), and the ARCHICAD
   * Classification with one reference and one IFCRELASSOCIATESCLASSIFICATION per item.
   * @param {{id:number, ifcClass:string, props:object}[]} items
   */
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
    for (const { id, ifcClass, props } of items) {
      const layer = layerFor(ifcClass, props);
      for (const pid of [id, ...(partsOf.get(id) ?? [])]) {
        push(layers, layer, ...bodies(pid));
        const item = classificationFor(ifcClass, props);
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
      this._emit(this._id(), 'IFCRELASSOCIATESCLASSIFICATION', `'${_guid()}'`, '$', '$', '$', this._refs(ids), this._ref(ref));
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
