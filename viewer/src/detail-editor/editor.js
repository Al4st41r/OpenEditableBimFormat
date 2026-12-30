/**
 * editor.js — Detail Editor page orchestrator (DOM layer).
 *
 * All behaviour lives in tested pure modules:
 *   pageState (document, history, selection)   canvasController (pointer and key handling)
 *   canvasModel (what to draw, hit testing)    panelModel (what the panels show)
 *   detailStore (load and save)                store/session (the bundle shared live with other windows, #223)
 * This file only connects them to the DOM and the File System Access API.
 */

import { FsaAdapter, MemoryAdapter } from '../editor/storageAdapter.js';
import { setUnit, getUnit, toDisplay, fromDisplay } from '../editor/units.js';
import { axisChoices, isTurnedGrid, meetingAxis, pickerOrder } from '../editor/junctionModel.js';
import { axesProblem, describeAxis } from '../grid/gridAxis.js';
import * as D from './detailDocument.js';
import * as AN from './annotationOps.js';
import * as RF from './referenceOps.js';
import { HttpAdapter, BUNDLE_NAME } from './httpAdapter.js';
import { buildDetailSheet, embeddedFontCss, deliverSheet } from '../detail-review/sheetExport.js';
import { AXO_VIEWS } from '../detail-axo/detailAxo.js';
import { detailToDxf } from './dxfExport.js';
import { parseDxf, dxfToDetail, scaleFromUnits } from './dxfImport.js';
import { svgToDetail } from './svgImport.js';
import { copySelection, parsePayload, pasteInto } from './clipboard.js';
import { defaultLayers, setLayer, applyLayers, blocked, keepSelection, layerOfSelection, editable, LAYER_LABELS } from './layers.js';
import { validateDetail } from './detailValidate.js';
import { createDetail, toJsonText } from './detailSerializer.js';
import { findCounterpart, counterpartDraft, counterpartId, otherPlane } from './counterpart.js';
import { materialOptions, materialLabel } from './materialNames.js';
import { openObjectMaker } from './objectMakerDialog.js';
import { loadDetailContext, saveDetail, saveNewMaterials, saveMaterialEdit, stampDrawnFor, markChecked } from './detailStore.js';
import { staleNotice } from './staleNotice.js';
import { withOpacityPercent, opacityPercent } from '../editor/materialForm.js';
import { NEW_MATERIAL, NEW_MATERIAL_LABEL, IMPORT_MATERIAL, IMPORT_MATERIAL_LABEL, askNewMaterial, addToContext } from './newMaterial.js';
import { librarySource, inProjectIds } from '../materials/libraryData.js';
import { openLibraryPanel } from '../materials/libraryPanel.js';
import { libraryMaterialToBundle } from '../loader/loadProfile.js';
import { blankDetailBundle } from './blankBundle.js';
import { hostSession, joinSession, joinRetryText, sessionIdFromUrl, onRemoteChange, saveTarget, SAVED_IN_WINDOWS } from '../store/session.js';
import { createJoinTimer, afterNextFrame } from '../store/joinTiming.js';
import { buildBuildingReference } from './buildingReference.js';
import { DETAIL_FIELDS, applyJunctionFields, validateJunctionFields } from './junctionFields.js';
import { assignDetail, unassignDetail, setOverride, setMirrored, setLocation, suggestLocation, validateLocation } from './junctionAssign.js';
import { regionIndices, selectionOfRegions } from './pageState.js';
import { createState, commit, rewrite, undo, redo, select, setPreview, setTool, markSaved, isDirty, canUndo, canRedo } from './pageState.js';
import { buildCanvasModel, rulerTicks } from './canvasModel.js';
import { junctionForDetail, memberTops } from '../detail/memberTops.js';
import { createController, setControllerTool, handleEvent, startPick } from './canvasController.js';
import { buildPanelModel } from './panelModel.js';
import { remapDocLayers } from './layerRemap.js';
import { publishSteps } from './publishSteps.js';
import { fitView, toDetail, zoomAt, panByPixels } from './viewTransform.js';
import { translateRegions, transformRegions, selectionCentre, moveSelection } from './canvasEdit.js';
import { renderCanvas } from './render.js';
import { primitiveStyle } from './drawStyle.js';
import { parseTypedPoint } from './typedPoint.js';
import { renderPanels, MIRROR_FITTED_NOTE } from './panels.js';
import { fitsCorner } from '../detail/cornerContext.js';
import { snapPoint, SNAP_KINDS } from '../snap/snapEngine.js';
import { buildTooltip } from '../snap/tooltip.js';
import { buildSnapScene } from './snapScene.js';
import { setRegionEdgeLength, setRegionSize } from './dimensionOps.js';
import { KINDS, PLANES, TOOLS, MARK_TOOLS, PICK_TOOLS, SHORTCUTS } from './detailConstants.js';
import { confirmDialog, ask, idValidator } from '../ui/dialog.js';
import { tidyToolbarSeparators } from '../ui/toolbar.js';
import { noteSmallScreen } from '../ui/smallScreen.js';
import { renderIcons } from '../ui/icons.js';

/**
 * Mount the detail editor on the page: the elements it works with are found by id (see detail-editor.html and
 * workspace.html, which share the markup). `hooks` lets a host page (the workspace, #224) follow and steer it:
 *   title            the page name in the tab title (default "OEBF Workspace")
 *   onRefresh(api)   after every redraw of the panels: the detail, its selection or the bundle may have changed
 *   view3d()         the 3D button; without it the button opens the review page on this session
 *   onFit()          after Fit (the button or F)
 *   onThin(thin)     after the Thin button
 *   keysEnabled()    false while the page is not editing (eg the workspace in review mode): only Ctrl shortcuts work
 *   active()         false while the host shows something else (the workspace with a profile open, #225): no key,
 *                    clipboard or Ctrl shortcut reaches the detail editor
 *   editProfile(id)  Edit profile on a member; without it the profile editor opens in a tab on this session
 *   smallScreen      { key, text } for the phone note
 *   hostHistory      true when the host has the Save, Undo and Redo buttons and Ctrl+S, Ctrl+Z and Ctrl+Y (the
 *                    workspace's one history per window, #233): the editor leaves them alone; the host uses api.save,
 *                    api.undo and api.redo
 *   onStep(id)       a step was added to this editor's undo, on detail `id` (an edit made here, not one from elsewhere)
 *   onHistoryReset() this editor's undo was discarded (another detail opened, a new one made, a bundle opened)
 *   junctionId()     the junction the host shows the detail against (the workspace's Show in model stepper), or null;
 *                    the canvas draws the walls' tops at it (#253). Without it, the junction picked in the building
 *                    reference, else the only junction that uses the detail
 * @returns the API the host uses (see the end of this function)
 */
