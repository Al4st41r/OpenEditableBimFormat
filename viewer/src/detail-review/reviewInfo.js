/**
 * reviewInfo.js — The review's information panel as HTML: the detail, its changes from the original, where it is
 * drawn, its members and materials, its embodied carbon, the selected solid and an overlay's legend.
 *
 * Shared by the review page (detail-axo.html) and the workspace's review mode (#224). Pure: returns strings, no DOM.
 * `materials` and `profiles` may be Maps or plain objects keyed by id.
 */

import { materialsUsed, usagesOf } from '../detail-axo/detailAxo.js';
import { detailCarbon } from './carbonTotal.js';
import { diffDetails } from './detailDiff.js';
import { OVERLAYS, tagsOf, carbonValues } from './overlays.js';
import { describeItem } from './selection.js';

export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const lookup = (m, id) => (m instanceof Map ? m.get(id) : m?.[id]);
const kg = (v) => (v >= 100 ? Math.round(v) : Math.round(v * 10) / 10);

/**
 * What changed between the original detail and the one shown, or '' when there is no original to compare with.
 * @param {object|null} original - the detail as it is in the bundle's files
 * @param {object} current - the detail as edited
 * @param {boolean} showingOriginal - the panes show the original
 */
export function changesHtml(original, current, showingOriginal = false) {
  if (!original) return '';
  const lines = diffDetails(original, current);
  return `<h3>${showingOriginal ? 'Showing the original' : 'Changes from the original'}</h3>` +
    (lines.length ? lines.map((l) => `<div class="use">${esc(l)}</div>`).join('') : '<div class="note">No difference from the original.</div>');
}

/** The detail's embodied carbon (A1-A3): overlap-aware volumes times CarbonBench factors. */
export function carbonHtml(model, materials) {
  const c = detailCarbon(model, { materials });
  const name = (id) => lookup(materials, id)?.name ?? id;
  const rows = c.rows.filter((r) => r.kg).slice(0, 5).map((r) =>
    `<div class="legend-row"><span>${esc(name(r.materialId))}</span><span class="count">${kg(r.kg)} kg</span></div>`).join('');
  const unit = 'kg CO<sub>2</sub>e';
  const known = c.counted.length, all = known + c.missing.length;
  // No material with a figure: the total is not a result, so no number is shown (#239).
  const headline = !known
    ? `<strong>No carbon data</strong>${all ? `<br>None of the ${all} material${all === 1 ? '' : 's'} has a carbon figure.` : ''}`
    : `<strong>${kg(c.totalKg)} ${unit}</strong>` + (c.perMetre !== null ? ` (${kg(c.perMetre)} ${unit} per m run)` : '') +
      (c.missing.length ? `<br><span class="partial">partial: ${known} of ${all} materials</span>` : '');
  return `<h3>Embodied carbon (A1-A3)</h3>` +
    `<div id="carbon-total" class="use">${headline}<br>${Math.round(c.volumeM3 * 1e4) / 1e4} m3 of material</div>` +
    rows +
    (c.missing.length ? `<div class="note">Not counted, no per-m3 figure: ${c.missing.map((id) => esc(name(id))).join(', ')} (${Math.round(c.missingM3 * 1e4) / 1e4} m3).</div>` : '') +
    `<div class="note">Where solids overlap, the one drawn on top (the smaller, unless a region has a higher priority) owns the overlap, so nothing is counted twice.${model.clip ? ' Cut to the clip box.' : ''}</div>`;
}

/**
 * The whole panel. It holds empty `#selected` and `#legend` blocks for selectedHtml and legendHtml.
 * @param {object} detail
 * @param {object} model - buildAxoModel(detail)
 * @param {{ materials, junctions?: object[], changes?: string }} ctx   changes: changesHtml(...)
 */
