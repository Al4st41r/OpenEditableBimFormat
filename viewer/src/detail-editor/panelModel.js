/**
 * panelModel.js
 *
 * Everything the detail editor's side panels show, as plain data, so the DOM
 * layer only has to render rows. Derived from the document, the selection, the
 * validation messages and the bundle context.
 */

import { findUsages, findCandidates } from '../detail/detailUsage.js';
import { evaluateCoordinate } from './detailDocument.js';
import { edgeLengths, regionAsRect } from './dimensionOps.js';
import { applyOverrides } from '../detail/detailParams.js';
import { fitsCorner } from '../detail/cornerContext.js';
import { detailFit, suggestLocation } from './junctionAssign.js';
import { referenceLinesOf, clipOf, resolvePlacement } from './referenceOps.js';
import { describeLayers, isStackedSlab as stackedSlab } from './memberShapes.js';
import { dimensionGeometry, DEFAULT_DIM_OFFSET_M } from './annotationOps.js';
import { detailCornerBonds, layerCornerBond } from './cornerBond.js';

const tidy = (x) => Math.round(x * 1e9) / 1e9 + 0;
const boundParam = (c) => (c && typeof c === 'object' ? c.param : null);

function describeLocation(loc) {
  if (!loc) return null;
  const offset = loc.level_offset_m ? ` ${loc.level_offset_m > 0 ? '+' : ''}${loc.level_offset_m}` : '';
  return `${loc.axes.join(' / ')} @ ${loc.level_id}${offset}`;
}

/**
 * @param {{ doc, selection, validation, dirty, canUndo, canRedo, profileIds?: string[], materialIds?: string[], junctions?: object[], elements?: object,
 *   grids?: object[], levels?: object[], elementPaths?: object, survey?: object }} input
 *   (grids, levels, elementPaths and survey let candidates carry a suggested location; survey also holds the slabs)
 */
