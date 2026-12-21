/**
 * importReportView.js — shows the import report of an IFC import (#317): a table per IFC class, then the warnings.
 *
 * The report has the shape of the Python importer's ImportReport.to_dict() (ifc-tools/src/oebf/ifc_import_report.py).
 * Everything is built with DOM APIs and textContent: product names and reasons come from untrusted files.
 */

export const MAX_WARNINGS_SHOWN = 50;

/** "4 element, 1 slab" */
function importedText(c) {
  return Object.entries(c.imported ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([kind, n]) => `${n} ${kind}`).join(', ');
}

/** The reasons joined by "; ", each with its count when it covers more than one product. */
function reasonsText(c) {
  return Object.entries(c.reasons ?? {}).map(([reason, n]) => (n > 1 ? `${reason} (${n})` : reason)).join('; ');
}

/**
 * "20 products: 13 imported, 5 folded in, 2 skipped", then "; 3 groups imported" when the file had IFC groups (#325),
 * then "; 4 already in the bundle, first import kept" when GlobalIds were already in the bundle (#327)
 */
export function totalsLine(report) {
  const t = report?.totals ?? {};
  const groups = t.groups ? `; ${t.groups} group${t.groups === 1 ? '' : 's'} imported` : '';
  const meshes = t.meshes ? `; ${t.meshes} kept as a mesh` : '';   // bodies that are not sweeps (#328)
  return `${t.found ?? 0} products: ${t.imported ?? 0} imported, ${t.folded ?? 0} folded in, ${t.skipped ?? 0} skipped${meshes}${groups}${duplicatesText(report)}`;
}

/** "; 4 already in the bundle, first import kept", or '' (#327) */
export function duplicatesText(report) {
  const n = report?.totals?.duplicates ?? report?.duplicates?.length ?? 0;
  return n ? `; ${n} already in the bundle, first import kept` : '';
}

/** One line per duplicate (#327): "IfcRoof 2iPw... kept as imp-2ipw... from A.ifc (not written again)". */
function duplicateLine(d) {
  const from = d.kept_from ? ` from ${d.kept_from}` : '';
  const what = d.children_added !== undefined ? `${d.children_added} member${d.children_added === 1 ? '' : 's'} added` : 'not written again';
  return `${d.ifc_class} ${d.global_id ?? ''} kept as ${d.id}${from} (${what})`;
}

/** The warnings to show and the count left out. */
function warningSlice(warnings) {
  const list = warnings ?? [];
  return { shown: list.slice(0, MAX_WARNINGS_SHOWN), more: Math.max(0, list.length - MAX_WARNINGS_SHOWN) };
}

/**
 * The report as a plain-text table (the layout of ImportReport.table()), then the warnings.
 * @param {object} report
 * @param {string[]} [warnings]
 * @returns {string}
 */
export function reportTable(report, warnings = []) {
  const head = ['IFC class', 'Found', 'Imported as', 'Folded', 'Skipped', 'Why skipped'];
  const lines = (report.classes ?? []).map((c) => [
    c.ifc_class, String(c.found), importedText(c), c.folded ? String(c.folded) : '', c.skipped ? String(c.skipped) : '',
    Object.keys(c.reasons ?? {}).join('; '),
  ]);
  const widths = [0, 1, 2, 3, 4].map((i) => Math.max(...[head, ...lines].map((r) => r[i].length)));
  const fmt = (row) => row.slice(0, 5).map((cell, i) => (i === 0 || i === 2 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]))).join('  ')
    + (row[5] ? `  ${row[5]}` : '');
  const out = [fmt(head), fmt([...widths.map((w) => '-'.repeat(w)), '']), ...lines.map(fmt), totalsLine(report)];
  const dups = report.duplicates ?? [];
  if (dups.length) {
    out.push('', `Already in the bundle (${dups.length})`, ...dups.slice(0, MAX_WARNINGS_SHOWN).map((d) => `- ${duplicateLine(d)}`));
    if (dups.length > MAX_WARNINGS_SHOWN) out.push(`... and ${dups.length - MAX_WARNINGS_SHOWN} more`);
  }
  const text = out.map((l) => l.trimEnd()).join('\n');
  if (!warnings.length) return text;
  const { shown, more } = warningSlice(warnings);
  return `${text}\n\nWarnings (${warnings.length})\n${shown.map((w) => `- ${w}`).join('\n')}${more ? `\n... and ${more} more` : ''}`;
}

