/**
 * reviewPane.js — The workspace's review mode (#224, DOM): the detail drawn as it prints (detailSvg.js, line weights
 * at a drawing scale), the strategy overlays on both panes, the information panel (changes from the original, where
 * the detail is drawn, materials, embodied carbon, the selected solid, the legend) and the exports (SVG or PDF
 * sheet, with or without the axonometric, and DXF).
 *
 * The workspace hands it what to show on each update; it keeps only the review's own settings (overlay, carbon unit,
 * scale) and the zoom of its drawing.
 */

import { buildDetailSvg } from '../detail-review/detailSvg.js';
import { OVERLAYS, applyOverlay } from '../detail-review/overlays.js';
import { infoHtml, changesHtml, selectedHtml, legendHtml, overlayOptionsHtml } from '../detail-review/reviewInfo.js';
import { attachZoomPan } from '../detail-review/zoomPane.js';
import { buildDetailSheet, embeddedFontCss, deliverSheet } from '../detail-review/sheetExport.js';
import { detailToDxf } from '../detail-editor/dxfExport.js';
import { fitSelectToChoice } from '../ui/selectWidth.js';
import { playDetail } from '../detail-game/handoff.js';

/**
 * @param {{ $: (id: string) => HTMLElement, viewer: object, onPick: (id: string|null) => void, onOverlay: () => void,
 *           status: (text: string, error?: boolean) => void, baseUrl: string }} opts
 *   onOverlay: the overlay changed; the workspace recolours the 3D pane (overlayColours())
 */