export function infoHtml(detail, model, { materials, junctions = [], changes = '' } = {}) {
  const uses = usagesOf(detail.id, junctions);
  const mats = [...materialsUsed(model)].map(([id]) => {
    const m = lookup(materials, id);
    return `<div class="item"><span class="swatch" style="background:${esc(m?.colour_hex ?? '#999')}"></span>` +
      `<span>${esc(m?.name ?? id)}</span><span class="meta">${esc(m?.properties?.nmb_item ?? '')}</span></div>`;
  }).join('');
  const warnings = [...model.warnings, ...model.skipped.map((r) => `Member "${r}" is a slab or roof profile: drawn by the regions instead.`)];
  return `<div id="detail-title">${esc(detail.id)}</div>` +
    `<div class="note">${esc(detail.description ?? '')}</div>` +
    changes +
    `<div id="selected"></div><div id="legend"></div>` +
    `<h3>Drawn at</h3>` +
    (uses.length
      ? uses.map((u) => `<div class="use"><code>${esc(u.id)}</code><br>axes ${esc(u.axes.join(' / '))}, level ${esc(u.level)}</div>`).join('')
      : '<div class="note">No junction in this bundle uses this detail.</div>') +
    `<h3>Members</h3>` +
    (detail.members ?? []).map((m) => `<div class="use"><code>${esc(m.role)}</code> (${esc(m.kind)}) ${esc(m.profile_id)}${m.draw === false ? ' (reference, not drawn)' : ''}</div>`).join('') +
    `<h3>Materials</h3>${mats}` +
    carbonHtml(model, materials) +
    (warnings.length ? `<h3>Notes</h3>${warnings.map((w) => `<div class="warn">${esc(w)}</div>`).join('')}` : '');
}

/** The strategy tags, fire rating and carbon factors of one solid, as extra lines. */
function tagLines(prism, { materials, profiles, detail }) {
  const { tags } = tagsOf(prism, { materials, profiles, detail });
  const rows = [];
  if (tags.package) rows.push(`package: ${tags.package}`);
  if (tags.barrier?.length) rows.push(`barrier: ${tags.barrier.join(', ')}`);
  if (tags.fire_role) rows.push(`fire: ${tags.fire_role}`);
  if (tags.shearing_layer) rows.push(`shearing layer: ${tags.shearing_layer}`);
  if (tags.sequence) rows.push(`sequence: step ${tags.sequence}`);
  const mat = lookup(materials, prism.materialId);
  if (mat?.properties?.fire) rows.push(`rating: ${mat.properties.fire}`);
  const cv = carbonValues(mat);
  if (cv.perKg !== null) rows.push(`carbon: ${Math.round(cv.perKg * 1000) / 1000} kgCO2e/kg` + (cv.perM3 !== null ? `, ${Math.round(cv.perM3)} kgCO2e/m3` : '') + (mat.carbon_match === 'proxy' ? ' (proxy)' : ''));
  else if (mat?.carbonbench_id) rows.push('carbon: no per-kg or per-m3 figure');
  return rows.length ? `<br>${rows.map(esc).join('<br>')}` : '';
}

/** The selected solid (a prism of the model), or '' when none. */
export function selectedHtml(prism, { materials, profiles, detail } = {}) {
  const d = describeItem(prism, { materials });
  if (!d) return '';
  return `<h3>Selected</h3><div class="use"><strong>${esc(d.name)}</strong><br>${esc(d.category)}${d.function ? ` · ${esc(d.function)}` : ''}<br>` +
    `${esc(d.source)}<br>${d.sizeMm.width} × ${d.sizeMm.height} mm${tagLines(prism, { materials, profiles, detail })}</div>`;
}

/** An overlay's legend (applyOverlay's result), or '' with no overlay. */
export function legendHtml(overlayResult, overlayId) {
  if (!overlayResult) return '';
  return `<h3>${esc(OVERLAYS.find((o) => o.id === overlayId)?.label ?? overlayId)}</h3>` +
    overlayResult.legend.map((e) => `<div class="legend-row"><span class="swatch${e.colour ? '' : ' nodata'}" style="${e.colour ? `background:${esc(e.colour)}` : ''}"></span>` +
      `<span>${esc(e.label)}</span><span class="count">${e.count}</span></div>`).join('') +
    (overlayResult.noData ? `<div class="note">${overlayResult.noData} solid(s) have no data for this overlay.</div>` : '');
}

/** The `<option>`s of an overlay select: no overlay, then each strategy. */
export function overlayOptionsHtml() {
  return '<option value="">Materials (no overlay)</option>' + OVERLAYS.map((o) => `<option value="${o.id}">${esc(o.label)}</option>`).join('');
}
