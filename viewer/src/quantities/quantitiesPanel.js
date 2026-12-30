/**
 * quantitiesPanel.js — The read-only quantities and embodied carbon panel of the 3D editor (#117).
 *
 * Floats over the 3D view (like the grid frame panel) with one row per material, a totals row, the basis of the
 * figures, and the materials and entities that could not be counted. The editor recomputes from the bundle store
 * shortly after each edit while the panel is open (#235), and Refresh does it at once, so unsaved edits are included. The formatting and CSV helpers are pure and exported for tests.
 */

import { icon } from '../ui/icons.js';
import { SPACE_STATUS_TEXT } from '../spaces/bundleSpaces.js';

export const QTY_NOTE = 'A1-A3 (cradle to gate). Measured on the 3D model: openings in walls and slabs, junction overlaps (CSG included), walls crossing without a junction and walls passing through slabs are deducted; mortar counted where a coursed layer has a joint material. Units are pieces in the model (those of coursed wall layers, and the region pieces of slab profiles, eg joists, each counted as one unit), each cut piece counted, so not a number of units to order.';

/**
 * A quantity for the table: grouped thousands, fewer decimals as the number grows, a dash for no value.
 * @param {number|null|undefined} value
 * @param {{ decimals?: number }} [opts] - fixed decimals in place of the automatic ones
 */
export function formatQty(value, { decimals } = {}) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '–';
  const a = Math.abs(value);
  // below 1, three significant figures, so a wall tie's few cm3 does not read as nothing
  const opts = decimals !== undefined ? { minimumFractionDigits: decimals, maximumFractionDigits: decimals }
    : a === 0 ? { maximumFractionDigits: 0 }
    : a < 1 ? { maximumSignificantDigits: 3 }
    : (() => { const d = a < 10 ? 2 : a < 100 ? 1 : 0; return { minimumFractionDigits: d, maximumFractionDigits: d }; })();
  const s = value.toLocaleString('en-GB', opts);
  return /^-0(\.0+)?$/.test(s) ? s.slice(1) : s;
}

/** Whether mass reads better in tonnes: when the total is a tonne or more, unless a unit is asked for. */
export function massUnit(result, preferred) {
  if (preferred === 'kg' || preferred === 't') return preferred;
  return (result?.totals?.massKg ?? 0) >= 1000 ? 't' : 'kg';
}