export function createReviewPane({ $, viewer, onPick, onOverlay, status, baseUrl }) {
  const settings = { overlay: '', carbonUnit: 'kg', scale: 5 };
  let overlayResult = null;
  let shown = null;        // the last input to update()
  let infoKey = null;      // what the information panel was drawn from
  const zoom = attachZoomPan($('review-2d'), $('drawing'));

  $('overlay-select').innerHTML = overlayOptionsHtml();
  fitSelectToChoice($('overlay-select'));
  document.fonts?.ready.then(() => fitSelectToChoice($('overlay-select')));

  const recomputeOverlay = () => {
    overlayResult = shown?.model && settings.overlay
      ? applyOverlay(settings.overlay, shown.model, { materials: shown.ctx.materials, profiles: shown.ctx.profiles, detail: shown.doc }, { unit: settings.carbonUnit })
      : null;
  };

  $('overlay-select').addEventListener('change', (e) => {
    settings.overlay = e.target.value;
    $('carbon-unit').hidden = settings.overlay !== 'carbon';
    fitSelectToChoice($('overlay-select'));
    recomputeOverlay(); infoKey = null; render(); onOverlay();
  });
  $('carbon-unit').addEventListener('change', (e) => { settings.carbonUnit = e.target.value; recomputeOverlay(); infoKey = null; render(); onOverlay(); });
  $('play-btn').addEventListener('click', () => {
    const doc = shown?.current ?? shown?.doc;
    if (!doc) return;
    if (!playDetail(doc, shown.ctx, doc.name ?? 'Workspace')) status('The browser would not store the detail for the game.', true);
  });
  $('scale-select').addEventListener('change', (e) => { settings.scale = Number(e.target.value); draw2d(); });

  $('drawing').addEventListener('click', (e) => {
    if (zoom.justPanned()) return;
    const el = e.target.closest?.('[data-item]');
    onPick(el ? el.dataset.item : null);
  });

  function draw2d() {
    if (!shown) { $('drawing').innerHTML = ''; return; }
    const out = shown.model
      ? buildDetailSvg(shown.model, {
        materials: shown.ctx.materials, profiles: shown.ctx.profiles, scale: settings.scale, hairline: shown.hairline,
        selectedId: new Set(shown.highlighted), fills: overlayResult?.colours,
      })
      : { svg: '' };
    $('drawing').innerHTML = out.svg;
    $('empty-2d').hidden = Boolean(out.svg);
  }

  /** The solid the panel describes: the one picked, or the only one selected. */
  const describedPrism = () => {
    const id = shown.item ?? (shown.highlighted.length === 1 ? shown.highlighted[0] : null);
    return shown.model?.prisms.find((p) => p.id === id);
  };

  function render() {
    if (!shown) return;
    const key = [shown.model, shown.original, shown.showingOriginal, shown.current, settings.overlay, settings.carbonUnit];
    const same = infoKey && key.every((v, i) => v === infoKey[i]);
    if (!same && shown.model) {
      infoKey = key;
      $('info').innerHTML = infoHtml(shown.doc, shown.model, {
        materials: shown.ctx.materials, junctions: shown.ctx.junctions,
        changes: changesHtml(shown.original, shown.current, shown.showingOriginal),
      });
    } else if (!shown.model) { infoKey = null; $('info').innerHTML = ''; }
    const sel = $('selected'), leg = $('legend');
    if (sel) sel.innerHTML = selectedHtml(describedPrism(), { materials: shown.ctx.materials, profiles: shown.ctx.profiles, detail: shown.doc });
    if (leg) leg.innerHTML = legendHtml(overlayResult, settings.overlay);
    draw2d();
  }

  /** The drawing as it stands (no selection highlight) on a sheet with a title block; with the axonometric (#215). */
  async function sheet(withAxo) {
    if (!shown?.model) throw new Error('Pick a detail first.');
    const legend = overlayResult
      ? { title: OVERLAYS.find((o) => o.id === settings.overlay).label, rows: overlayResult.legend, noData: overlayResult.noData }
      : null;
    return buildDetailSheet({
      detail: shown.doc, model: shown.model, profiles: shown.ctx.profiles, materials: shown.ctx.materials, scale: settings.scale,
      hairline: shown.hairline, fills: overlayResult?.colours, legend, paper: $('paper-select').value, project: shown.ctx.projectName ?? '',
      fontCss: await embeddedFontCss(baseUrl),
      axo: withAxo ? { direction: viewer.camera.position.clone().sub(viewer.controls.target), clip: viewer.show.clip } : undefined,
    });
  }

  $('export-select').addEventListener('change', async (e) => {
    const kind = e.target.value;
    e.target.value = '';
    if (!kind) return;
    try {
      if (kind === 'dxf') {
        if (!shown?.model) throw new Error('Pick a detail first.');
        const text = detailToDxf(shown.doc, { profiles: shown.ctx.profiles, materials: shown.ctx.materials });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([text], { type: 'application/dxf' }));
        a.download = `${shown.doc.id}.dxf`;
        a.click();
        URL.revokeObjectURL(a.href);
        status('Saved a DXF in millimetres.');
        return;
      }
      const [format, extra] = kind.split('+');
      status(deliverSheet(await sheet(extra === 'axo'), format));
    } catch (err) { status(err.message, true); }
  });

  return {
    settings,
    /** The overlay's colour for each solid, for the 3D pane (null with no overlay or outside review mode). */
    overlayColours: () => overlayResult?.colours ?? null,
    /**
     * @param {{ model, doc, current, ctx, original, showingOriginal, highlighted: string[], item: string|null, hairline: boolean }} input
     *   doc: the detail shown (the original while comparing); current: the detail as edited
     */
    update(input) {
      const modelChanged = input.model !== shown?.model;
      shown = input;
      if (modelChanged) recomputeOverlay();
      render();
    },
    /** Only the selection or the line style changed. */
    redraw(patch) {
      if (!shown) return;
      Object.assign(shown, patch);
      render();
    },
    clear() { shown = null; overlayResult = null; infoKey = null; $('info').innerHTML = ''; $('drawing').innerHTML = ''; },
    resetZoom: () => zoom.reset(),
    /** Size the selects to their choice once they are shown (they have no width while hidden). */
    fitControls: () => fitSelectToChoice($('overlay-select')),
  };
}