export function buildPanelModel({ doc, selection, validation, dirty, canUndo, canRedo, profileIds, materialIds, junctions = [], elements = {}, grids, levels, elementPaths, survey, previewValues, profiles = {} }) {
  // junctions can name slabs, which are not among the elements
  const joinable = { ...Object.fromEntries((survey?.elements ?? []).map((e) => [e.id, e])), ...elements };
  const profileSet = profileIds ? new Set(profileIds) : null;
  const materialSet = materialIds ? new Set(materialIds) : null;
  const regions = doc.geometry?.regions ?? [];

  const members = (doc.members ?? []).map((m) => ({
    role: m.role, kind: m.kind, profileId: m.profile_id, extent: m.extent ?? 'centred', draw: m.draw !== false,
    selected: selection?.type === 'member' && selection.role === m.role,
    profileMissing: profileSet ? !profileSet.has(m.profile_id) : false,
  }));

  const usedBy = {};
  const regionRows = regions.map((r, index) => {
    let boundCount = 0;
    for (const v of r.vertices ?? []) {
      for (const axis of ['x', 'y']) {
        const p = boundParam(v[axis]);
        if (p) { boundCount++; usedBy[p] = (usedBy[p] ?? 0) + 1; }
      }
    }
    return {
      index, materialId: r.material_id, vertexCount: r.vertices?.length ?? 0, boundCount,
      selected: selection?.type === 'region' && selection.index === index,
      materialMissing: materialSet ? !materialSet.has(r.material_id) : false,
    };
  });

  const parameters = Object.entries(doc.parameters ?? {}).map(([name, p]) => ({
    name, default: p.default, min: p.min, max: p.max, usedBy: usedBy[name] ?? 0,
  }));

  let selectedMember = null;
  if (selection?.type === 'member') {
    const m = (doc.members ?? []).find((x) => x.role === selection.role);
    if (m) {
      selectedMember = {
        role: m.role, kind: m.kind, profileId: m.profile_id, extent: m.extent ?? 'centred', draw: m.draw !== false, length_m: m.length_m ?? null,
        offset_x_m: m.placement?.offset_x_m ?? 0, offset_y_m: m.placement?.offset_y_m ?? 0, rotation_deg: m.placement?.rotation_deg ?? 0,
        reference: m.placement?.reference ?? {},
        insertion: m.insertion ?? null,
        plane: doc.plane ?? 'section',
        layers: stackedSlab(profiles[m.profile_id]) ? [] : describeLayers(m, profiles[m.profile_id]),
        stacked: stackedSlab(profiles[m.profile_id]),
        absolute: { x: resolvePlacement(doc, m).offset_x_m ?? 0, y: resolvePlacement(doc, m).offset_y_m ?? 0 },
        lines: Object.fromEntries(['x', 'y'].map((axis) => [axis, referenceLinesOf(doc).filter((l) => l.axis === axis).map((l) => ({ id: l.id, label: l.label, offset_m: l.offset_m }))])),
      };
    }
  }

  let selectedRegion = null;
  if (selection?.type === 'region' && regions[selection.index]) {
    const r = regions[selection.index];
    const bound = (c) => c !== null && typeof c === 'object';
    const n = r.vertices.length;
    const vertexBound = r.vertices.map((v) => bound(v.x) || bound(v.y));
    const rect = regionAsRect(doc, selection.index, previewValues);
    selectedRegion = {
      index: selection.index, pickedCount: 1 + (selection.also?.length ?? 0), materialId: r.material_id, tags: r.tags ?? {}, outline: r.outline_mm ?? null, priority: r.priority ?? 0,
      numbers: Object.fromEntries(['depth_m', 'repeat_x_m', 'repeat_y_m', 'count_x', 'count_y', 'stagger_x_m'].map((k) => [k, r[k] ?? null])),
      vertices: r.vertices.map((v, i) => ({
        x: tidy(evaluateCoordinate(v.x, doc.parameters, previewValues)), y: tidy(evaluateCoordinate(v.y, doc.parameters, previewValues)),
        boundX: boundParam(v.x), boundY: boundParam(v.y), selected: selection.vertex === i,
      })),
      edges: edgeLengths(doc, selection.index, previewValues).map((length, i) => ({
        index: i, length: tidy(length), bound: vertexBound[i] || vertexBound[(i + 1) % n],
      })),
      rect: rect ? { width: tidy(rect.width), height: tidy(rect.height), editable: !vertexBound.some(Boolean) } : null,
    };
  }

  let selectedAnnotation = null;
  const ann = selection?.type === 'annotation' ? doc.annotations?.[selection.index] : null;
  if (ann) {
    selectedAnnotation = { index: selection.index, type: ann.type };
    if (ann.type === 'line') Object.assign(selectedAnnotation, { style: ann.style ?? 'solid', points: ann.points.length });
    if (ann.type === 'arc' || ann.type === 'circle') Object.assign(selectedAnnotation, { style: ann.style ?? 'solid', radius_m: ann.radius_m, ...(ann.type === 'arc' ? { start_deg: ann.start_deg, end_deg: ann.end_deg } : {}) });
    if (ann.type === 'dimension') Object.assign(selectedAnnotation, { length: tidy(dimensionGeometry(ann).length), offset_m: ann.offset_m ?? DEFAULT_DIM_OFFSET_M });
    if (ann.type === 'note') Object.assign(selectedAnnotation, { text: ann.text, hasLeader: !!ann.leader_to });
  }

  const suggestionRow = (j) => {
    const s = suggestLocation(j, { grids, levels, elementPaths, survey });
    return {
      id: j.id, rule: j.rule,
      suggestion: s ? describeLocation({ axes: s.axes, level_id: s.level_id, level_offset_m: s.level_offset_m }) : null,
      approximate: s ? !s.exact : false,
    };
  };
  const candidateRows = findCandidates(doc, junctions, joinable).map(suggestionRow);
  const candidateIds = new Set(candidateRows.map((c) => c.id));

  const bondPairs = cornerBondPairs(doc, profiles);

  return {
    title: doc.id, dirty, canUndo, canRedo,
    header: {
      description: doc.description, plane: doc.plane ?? 'section',
      datumKind: doc.datum?.kind, datumReference: doc.datum?.reference,
      extrusion_m: doc.geometry?.extrusion_m ?? null,
      cut_height_m: doc.cut_height_m ?? null,
      corner_bond: doc.corner_bond ?? 'bonded',
      // pairs of coursed layers that meet at the corner (#267, #273), each layer with its own bond, so the panel can list
      // them and say how many bond (both layers bonded) and how many end straight
      bondPairs,
      bondedPairs: bondPairs.filter((p) => p.bonds).length,
      straightPairs: bondPairs.filter((p) => !p.bonds).length,
    },
    condition: doc.condition ?? null,
    members, regions: regionRows, parameters, selectedMember, selectedRegion, selectedAnnotation,
    referenceLines: doc.reference_lines ?? [],
    impliedLines: doc.reference_lines?.length ? [] : referenceLinesOf(doc).map((l) => l.label),
    clip: clipOf(doc),
    marks: (doc.annotations ?? []).map((a, index) => ({
      index, type: a.type, selected: selection?.type === 'annotation' && selection.index === index,
      label: a.type === 'note' ? `Note: ${a.text}` : a.type === 'line' ? `Line, ${a.points.length} points` : a.type === 'arc' ? 'Arc' : a.type === 'circle' ? 'Circle' : 'Dimension',
    })),
    usage: {
      needsSave: dirty,
      junctions: findUsages(doc.id, junctions).map((j) => {
        const { values } = applyOverrides(doc, j.detail_overrides);
        return {
          id: j.id, location: describeLocation(j.location), overrides: j.detail_overrides ?? {}, mirrored: j.detail_mirrored === true,
          // placed by the corner's walls, so Mirrored does nothing here (#276)
          fitsCorner: fitsCorner(doc, j, { elements, elementPaths, profiles }),
          parameters: Object.entries(doc.parameters ?? {}).map(([name, p]) => ({
            name, value: values[name], overridden: name in (j.detail_overrides ?? {}), min: p.min, max: p.max,
          })),
          warnings: detailFit(doc, j, joinable),
        };
      }),
      candidates: candidateRows,
      others: junctions
        .filter((j) => !j.detail_id && !candidateIds.has(j.id))
        .map((j) => suggestionRow(j)),
    },
    messages: validation.map((m) => ({ ...m, severity: 'error' })),
    saveEnabled: dirty && validation.length === 0,
  };
}