/**
 * The report as an element: the totals line, a table per IFC class, the warnings.
 * @param {object} report
 * @param {string[]} [warnings]
 * @param {Document} [doc]
 * @returns {HTMLElement}
 */
export function renderImportReport(report, warnings = [], doc = document) {
  const mk = (tag, text, cls) => {
    const e = doc.createElement(tag);
    if (text !== undefined && text !== null) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  };
  const root = mk('div', null, 'import-report');
  const source = report.source ? ` from ${report.source}` : '';
  root.append(mk('p', `${totalsLine(report)}${source}`, 'import-report-totals'));

  const table = mk('table', null, 'import-report-table');
  const headRow = mk('tr');
  for (const h of ['IFC class', 'Found', 'Imported as', 'Folded in', 'Skipped', 'Why skipped']) headRow.append(mk('th', h));
  const thead = mk('thead');
  thead.append(headRow);
  table.append(thead);
  const tbody = mk('tbody');
  for (const c of report.classes ?? []) {
    const tr = mk('tr', null, c.skipped > 0 ? 'has-skipped' : '');
    const folded = mk('td', c.folded ? String(c.folded) : '');
    const into = Object.entries(c.folded_into ?? {}).map(([what, n]) => `${n} into ${what}`).join('; ');
    if (c.folded && into) folded.title = into;
    tr.append(mk('td', c.ifc_class), mk('td', String(c.found)), mk('td', importedText(c)), folded,
      mk('td', c.skipped ? String(c.skipped) : ''), mk('td', reasonsText(c)));
    tbody.append(tr);
  }
  table.append(tbody);
  root.append(table);

  // the products and groups whose GlobalId the bundle already held (#327)
  const dups = report.duplicates ?? [];
  if (dups.length) {
    root.append(mk('h4', `Already in the bundle (${dups.length}): the first import is kept`));
    const ul = mk('ul', null, 'import-report-duplicates');
    for (const d of dups.slice(0, MAX_WARNINGS_SHOWN)) ul.append(mk('li', duplicateLine(d)));
    if (dups.length > MAX_WARNINGS_SHOWN) ul.append(mk('li', `and ${dups.length - MAX_WARNINGS_SHOWN} more`, 'import-report-more'));
    root.append(ul);
  }

  if (warnings.length) {
    const { shown, more } = warningSlice(warnings);
    root.append(mk('h4', `Warnings (${warnings.length})`));
    const ul = mk('ul', null, 'import-report-warnings');
    for (const w of shown) ul.append(mk('li', w));
    if (more) ul.append(mk('li', `and ${more} more`, 'import-report-more'));
    root.append(ul);
  }
  return root;
}

/**
 * Opens the report in a modal dialog. Resolves when it is closed (Close button or Escape).
 * @param {object} report
 * @param {string[]} [warnings]
 * @param {{ onClose?: () => void, doc?: Document }} [opts]
 * @returns {Promise<void>}
 */
export function showImportReport(report, warnings = [], { onClose, doc = document } = {}) {
  return new Promise((resolve) => {
    const dlg = doc.createElement('dialog');
    dlg.className = 'import-report-dialog';
    dlg.setAttribute('aria-label', 'IFC import report');
    const title = doc.createElement('h3');
    title.textContent = 'IFC import report';
    const actions = doc.createElement('div');
    actions.className = 'actions';
    const copy = doc.createElement('button');
    copy.type = 'button';
    copy.textContent = 'Copy as text';
    copy.addEventListener('click', async () => {
      try {
        await globalThis.navigator.clipboard.writeText(reportTable(report, warnings));
        copy.textContent = 'Copied';
      } catch {
        copy.textContent = 'Copy failed';
      }
    });
    const close = doc.createElement('button');
    close.type = 'button';
    close.textContent = 'Close';
    close.addEventListener('click', () => dlg.close());
    actions.append(copy, close);
    dlg.append(title, renderImportReport(report, warnings, doc), actions);
    // Keys typed in a dialog are not editor shortcuts; Escape still closes it through the dialog's own cancel.
    dlg.addEventListener('keydown', (e) => e.stopPropagation());
    dlg.addEventListener('close', () => { dlg.remove(); onClose?.(); resolve(); });
    doc.body.appendChild(dlg);
    dlg.showModal();
    close.focus();
  });
}
