/**
 * quantitiesPanel.js — The read-only quantities and embodied carbon panel of the 3D editor (#117).
 *
 * Floats over the 3D view (like the grid frame panel) with one row per material, a totals row, the basis of the
 * figures, and the materials and entities that could not be counted. The editor recomputes from the bundle store
 * shortly after each edit while the panel is open (#235), and Refresh does it at once, so unsaved edits are included. The formatting and CSV helpers are pure and exported for tests.
 */

import { icon } from '../ui/icons.js';

export const QTY_NOTE = 'A1-A3 (cradle to gate). Measured on the 3D model: openings in walls and slabs, junction overlaps (CSG included), walls crossing without a junction and walls passing through slabs are deducted; mortar counted where a coursed layer has a joint material.';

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

/** The table as CSV: one row per material and a totals row, in SI units (m3, m2, kg, kgCO2e). */
export function quantitiesCsv(result) {
  const head = ['Material id', 'Material', 'Volume (m3)', 'Area (m2)', 'Mass (kg)', 'A1-A3 (kgCO2e)', 'Biogenic (kgCO2e)'];
  const lines = [head];
  for (const r of result.rows) lines.push([r.materialId, r.name, r.volumeM3, r.areaM2, r.massKg, r.carbonKg, r.biogenicKg]);
  const t = result.totals;
  lines.push(['', 'Total', t.volumeM3, null, t.massKg, t.carbonKg, t.biogenicKg]);
  return `${lines.map((l) => l.map(csvCell).join(',')).join('\n')}\n`;
}

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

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
    const thead = el('thead');
    const hr = el('tr');
    for (const h of ['Material', 'Volume (m³)', 'Area (m²)', `Mass (${mu})`, 'A1-A3 (kgCO2e)', 'Biogenic (kgCO2e)']) hr.append(el('th', null, h));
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
      const tr = row([m.name, formatQty(m.volumeM3), formatQty(m.areaM2), formatQty(mass(m.massKg)), formatQty(m.carbonKg), formatQty(m.biogenicKg)]);
      tr.firstChild.title = m.materialId;
      tbody.append(tr);
    }
    if (!r.rows.length) {
      const tr = el('tr');
      const td = el('td', 'qp-empty', 'Nothing to count: the model has no elements, slabs, arrays or objects.');
      td.colSpan = 6;
      tr.append(td);
      tbody.append(tr);
    }
    const t = r.totals;
    const tfoot = el('tfoot');
    tfoot.append(row(['Total', formatQty(t.volumeM3), '', formatQty(mass(t.massKg)), formatQty(t.carbonKg), formatQty(t.biogenicKg)], 'qp-total'));
    table.append(thead, tbody, tfoot);

    const notes = [el('p', 'qp-note', QTY_NOTE)];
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
    body.replaceChildren(table, ...notes, ...blocks);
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