const csvCell = (v) => {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'number' ? String(Math.round(v * 1e6) / 1e6) : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** A count of units for the table: a whole number with grouped thousands, a dash where nothing is counted by unit. */
const formatCount = (n) => formatQty(n, { decimals: 0 });

/** Whether a material is counted by unit only in part (#392): some of its volume is not in the unit counts. */
const partlyCounted = (m) => (m.notByUnitM3 ?? 0) > 0;

/** The volume of a partly counted material that is not in units, against all of it. */
const notByUnitText = (m) => `${formatQty(m.notByUnitM3)} m³ of ${formatQty(m.volumeM3)} m³`;

/** What the room schedule says of a space's status: nothing when its outline was traced. */
export const roomStatusText = (status) => (status === 'ok' ? '' : (SPACE_STATUS_TEXT[status] ?? status ?? ''));

/**
 * The table as CSV: one row per material and a totals row, in SI units (m3, m2, kg, kgCO2e). When the model has spaces
 * (#302), the room schedule follows after a blank line: a row per space and the total net area (m2, m).
 */
export function quantitiesCsv(result) {
  const head = ['Material id', 'Material', 'Volume (m3)', 'Area (m2)', 'Whole units', 'Cut units', 'Volume not in units (m3)', 'Mass (kg)', 'A1-A3 (kgCO2e)', 'Biogenic (kgCO2e)'];
  const lines = [head];
  for (const r of result.rows) lines.push([r.materialId, r.name, r.volumeM3, r.areaM2, r.wholeUnits, r.cutUnits, r.notByUnitM3, r.massKg, r.carbonKg, r.biogenicKg]);
  const t = result.totals;
  lines.push(['', 'Total', t.volumeM3, null, null, null, null, t.massKg, t.carbonKg, t.biogenicKg]);
  const rooms = result.rooms?.rows ?? [];
  if (rooms.length) {
    lines.push([]);
    lines.push(['Space id', 'Space', 'Number', 'Storey', 'Net area (m2)', 'Gross area (m2)', 'Net perimeter (m)', 'Status']);
    for (const r of rooms) lines.push([r.id, r.name, r.number, r.storey, r.netAreaM2, r.grossAreaM2, r.perimeterM, roomStatusText(r.status)]);
    lines.push(['', 'Total net area', '', '', result.rooms.totalNetAreaM2, null, null, '']);
  }
  return `${lines.map((l) => l.map(csvCell).join(',')).join('\n')}\n`;
}

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

/**
 * The room schedule (#302): a heading, a table with a row per space (name, number, storey, net and gross area,
 * perimeter, and the status of a space whose outline could not be traced) and the total net area, and a note on
 * where the figures come from. Nothing when the model has no spaces.
 * @param {{ rows: object[], totalNetAreaM2: number }|undefined} rooms - computeQuantities().rooms
 * @returns {HTMLElement[]}
 */
export function roomTable(rooms) {
  if (!rooms?.rows?.length) return [];
  const table = el('table', 'qp-table qp-rooms');
  const thead = el('thead');
  const hr = el('tr');
  for (const h of ['Space', 'Number', 'Storey', 'Net area (m²)', 'Gross area (m²)', 'Perimeter (m)', 'Status']) hr.append(el('th', null, h));
  thead.append(hr);
  const tbody = el('tbody');
  const fixed = (v) => formatQty(v, { decimals: 2 });
  for (const r of rooms.rows) {
    const tr = el('tr', r.status === 'ok' ? null : 'qp-warn');
    tr.append(el('td', 'qp-name', r.name), el('td', 'qp-name', r.number ?? ''), el('td', 'qp-name', r.storey ?? ''),
      el('td', 'qp-num', fixed(r.netAreaM2)), el('td', 'qp-num', fixed(r.grossAreaM2)), el('td', 'qp-num', fixed(r.perimeterM)),
      el('td', 'qp-name', roomStatusText(r.status)));
    tr.firstChild.title = r.id;
    tbody.append(tr);
  }
  const tfoot = el('tfoot');
  const tr = el('tr', 'qp-total');
  tr.append(el('th', 'qp-name', 'Total net area'), el('td', 'qp-num', ''), el('td', 'qp-num', ''), el('td', 'qp-num', fixed(rooms.totalNetAreaM2)),
    el('td', 'qp-num', ''), el('td', 'qp-num', ''), el('td', 'qp-num', ''));
  tfoot.append(tr);
  table.append(thead, tbody, tfoot);
  return [el('h4', 'qp-subhead', `Room schedule (${rooms.rows.length})`), table,
    el('p', 'qp-note-rooms', 'Net area inside the wall faces, gross area to the wall paths, perimeter of the net outline; derived from the walls round each space seed. A space that is not enclosed is left out of the total.')];
}

/**
 * Open the panel.
 * @param {object} opts
 * @param {HTMLElement} opts.parent - the 3D view
 * @param {object} opts.result - computeQuantities()
 * @param {{ mass?: 'kg'|'t' }} [opts.units] - mass unit; by default tonnes from a tonne of total mass
 * @param {() => void} [opts.onClose]
 * @param {() => void} [opts.onRefresh] - recompute; the caller then calls update()
 * @param {string} [opts.name] - the bundle name, for the CSV file
 * @returns {{ element: HTMLElement, update: (result: object) => void, setBusy: (busy: boolean) => void, close: () => void }}
 */
export function openQuantitiesPanel({ parent, result, units = {}, onClose, onRefresh, name = 'bundle' }) {
  const root = el('section', 'qty-panel');
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', 'Quantities and embodied carbon');

  const header = el('div', 'qp-header');
  header.append(el('h3', null, 'Quantities and carbon'));
  const closeBtn = el('button', 'qp-close');
  closeBtn.type = 'button';
  closeBtn.title = 'Close';
  closeBtn.setAttribute('aria-label', 'Close quantities');
  closeBtn.textContent = '×';
  header.append(closeBtn);
  const body = el('div', 'qp-scroll');
  const footer = el('div', 'qp-footer');
  const refresh = el('button', null);
  refresh.type = 'button';
  refresh.title = 'Recompute from the current model, unsaved edits included';
  refresh.append(icon('refresh'), el('span', 'lbl', 'Refresh'));
  const download = el('button', null);
  download.type = 'button';
  download.title = 'Download the table as CSV';
  download.append(icon('download'), el('span', 'lbl', 'CSV'));
  const busyNote = el('span', 'qp-busy', 'Updating…');
  busyNote.hidden = true;
  busyNote.setAttribute('role', 'status');
  footer.append(refresh, download, busyNote);
  root.append(header, body, footer);

  let current = result;
  const render = () => {
    const r = current;
    const mu = massUnit(r, units.mass);
    const mass = (kg) => (kg === null ? null : mu === 't' ? kg / 1000 : kg);
    const table = el('table', 'qp-table');
    // the unit columns (#367) only where some material is counted by unit, so other models keep the narrow table
    const counted = r.rows.some((m) => (m.wholeUnits ?? null) !== null);
    const unitCols = (...cells) => (counted ? cells : []);
    const thead = el('thead');
    const hr = el('tr');
    for (const h of ['Material', 'Volume (m³)', 'Area (m²)', ...unitCols('Whole units', 'Cut units'), `Mass (${mu})`, 'A1-A3 (kgCO2e)', 'Biogenic (kgCO2e)']) hr.append(el('th', null, h));
    thead.append(hr);
    const tbody = el('tbody');
    const row = (cells, cls) => {
      const tr = el('tr', cls);
      cells.forEach((c, i) => {
        const td = el(i === 0 && cls === 'qp-total' ? 'th' : 'td', i === 0 ? 'qp-name' : 'qp-num', c);
        tr.append(td);
      });
      return tr;
    };
    for (const m of r.rows) {
      const part = partlyCounted(m);
      const count = (n) => `${formatCount(n)}${part ? ' *' : ''}`;
      const tr = row([m.name, formatQty(m.volumeM3), formatQty(m.areaM2), ...unitCols(count(m.wholeUnits), count(m.cutUnits)), formatQty(mass(m.massKg)), formatQty(m.carbonKg), formatQty(m.biogenicKg)]);
      tr.firstChild.title = m.materialId;
      // the whole and cut unit cells follow the name, volume and area
      if (part) for (const td of [tr.children[3], tr.children[4]]) td.title = `${notByUnitText(m)} is not counted by unit`;
      tbody.append(tr);
    }
    if (!r.rows.length) {
      const tr = el('tr');
      const td = el('td', 'qp-empty', 'Nothing to count: the model has no elements, slabs, arrays or objects.');
      td.colSpan = 6;   // the unit columns are not there when there are no rows
      tr.append(td);
      tbody.append(tr);
    }
    const t = r.totals;
    const tfoot = el('tfoot');
    tfoot.append(row(['Total', formatQty(t.volumeM3), '', ...unitCols('', ''), formatQty(mass(t.massKg)), formatQty(t.carbonKg), formatQty(t.biogenicKg)], 'qp-total'));
    table.append(thead, tbody, tfoot);

    const notes = [el('p', 'qp-note', QTY_NOTE)];
    const parts = r.rows.filter(partlyCounted);
    if (parts.length) {
      notes.unshift(el('p', 'qp-note qp-part-note', `* Counted by unit only in part. Not counted by unit: ${parts.map((m) => `${m.name} ${notByUnitText(m)}`).join('; ')}.`));
    }
    const rooms = roomTable(r.rooms);
    const nameOf = (id) => r.rows.find((x) => x.materialId === id)?.name ?? id;
    const list = (title, items) => {
      if (!items.length) return null;
      const d = el('details', 'qp-details');
      d.append(el('summary', null, `${title} (${items.length})`));
      const ul = el('ul', 'qp-list');
      for (const text of items) ul.append(el('li', null, text));
      d.append(ul);
      return d;
    };
    const overlapText = (o) => {
      const v = `${formatQty(o.volumeM3)} m³`;
      if (o.kind === 'slab') return `${o.from}: ${v} where ${o.by} passes through it`;
      if (o.kind === 'csg') return `${o.from}: ${v} where it meets ${o.by} at CSG junction ${o.junctionId}`;
      return `${o.from}: ${v} where it crosses ${o.by}`;
    };
    const blocks = [
      list('No density, so no mass', r.missing.density.map(nameOf)),
      list('No A1-A3 factor per m³, so no carbon', r.missing.carbon.map(nameOf)),
      list('Not in the material library', r.missing.library ?? []),
      list('Not counted', r.skipped.map((s) => `${s.id}: ${s.reason}`)),
      list('Overlaps deducted', (r.overlaps ?? []).map(overlapText)),
      list('Approximations', r.notes ?? []),
    ].filter(Boolean);
    root.className = counted ? 'qty-panel qp-units' : 'qty-panel';
    body.replaceChildren(table, ...notes, ...rooms, ...blocks);
  };
  render();

  const close = () => { root.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => {
    if (e.key === 'Escape' && root.contains(document.activeElement)) { e.stopPropagation(); close(); onClose?.(); }
  };
  document.addEventListener('keydown', onKey, true);
  closeBtn.addEventListener('click', () => { close(); onClose?.(); });
  refresh.addEventListener('click', () => onRefresh?.());
  download.addEventListener('click', () => {
    const blob = new Blob([quantitiesCsv(current)], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${String(name).replace(/[^\w.-]+/g, '-')}-quantities.csv`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  parent.append(root);
  return {
    element: root,
    /** Show the new figures; this also clears the "Updating…" state. */
    update(next) { current = next; render(); busyNote.hidden = true; },
    /** Show or hide the "Updating…" note while a recompute is pending. */
    setBusy(busy) { busyNote.hidden = !busy; },
    close,
  };
}