export function startDetailEditor(hooks = {}) {

  const api = {};
  const $ = (id) => document.getElementById(id);
  const svg = $('canvas');
  const wrap = $('canvas-wrap');

  // ── state ────────────────────────────────────────────────────────────────────
  let bundle = null;          // { ctx, adapter, source: 'fsa' | 'memory' | 'http' | 'server' }; adapter is the session's store
  let session = null;         // the bundle shared live with the other windows on it (#223)
  let st = null;              // pageState
  let display = null;         // transient document while dragging
  let controller = createController('select');
  let onPicked = null;        // what to do with the points of a canvas pick (startPick), while one is under way
  let draft = null;
  let view = { cx: 0, cy: 0, scale: 100 };
  let size = { width: 800, height: 600 };
  // smart cursor (issue #105)
  const SNAP_LABELS = {
    endpoint: 'Endpoint', intersection: 'Intersection', midpoint: 'Midpoint', perpendicular: 'Perpendicular', parallel: 'Parallel',
    angle: 'Angle', 'grid-axis': 'Drawing origin axes', alignment: 'Alignment', 'on-line': 'On line', step: 'Ruler step',
  };
  // extendCarried: Extend always considers edges carried on past their ends, CAD-style (#185); off by default
  // extendStretch: Extend on a region edge moves the whole edge parallel to itself, so a rectangle stays one (#192); on by default
  const snapState = { on: true, kinds: new Set(SNAP_KINDS), angleStep: 45, extendCarried: false, extendStretch: true };
  try {
    const saved = JSON.parse(localStorage.getItem('oebf-detail-snap') ?? 'null');
    if (saved) { snapState.on = saved.on !== false; snapState.kinds = new Set(saved.kinds ?? SNAP_KINDS); snapState.angleStep = saved.angleStep ?? 45; snapState.extendCarried = saved.extendCarried === true; snapState.extendStretch = saved.extendStretch !== false; }
  } catch { /* defaults */ }
  const saveSnapState = () => { try { localStorage.setItem('oebf-detail-snap', JSON.stringify({ on: snapState.on, kinds: [...snapState.kinds], angleStep: snapState.angleStep, extendCarried: snapState.extendCarried, extendStretch: snapState.extendStretch })); } catch { /* optional */ } };
  let hint = null;            // { snap, lastPoint } from the controller
  let pointer = { x: 0, y: 0, alt: false };
  const anchors = { edge: 'start', rect: 'bottom-left' };   // what stays put when a typed length or size is applied

  let refLevel = null;        // building reference: level filter (null = all)
  let refHighlight = null;    // building reference: the junction picked on the plan or in the list

  // ── units ────────────────────────────────────────────────────────────────────
  {
    const stored = localStorage.getItem('oebf-units');
    if (stored === 'mm' || stored === 'm') { setUnit(stored); $('units-select').value = stored; }
  }
  $('units-select').addEventListener('change', () => {
    setUnit($('units-select').value);
    localStorage.setItem('oebf-units', getUnit());
    refresh();
  });

  // ── status ───────────────────────────────────────────────────────────────────
  let statusTimer = null;
  function status(text, isError = false) {
    const s = $('status');
    s.textContent = text;
    s.classList.toggle('error', isError);
    clearTimeout(statusTimer);
    if (text && !isError) statusTimer = setTimeout(() => { s.textContent = ''; }, 8000);   // information fades; an error stays until the next message
  }

  // ── derived data ─────────────────────────────────────────────────────────────
  const validationContext = () => ({ profileIds: bundle.ctx.profileIds, materialIds: bundle.ctx.materialIds, profiles: bundle.ctx.profiles });
  const currentDoc = () => display ?? st.doc;

  // Layers: view state only; hidden things are not drawn, picked or snapped to, locked ones are drawn but not picked.
  let layers = defaultLayers();

  // The walls' tops at the junction the detail is shown against (#253), worked out again only when the detail, the
  // junction or the bundle changes. A warning goes to the status line once, when it first appears.
  let topsCache = { doc: null, ctx: null, chosen: undefined, tops: null, warned: '' };
  function wallTopsFor(doc) {
    if (!bundle || !doc) return null;
    const chosen = hooks.junctionId?.() ?? refHighlight ?? null;
    if (topsCache.doc === doc && topsCache.ctx === bundle.ctx && topsCache.chosen === chosen) return topsCache.tops;
    const junction = junctionForDetail(doc.id, bundle.ctx.junctions, chosen);
    let r;
    try { r = memberTops(doc, junction, bundle.ctx); } catch (err) { r = { tops: new Map(), warnings: [`The tops of the walls are not shown: ${err.message}`] }; }
    const warned = r.warnings.join('\n');
    if (warned && warned !== topsCache.warned) status(r.warnings[0], true);
    topsCache = { doc, ctx: bundle.ctx, chosen, tops: r.tops.size ? r.tops : null, warned };
    return topsCache.tops;
  }

  function canvasModelFor(doc, selection) {
    return applyLayers(buildCanvasModel(doc, { profiles: bundle.ctx.profiles, materials: bundle.ctx.materials, values: st.preview, selection, memberTops: wallTopsFor(doc) }), layers);
  }

  function visibleSnap() {
    const span = size.width / view.scale;
    return Math.max(0.001, rulerTicks(0, span, 8).step / 10);
  }

  // ── painting ─────────────────────────────────────────────────────────────────
  let thin = localStorage.getItem('oebf-thin') === '1';   // every line a hairline (shared with the profile editor)
  function syncThin() { $('thin-btn').classList.toggle('active', thin); }
  $('thin-btn').addEventListener('click', () => { thin = !thin; localStorage.setItem('oebf-thin', thin ? '1' : '0'); syncThin(); paint(); hooks.onThin?.(thin); });
  syncThin();
  $('material-select').addEventListener('change', (e) => {
    if (!bundle) return;
    if (e.target.value === NEW_MATERIAL) { newMaterial((id) => fillMaterialPicker(id), () => fillMaterialPicker(lastToolbarMaterial)); return; }
    if (e.target.value === IMPORT_MATERIAL) { importMaterial((id) => fillMaterialPicker(id), () => fillMaterialPicker(lastToolbarMaterial)); return; }
    lastToolbarMaterial = e.target.value;
    e.target.title = `Material for new regions: ${materialLabel(e.target.value, bundle.ctx.materials)}`;
  });

  function paint() {
    if (!st) { svg.replaceChildren(); return; }
    renderCanvas(svg, canvasModelFor(currentDoc(), st.selection), view, size, { draft, hint, styleOf: (p) => primitiveStyle(p, { doc: currentDoc(), materials: bundle.ctx.materials, profiles: bundle.ctx.profiles, thin }) });
    paintTip();
  }

  /** The Plan / Section button says where it goes: to the paired detail, or to a new one to draw. */
  function updateViewSwitch() {
    const btn = $('view-switch-btn');
    const lbl = btn.querySelector('.lbl') ?? btn;   // keep the icon
    if (!st || !bundle) { btn.disabled = true; lbl.textContent = 'Plan / Section'; btn.setAttribute('aria-label', lbl.textContent); return; }
    const want = otherPlane(st.doc.plane);
    const pair = findCounterpart(st.doc, bundle.ctx.details);
    btn.disabled = false;
    lbl.textContent = pair ? `Show ${want}` : `New ${want}…`;   // the ellipsis: it asks for a name first
    btn.setAttribute('aria-label', lbl.textContent);             // the label is hidden on narrower screens
    btn.title = pair ? `Open ${pair.id}, the same junction in ${want}` : `Make a new, empty ${want} detail with the same members and condition`;
  }

  /** Ask before discarding unsaved changes to the detail on screen; true when it is fine to go on. */
  async function okToDiscard() {
    if (!st || !isDirty(st)) return true;
    return confirmDialog(`${st.doc.id} has unsaved changes. Discard them?`, { ok: 'Discard', danger: true });
  }

  $('view-switch-btn').addEventListener('click', async () => {
    if (!st || !bundle) return;
    if (!await okToDiscard()) return;
    const pair = findCounterpart(st.doc, bundle.ctx.details);
    if (pair) { openDetail(pair.id); updateDetailSelect(); return; }
    // name it first, so a click never makes a detail (and an unsaved bundle) without the user knowing (#163)
    const want = otherPlane(st.doc.plane);
    const id = await ask('Detail id', counterpartId(st.doc), {
      title: `New ${want} detail`,
      message: `An empty ${want} detail with the same members and condition as ${st.doc.id}. It is kept when you Save.`,
      ok: 'Create',
      validate: idValidator((v) => bundle.ctx.detailIds.includes(v)),
    });
    if (!id) return;
    try {
      const doc = counterpartDraft(st.doc, bundle.ctx.detailIds, id);
      st = { ...freshState(doc), saved: null };   // new, so dirty until first save
      display = null; draft = null; controller = createController('select');
      updateDetailSelect(); refresh(); fit();
      status(`New ${doc.plane} view ${doc.id}. Draw it, then Save.`);
    } catch (err) { status(err.message, true); }
  });

  // ── a detail that may describe an old build-up (#343) ────────────────────────
  let hiddenNotice = null;     // the notice hidden with Hide, until another detail is opened or what is stale changes
  let shownNotice = null;
  function paintNotice() {
    const bar = $('stale-notice');
    if (!bar) return;   // a host page without the bar
    const notice = st && bundle ? staleNotice(st.doc, bundle.ctx.profiles) : null;
    shownNotice = notice ? JSON.stringify([st.doc.id, notice.lines]) : null;
    if (shownNotice !== hiddenNotice) hiddenNotice = null;
    bar.hidden = !notice || shownNotice === hiddenNotice;
    // the text is left alone while it is the same, so a screen reader does not announce it again at every edit
    if (!notice || bar.dataset.notice === shownNotice) return;
    bar.dataset.notice = shownNotice;
    $('stale-lines').replaceChildren(...notice.lines.map((line) => Object.assign(document.createElement('li'), { textContent: line })));
  }
  $('stale-check')?.addEventListener('click', () => apply((d) => markChecked(d, bundle.ctx.profiles)));
  $('stale-hide')?.addEventListener('click', () => { hiddenNotice = shownNotice; paintNotice(); });

  let saveEnabled = false;     // the detail has unsaved changes and is valid
  function refresh() {
    if (!bundle) return;
    const has = !!st;
    $('empty').hidden = has;
    if (!hooks.hostHistory) $('save-btn').disabled = true;
    updateViewSwitch();
    if (has) {
      const validation = validateDetail(st.doc, validationContext());
      const pm = buildPanelModel({
        doc: st.doc, selection: st.selection, validation, dirty: isDirty(st), canUndo: canUndo(st), canRedo: canRedo(st),
        profileIds: bundle.ctx.profileIds, materialIds: bundle.ctx.materialIds, junctions: bundle.ctx.junctions, elements: bundle.ctx.elements,
        grids: bundle.ctx.grids, levels: bundle.ctx.levels, elementPaths: bundle.ctx.elementPaths, survey: bundle.ctx.survey, previewValues: st.preview, profiles: bundle.ctx.profiles,
      });
      const reference = {
        data: buildBuildingReference({
          detailId: st.doc.id, details: bundle.ctx.detailIds, junctions: bundle.ctx.junctions, elementPaths: bundle.ctx.elementPaths,
          elements: bundle.ctx.elements, grids: bundle.ctx.grids, levels: bundle.ctx.levels, levelId: refLevel, survey: bundle.ctx.survey,
          candidateIds: pm.usage.candidates.map((c) => c.id),
        }),
        levels: bundle.ctx.levels, levelId: refLevel, highlight: refHighlight,
        canShow3D: !!session,
      };
      renderPanels({ left: $('left-panel'), right: $('right-panel') }, pm, {
        profileIds: bundle.ctx.profileIds, materialIds: bundle.ctx.materialIds, materials: bundle.ctx.materials, previewValues: st.preview, reference, anchors, layers,
      }, actions);
      if (!hooks.hostHistory) {
        $('save-btn').disabled = !pm.saveEnabled;
        $('undo-btn').disabled = !pm.canUndo;
        $('redo-btn').disabled = !pm.canRedo;
        $('dirty').hidden = !pm.dirty;
      }
      saveEnabled = pm.saveEnabled;
      updateDetailSelect();
      document.title = `${pm.dirty ? '● ' : ''}${st.doc.id} — ${hooks.title ?? 'OEBF Workspace'}`;
      scheduleLivePush();   // into the shared bundle (#223)
    } else {
      $('left-panel').replaceChildren(); $('right-panel').replaceChildren();
      if (!hooks.hostHistory) { $('undo-btn').disabled = $('redo-btn').disabled = true; $('dirty').hidden = true; }
      saveEnabled = false;
    }
    for (const t of TOOLS) $(`tool-${t}`).classList.toggle('active', st?.tool === t || (!st && t === 'select'));
    const mark = MARK_TOOLS.includes(st?.tool);
    $('marks-menu').classList.toggle('active', mark);
    $('marks-summary').querySelector('.lbl').textContent = mark ? `Marks: ${$(`tool-${st.tool}`).textContent.trim()}` : 'Marks';
    svg.style.cursor = controller.pick || (st && st.tool !== 'select') ? 'crosshair' : 'default';
    paintNotice();
    paint();
    hooks.onRefresh?.(api);
  }

  function fit() {
    if (!st) return;
    view = fitView(canvasModelFor(st.doc, null).viewBox, size);
    paint();
  }

  const staticModels = new WeakMap();   // snap scenes for the drawing as a drag began, one per document

  // ── applying edits ───────────────────────────────────────────────────────────
  /** A step of this editor's undo; the host hears of it (#233). */
  function commitStep(state, doc) {
    const next = commit(state, doc);
    if (next !== state) hooks.onStep?.(next.doc.id);
    return next;
  }
  /** A detail with a history of its own: the undo of the one before is discarded. */
  function freshState(doc) {
    hooks.onHistoryReset?.();
    return createState(doc);
  }

  function apply(fn) {
    if (!st) return;
    try {
      st = commitStep(st, fn(st.doc));
      display = null;
      status('');
      refresh();
    } catch (err) {
      status(err.message, true);
    }
  }

  const actions = {
    rerender: () => refresh(),
    select: (sel) => {
      const key = layerOfSelection(sel);
      if (!editable(layers, key)) { status(`The ${LAYER_LABELS[key].toLowerCase()} layer is hidden or locked.`, true); return; }
      st = select(st, sel); refresh();
    },
    setLayer: (key, field, value) => {
      layers = setLayer(layers, key, field, value);
      if (st) st = select(st, keepSelection(layers, st.selection));
      refresh();
    },
    setDescription: (v) => apply((d) => D.setDescription(d, v)),
    setPlane: (v) => apply((d) => D.setPlane(d, v)),
    setDatum: (kind, reference) => apply((d) => D.setDatum(d, { kind, reference })),
    setExtrusion: (v) => apply((d) => D.setExtrusion(d, v)),
    setCutHeight: (v) => apply((d) => D.setCutHeight(d, v)),
    setCornerBond: (v) => apply((d) => D.setCornerBond(d, v)),
    setLayerCornerBond: (role, layer, v) => apply((d) => D.setLayerCornerBond(d, role, layer, v)),
    addMember: (kind, profile) => apply((d) => D.addMember(d, { kind, profile_id: profile })),
    removeMember: (role) => apply((d) => D.removeMember(d, role)),
    renameMember: (role, to) => { apply((d) => D.renameMemberRole(d, role, to)); if (st.doc.members.some((m) => m.role === to)) { st = select(st, { type: 'member', role: to }); refresh(); } },
    setMemberKind: (role, v) => apply((d) => D.setMemberKind(d, role, v)),
    setMemberProfile: (role, v) => apply((d) => D.setMemberProfile(d, role, v)),
    editProfile: (id) => openProfileEditor(id),
    setMemberExtent: (role, v) => apply((d) => D.setMemberExtent(d, role, v)),
    setMemberDraw: (role, v) => apply((d) => D.setMemberDraw(d, role, v)),
    setMemberLength: (role, v) => apply((d) => D.setMemberLength(d, role, v)),
    moveMember: (role, o) => apply((d) => D.moveMember(d, role, o)),
    rotateMember: (role, v) => apply((d) => D.rotateMember(d, role, v)),
    setRegionMaterial: (i, v) => apply((d) => D.setRegionMaterial(d, i, v)),
    newMaterial: (done, cancelled) => newMaterial(done, cancelled),
    importMaterial: (done, cancelled) => importMaterial(done, cancelled),
    setMaterialOpacity: (id, percent) => setMaterialOpacity(id, percent),
    setRegionPriority: (i, v) => apply((d) => D.setRegionPriority(d, i, v)),
    refresh: () => refresh(),   // for panel controls that change which fields are shown
    // Move or copy the selection (regions, a mark or a member) by a typed or picked distance; rotate and mirror below
    // act on regions, about the centre of the selection
    moveBy: (dx, dy, copy) => {
      let r;
      try { r = moveSelection(st.doc, st.selection, dx, dy, { copy }); } catch (err) { status(err.message, true); return; }
      if (!r) return;
      apply(() => r.doc);
      if (st.doc !== r.doc) return;   // refused
      st = select(st, r.selection); refresh();
      if (copy) status(`Copied ${r.what}.`);
      else if (r.locked.length) status('Coordinates bound to a parameter stay where they are.');
    },
    // Click one point (a base point) or two (a move) on the canvas; then(points) gets them, snapped.
    pickPoints: (count, then, prompt) => {
      if (!st) return;
      closeCmd();
      controller = startPick(controller, count);
      onPicked = then; draft = null;
      status(`${prompt} Type a point, or Esc to cancel.`);
      refresh();
    },
    transform: (op) => {
      const picked = regionIndices(st.selection);
      const about = op.about ?? selectionCentre(st.doc, picked);
      if (!about) { status('Nothing to transform: every vertex is bound to a parameter.', true); return; }
      const r = transformRegions(st.doc, picked, { ...op, about });
      apply(() => r.doc);
      if (r.locked.length) status(`${r.locked.length} vertex(es) bound to a parameter stayed where they are.`);
    },
    offsetRegion: (distance, copy) => {
      if (st.selection?.type !== 'region') return;
      const n = st.doc.geometry.regions.length;
      apply((d) => D.offsetRegion(d, st.selection.index, distance, { copy }));
      if (copy && st.doc.geometry.regions.length > n) { st = select(st, { type: 'region', index: n }); refresh(); }
    },
    cornerRegion: (vertex, size, mode) => {
      if (st.selection?.type !== 'region') return;
      apply((d) => D.cornerRegion(d, st.selection.index, vertex, size, mode));
      st = select(st, { type: 'region', index: st.selection.index }); refresh();   // the old vertex index may no longer exist
    },
    layerOnEdge: (edge, thickness) => {
      if (st.selection?.type !== 'region') return;
      const n = st.doc.geometry.regions.length;
      apply((d) => D.addLayerOnEdge(d, st.selection.index, edge, thickness));
      if (st.doc.geometry.regions.length > n) { st = select(st, { type: 'region', index: n }); refresh(); }
    },
    extendTo: (side, to) => {
      if (st.selection?.type !== 'region') return;
      apply((d) => D.extendRegion(d, st.selection.index, side, to));
    },
    trimBy: (by) => {
      if (st.selection?.type !== 'region') return;
      apply((d) => D.trimRegion(d, st.selection.index, by));
    },
    setRegionNumber: (i, f, v) => apply((d) => D.setRegionNumber(d, i, f, v)),
    setRegionTag: (i, k, v) => apply((d) => D.setRegionTag(d, i, k, v)),
    setRegionOutline: (i, mm) => apply((d) => D.setRegionOutline(d, i, mm)),
    setLayerEnds: (role, layer, ends) => apply((d) => D.setLayerEnds(d, role, layer, ends)),
    setMemberInsertion: (role, spec) => apply((d) => D.setMemberInsertion(d, role, spec)),
    setLayerUnit: (role, layer, spec) => apply((d) => D.setLayerUnit(d, role, layer, spec)),
    setLayerStart: (role, layer, start) => apply((d) => D.setLayerStart(d, role, layer, start)),
    setMemberReference: (role, axis, id) => apply((d) => RF.setMemberReference(d, role, axis, id)),
    addReferenceLine: (line) => apply((d) => RF.addReferenceLine(d, line)),
    updateReferenceLine: (i, patch) => apply((d) => RF.updateReferenceLine(d, i, patch)),
    removeReferenceLine: (i) => apply((d) => RF.removeReferenceLine(d, i)),
    setClip: (patch) => apply((d) => RF.setClip(d, patch)),
    enableClip: () => {
      const b = canvasModelFor(st.doc, null).bounds;
      if (!b) { status('Nothing is drawn to clip to yet.', true); return; }
      apply((d) => RF.setClip(d, { x_min_m: b.min.x, x_max_m: b.max.x, y_min_m: b.min.y, y_max_m: b.max.y }));
    },
    updateAnnotation: (i, patch) => apply((d) => AN.updateAnnotation(d, i, patch)),
    removeAnnotation: (i) => { apply((d) => AN.removeAnnotation(d, i)); st = select(st, null); refresh(); },
    removeRegion: (i) => apply((d) => D.removeRegion(d, i)),
    moveVertex: (r, v, c) => apply((d) => D.moveVertex(d, r, v, c)),
    bind: (r, v, axis, param) => apply((d) => D.bindCoordinate(d, r, v, axis, { param })),
    unbind: (r, v, axis) => apply((d) => D.unbindCoordinate(d, r, v, axis)),
    addParameter: (name, spec) => apply((d) => D.addParameter(d, name, spec)),
    updateParameter: (name, patch) => apply((d) => D.updateParameter(d, name, patch)),
    removeParameter: (name) => apply((d) => D.removeParameter(d, name)),
    renameParameter: (from, to) => apply((d) => D.renameParameter(d, from, to).doc),
    setConditionRule: (rule) => apply((d) => (rule === null ? D.setCondition(d, null) : D.setCondition(d, { ...(d.condition ?? {}), rule, member_count: d.members.length, member_kinds: d.members.map((m) => m.kind) }))),
    notify: (text) => status(text, true),
    info: (text) => status(text),
    setAnchor: (kind, value) => { anchors[kind] = value; refresh(); },
    setEdgeLength: (r, edge, length) => apply((d) => setRegionEdgeLength(d, r, edge, length, anchors.edge, st.preview).doc),
    setRegionSize: (r, w, h) => apply((d) => setRegionSize(d, r, w, h, anchors.rect, st.preview).doc),
    referencePick: (id) => {
      refHighlight = refHighlight === id ? null : id;
      refresh();
      if (refHighlight) document.querySelector(`#right-panel [data-id="${CSS.escape(refHighlight)}"]`)?.scrollIntoView({ block: 'nearest' });
    },
    referenceLevel: (levelId) => { refLevel = levelId; refresh(); },
    referenceShow3D: (id) => {
      // any model editor window on this bundle shows it (#223)
      session?.sync.send('focus-junction', { junctionId: id });
      status(`Showing ${id} in the model editor, if one is open on this bundle.`);
    },
    junctionMirror: (id, v) => updateJunction(id, (j) => setMirrored(j, v)),
    junctionOverride: (id, name, value) => updateJunction(id, (j) => setOverride(j, st.doc, name, value)),
    junctionUnassign: (id) => updateJunction(id, (j) => unassignDetail(j)),
    junctionLocation: (id) => openLocationPicker(id, 'change'),
    junctionAssign: (id) => openLocationPicker(id, 'assign'),
    preview: (name, value) => {
      const next = { ...(st.preview ?? {}) };
      if (value === null) delete next[name]; else next[name] = value;
      st = setPreview(st, Object.keys(next).length ? next : null);
      paint();
    },
  };

  // ── undo / redo / tools ──────────────────────────────────────────────────────
  function doUndo() { if (st && canUndo(st)) { st = undo(st); display = null; refresh(); } }
  function doRedo() { if (st && canRedo(st)) { st = redo(st); display = null; refresh(); } }
  if (!hooks.hostHistory) {
    $('undo-btn').addEventListener('click', doUndo);
    $('redo-btn').addEventListener('click', doRedo);
  }
  $('fit-btn').addEventListener('click', () => { fit(); hooks.onFit?.(); });

  function chooseTool(tool) {
    if (!st) return;
    closeCmd();
    onPicked = null;
    st = setTool(st, tool);
    controller = setControllerTool(controller, tool);
    draft = null;
    refresh();
  }
  for (const t of TOOLS) $(`tool-${t}`).addEventListener('click', () => { $('marks-menu').open = false; chooseTool(t); });

  // ── canvas interaction ───────────────────────────────────────────────────────
  function controllerContext() {
    let model;
    const getModel = () => (model ??= canvasModelFor(st.doc, st.selection));
    const modelOf = (doc) => (doc === st.doc ? getModel() : (staticModels.get(doc) ?? staticModels.set(doc, canvasModelFor(doc, null)).get(doc)));
    const step = visibleSnap();
    return {
      blocked: blocked(layers), doc: st.doc, selection: st.selection, snap: step, angleStep: 5, tolerance: 9 / view.scale,
      extendCarried: snapState.extendCarried,
      extendStretch: snapState.extendStretch,
      material: $('material-select').value || null,
      suspendSnap: pointer.alt,
      // The smart cursor: named snaps against everything drawn, in pixels converted to metres at this zoom.
      snapFn: snapState.on
        ? (point, extra) => snapPoint(point, buildSnapScene(extra.doc ? modelOf(extra.doc) : getModel(), { exclude: extra.exclude, lastPoint: extra.lastPoint, step }), {
          tolerance: 9 / view.scale, kinds: snapState.kinds, angleStep: snapState.angleStep, suspend: extra.suspend,
        })
        : null,
      get model() { return getModel(); },
    };
  }

  function applyEffects(effects) {
    let needsRefresh = false;
    for (const e of effects) {
      switch (e.type) {
        case 'doc':
          if (e.transient) display = e.doc;
          else { st = commitStep(st, e.doc); display = null; needsRefresh = true; status(''); }
          break;
        case 'select': {
          // something just drawn on a hidden or locked layer brings that layer back, so it is not lost from view
          const key = layerOfSelection(e.selection);
          if (key && !editable(layers, key) && controller.tool !== 'select') layers = setLayer(setLayer(layers, key, 'visible', true), key, 'locked', false);
          st = select(st, keepSelection(layers, e.selection)); needsRefresh = true; break;
        }
        case 'pan': view = panByPixels(view, e.dx, e.dy); break;
        case 'draft': draft = e.draft; break;
        case 'hint': hint = e.hint; break;
        case 'message': status(e.text, !e.info); break;
        case 'cancel': display = null; needsRefresh = true; break;
        case 'picked': {
          const then = onPicked;
          onPicked = null;
          closeCmd();
          needsRefresh = true;
          if (e.points && then) then(e.points); else status('Pick cancelled.');
          break;
        }
      }
    }
    if (needsRefresh) refresh(); else paint();
  }

  function dispatch(type, e, key) {
    if (!st) return;
    const rect = svg.getBoundingClientRect();
    const screen = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    pointer = { x: screen.x, y: screen.y, alt: !!e.altKey };
    const r = handleEvent(controller, { type, point: toDetail(view, size, screen), screen, key, shift: !!e.shiftKey }, controllerContext());
    controller = r.state;
    applyEffects(r.effects);
  }

  svg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    try { svg.setPointerCapture(e.pointerId); } catch { /* synthetic events have no active pointer */ }
    dispatch('down', e);
  });
  svg.addEventListener('pointermove', (e) => dispatch('move', e));
  svg.addEventListener('pointerup', (e) => dispatch('up', e));
  svg.addEventListener('dblclick', (e) => dispatch('dblclick', e));
  svg.addEventListener('wheel', (e) => {
    if (!st) return;
    e.preventDefault();
    const rect = svg.getBoundingClientRect();
    view = zoomAt(view, size, { x: e.clientX - rect.left, y: e.clientY - rect.top }, e.deltaY < 0 ? 1.12 : 1 / 1.12);
    paint();
  }, { passive: false });

  // ── typed coordinates ────────────────────────────────────────────────────────
  // With a drawing tool active, typing a digit, minus, @ or . opens a command box. Enter places the point exactly,
  // with no snapping: 2400,1200 absolute, @300,0 relative, 500<45 polar, or a distance towards the cursor.
  const DRAWING_TOOLS = TOOLS.filter((t) => !PICK_TOOLS.includes(t));
  const typingPoints = () => !!st && (DRAWING_TOOLS.includes(st.tool) || !!controller.pick);
  function lastPoint() {
    if (controller.pick) return controller.pick.points.at(-1) ?? null;
    const d = controller.draft;
    if (!d) return null;
    if (d.kind === 'polygon' || d.kind === 'line') return d.points.at(-1) ?? null;
    if (d.kind === 'note') return d.to;
    if (d.kind === 'arc' || d.kind === 'circle') return d.c;
    return d.a ?? null;
  }
  function cmdHint() {
    const d = controller.draft;
    const tool = st?.tool;
    if (controller.pick) return controller.pick.points.length ? 'Second point: @dx,dy or d<angle' : controller.pick.count === 2 ? 'Base point: x,y' : 'Point: x,y';
    if (tool === 'rect') return d ? 'Opposite corner: @w,h' : 'First corner: x,y';
    if (tool === 'polygon') return d ? 'Next point: @dx,dy or d<angle. Enter on empty closes.' : 'First point: x,y';
    if (tool === 'line') return d ? 'Next point: @dx,dy or d<angle. Enter on empty finishes.' : 'First point: x,y';
    if (tool === 'circle') return d ? 'Point on the circle: @dx,dy or d<angle' : 'Centre: x,y';
    if (tool === 'arc') return !d ? 'Centre: x,y' : d.stage === 1 ? 'Start point: @dx,dy or d<angle' : 'End point: @dx,dy or d<angle';
    if (tool === 'dim') return d?.stage === 2 ? 'Click to place the dimension line' : d ? 'Second point: @dx,dy or d<angle' : 'First point: x,y';
    if (tool === 'note') return d ? 'Text position: x,y' : 'Point to label: x,y';
    return d && !d.fixed ? 'Second point: @dx,dy or d<angle' : 'First point: x,y';
  }
  function openCmd(initial = '') {
    $('cmd').hidden = false;
    $('cmd-hint').textContent = cmdHint();
    const input = $('cmd-input');
    input.value = initial;
    input.focus();
  }
  function closeCmd() {
    if ($('cmd').hidden) return;
    $('cmd').hidden = true;
    $('cmd-input').blur();
  }
  function commitTyped(point) {
    const ctx = { ...controllerContext(), snapFn: null, snap: 0, suspendSnap: true };
    const screen = { x: 0, y: 0 };
    const kind = st.tool === 'rect' && controller.draft && !controller.pick ? 'up' : 'down';
    const r = handleEvent(controller, { type: kind, point, screen }, ctx);
    controller = r.state;
    applyEffects(r.effects);
  }
  $('cmd-input').addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { closeCmd(); return; }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const text = $('cmd-input').value.trim();
    if (text === '') {
      if ((st.tool === 'polygon' || st.tool === 'line') && controller.draft && !controller.pick) { dispatch('key', { clientX: 0, clientY: 0 }, 'Enter'); closeCmd(); }
      return;
    }
    const res = parseTypedPoint(text, { last: lastPoint(), cursor: pointer.x || pointer.y ? toDetail(view, size, pointer) : null, unit: getUnit() });
    if (res.error) { status(res.error, true); return; }
    status('');
    commitTyped(res.point);
    $('cmd-input').value = '';
    $('cmd-hint').textContent = cmdHint();
    if (st.tool === 'rect' && !controller.draft && !controller.pick) closeCmd();   // the rectangle is complete
  });

  const inactive = () => !!hooks.active && !hooks.active();
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Alt') pointer.alt = true;
    if (inactive()) return;
    if (typingPoints() && !e.ctrlKey && !e.metaKey && !e.altKey && /^[0-9@.\-]$/.test(e.key)
        && !['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) {
      e.preventDefault();
      openCmd(e.key);
      return;
    }
    const typing = ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName);
    const mod = e.ctrlKey || e.metaKey;
    if (mod && hooks.hostHistory && ['s', 'z', 'y'].includes(e.key.toLowerCase())) return;   // the host's
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); save(); return; }
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); doRedo(); return; }
    if (typing || !st) return;
    if (hooks.keysEnabled && !hooks.keysEnabled()) return;   // not editing: only the Ctrl shortcuts above
    const sel = st.selection;
    if (mod && e.key.toLowerCase() === 'a' && st.doc.geometry?.regions?.length && editable(layers, 'regions')) {
      e.preventDefault();
      st = select(st, selectionOfRegions(st.doc.geometry.regions.map((_, i) => i))); refresh();
      status(`${st.doc.geometry.regions.length} region(s) selected.`);
      return;
    }
    if (sel?.type === 'region') {
      const picked = regionIndices(sel);
      const n = st.doc.geometry.regions.length;
      const step = visibleSnap() * (e.shiftKey ? 10 : 1);
      const arrows = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
      if (!mod && arrows[e.key]) {
        e.preventDefault();
        const r = translateRegions(st.doc, picked, ...arrows[e.key]);
        apply(() => r.doc);
        if (r.locked.length) status('Coordinates bound to a parameter stay where they are.');
        return;
      }
      if (mod && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        const off = visibleSnap() * 5;
        apply((d) => D.duplicateRegions(d, picked, off, -off));
        st = select(st, selectionOfRegions(picked.map((_, k) => n + k))); refresh();
        status(picked.length > 1 ? `Duplicated ${picked.length} regions. Drag or use the arrow keys to place them.` : 'Duplicated. Drag or use the arrow keys to place the copy.');
        return;
      }
      if (!mod && picked.length === 1 && (e.key === ']' || e.key === '[')) {
        const to = e.key === ']' ? Math.min(n - 1, sel.index + 1) : Math.max(0, sel.index - 1);
        if (to !== sel.index) { apply((d) => D.moveRegionTo(d, sel.index, to)); st = select(st, { type: 'region', index: to }); refresh(); }
        return;
      }
    }
    if (e.key === '?') { showHelp(); return; }
    const tools = { v: 'select', r: 'rect', p: 'polygon', m: 'measure', l: 'line', a: 'arc', c: 'circle', d: 'dim', n: 'note', t: 'trim', e: 'extend' };
    if (!mod && tools[e.key.toLowerCase()]) { chooseTool(tools[e.key.toLowerCase()]); return; }
    if (!mod && e.key.toLowerCase() === 'f') { fit(); hooks.onFit?.(); return; }
    if (!mod && e.key.toLowerCase() === 's') { toggleSnap(); return; }
    if (['Escape', 'Delete', 'Backspace', 'Enter'].includes(e.key)) {
      if (e.key !== 'Escape') e.preventDefault();
      dispatch('key', { clientX: 0, clientY: 0 }, e.key);
    }
  });

  new ResizeObserver(() => {
    const first = size.width === 800 && size.height === 600;
    size = { width: Math.max(1, wrap.clientWidth), height: Math.max(1, wrap.clientHeight) };
    if (first && st) fit(); else paint();
  }).observe(wrap);

  // ── smart cursor: tooltip and snap controls ──────────────────────────────────
  function paintTip() {
    const tip = $('tip');
    if (!hint?.snap || !snapState.on) { tip.hidden = true; return; }
    const t = buildTooltip({ snap: hint.snap, lastPoint: hint.lastPoint, unit: getUnit() });
    tip.replaceChildren();
    const add = (cls, text) => { const d = document.createElement('div'); if (cls) d.className = cls; d.textContent = text; tip.append(d); };
    if (t.title) add('t', t.title);
    for (const line of t.lines) add('', line);
    add('c', t.coords);
    tip.hidden = false;
    const room = { w: wrap.clientWidth, h: wrap.clientHeight };
    const x = pointer.x + 16 + tip.offsetWidth > room.w ? pointer.x - 16 - tip.offsetWidth : pointer.x + 16;
    const y = pointer.y + 18 + tip.offsetHeight > room.h ? pointer.y - 18 - tip.offsetHeight : pointer.y + 18;
    tip.style.left = `${Math.max(0, x)}px`; tip.style.top = `${Math.max(0, y)}px`;
  }

  svg.addEventListener('pointerleave', () => { if (hint) { hint = null; paint(); } });

  function refreshSnapControls() {
    $('snap-btn').classList.toggle('active', snapState.on);
    const body = $('snap-menu-body');
    body.replaceChildren();
    for (const kind of SNAP_KINDS) {
      const label = document.createElement('label');
      const cb = Object.assign(document.createElement('input'), { type: 'checkbox', checked: snapState.kinds.has(kind) });
      cb.addEventListener('change', () => { if (cb.checked) snapState.kinds.add(kind); else snapState.kinds.delete(kind); saveSnapState(); });
      label.append(cb, SNAP_LABELS[kind]);
      body.append(label);
    }
    const angle = document.createElement('label');
    const sel = document.createElement('select');
    for (const v of [0, 15, 30, 45, 90]) sel.append(Object.assign(document.createElement('option'), { value: v, textContent: v === 0 ? 'Angle snap off' : `Angle step ${v}°`, selected: v === snapState.angleStep }));
    sel.addEventListener('change', () => { snapState.angleStep = Number(sel.value); saveSnapState(); });
    angle.append(sel);
    body.append(angle);
    const carried = document.createElement('label');
    carried.title = 'Extend runs to the nearest edge carried on past its end even when something real lies further ahead (CAD-style). Off: only when nothing real is ahead.';
    const ccb = Object.assign(document.createElement('input'), { type: 'checkbox', id: 'extend-carried', checked: snapState.extendCarried });
    ccb.addEventListener('change', () => { snapState.extendCarried = ccb.checked; saveSnapState(); });
    carried.append(ccb, 'Extend to edges carried on');
    body.append(carried);
    const stretch = document.createElement('label');
    stretch.title = 'Extend on a region edge moves the whole edge parallel to itself until it meets the cutting edge, so both neighbouring edges lengthen and a rectangle stays a rectangle. Off: only the end nearer the click moves, along the edge.';
    const scb = Object.assign(document.createElement('input'), { type: 'checkbox', id: 'extend-stretch', checked: snapState.extendStretch });
    scb.addEventListener('change', () => { snapState.extendStretch = scb.checked; saveSnapState(); });
    stretch.append(scb, 'Extend region edges by stretching');
    body.append(stretch);
  }
  function toggleSnap() { snapState.on = !snapState.on; saveSnapState(); hint = null; refreshSnapControls(); paint(); status(snapState.on ? 'Snapping on' : 'Snapping off'); }
  $('snap-btn').addEventListener('click', toggleSnap);
  refreshSnapControls();

  // ── opening bundles ──────────────────────────────────────────────────────────
  let lastToolbarMaterial = '';
  /**
   * Fill the toolbar's material picker from the bundle: names, not ids (#163), then "New material…" (#194), which is there
   * even when the library is empty so the first material can be added. A blank value means no material.
   */
  function fillMaterialPicker(selected) {
    const ctx = bundle.ctx;
    const mat = $('material-select');
    const opt = (value, textContent, title) => Object.assign(document.createElement('option'), { value, textContent, title: title ?? '' });
    mat.replaceChildren(
      ...(ctx.materialIds.length ? [] : [opt('', '— no materials —')]),
      ...materialOptions(ctx.materialIds, ctx.materials).map((o) => opt(o.value, o.label, o.value)),
      opt(NEW_MATERIAL, NEW_MATERIAL_LABEL),
      opt(IMPORT_MATERIAL, IMPORT_MATERIAL_LABEL));
    mat.value = ctx.materialIds.includes(selected) ? selected : (ctx.materialIds[0] ?? '');
    lastToolbarMaterial = mat.value;
    mat.title = `Material for new regions: ${materialLabel(mat.value, ctx.materials)}`;
    mat.disabled = false;
  }

  // ── new material (#194) ──────────────────────────────────────────────────────
  /** Write a material added here into the shared bundle: the other windows on it list it at once (#223). */
  async function persistNewMaterial(material) {
    await saveNewMaterials(bundle.adapter, [material]);
  }

  /**
   * Ask for a new material from any picker. On confirm it is added to the library, every picker offers it, and done(id)
   * selects it where the picker was opened (for a region's picker that is an ordinary undoable edit); a cancelled dialog or
   * a failed write calls cancelled(), which puts the picker back.
   */
  async function newMaterial(done, cancelled) {
    if (!bundle) return;
    const material = await askNewMaterial(Object.values(bundle.ctx.materials));
    if (!material) { cancelled(); return; }
    try { await persistNewMaterial(material); }
    catch (err) { status(`Material not added: ${err.message}`, true); cancelled(); return; }
    addToContext(bundle.ctx, material);
    fillMaterialPicker(lastToolbarMaterial);
    done(material.id);
    refresh();
    status(`Material added: ${material.name}.`);
  }

  /**
   * Change a material's opacity (a percentage, #269) in the library. Not a step of the detail's undo: it is the
   * library's material, so every detail and wall that uses it changes, and the other windows on the bundle redraw.
   */
  async function setMaterialOpacity(id, percent) {
    if (!bundle?.ctx.materials[id]) return;
    let material;
    try { material = await saveMaterialEdit(bundle.adapter, id, (m) => withOpacityPercent(m, percent)); }
    catch (err) { status(`Opacity not changed: ${err.message}`, true); refresh(); return; }
    bundle.ctx.materials[id] = material;
    refresh();
    status(`${material.name ?? id}: opacity ${opacityPercent(material)} %.`);
  }

  /**
   * Import a material from the default library (#197), from any picker. The panel lists the library; Use writes the
   * material into the bundle's library the way a new one is, every picker offers it, and done(id) selects it where the
   * picker was opened. Closing the panel without choosing, or a failed write, calls cancelled(), which puts the picker back.
   */
  async function importMaterial(done, cancelled) {
    if (!bundle) return;
    let chosen = false;
    await openLibraryPanel({
      source: librarySource,
      getInProject: async () => inProjectIds(Object.values(bundle.ctx.materials)),
      closeOnUse: true,
      onClose: () => { if (!chosen) cancelled(); },
      onUseMaterial: async (libMaterial) => {
        const material = libraryMaterialToBundle(libMaterial);
        const have = bundle.ctx.materials[material.id];
        if (!have) {
          try { await persistNewMaterial(material); }
          catch (err) { status(`Material not imported: ${err.message}`, true); throw err; }   // the panel stays open and says why
          addToContext(bundle.ctx, material);
        }
        chosen = true;
        fillMaterialPicker(lastToolbarMaterial);
        done(material.id);
        refresh();
        status(`Material imported: ${material.name}.`);
      },
    });
  }

  function openContext(ctx, adapter, source, activeId = null) {
    bundle = { ctx, adapter, source };
    $('project-name').textContent = ctx.projectName;
    $('detail-select').disabled = false;
    $('new-btn').disabled = false;
    $('objects-btn').disabled = false;
    $('zip-btn').hidden = source !== 'memory';

    fillMaterialPicker(ctx.materialIds[0] ?? '');   // the first material in the library stays the default

    st = null; display = null; draft = null; controller = createController('select');
    hooks.onHistoryReset?.();
    updateDetailSelect();
    const first = activeId && ctx.detailIds.includes(activeId) ? activeId : ctx.detailIds.length === 1 ? ctx.detailIds[0] : null;
    if (first) openDetail(first); else refresh();
    status(ctx.warnings.length ? `Opened with ${ctx.warnings.length} warning(s): ${ctx.warnings[0]}` : `Opened ${ctx.projectName}`);
  }

  function updateDetailSelect() {
    const sel = $('detail-select');
    const ids = [...bundle.ctx.detailIds];
    if (st && !ids.includes(st.doc.id)) ids.push(st.doc.id);
    sel.replaceChildren(
      Object.assign(document.createElement('option'), { value: '', textContent: '— select detail —' }),
      ...ids.map((id) => Object.assign(document.createElement('option'), { value: id, textContent: id })));
    sel.value = st?.doc.id ?? '';
  }

  function openDetail(id) {
    const doc = bundle.ctx.details.find((d) => d.id === id);
    if (!doc) { status(`Detail "${id}" is not in this bundle`, true); return; }
    st = freshState(structuredClone(doc));
    hiddenNotice = null;
    lastPushed = toJsonText(st.doc);   // as it is in the bundle
    display = null; draft = null; controller = createController('select'); refHighlight = null;
    $('empty').hidden = true;
    fit();
    refresh();
    fit();
  }

  $('detail-select').addEventListener('change', async () => {
    const id = $('detail-select').value;
    if (!id || (st && id === st.doc.id)) return;
    if (!await okToDiscard()) { updateDetailSelect(); return; }
    openDetail(id);
  });

  // ── the shared bundle (#223) ──────────────────────────────────────────────────
  let offRemote = () => {};
  /** Work on a session's bundle: read through its store, which other windows on the bundle edit too. */
  async function openOnSession(s, source, activeId = null) {
    offRemote();
    session?.close();
    session = s;
    offRemote = onRemoteChange(s.store, onRemoteEdits);
    openContext(await loadDetailContext(s.adapter), s.adapter, source, activeId);
    lastPushed = st ? toJsonText(st.doc) : null;
  }

  /**
   * Edits made in another window on this bundle: profiles (the layers of this detail move with theirs), materials,
   * junctions, and the detail itself when it has no unsaved changes here.
   */
  async function onRemoteEdits(paths, { local = false } = {}) {
    if (!bundle || !session) return;
    try {
      const before = bundle.ctx;
      const ctx = await loadDetailContext(bundle.adapter);
      bundle.ctx = ctx;
      let note = local ? '' : `Changed in another window: ${paths.length} file${paths.length === 1 ? '' : 's'}`;
      if (st) {
        keepRecords(paths, before.profiles);
        for (const p of paths) {
          const id = /^profiles\/(.+)\.json$/.exec(p)?.[1];
          if (!id || !before.profiles[id] || !ctx.profiles[id]) continue;
          const remap = remapDocLayers(st.doc, id, before.profiles[id], ctx.profiles[id]);
          // not a step of this window's undo: the steps already taken move with the layers too, so undoing the
          // profile edit (here or in its own window) moves them back (#233)
          if (remap.changed) st = rewrite(st, (d) => remapDocLayers(d, id, before.profiles[id], ctx.profiles[id]).doc);
          note = remap.changed ? `Profile ${id} updated. Layer settings moved with their layers${remap.dropped ? `; ${remap.dropped} for removed layers dropped` : ''}.` : local ? note : `Profile ${id} updated in another window.`;
        }
        if (paths.includes(`details/${st.doc.id}.json`) && !isDirty(st)) {
          const doc = ctx.details.find((d) => d.id === st.doc.id);
          if (doc && toJsonText(doc) !== toJsonText(st.doc)) {
            st = freshState(structuredClone(doc));
            lastPushed = toJsonText(st.doc);
            note = `${doc.id} changed in another window.`;
          }
        }
      }
      if (paths.includes('materials/library.json')) fillMaterialPicker(lastToolbarMaterial);
      refresh();
      if (note) status(note);
    } catch (err) { status(`An edit from ${local ? 'the profile view' : 'another window'} could not be shown: ${err.message}`, true); }
  }

  /**
   * Before a profile of this detail changes under it: a member or stands_for with no record is given one of the profile
   * as it was on screen, so that the change shows as stale and a later Save cannot record the new profile unseen (#343).
   * Not a step of undo; the history and the saved document get the records too, so nothing becomes unsaved.
   */
  function keepRecords(paths, profiles) {
    const used = [...(st.doc.members ?? []), ...(st.doc.geometry?.regions ?? []).map((r) => r.stands_for ?? {})];
    if (!used.some((u) => profiles[u.profile_id] && paths.includes(`profiles/${u.profile_id}.json`))) return;
    const record = (d) => stampDrawnFor(d, profiles);
    st = { ...rewrite(st, record), saved: st.saved && record(st.saved) };
  }

  /**
   * The detail on screen, into the shared bundle as it is edited (a moment after each change, and only while it is
   * valid), so the review page and the model editor show it before Save.
   */
  let lastPushed = null;
  let pushTimer = null;
  function scheduleLivePush() {
    if (!session || !st) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(pushDetailLive, 250);
  }
  async function pushDetailLive() {
    clearTimeout(pushTimer); pushTimer = null;
    if (!session || !st || !bundle) return;
    const text = toJsonText(st.doc);
    if (text === lastPushed || validateDetail(st.doc, validationContext()).length) return;
    lastPushed = text;
    try { await saveDetail(bundle.adapter, st.doc, validationContext()); }
    catch (err) { lastPushed = null; status(`The detail was not shared: ${err.message}`, true); }
  }

  async function openFolder() {
    try {
      const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
      await openOnSession(hostSession(new FsaAdapter(handle)), 'fsa');
    } catch (err) { if (err.name !== 'AbortError') status(`Could not open folder: ${err.message}`, true); }
  }
  async function openMemory(file, activeId = null) {
    try {
      await openOnSession(hostSession(await MemoryAdapter.fromFile(file)), 'memory', activeId);
    } catch (err) { status(`Could not open archive: ${err.message}`, true); }
  }
  async function openDemo() {
    try {
      const resp = await fetch(import.meta.env.BASE_URL + 'terraced-house.oebfz');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      // The demo opens on the guide's worked example (the bundle has other details too, #167).
      await openMemory(new File([await resp.blob()], 'terraced-house.oebfz'), 'detail-corner-cavity-butt');
      if (bundle) bundle.urlName = 'terraced-house.oebf';
    } catch (err) { status(`Could not load the demo: ${err.message}`, true); }
  }

  if (!window.showDirectoryPicker) { $('open-btn').disabled = true; $('open-btn').title = 'Needs a Chromium-based browser; use Open .oebfz instead.'; }
  $('open-btn').addEventListener('click', openFolder);
  $('open-file-btn').addEventListener('click', () => $('oebfz-input').click());
  $('oebfz-input').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) openMemory(f); e.target.value = ''; });
  $('demo-btn').addEventListener('click', openDemo);

  /**
   * A detail with no building (#216): a bundle in memory holding the default library's profiles, then the New detail
   * dialog. Download .oebfz keeps it; it can be opened in the 3D editor later and the detail placed with a junction.
   */
  async function openBlank() {
    if (st && !await okToDiscard()) return;
    const name = await ask('Project name', 'Detail sketch', { title: 'New detail, no building', ok: 'Create' });
    if (!name) return;
    try {
      await openOnSession(hostSession(await blankDetailBundle(name)), 'memory');
      $('new-btn').click();
    } catch (err) { status(`Could not start a blank bundle: ${err.message}`, true); }
  }
  $('blank-btn').addEventListener('click', openBlank);
  $('zip-btn').addEventListener('click', async () => {
    try {
      if (bundle?.source !== 'memory' || !session) return;
      await pushDetailLive();
      const how = await session.save({ archive: true });   // every window's changes to this bundle, then the .oebfz
      if (how) status(how === 'cancelled' ? 'Download cancelled' : how === 'picker' ? 'Saved the .oebfz' : 'Downloaded the .oebfz');
    } catch (err) { status(`Download failed: ${err.message}`, true); }
  });

  // ── object maker: multi-part symbols (screws, ties, trays) kept in the bundle ─
  $('objects-btn').addEventListener('click', () => {
    if (!bundle) return;
    bundle.ctx.symbols ??= {};
    openObjectMaker({ dialog: $('object-dialog'), adapter: bundle.adapter, symbols: bundle.ctx.symbols, materials: bundle.ctx.materials, status });
  });

  // ── new detail ───────────────────────────────────────────────────────────────
  $('new-btn').addEventListener('click', () => {
    const dlg = $('new-dialog');
    const mk = (tag, props = {}) => Object.assign(document.createElement(tag), props);
    const opts = (sel, values) => values.forEach((v) => sel.append(mk('option', { value: v, textContent: v })));
    const name = mk('input', { type: 'text', placeholder: 'eg Wall to slab at DPC' });
    const desc = mk('input', { type: 'text', placeholder: 'What this detail shows' });
    const plane = mk('select'); opts(plane, PLANES);
    const members = [0, 1].map((i) => { const k = mk('select'); opts(k, KINDS); const p = mk('select'); opts(p, bundle.ctx.profileIds); return { k, p, i }; });
    const rowOf = (label, ...controls) => { const r = mk('div', { className: 'row' }); r.append(mk('label', { textContent: label }), ...controls); return r; };
    const create = mk('button', { className: 'primary', textContent: 'Create' });
    const cancel = mk('button', { textContent: 'Cancel' });
    create.addEventListener('click', () => {
      try {
        const doc = createDetail({
          name: name.value, description: desc.value || name.value, plane: plane.value,
          members: members.map(({ k, p }) => ({ kind: k.value, profile_id: p.value })), existingIds: bundle.ctx.detailIds,
        });
        st = { ...freshState(doc), saved: null };   // new, so dirty until first save
        display = null; draft = null; controller = createController('select');
        dlg.close(); refresh(); fit(); status('New detail. Add regions with the Rect or Polygon tool, then Save.');
      } catch (err) { status(err.message, true); }
    });
    cancel.addEventListener('click', () => dlg.close());
    dlg.replaceChildren(
      mk('h3', { textContent: 'New detail' }), rowOf('Name', name), rowOf('Description', desc), rowOf('View', plane),
      rowOf('Member 1', members[0].k, members[0].p), rowOf('Member 2', members[1].k, members[1].p),
      create, cancel);
    dlg.showModal();
  });

  // ── junctions: assign, relocate, override, mirror ────────────────────────────
  /**
   * Change one junction's detail fields. `change` is a pure operation from
   * junctionAssign.js; the result is written to the shared bundle and the local copy updated.
   */
  async function updateJunction(junctionId, change) {
    if (!st || !bundle) return;
    if (isDirty(st)) { status('Save the detail before changing junctions.', true); return; }
    const live = bundle.ctx.junctions.find((j) => j.id === junctionId);
    if (!live) { status(`Junction "${junctionId}" is not in this bundle`, true); return; }
    try {
      const next = change(live);
      const fields = Object.fromEntries(DETAIL_FIELDS.map((k) => [k, next[k] ?? null]));
      const problems = validateJunctionFields(fields);
      if (problems.length) throw new Error(problems[0].message);

      // into the shared bundle: the model editor redraws the junction at once (#223)
      const path = `junctions/${junctionId}.json`;
      await bundle.adapter.writeJson(path, applyJunctionFields(await bundle.adapter.readJson(path), fields));
      for (const k of DETAIL_FIELDS) { if (next[k] !== undefined) live[k] = next[k]; else delete live[k]; }
      status(`Updated ${junctionId}.`);
      refresh();
    } catch (err) { status(err.message, true); }
  }

  /** Choose a grid location for a junction (assign a detail to it, or move it), pre-filled from where it is. */
  function openLocationPicker(junctionId, mode) {
    const live = bundle.ctx.junctions.find((j) => j.id === junctionId);
    const { grids, levels } = bundle.ctx;
    const dlg = $('loc-dialog');
    const mk = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
    const opt = (v, t = v) => mk('option', { value: v, textContent: t });
    const row = (label, control) => mk('div', { className: 'row' }, mk('label', { textContent: label }), control);

    if (grids.length === 0 || levels.length === 0) { status('This bundle has no grid or no storey to place a detail on. Add them in the model editor first.', true); return; }
    const start = (mode === 'change' ? live.location : null) ?? suggestLocation(live, bundle.ctx) ?? { grid_id: grids[0].id, axes: [], level_id: levels[0].id, level_offset_m: 0 };

    const grid = mk('select'); grids.forEach((g) => grid.append(opt(g.id))); grid.value = start.grid_id;
    const ns = mk('select'); const ew = mk('select');
    const level = mk('select'); levels.forEach((l) => level.append(opt(l.id, `${l.id} (${l.elevation} m)`)));  level.value = start.level_id;
    const offset = mk('input', { type: 'number', step: getUnit() === 'mm' ? 1 : 0.001, value: toDisplay(start.level_offset_m ?? 0) });
    // at a corner the detail fits, the walls place it and Mirrored does nothing (#276)
    const fitted = mode === 'assign' && fitsCorner(st.doc, live, bundle.ctx);
    const mirrored = mk('input', { type: 'checkbox', disabled: fitted, title: fitted ? MIRROR_FITTED_NOTE : '' });
    const msg = mk('div', { className: 'note' });
    const ok = mk('button', { className: 'primary', textContent: mode === 'assign' ? 'Assign' : 'Move' });
    const cancel = mk('button', { textContent: 'Cancel' });

    const nsRow = row('N-S axis', ns);
    const ewRow = row('E-W axis', ew);
    const gridNow = () => grids.find((x) => x.id === grid.value);
    const axisNow = (sel) => gridNow().axes.find((a) => a.id === sel.value);
    // the second axis follows the first when the two do not meet
    const meetSecond = () => {
      const a = axisNow(ns), b = axisNow(ew);
      if (a && b && !axesProblem(a, b)) return;
      const next = meetingAxis(a, axisChoices(gridNow()).second);
      if (next) ew.value = next.id;
    };
    const fillAxes = () => {
      const g = gridNow();
      const { first, second } = axisChoices(g);
      const keep = pickerOrder(g, start.axes);
      const fill = (sel, axes, id) => { sel.replaceChildren(...axes.map((a) => opt(a.id, `${a.id} (${describeAxis(a, (m) => `${toDisplay(m)} ${getUnit()}`)})`))); if (id) sel.value = id; };
      fill(ns, first, keep[0]); fill(ew, second, keep[1]);
      if (!keep[1]) meetSecond();
      nsRow.firstChild.textContent = isTurnedGrid(g) ? 'First axis' : 'N-S axis';
      ewRow.firstChild.textContent = isTurnedGrid(g) ? 'Second axis' : 'E-W axis';
    };
    const current = () => ({ grid_id: grid.value, axes: [ns.value, ew.value], level_id: level.value, level_offset_m: fromDisplay(parseFloat(offset.value) || 0) });
    const check = () => {
      const problems = ns.value && ew.value ? validateLocation(current(), bundle.ctx)
        : [isTurnedGrid(gridNow()) ? 'This grid needs two axes that meet.' : 'This grid needs a north-south and an east-west axis.'];
      msg.textContent = problems.join(' ');
      ok.disabled = problems.length > 0;
    };
    fillAxes(); check();
    grid.addEventListener('change', () => { fillAxes(); check(); });
    ns.addEventListener('change', meetSecond);
    for (const c of [ns, ew, level, offset]) c.addEventListener('change', check);

    ok.addEventListener('click', () => {
      const loc = current();
      dlg.close();
      if (mode === 'assign') updateJunction(junctionId, (j) => assignDetail(j, st.doc, { location: loc, mirrored: mirrored.checked }));
      else updateJunction(junctionId, (j) => setLocation(j, loc));
    });
    cancel.addEventListener('click', () => dlg.close());

    dlg.replaceChildren(
      mk('h3', { textContent: mode === 'assign' ? `Assign ${st.doc.id} to ${junctionId}` : `Move ${junctionId}` }),
      mk('div', { className: 'note', textContent: start.exact === false ? 'Suggested from where the walls meet; the nearest grid point is more than 300 mm away, so check it.' : 'The grid point and level the junction sits at.' }),
      row('Grid', grid), nsRow, ewRow, row('Level', level), row(`Offset (${getUnit()})`, offset),
      ...(mode === 'assign' ? [row('Mirrored', mirrored)] : []),
      ...(fitted ? [mk('div', { className: 'note', textContent: MIRROR_FITTED_NOTE })] : []),
      msg, ok, cancel);
    dlg.showModal();
  }

  // ── save ─────────────────────────────────────────────────────────────────────
  /** Save the detail on screen, and every window's changes with it; true when it was saved. */
  async function save() {
    if (!st || !bundle) return false;
    const problems = validateDetail(st.doc, validationContext());
    if (problems.length) { status(`Not saved: ${problems[0].message}`, true); return false; }
    try {
      // the document as stored, with the profile records a save adds, is the one on screen from now on (#343)
      const before = st.doc;
      const stored = stampDrawnFor(before, bundle.ctx.profiles);
      await saveDetail(bundle.adapter, stored, validationContext());
      lastPushed = toJsonText(stored);
      // shared Save (#223): a folder or the live copy is written with every window's changes; a bundle in memory keeps
      // them until Download .oebfz, and a served example is never written (saveTarget, shared with the model editor, #229)
      const target = saveTarget(bundle.source);
      if (target === 'files') await session.save();
      const saved = structuredClone(stored);
      const at = bundle.ctx.details.findIndex((d) => d.id === saved.id);
      if (at >= 0) bundle.ctx.details[at] = saved; else { bundle.ctx.details.push(saved); bundle.ctx.detailIds.push(saved.id); }
      if (st.doc === before) st = markSaved({ ...st, doc: stored });
      else if (st.doc.id === stored.id) st = { ...st, saved: stored };   // edited again while it was written
      status(target === 'archive' ? 'Saved in memory. Use Download .oebfz to keep it.' : target === 'windows' ? `${SAVED_IN_WINDOWS} Export, Detail JSON keeps it.` : 'Saved');
      refresh();
      return true;
    } catch (err) { status(`Save failed: ${err.message}`, true); return false; }
  }
  if (!hooks.hostHistory) $('save-btn').addEventListener('click', save);

  window.addEventListener('beforeunload', (e) => { if (st && isDirty(st)) { e.preventDefault(); e.returnValue = ''; } });

  // ── ?session=<id>: the bundle another window has open (the model editor, the review page), shared live (#223) ──
  async function joinFromUrl(id, detailId) {
    const timer = createJoinTimer({ label: 'workspace join' });
    timer.mark('page');
    try {
      status('Joining the bundle open in another window…');
      const s = await joinSession(id, { onRetry: (n, of) => status(joinRetryText(n, of)), timer });
      status(`Loading ${s.name ?? 'the bundle'}…`);
      await openOnSession(s, s.kind, detailId);
      timer.mark('loaded');
      // a served example: Publish names it
      const served = s.kind === 'http' ? /([^/]+\.oebf)\/?$/.exec(s.store.base.base ?? '')?.[1] : null;
      if (served) bundle.urlName = served;
      afterNextFrame().then(() => timer.finish('drawn'));
    } catch (err) { timer.finish('failed', err.message); status(`Could not load the bundle: ${err.message}`, true); }
  }

  // ── demo mode (also used for headless checks) ────────────────────────────────
  // A link that opens a served example bundle on a detail:
  //   ?bundle=nmb-two-storey.oebf&detail=detail-nmb-ew-slab-edge-section
  //   ?bundle=terraced-house.oebf&detail=detail-corner-cavity-butt
  async function openFromUrl(name, detailId) {
    try {
      if (!BUNDLE_NAME.test(name)) throw new Error(`"${name}" is not a bundle name`);
      const adapter = await HttpAdapter.open(`${import.meta.env.BASE_URL}${name}/`, name.replace(/\.oebf$/, ''));
      await openOnSession(hostSession(adapter), 'http', detailId);
      bundle.urlName = name;
      if (detailId && !bundle.ctx.detailIds.includes(detailId)) status(`Detail "${detailId}" is not in ${name}`, true);
    } catch (err) { status(`Could not open ${name}: ${err.message}`, true); }
  }
  const query = new URLSearchParams(window.location.search);
  if (sessionIdFromUrl()) joinFromUrl(sessionIdFromUrl(), query.get('detail'));
  else if (query.has('bundle')) openFromUrl(query.get('bundle'), query.get('detail'));
  else if (query.has('blank')) openBlank();
  else if (query.has('demo')) openDemo();

  // Read-only hook for headless checks and bug reports.
  window.__detailEditor = { snapState: () => snapState, hint: () => hint, state: () => st, view: () => view, size: () => size, adapter: () => bundle?.adapter ?? null, session: () => session, status: () => $('status').textContent };
  // ── profile editing ──────────────────────────────────────────────────────────
  // The profile editor opens in a tab on this bundle's session (#223). Each change it makes is in the shared bundle at
  // once and comes back here as an edit from another window (onRemoteEdits), so the layers redraw before Save.
  function profileToEdit() {
    const sel = st?.selection;
    const member = sel?.type === 'member' ? st.doc.members.find((m) => m.role === sel.role) : st?.doc.members[0];
    return member?.profile_id ?? bundle.ctx.profileIds[0];
  }

  /** Open the profile editor on a profile of this bundle. */
  function openProfileEditor(active) {
    // the profile opens in the same page, never a tab (#226); the standalone page is now a redirect (#227)
    if (hooks.editProfile && bundle && active) hooks.editProfile(active);
    else status('There is no profile to edit in this bundle.', true);
  }

  $('profile-btn').addEventListener('click', () => openProfileEditor(profileToEdit()));

  // ── publish ──────────────────────────────────────────────────────────────────
  // The served bundle is a build of the repository, so the page cannot write to it. Publish downloads the edited detail
  // (and the profiles and materials edited in any window on this bundle) and lists what to do with them.
  const download = (name, text, type) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  $('publish-btn').addEventListener('click', async () => {
    if (!st || !bundle) { status('Open a detail first.', true); return; }
    if (!bundle.urlName) { status('Save writes straight to a bundle opened from a folder. Publish is for the served examples.', true); return; }
    const problems = validateDetail(st.doc, validationContext());
    if (problems.length) { status(`Not published: ${problems[0].message}`, true); return; }
    // what has changed in this bundle since it was opened: the shared unsaved state (#223)
    const changed = new Set(session?.store.dirtyPaths() ?? []);
    const profileIds = [...changed].map((p) => /^profiles\/(.+)\.json$/.exec(p)?.[1]).filter(Boolean).sort();
    const withLibrary = changed.has('materials/library.json');
    const steps = publishSteps({ bundleName: bundle.urlName, detailId: st.doc.id, profiles: profileIds.map((id) => ({ id, svg: changed.has(`profiles/${id}.svg`) })), materials: withLibrary });
    download(`${st.doc.id}.json`, toJsonText(st.doc), 'application/json');
    if (withLibrary) download('library.json', JSON.stringify(await bundle.adapter.readJson('materials/library.json'), null, 2) + '\n', 'application/json');
    for (const id of profileIds) {
      download(`${id}.json`, JSON.stringify(await bundle.adapter.readJson(`profiles/${id}.json`), null, 2), 'application/json');
      if (changed.has(`profiles/${id}.svg`)) download(`${id}.svg`, await bundle.adapter.readRaw(`profiles/${id}.svg`), 'image/svg+xml');
    }
    const mk = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
    const dlg = $('publish-dialog');
    const close = mk('button', 'Close');
    close.addEventListener('click', () => dlg.close());
    dlg.replaceChildren(
      mk('h3', 'Publish'),
      mk('p', 'These files were downloaded. Copy each into the repository, replacing what is there:'),
      ...steps.files.map((f) => mk('code', `${f.name}  →  ${f.to}`)),
      mk('p', 'Then run, from the repository root:'),
      ...steps.commands.map((c) => mk('code', c)),
      mk('p', 'The site serves the build in viewer/dist, so it shows the edit once the build has run. Reload with a hard refresh.'),
      close,
    );
    dlg.showModal();
  });

  // ── 3D ───────────────────────────────────────────────────────────────────────
  // The workspace draws the 3D view beside the drawing (the standalone review page is now a redirect, #227).
  $('view3d-btn').addEventListener('click', () => hooks.view3d?.());

  // ── help ─────────────────────────────────────────────────────────────────────
  function showHelp() {
    const dlg = $('help-dialog');
    if (dlg.open) { dlg.close(); return; }
    const mk = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
    const close = mk('button', 'Close');
    close.addEventListener('click', () => dlg.close());
    dlg.replaceChildren(mk('h3', 'Shortcuts'), ...SHORTCUTS.flatMap(([title, rows]) => {
      const dl = document.createElement('dl');
      for (const [k, what] of rows) dl.append(mk('dt', k), mk('dd', what));
      return [mk('h3', title), dl];
    }), close);
    dlg.showModal();
  }
  $('help-btn').addEventListener('click', showHelp);

  // ── sheet export ─────────────────────────────────────────────────────────────
  // The drawing as the review page draws it (hatches, line weights, marks, reference lines) on a sheet with a title block.
  function openSheetDialog() {
    if (!st) return;
    const dlg = $('sheet-dialog');
    const mk = (tag, props = {}) => Object.assign(document.createElement(tag), props);
    const rowOf = (label, control) => { const r = mk('div', { className: 'row' }); r.append(mk('label', { textContent: label }), control); return r; };
    const scale = mk('select');
    for (const n of [1, 2, 5, 10, 20]) scale.append(mk('option', { value: n, textContent: `1:${n}`, selected: n === 5 }));
    const paper = mk('select');
    paper.append(mk('option', { value: '', textContent: 'Auto (smallest that fits)' }));
    for (const p of ['A4', 'A3', 'A2', 'A1']) paper.append(mk('option', { value: p, textContent: p }));
    const thin = mk('input', { type: 'checkbox' });
    // the axonometric beside the drawing (#215), from a preset view
    const axo = mk('select');
    axo.append(mk('option', { value: '', textContent: 'None (2D only)' }));
    for (const [key, v] of Object.entries(AXO_VIEWS)) if (key !== 'plan' && key !== 'front') axo.append(mk('option', { value: key, textContent: v.label }));
    const go = async (kind) => {
      try {
        const built = buildDetailSheet({
          detail: st.doc, profiles: bundle.ctx.profiles, materials: bundle.ctx.materials, scale: Number(scale.value), hairline: thin.checked,
          paper: paper.value, project: bundle.ctx.projectName, fontCss: await embeddedFontCss(import.meta.env.BASE_URL),
          axo: axo.value ? { view: axo.value } : undefined,
        });
        dlg.close();
        status(deliverSheet(built, kind));
      } catch (err) { msg.textContent = err.message; }
    };
    const msg = mk('div', { className: 'note warn' });
    const svgBtn = mk('button', { className: 'primary', textContent: 'Save SVG' });
    const pdfBtn = mk('button', { textContent: 'Print / PDF' });
    const cancel = mk('button', { textContent: 'Cancel' });
    svgBtn.addEventListener('click', () => go('svg'));
    pdfBtn.addEventListener('click', () => go('pdf'));
    cancel.addEventListener('click', () => dlg.close());
    dlg.replaceChildren(
      mk('h3', { textContent: 'Export a sheet' }), rowOf('Scale', scale), rowOf('Paper', paper), rowOf('Hairlines', thin), rowOf('3D beside it', axo), msg,
      Object.assign(mk('div', { className: 'row' }), {}), svgBtn, pdfBtn, cancel);
    dlg.showModal();
  }

  // ── export ───────────────────────────────────────────────────────────────────
  // The File menu: a click on any item closes it; a click elsewhere closes it too.
  $('file-menu-body').addEventListener('click', (e) => { if (e.target.closest('button')) $('file-menu').open = false; });
  document.addEventListener('click', (e) => {
    for (const id of ['file-menu', 'marks-menu', 'snap-menu']) {
      const m = $(id);
      if (m?.open && !m.contains(e.target)) m.open = false;
    }
  });
  for (const b of document.querySelectorAll('#file-menu-body [data-export]')) b.addEventListener('click', () => runExport(b.dataset.export));

  function runExport(kind) {
    if (!st) { status('Open a detail first.', true); return; }
    if (kind === 'json') {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([toJsonText(st.doc)], { type: 'application/json' }));
      a.download = `${st.doc.id}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      status('Saved the detail as JSON.');
      return;
    }
    if (kind === 'sheet') { openSheetDialog(); return; }
    if (kind === 'import-dxf') { $('dxf-input').click(); return; }
    if (kind === 'import-svg') { $('svg-input').click(); return; }
    if (kind !== 'dxf') return;
    const text = detailToDxf(st.doc, { profiles: bundle.ctx.profiles, materials: bundle.ctx.materials, values: st.preview ?? undefined, memberTops: wallTopsFor(st.doc) });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/dxf' }));
    a.download = `${st.doc.id}.dxf`;
    a.click();
    URL.revokeObjectURL(a.href);
    status('Saved a DXF in millimetres.');
  }

  // Import (DXF or SVG): closed shapes become regions in the material chosen in the toolbar, everything else becomes
  // marks. One undo step.
  function importFound(found, { label, unitsNote = '' }) {
    const material = $('material-select').value;
    const regions = material ? found.regions.map((r) => ({ material_id: material, vertices: r.vertices })) : [];
    const dropped = material ? 0 : found.regions.length;
    if (!regions.length && !found.annotations.length) { status(dropped ? `Choose a material in the toolbar to import closed shapes as regions.` : `Nothing in that ${label} could be imported.`, true); return; }
    const r = pasteInto(st.doc, { regions, annotations: found.annotations }, { materialIds: bundle.ctx.materialIds });
    st = commitStep(st, r.doc); st = select(st, r.selection); display = null; refresh(); fit();
    const skipped = Object.entries(found.skipped).map(([t, n]) => `${n} ${t}`).join(', ');
    status([`Imported ${regions.length} region(s) and ${found.annotations.length} mark(s)${unitsNote}.`,
      dropped ? `${dropped} closed shape(s) skipped: choose a material first.` : '', skipped ? `Skipped ${skipped}.` : '', ...found.notes].filter(Boolean).join(' '));
  }

  $('dxf-input').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file || !st) return;
    try {
      const { entities, units } = parseDxf(await file.text());
      const scale = scaleFromUnits(units) ?? 0.001;
      importFound(dxfToDetail(entities, { scale }), { label: 'DXF', unitsNote: units === null || scaleFromUnits(units) === null ? ' (units not stated: read as millimetres)' : '' });
    } catch (err) { status(`Could not import: ${err.message}`, true); }
  });

  $('svg-input').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file || !st) return;
    try {
      const found = svgToDetail(await file.text(), { scale: 0.001 });
      importFound(found, { label: 'SVG', unitsNote: found.scaleStated ? '' : ' (size not stated: one unit read as one millimetre)' });
    } catch (err) { status(`Could not import: ${err.message}`, true); }
  });

  // ── clipboard ────────────────────────────────────────────────────────────────
  // Uses the page's copy, cut and paste events, so it works through the system clipboard without a permission prompt.
  let clipFrom = null, pasteCount = 0;   // the detail last copied from, and how many times it has been pasted back
  const editingText = (e) => ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName);
  function doCopy(e, cut) {
    if (!st || editingText(e) || !editable(layers, layerOfSelection(st.selection))) return;
    const payload = copySelection(st.doc, st.selection, st.preview ?? undefined);
    if (!payload) return;
    e.clipboardData.setData('text/plain', JSON.stringify(payload));
    e.preventDefault();
    clipFrom = st.doc.id; pasteCount = 0;
    const n = payload.regions.length + payload.annotations.length;
    status(`${cut ? 'Cut' : 'Copied'} ${n} item${n === 1 ? '' : 's'}.`);
    if (cut) {
      const sel = st.selection;
      apply((d) => (sel.type === 'region' ? D.removeRegions(d, regionIndices(sel)) : AN.removeAnnotation(d, sel.index)));
      st = select(st, null); refresh();
    }
  }
  document.addEventListener('copy', (e) => { if (!inactive()) doCopy(e, false); });
  document.addEventListener('cut', (e) => { if (!inactive()) doCopy(e, true); });
  document.addEventListener('paste', (e) => {
    if (!st || editingText(e) || inactive()) return;
    const payload = parsePayload(e.clipboardData.getData('text/plain'));
    if (!payload) { status('The clipboard holds no regions or annotations from the workspace.', true); return; }
    e.preventDefault();
    const again = clipFrom === st.doc.id;   // pasting back into the same detail would hide the copy, so step it aside
    const shift = again ? 0.05 * ++pasteCount : 0;
    try {
      const r = pasteInto(st.doc, payload, { dx: shift, dy: -shift, materialIds: bundle.ctx.materialIds, profileIds: bundle.ctx.profileIds });
      st = commitStep(st, r.doc); st = select(st, r.selection); display = null; refresh();
      status(`Pasted ${payload.regions.length + payload.annotations.length} item(s).`);
    } catch (err) { status(err.message, true); }
  });
  window.addEventListener('keyup', (e) => { if (e.key === 'Alt') pointer.alt = false; });

  renderIcons();
  tidyToolbarSeparators(document.getElementById('header'));
  noteSmallScreen(hooks.smallScreen?.key ?? 'workspace', hooks.smallScreen?.text ?? 'The workspace is made for a larger screen. Here you can open and view a detail; the panel buttons in the toolbar show the lists and properties.');

  // ── what a host page uses (the workspace, #224) ─────────────────────────────
  api.state = () => st;
  api.bundle = () => bundle;
  api.session = () => session;
  api.view = () => view;
  api.isThin = () => thin;
  api.status = status;
  api.refresh = () => refresh();
  api.fit = () => fit();
  api.chooseTool = (tool) => chooseTool(tool);
  /** Select in the 2D drawing, as a click there would (a hidden or locked layer refuses it). */
  api.select = (sel) => { if (st) actions.select(sel); };
  /** Open another detail of the bundle, asking first when this one has unsaved changes; false when it stays. */
  api.openDetail = async (id) => {
    if (!bundle) return false;
    if (st && st.doc.id === id) return true;
    if (!await okToDiscard()) return false;
    openDetail(id);
    return true;
  };
  /** Open a served example bundle (eg 'nmb-two-storey.oebf'), asking first about unsaved changes. */
  api.openServed = async (name, detailId = null) => {
    if (!await okToDiscard()) return;
    await openFromUrl(name, detailId);
  };
  /** Push the detail on screen into the shared bundle now (it is otherwise pushed a moment after each change). */
  api.pushLive = () => pushDetailLive();
  /**
   * Re-read the bundle after another editor in this window wrote to it (the workspace's profile editor, #225): as an
   * edit from another window would be, so the detail's layers follow a changed profile, without saying so.
   */
  api.reload = (paths) => onRemoteEdits(paths, { local: true });
  // the host's Save, Undo and Redo (hooks.hostHistory, #233)
  api.canUndo = () => !!st && canUndo(st);
  api.canRedo = () => !!st && canRedo(st);
  /** Undo a step of the detail on screen; false when there was none. */
  api.undo = () => { if (!api.canUndo()) return false; doUndo(); return true; };
  api.redo = () => { if (!api.canRedo()) return false; doRedo(); return true; };
  api.isDirty = () => !!st && isDirty(st);
  /** The detail has unsaved changes and is valid, so Save would write it. */
  api.saveEnabled = () => saveEnabled;
  /** Save, as the Save button does; true when saved. */
  api.save = () => save();
  return api;
}