/** The coursed-layer pairs that can bond at a plan detail's corner, T or cross, whatever the settings: [{ a, b: { role, layer, corner_bond }, bonds }]. */
function cornerBondPairs(doc, profiles) {
  const found = detailCornerBonds(doc, (id) => profiles[id], { ignoreSettings: true });
  const memberOf = (role) => (doc.members ?? []).find((m) => m.role === role);
  const side = (role, layer) => ({ role, layer, corner_bond: layerCornerBond(doc, memberOf(role), layer) });
  const seen = new Set(), pairs = [];
  for (const [role, layers] of found) {
    for (const [layer, bond] of layers) {
      // a layer with gaps (a T's through layer, a cross, #335) can have several partners
      for (const p of bond.partners ?? [{ role: bond.partnerRole, layer: bond.partnerLayer }]) {
        if (p.unlike) continue;   // crossing layers that can never interlock (#366): their settings do nothing
        const k = [`${role}:${layer}`, `${p.role}:${p.layer}`].sort().join('|');
        if (seen.has(k)) continue;
        seen.add(k);
        const a = side(role, layer), b = side(p.role, p.layer);
        pairs.push({ a, b, bonds: a.corner_bond === 'bonded' && b.corner_bond === 'bonded' });
      }
    }
  }
  return pairs;
}
