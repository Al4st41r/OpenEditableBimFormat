/**
 * editor.js — Profile Editor orchestrator: startProfileEditor mounts it on a page (profile-editor.html through page.js,
 * and the workspace, #225). The elements it works with are found by id.
 *
 * Responsibilities:
 *   - Open a folder, or join the bundle another window has open (?session=, #223), or a served bundle (?bundle=)
 *   - List profiles in bundle, populate selector
 *   - Load selected profile into canvas + form
 *   - Keep canvas and form in sync (bidirectional)
 *   - Save profile JSON + SVG back to bundle
 *   - Handle "New profile" creation
 */

import { HttpAdapter, BUNDLE_NAME } from '../detail-editor/httpAdapter.js';
import { FsaAdapter, readJsonOr, isNotFound } from '../editor/storageAdapter.js';
import { hostSession, joinSession, joinRetryText, sessionIdFromUrl, onRemoteChange, SAVED_IN_WINDOWS } from '../store/session.js';
import { createJoinTimer, afterNextFrame } from '../store/joinTiming.js';
import { loadDetailContext, saveMaterialEdit } from '../detail-editor/detailStore.js';
import { initCanvas, renderCanvas, setOriginSnap, setView, fitBox, contentSize, visibleBox } from './profileCanvas.js';
import { snapTargets, snapToTargets } from './profileSnap.js';
import { initForm, refreshMaterialOpacity, setLayers, getLayers, highlightRow, addBlankLayer } from './profileForm.js';
import { buildJson, buildSvg, isStackedProfile, editorStateFromJson, ALIGNMENTS } from './profileSerializer.js';
import { addGuide, getGuides, clearGuides, renderGuidelines, setupGuideDrag } from './profileGuidelines.js';
import { activateRectTool, activatePolygonTool, deactivateTool } from './canvasDrawTools.js';
import { findUses, renameRefs, matchesSearch } from './profileRefs.js';
import { initialProfileId, emptyCanvasPrompt } from './profileChoice.js';
import { withOpacityPercent, opacityPercent } from '../editor/materialForm.js';
import { PEN_SERIES, HAIRLINE_MM, resolveLineweight } from '../lineweights.js';
import { membranePenMm } from '../membrane.js';
import { PX_PER_MM } from '../detail-editor/drawStyle.js';
import { setUnit, getUnit, toDisplay, fromDisplay, unitLabel } from '../editor/units.js';
import { ask, confirmDialog, notify, idValidator } from '../ui/dialog.js';
import { ProfileHistory } from './profileHistory.js';
import { tidyToolbarSeparators } from '../ui/toolbar.js';
import { showError } from '../ui/notice.js';
import { renderIcons } from '../ui/icons.js';

/**
 * Mount the profile editor.
 * @param {object} [opts]
 * @param {object} [opts.ids]    element ids to use in place of the profile editor page's own, where a host's ids clash
 *                               (eg { 'save-btn': 'profile-save-btn' }); null for an element the host has not got
 * @param {object} [opts.hooks]  given by a host page (the workspace, #225), which owns the bundle's session:
 *   onChange()        after every redraw: the profile, its selection or its materials may have changed
 *   onSelect(index)   a layer or region picked in the drawing (null: none)
 *   onOpen(id)        the editor now shows another profile (a new one, a copy, a rename; null after a delete)
 *   onWrite(paths)    the files it wrote into the bundle, a moment after the last
 *   keysEnabled()     false while the host shows something else: Ctrl+S, Ctrl+Z and Ctrl+Y are left alone
 *   hostHistory       true when the host has Save, Undo and Redo and Ctrl+S, Ctrl+Z and Ctrl+Y (the workspace's one
 *                     history per window, #233): their ids map to null, and the host uses api.save, api.undo, api.redo
 *   onStep(id)        a step was added to this editor's undo, on profile `id`
 *   onHistoryReset()  this editor's undo was discarded (another profile opened, a new one, a copy, a rename)
 *   onHistory()       its undo, redo or unsaved state may have changed
 *   With hooks the page's URL is not read, the session is the host's (api.useSession) and nothing opens until api.open.
 * @returns the API a host uses (see the end of this function)
 */
export function startProfileEditor({ ids = {}, hooks = null } = {}) {
  const hosted = !!hooks;
  hooks ??= {};
  const $ = (id) => { const real = id in ids ? ids[id] : id; return real ? document.getElementById(real) : null; };

  // ── DOM refs ─────────────────────────────────────────────────────────────────
  const profileSvg    = $('profile-svg');
  const profileSelect = $('profile-select');
  const projectName   = $('project-name');
  const statusEl      = $('status');
  const saveBtn       = $('save-btn');
  const openBtn       = $('open-btn');
  const newBtn        = $('new-btn');
  const addLayerBtn   = $('add-layer-btn');
  const layerList     = $('layer-list');
  const unitsSelect   = $('units-select');
  const undoBtn       = $('undo-btn');
  const redoBtn       = $('redo-btn');
  const dirtyEl       = $('dirty');
  const canvasPrompt  = $('canvas-prompt');

  // ── Units initialisation ──────────────────────────────────────────────────────
  {
    const stored = localStorage.getItem('oebf-units');
    if (stored === 'mm' || stored === 'm') {
      setUnit(stored);
      unitsSelect.value = stored;
    }
  }

  unitsSelect.addEventListener('change', () => {
    setUnit(unitsSelect.value);
    localStorage.setItem('oebf-units', unitsSelect.value);
    _refreshUnitLabels();
    if (currentId) {
      _syncLevelInputs();
      setLayers(layerList, layers);
      _renderCanvas();
    }
  });

  // ── State ─────────────────────────────────────────────────────────────────────
  // The bundle is a session's store (#223): what is read includes the unsaved edits of every window on the bundle, and
  // what is written here shows in them at once. Save writes every window's changes to the bundle's files.
  let session    = null;
  let adapter    = null;
  let matMap     = {};
  let matIds     = [];

  // ── Material create callback ───────────────────────────────────────────────────
  const _newMaterials = {};   // materials added in this session, sent back to the page that opened this one
  async function _onNewMaterial(mat) {
    _newMaterials[mat.id] = mat;
    matMap[mat.id] = mat;
    if (!matIds.includes(mat.id)) matIds.push(mat.id);
    if (!adapter || memoryMode) return;
    const lib = await readJsonOr(adapter, 'materials/library.json', { '$schema': 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/materials.schema.json', materials: [] });
    if (!Array.isArray(lib.materials)) lib.materials = [];
    if (!lib.materials.some(m => m.id === mat.id)) lib.materials.push(mat);
    await adapter.writeJson('materials/library.json', lib);
    _noteWrite('materials/library.json');
  }

  /** Change a material's opacity (#269): in the library when there is a bundle, else in memory (and in the exported new materials). */
  async function _onMaterialOpacity(id, percent) {
    if (!matMap[id]) throw new Error(`${id} is not in the materials library`);
    let material;
    try {
      if (adapter && !memoryMode) {
        material = await saveMaterialEdit(adapter, id, (m) => withOpacityPercent(m, percent));
        _noteWrite('materials/library.json');
      } else {
        material = withOpacityPercent(matMap[id], percent);
        if (_newMaterials[id]) _newMaterials[id] = withOpacityPercent(_newMaterials[id], percent);
      }
    } catch (err) {
      _setError(`Opacity not changed: ${err.message}`);
      throw err;
    }
    matMap[id] = material;
    _setStatus(`${material.name ?? id}: opacity ${opacityPercent(material)} %.`);
    return material;
  }
  layerList.addEventListener('form-status', (e) => (e.detail.error ? _setError(e.detail.message) : _setStatus(e.detail.message)));

  /** Tell the host which files this editor wrote (a moment after the last), so its other views re-read them. */
  let _written = new Set();
  let _writeTimer = null;
  function _noteWrite(...paths) {
    if (!hooks.onWrite) return;
    for (const p of paths) _written.add(p);
    clearTimeout(_writeTimer);
    _writeTimer = setTimeout(() => { const all = [..._written]; _written = new Set(); hooks.onWrite(all); }, 60);
  }
  let currentId  = null;
  let currentDesc = '';
  let layers     = [];
  let originX    = 0;
  let profileType    = 'wall';     // undefined when the profile does not say (shown as Wall, not written until changed)
  let alignment      = 'center';   // a slab can be aligned to its top or bottom face, which stacks its layers
  let planWidth      = 1;          // nominal plan width of a stacked slab profile, metres
  let ffl_m;                       // undefined: the profile has none (drawn as 0, not written until set) (#184)
  let height_limit_m;              // undefined: no height limit (the field is empty, nothing is written) (#184)
  let detail = false;
  let lineweights = {};   // the profile's own pens (cut, seen, hatch, annotation); blank ones use the defaults
  let thin = localStorage.getItem('oebf-thin') === '1';
  let selectedLayerIndex = null;
  let memoryMode      = false;
  let _memoryProfiles = {};  // profileId → parsed profile object (memory mode only)

  // ── Undo, redo and unsaved changes ─────────────────────────────────────────────
  // Each edit records a snapshot of the profile's editable state, a moment after the last change so that typing a
  // thickness or dragging the origin is one step.
  const _history = new ProfileHistory();
  let _recordTimer = null;
  const _baseTitle = document.title;

  function _snapshot() {
    return { layers: getLayers(layerList), originX, profileType, alignment, planWidth, ffl_m, height_limit_m, detail, lineweights: { ...lineweights } };
  }

  function _applySnapshot(snap) {
    ({ originX, profileType, alignment, planWidth, ffl_m, height_limit_m, detail } = snap);
    lineweights = { ...snap.lineweights };
    layers = snap.layers;
    profileTypeSelect.value = profileType ?? 'wall';
    _syncAlignmentControl();
    _syncLevelInputs();
    _syncLineweightControls();
    if (selectedLayerIndex !== null && selectedLayerIndex >= layers.length) selectedLayerIndex = null;
    setLayers(layerList, layers);
    _lastWidth = _bandWidth();
    _renderCanvas();
  }

  function _flushRecord() {
    if (_recordTimer === null) return;
    clearTimeout(_recordTimer);
    _recordTimer = null;
    if (currentId) {
      if (_history.record(_snapshot())) hooks.onStep?.(currentId);
      _pushLive();
    }
    _syncHistoryUi();
  }

  /**
   * The profile on screen, into the shared bundle at once (#223): the walls and slabs that use it redraw in the other
   * windows before Save. A step of this window's undo is pushed the same way, so it syncs like any edit.
   */
  let _pushing = Promise.resolve();
  function _pushLive() {
    if (!session || memoryMode || !currentId) return _pushing;
    const id = currentId;
    const current = getLayers(layerList);
    const json = buildJson({ layers: current, originX, id, description: currentDesc, profileType, alignment, planWidth, ffl_m, height_limit_m, detail, lineweights });
    const svg  = buildSvg({ layers: current, originX, matMap, profileType, alignment, planWidth });
    _pushing = _pushing.then(async () => {
      _ownWrite = true;
      try {
        await adapter.writeJson(`profiles/${id}.json`, json);
        await adapter.writeRaw(`profiles/${id}.svg`, svg);
      } finally { _ownWrite = false; }
      _noteWrite(`profiles/${id}.json`, `profiles/${id}.svg`);
    }).catch((e) => _setError(`The profile was not shared: ${e.message}`));
    return _pushing;
  }
  let _ownWrite = false;

  /** Note an edit: recorded as one undo step once the changes pause. */
  function _noteChange() {
    if (!currentId) return;
    clearTimeout(_recordTimer);
    _recordTimer = setTimeout(_flushRecord, 300);
    if (dirtyEl) dirtyEl.hidden = false;   // show the marker at once; the history confirms it when the step is recorded
    hooks.onHistory?.();
  }

  /** Start the undo afresh (snap: the profile now on screen; null: none); the host forgets this editor's steps. */
  function _resetHistory(snap, opts) {
    if (snap) _history.reset(snap, opts); else _history.clear();
    hooks.onHistoryReset?.();
  }

  function _syncHistoryUi() {
    if (undoBtn) undoBtn.disabled = !_history.canUndo;
    if (redoBtn) redoBtn.disabled = !_history.canRedo;
    const dirty = _history.dirty || !!session?.store.isDirty();   // the bundle's unsaved changes, from every window
    if (dirtyEl) dirtyEl.hidden = !dirty;
    hooks.onHistory?.();
    if (!hosted) document.title = dirty ? `• ${_baseTitle}` : _baseTitle;
  }

  /** @returns {boolean} whether a step was undone */
  function _undo() {
    _flushRecord();
    const snap = _history.undo();
    if (!snap) return false;
    _applySnapshot(snap);
    _pushLive();
    _syncHistoryUi();
    _setStatus('Undone');
    return true;
  }

  function _redo() {
    _flushRecord();
    const snap = _history.redo();
    if (!snap) return false;
    _applySnapshot(snap);
    _pushLive();
    _syncHistoryUi();
    _setStatus('Redone');
    return true;
  }

  /**
   * Whether the profile on screen has changes that would be lost. In a shared bundle every step is already in the
   * bundle's unsaved state, so only a page with no session (a served bundle) can lose work by switching profile.
   */
  function _isDirty() { _flushRecord(); return session ? false : _history.dirty; }

  /** Ask before discarding unsaved changes; true when it is fine to go on. */
  async function _okToDiscard() {
    if (!_isDirty()) return true;
    return confirmDialog(`"${currentId}" has unsaved changes. Discard them?`, { ok: 'Discard', danger: true });
  }

  if (!hosted) window.addEventListener('beforeunload', (e) => {
    // the last window on a bundle holds its unsaved changes; others still have them
    if (!_isDirty() && !(session?.store.isDirty() && session.kind !== 'server')) return;
    e.preventDefault();
    e.returnValue = '';
  });

  // ── Initialise canvas ─────────────────────────────────────────────────────────
  initCanvas(profileSvg);

  // Guides and the origin snap to the face or centre of a layer (Alt suspends it)
  function _snapTo(axis, value, tolerance) {
    const t = snapTargets(getLayers(layerList), { stacked: isStackedProfile(profileType, alignment), alignment, planWidth });
    const r = snapToTargets(value, axis === 'x' ? t.x : t.y, tolerance);
    _setStatus(r.target ? `Snapped to ${r.target.label}` : '');
    return r.value;
  }
  /** Snap a drawn point to layer faces, centres and the corners of other regions, each axis on its own. */
  function _snapPoint(p, tolerance) {
    const t = snapTargets(getLayers(layerList), { stacked: isStackedProfile(profileType, alignment), alignment, planWidth });
    const sx = snapToTargets(p.x, t.x, tolerance), sy = snapToTargets(p.y, t.y, tolerance);
    const what = [sx.target, sy.target].filter(Boolean).map(x => x.label);
    _setStatus(what.length ? `Snapped to ${[...new Set(what)].join(' and ')}` : '');
    return { x: sx.value, y: sy.value };
  }
  setupGuideDrag(profileSvg, () => _renderCanvas(), () => _renderCanvas(), (axis, value, tol) => _snapTo(axis === 'v' ? 'x' : 'y', value, tol));
  setOriginSnap((value, tol) => _snapTo('x', value, tol));

  $('add-h-guide-btn').addEventListener('click', () => {
    const vb = visibleBox(profileSvg);   // the visible window, so the guide lands where you are looking
    addGuide('h', Math.round((vb.y + vb.h / 2) * 1e4) / 1e4);
    _renderCanvas();
  });
  $('add-v-guide-btn').addEventListener('click', () => {
    const vb = visibleBox(profileSvg);
    addGuide('v', Math.round((vb.x + vb.w / 2) * 1e4) / 1e4);
    _renderCanvas();
  });

  const profileTypeSelect = $('profile-type-select');
  const alignmentSelect   = $('profile-alignment-select');
  const fflInput          = $('ffl-input');
  const heightLimitInput  = $('height-limit-input');

  profileTypeSelect.addEventListener('change', () => {
    profileType = profileTypeSelect.value;
    // a wall cannot be stacked: a face alignment of a slab falls back to the centre; left and right faces are kept
    if (profileType !== 'slab' && (alignment === 'top-face' || alignment === 'bottom-face')) alignment = 'center';
    _syncAlignmentControl();
    _renderCanvas();
    _noteChange();
  });
  alignmentSelect.addEventListener('change', () => { alignment = alignmentSelect.value; _renderCanvas(); _noteChange(); });
  /**
   * The Align control shows the profile's own alignment (#184): every value the schema allows, and the stacked ones
   * (top and bottom face) only for a slab. A value outside the list is shown as it is rather than as Centre.
   */
  function _syncAlignmentControl() {
    const slab = profileType === 'slab';
    const opts = ALIGNMENTS.map(([value, label]) => Object.assign(document.createElement('option'), {
      value, textContent: label, disabled: !slab && (value === 'top-face' || value === 'bottom-face'),
    }));
    if (!ALIGNMENTS.some(([v]) => v === alignment)) opts.push(Object.assign(document.createElement('option'), { value: alignment, textContent: alignment }));
    alignmentSelect.replaceChildren(...opts);
    alignmentSelect.value = alignment;
    alignmentSelect.disabled = false;
  }
  /** FFL and height limit in the current unit; a value the profile does not have shows empty. */
  function _syncLevelInputs() {
    fflInput.value         = ffl_m === undefined ? '' : toDisplay(ffl_m);
    heightLimitInput.value = height_limit_m === undefined ? '' : toDisplay(height_limit_m);
  }
  /** A level field's value in metres, or undefined when it is cleared. */
  function _levelValue(input) { const p = parseFloat(input.value); return Number.isFinite(p) ? fromDisplay(p) : undefined; }
  fflInput.addEventListener('change',          () => { ffl_m          = _levelValue(fflInput);         _renderCanvas(); _noteChange(); });
  heightLimitInput.addEventListener('change',  () => { height_limit_m = _levelValue(heightLimitInput); _renderCanvas(); _noteChange(); });

  // Apply initial unit labels (fflInput/heightLimitInput are now declared)
  _refreshUnitLabels();

  profileSvg.addEventListener('layer-selected', e => {
    selectedLayerIndex = e.detail.index;
    highlightRow(layerList, selectedLayerIndex);
    _renderCanvas();
    hooks.onSelect?.(selectedLayerIndex);
  });

  profileSvg.addEventListener('origin-moved', e => {
    originX = e.detail.originX;
    _renderCanvas();
    _noteChange();
  });

  // Zoom and pan (wheel, middle-drag, Shift-drag) redraw with the new window; Fit frames the detail
  profileSvg.addEventListener('view-changed', () => _renderCanvas());
  function _fit() {
    setView(fitBox(getLayers(layerList), contentSize(profileSvg)));
    _renderCanvas();
  }
  $('fit-btn').addEventListener('click', _fit);

  // ── Line weights: the profile's pens and the Thin toggle ─────────────────────
  const LW_ROLES = ['cut', 'seen', 'hatch', 'annotation'];
  function _syncLineweightControls() {
    for (const role of LW_ROLES) {
      const sel = $(`lw-${role}`);
      sel.replaceChildren(
        Object.assign(document.createElement('option'), { value: '', textContent: `default ${resolveLineweight(role, {})}` }),
        ...PEN_SERIES.map(w => Object.assign(document.createElement('option'), { value: String(w), textContent: `${w} mm` })));
      sel.value = lineweights[role] === undefined ? '' : String(lineweights[role]);
    }
    $('lw-thin').checked = thin;
  }
  for (const role of LW_ROLES) {
    $(`lw-${role}`).addEventListener('change', e => {
      if (e.target.value === '') delete lineweights[role]; else lineweights[role] = Number(e.target.value);
      _renderCanvas();
      _noteChange();
    });
  }
  $('lw-thin').addEventListener('change', e => {
    thin = e.target.checked;
    localStorage.setItem('oebf-thin', thin ? '1' : '0');
    _renderCanvas();
  });
  _syncLineweightControls();

  /** Total thickness of the band layers: the profile's width across a wall. */
  function _bandWidth() {
    return Math.round(getLayers(layerList).filter(l => l.type !== 'region')
      .reduce((s, l) => s + (l.thickness ?? 0), 0) * 1e6) / 1e6;
  }
  let _lastWidth = null;   // the width the origin was last placed against

  layerList.addEventListener('layers-changed', () => {
    // an origin at the centre stays at the centre when the wall gets thicker or thinner
    const w = _bandWidth();
    if (_lastWidth !== null && w > 0 && !isStackedProfile(profileType, alignment) &&
        Math.abs(originX - _lastWidth / 2) < 1e-4) {
      originX = Math.round((w / 2) * 1e4) / 1e4;
    }
    _lastWidth = w;
    _renderCanvas();
    _noteChange();
  });

  /** Re-read the materials and the profile list (a host's other editors may have added to them). */
  async function _refreshLists() {
    const materials = await readJsonOr(adapter, 'materials/library.json', { materials: [] });
    let added = false;
    for (const m of materials.materials ?? []) { if (!matIds.includes(m.id)) { matIds.push(m.id); added = true; } matMap[m.id] = m; }
    if (added) initForm(layerList, matIds, matMap, { onNewMaterial: _onNewMaterial, onMaterialOpacity: _onMaterialOpacity });
    await _listProfiles();
    profileSelect.value = currentId ?? '';
  }

  // ── Bundle open ───────────────────────────────────────────────────────────────
  openBtn?.addEventListener('click', async () => {
    if (!await _okToDiscard()) return;
    try {
      const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
      _useSession(hostSession(new FsaAdapter(handle)));
      await _loadBundle();
    } catch (e) {
      if (e.name !== 'AbortError') _setError(`Error: ${e.message}`);
    }
  });

  /** Work on a session's bundle (#223). */
  let _offRemote = () => {};
  let _offUi = () => {};
  function _useSession(s) {
    _offRemote(); _offUi();
    if (!hosted) session?.close();   // a host's session is the host's to close
    session = s;
    adapter = s.adapter;
    memoryMode = false;
    _offRemote = onRemoteChange(s.store, _onRemoteEdits);
    _offUi = s.store.onChange(() => _syncHistoryUi());
  }

  /** Read the open bundle: its name, materials and profiles, then open `requested` or the first profile. */
  async function _loadBundle(requested = null) {
    const manifest  = await readJsonOr(adapter, 'manifest.json', {});
    const materials = await readJsonOr(adapter, 'materials/library.json', { materials: [] });

    if (projectName) projectName.textContent = manifest.project_name ?? adapter.name ?? '';
    matMap = {};
    matIds = [];
    for (const m of materials.materials ?? []) {
      matMap[m.id] = m;
      matIds.push(m.id);
    }

    initForm(layerList, matIds, matMap, { onNewMaterial: _onNewMaterial, onMaterialOpacity: _onMaterialOpacity });
    await _listProfiles();

    profileSelect.disabled = false;
    newBtn.disabled        = false;
    addLayerBtn.disabled   = false;
    if (!hosted) _openInitialProfile(requested);   // a host opens the profile it shows (api.open)
    else _renderCanvas();
  }

  /**
   * Edits made in another window on this bundle (#223): new or removed profiles are listed, new materials offered, and
   * the profile on screen is shown as it now is (it becomes a new undo base: this window's undo covers its own steps).
   */
  async function _onRemoteEdits(paths) {
    if (!adapter || _ownWrite) return;
    try {
      if (paths.includes('materials/library.json')) {
        const lib = await readJsonOr(adapter, 'materials/library.json', { materials: [] });
        for (const m of lib.materials ?? []) { matMap[m.id] = m; if (!matIds.includes(m.id)) matIds.push(m.id); }
        initForm(layerList, matIds, matMap, { onNewMaterial: _onNewMaterial, onMaterialOpacity: _onMaterialOpacity });
        if (currentId) setLayers(layerList, getLayers(layerList));
        refreshMaterialOpacity(layerList);
      }
      if (paths.some((p) => p.startsWith('profiles/'))) {
        const keep = currentId;
        const shown = new Set([...profileSelect.options].map((o) => o.value).filter(Boolean));
        const onFile = new Set((await adapter.listDir('profiles')).filter((n) => n.endsWith('.json')).map((n) => n.replace(/\.json$/, '')));
        for (const id of onFile) if (!shown.has(id)) profileSelect.appendChild(Object.assign(document.createElement('option'), { value: id, textContent: id }));
        for (const id of shown) if (!onFile.has(id) && id !== keep) _dropOption(id);
        profileSelect.value = keep ?? '';
        _applySearch();
      }
      if (currentId && paths.includes(`profiles/${currentId}.json`) && _recordTimer === null) {
        let data;
        try { data = await adapter.readJson(`profiles/${currentId}.json`); }
        catch (e) { if (isNotFound(e)) { _setStatus(`${currentId} was removed in another window`); return; } throw e; }
        const st = editorStateFromJson(data);
        ({ description: currentDesc, originX, layers, profileType, alignment, planWidth, ffl_m, height_limit_m, detail, lineweights } = st);
        _applySnapshot({ layers, originX, profileType, alignment, planWidth, ffl_m, height_limit_m, detail, lineweights });
        _history.record(_snapshot());
        _syncHistoryUi();
        _setStatus(`${currentId} changed in another window`);
      }
    } catch (e) { _setError(`An edit from another window could not be shown: ${e.message}`); }
  }

  /** Open the requested profile, or the first one, so a freshly loaded bundle does not show a blank canvas (#162). */
  function _openInitialProfile(requested) {
    const ids = [...profileSelect.options].map(o => o.value).filter(Boolean);
    const id = initialProfileId(ids, requested);
    if (id) {
      profileSelect.value = id;
      profileSelect.dispatchEvent(new Event('change'));
    } else {
      _renderCanvas();
    }
  }

  async function _listProfiles() {
    if (memoryMode) {
      _listProfilesFromMemory(_memoryProfiles);
    } else {
      await _listProfilesFromFsa();
    }
  }

  async function _listProfilesFromFsa() {
    profileSelect.innerHTML = '<option value="">— select profile —</option>';
    try {
      for (const name of (await adapter.listDir('profiles')).sort()) {
        if (name.endsWith('.json')) {
          const id = name.replace('.json', '');
          const opt = document.createElement('option');
          opt.value = id;
          opt.textContent = id;
          profileSelect.appendChild(opt);
        }
      }
    } catch { /* no profiles dir yet */ }
  }

  function _listProfilesFromMemory(profiles) {
    profileSelect.innerHTML = '<option value="">— select profile —</option>';
    for (const id of Object.keys(profiles)) {
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = id;
      profileSelect.appendChild(opt);
    }
  }

  profileSelect.addEventListener('change', () => _openProfile(profileSelect.value));
  /** Show a profile of the bundle; false when the one on screen stays (unsaved changes kept). */
  async function _openProfile(id) {
    if (!id || id === currentId) return !!id;
    if (!await _okToDiscard()) { profileSelect.value = currentId ?? ''; return false; }
    clearGuides();
    const data = await _readJson(`profiles/${id}.json`);
    // the inverse of buildJson, so a profile saved unchanged is written back as it was (#184)
    ({ id: currentId, description: currentDesc, originX, layers, profileType, alignment, planWidth, ffl_m, height_limit_m,
       detail, lineweights } = editorStateFromJson(data));
    _syncLineweightControls();
    profileTypeSelect.value = profileType ?? 'wall';
    _syncAlignmentControl();
    _syncLevelInputs();
    selectedLayerIndex = null;
    setView(null);            // a different profile: show all of it
    setLayers(layerList, layers);
    _lastWidth = _bandWidth();
    if (saveBtn) saveBtn.disabled = false;
    _renderCanvas();
    _resetHistory(_snapshot());
    _syncHistoryUi();
    _setStatus('');
    hooks.onSelect?.(null);
    return true;
  }

  // ── New profile ───────────────────────────────────────────────────────────────
  /** Ask for an id for a new or renamed profile: lowercase, hyphenated and not already in the bundle. */
  async function _askNewId(title, value, ok) {
    const taken = (id) => [...profileSelect.options].some(o => o.value === id);
    const raw = await ask('Profile id', value, {
      title, ok, placeholder: 'profile-brick-200',
      hint: 'Lowercase letters, numbers and hyphens.',
      validate: (v) => idValidator(taken)(v.toLowerCase()),
    });
    return raw ? raw.toLowerCase() : null;
  }

  // ── Duplicate: a copy of the profile on screen under a new id, to adapt ──────────────────────
  $('dup-btn').addEventListener('click', async () => {
    if (!currentId) return;
    const id = await _askNewId(`Duplicate ${currentId}`, `${currentId}-copy`, 'Duplicate');
    if (!id) return;
    _flushRecord();
    layers = getLayers(layerList);
    currentId = id;
    selectedLayerIndex = null;
    const opt = document.createElement('option');
    opt.value = id; opt.textContent = id;
    profileSelect.appendChild(opt);
    profileSelect.value = id;
    _renderCanvas();
    _resetHistory(_snapshot(), { saved: false });
    _pushLive();   // into the shared bundle at once, so it is not lost on switching profile (#223)
    _syncHistoryUi();
    _setStatus(`Copy as ${id}: unsaved`);
    hooks.onOpen?.(id);
  });

  // ── Search, rename and delete ────────────────────────────────────────────────
  const searchInput = $('profile-search');   // a host lists the profiles itself (the workspace's library)
  /** Hide the profiles that do not match the search box; the one on screen always stays. */
  function _applySearch() {
    if (!searchInput) return;
    for (const o of profileSelect.options) {
      if (!o.value) continue;
      o.hidden = !(o.value === currentId || matchesSearch(o.value, searchInput.value));
    }
  }
  searchInput?.addEventListener('input', _applySearch);

  /** Parsed elements and details of the open bundle, by path (folder mode only). */
  async function _readReferencingDocs() {
    const docs = {};
    for (const folder of ['elements', 'details']) {
      for (const name of await adapter.listDir(folder)) {
        if (name.endsWith('.json')) docs[`${folder}/${name}`] = await _readJson(`${folder}/${name}`);
      }
    }
    return docs;
  }
  async function _removeFile(path) {
    try { await adapter.deleteFile(path); } catch (e) { if (!isNotFound(e)) throw e; }
    _noteWrite(path);
  }
  /** Whether the profile is in the bundle (saved, or written by any window since). */
  async function _onDisk(id) {
    return (await adapter.listDir('profiles')).includes(`${id}.json`);
  }
  function _dropOption(id) {
    [...profileSelect.options].find(o => o.value === id)?.remove();
  }
  function _clearEditor({ silent = false } = {}) {
    currentId = null; layers = []; selectedLayerIndex = null;
    setLayers(layerList, []);
    profileSelect.value = '';
    if (saveBtn) saveBtn.disabled = true;
    clearTimeout(_recordTimer); _recordTimer = null;
    _resetHistory(null);
    _syncHistoryUi();
    _renderCanvas();
    if (!silent) hooks.onOpen?.(null);
  }

  $('delete-btn').addEventListener('click', async () => {
    if (!currentId) return;
    const id = currentId;
    try {
      if (adapter && !memoryMode && await _onDisk(id)) {
        const uses = findUses(await _readReferencingDocs(), id);
        if (uses.length) {
          const list = uses.slice(0, 8).map(u => `${u.path} (${u.count})`).join('\n');
          await notify(`"${id}" is still used by:\n${list}${uses.length > 8 ? `\n…and ${uses.length - 8} more` : ''}\n\nChange those to another profile first.`, { title: 'Profile in use' });
          return;
        }
        if (!await confirmDialog(`Delete profile "${id}"? Its .json and .svg files are removed from the bundle.`, { ok: 'Delete', danger: true })) return;
        await _removeFile(`profiles/${id}.json`);
        await _removeFile(`profiles/${id}.svg`);
      } else if (memoryMode && _memoryProfiles[id]) {
        await notify(`This session cannot change the bundle's files. To delete "${id}", remove profiles/${id}.json and profiles/${id}.svg from the bundle, after checking that no element or detail uses it.`, { title: 'Cannot delete here' });
        return;
      } else if (!await confirmDialog(`Discard the unsaved profile "${id}"?`, { ok: 'Discard', danger: true })) return;
      _dropOption(id);
      _clearEditor();
      _setStatus(`Deleted ${id}`);
    } catch (e) { _setError(`Delete failed: ${e.message}`); }
  });

  $('rename-btn').addEventListener('click', async () => {
    if (!currentId) return;
    const oldId = currentId;
    const taken = (v) => v !== oldId && [...profileSelect.options].some(o => o.value === v);
    const raw = await ask('New id', oldId, {
      title: `Rename ${oldId}`, ok: 'Rename', hint: 'Lowercase letters, numbers and hyphens.',
      validate: (v) => idValidator(taken)(v.toLowerCase()),
    });
    if (!raw || raw.toLowerCase() === oldId) return;
    const id = raw.toLowerCase();
    try {
      if (adapter && !memoryMode && await _onDisk(oldId)) {
        layers = getLayers(layerList);
        const docs = await _readReferencingDocs();
        const uses = findUses(docs, oldId);
        if (!await confirmDialog(`Rename "${oldId}" to "${id}"? ${uses.length} file${uses.length === 1 ? '' : 's'} that use it will be updated.`, { ok: 'Rename' })) return;
        currentId = id;
        const json = buildJson({ layers, originX, id, description: currentDesc, profileType, alignment, planWidth, ffl_m, height_limit_m, detail, lineweights });
        const svg  = buildSvg({ layers, originX, matMap, profileType, alignment, planWidth });
        await _writeFile(`profiles/${id}.json`, JSON.stringify(json, null, 2));
        await _writeFile(`profiles/${id}.svg`, svg);
        for (const u of uses) await _writeFile(u.path, JSON.stringify(renameRefs(docs[u.path], oldId, id), null, 2));
        await _removeFile(`profiles/${oldId}.json`);
        await _removeFile(`profiles/${oldId}.svg`);
        _setStatus(`Renamed to ${id}; ${uses.length} file${uses.length === 1 ? '' : 's'} updated`);
      } else if (memoryMode && _memoryProfiles[oldId]) {
        await notify('This session cannot change the bundle\'s files, so a saved profile cannot be renamed here. Use Duplicate to save a copy under the new id, then switch the elements and details to it.', { title: 'Cannot rename here' });
        return;
      } else {
        currentId = id;
        _setStatus(`Renamed to ${id}: unsaved`);
      }
      _dropOption(oldId);
      const opt = document.createElement('option');
      opt.value = id; opt.textContent = id;
      profileSelect.appendChild(opt);
      profileSelect.value = id;
      _applySearch();
      hooks.onOpen?.(id);
    } catch (e) { _setError(`Rename failed: ${e.message}`); }
  });

  newBtn.addEventListener('click', async () => {
    if (!await _okToDiscard()) return;
    const id = await _askNewId('New profile', '', 'Create');
    if (!id) return;
    clearGuides();
    currentId   = id;
    currentDesc = '';
    originX     = 0.1;
    profileType = 'wall'; ffl_m = undefined; height_limit_m = undefined; detail = false; lineweights = {}; _syncLineweightControls();
    alignment = 'center'; planWidth = 1;
    profileTypeSelect.value = 'wall'; _syncAlignmentControl(); _syncLevelInputs();
    layers      = [{ name: '', material_id: matIds[0] ?? '', thickness: 0.1, function: 'structure' }];
    selectedLayerIndex = null;
    setView(null);            // a different profile: show all of it
    setLayers(layerList, layers);
    _lastWidth = _bandWidth();
    if (saveBtn) saveBtn.disabled = false;
    _renderCanvas();
    _resetHistory(_snapshot(), { saved: false });
    _pushLive();   // into the shared bundle at once, so it is not lost on switching profile (#223)
    _syncHistoryUi();
    _setStatus('Unsaved new profile');

    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = id;
    profileSelect.appendChild(opt);
    profileSelect.value = id;
    hooks.onOpen?.(id);
  });

  // ── Add layer ─────────────────────────────────────────────────────────────────
  addLayerBtn.addEventListener('click', () => {
    addBlankLayer(layerList);
    _renderCanvas();
  });

  // ── Draw tools ────────────────────────────────────────────────────────────────
  $('tool-rect-btn').addEventListener('click', () => {
    activateRectTool(profileSvg, vertices => {
      layers = getLayers(layerList);
      layers.push({ name: 'Region', material_id: matIds[0] ?? '', type: 'region', function: 'structure', vertices });
      setLayers(layerList, layers);
      _renderCanvas();
      _noteChange();
    }, _snapPoint);
  });

  $('tool-poly-btn').addEventListener('click', () => {
    activatePolygonTool(profileSvg, vertices => {
      layers = getLayers(layerList);
      layers.push({ name: 'Region', material_id: matIds[0] ?? '', type: 'region', function: 'structure', vertices });
      setLayers(layerList, layers);
      _renderCanvas();
      _noteChange();
    }, _snapPoint);
  });

  // ── Save ──────────────────────────────────────────────────────────────────────
  saveBtn?.addEventListener('click', _save);
  /** Save the profile on screen, and every window's changes with it; true when saved. */
  async function _save() {
    if (!currentId || saveBtn?.disabled) return false;
    _flushRecord();
    layers = getLayers(layerList);
    try {
      const json = buildJson({ layers, originX, id: currentId, description: currentDesc,
                               profileType, alignment, planWidth, ffl_m, height_limit_m, detail, lineweights });
      const svg  = buildSvg({ layers, originX, matMap, profileType, alignment, planWidth });

      if (memoryMode) {
        // a served bundle opened on its own (?bundle=): hand the files over as downloads
        _download(`${currentId}.json`, JSON.stringify(json, null, 2), 'application/json');
        _download(`${currentId}.svg`, svg, 'image/svg+xml');
        const lib = Object.values(_newMaterials);
        if (lib.length) _download('new-materials.json', JSON.stringify(lib, null, 2), 'application/json');
        _history.markSaved();
        _setStatus('Downloaded. Put the files in the bundle\'s profiles/ folder (see Publish in the workspace).');
      } else {
        await _pushing;
        await adapter.writeJson(`profiles/${currentId}.json`, json);
        await adapter.writeRaw(`profiles/${currentId}.svg`,  svg);
        // shared Save (#223): every window's unsaved changes to this bundle are written
        const how = await session.save();
        _history.markSaved();
        _setStatus(session.saveTarget === 'windows'
          ? `${SAVED_IN_WINDOWS} A served example is never written.`
          : how === 'unsaved'
          ? `Saved into the open bundle. It is held in memory: ${hosted ? 'use Download .oebfz in the File menu' : 'save it as an .oebfz in the model editor window'} to keep it.`
          : 'Saved');
      }
    } catch (e) {
      _setError(`Save failed: ${e.message}`);
      _syncHistoryUi();
      return false;
    }
    _syncHistoryUi();
    return true;
  }

  // ── Undo, redo and shortcuts ─────────────────────────────────────────────────
  undoBtn?.addEventListener('click', _undo);
  redoBtn?.addEventListener('click', _redo);
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || hooks.hostHistory) return;
    if (hooks.keysEnabled && !hooks.keysEnabled()) return;   // the host shows something else
    const key = e.key.toLowerCase();
    if (key === 's') { e.preventDefault(); _save(); return; }
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '') || document.activeElement?.isContentEditable;
    if (typing) return;            // Ctrl+Z in a field undoes the typing, as everywhere
    if (key === 'z') { e.preventDefault(); (e.shiftKey ? _redo : _undo)(); }
    else if (key === 'y') { e.preventDefault(); _redo(); }
  });

  // ── Unit helpers ──────────────────────────────────────────────────────────────
  function _refreshUnitLabels() {
    const u = unitLabel();
    $('ffl-label').textContent          = `FFL (${u})`;
    $('height-limit-label').textContent = `H limit (${u})`;
    const step = u === 'mm' ? '1' : '0.001';
    fflInput.step         = step;
    heightLimitInput.step = step;
  }

  // ── Helpers ───────────────────────────────────────────────────────────────────
  function _renderCanvas() {
    // with no profile open, a prompt in place of the blank sheet (#162)
    const current = getLayers(layerList);
    const empty = !currentId && current.length === 0;
    profileSvg.style.display = empty ? 'none' : '';   // an svg element has no hidden property
    canvasPrompt.hidden = !empty;
    if (empty) {
      canvasPrompt.textContent = emptyCanvasPrompt({
        bundleOpen: !profileSelect.disabled,
        profileCount: [...profileSelect.options].filter(o => o.value).length,
      });
    }
    // each layer's outline at its pen weight, in screen pixels, so it reads the same at any zoom
    const strokePx = (i) => {
      const mm = thin ? HAIRLINE_MM : resolveLineweight('cut', { profile: { lineweights }, layer: current[i], function: current[i]?.function });
      return Math.max(1, mm * PX_PER_MM);
    };
    const membranePx = (i) => Math.max(2, membranePenMm({ layer: current[i], thin }) * PX_PER_MM);   // #127
    renderCanvas(profileSvg, current, originX, matMap, selectedLayerIndex,
                 { ffl_m, height_limit_m, stacked: isStackedProfile(profileType, alignment), alignment, planWidth, strokePx, membranePx });
    renderGuidelines(profileSvg, getGuides());
    _syncRegionTools();
    hooks.onChange?.();
  }

  /**
   * The region tools' titles. On a face-aligned (stacked) slab a region's y runs from the origin face into the slab,
   * down from a top face and up from a bottom face (#195); the titles say so. (Before #195 the tools were off there.)
   */
  const REGION_TOOLS = [['tool-rect-btn', 'Draw a rectangular region'], ['tool-poly-btn', 'Draw a polygon region']];
  function _syncRegionTools() {
    const stacked = isStackedProfile(profileType, alignment);
    const frame = alignment === 'bottom-face' ? 'y up from the bottom face' : 'y down from the top face';
    for (const [id, title] of REGION_TOOLS) {
      const btn = $(id);
      if (!btn) continue;
      btn.disabled = false;
      btn.title = stacked ? `${title} (${frame}, x from the left edge)` : title;
    }
  }

  function _setStatus(msg) { statusEl.textContent = msg; }
  /** An error: in the status line and in a banner that stays until dismissed. */
  function _setError(msg) { _setStatus(msg); showError(msg); }

  async function _readJson(path) {
    if (memoryMode) {
      // path is always 'profiles/<id>.json' in memory mode
      const id = path.replace('profiles/', '').replace('.json', '');
      const data = _memoryProfiles[id];
      if (!data) throw new Error(`Profile not found in memory bundle: ${id}`);
      return data;  // already a parsed object
    }
    return adapter.readJson(path);
  }

  /** Write a file into the bundle: a .json is an entity, merged field by field with other windows' edits. */
  async function _writeFile(path, content) {
    if (path.endsWith('.json')) await adapter.writeJson(path, JSON.parse(content));
    else await adapter.writeRaw(path, content);
    _noteWrite(path);
  }


  /** Work on profiles held in memory: sent by the detail editor, or read from a served bundle (?bundle=). */
  function _openMemoryBundle({ profiles, matMap: incomingMatMap, activeProfileId, projectName: pName }) {
    memoryMode      = true;
    _memoryProfiles = profiles ?? {};
    matMap  = incomingMatMap ?? {};
    matIds  = Object.keys(matMap);

    if (pName) projectName.textContent = pName;
    initForm(layerList, matIds, matMap, { onNewMaterial: _onNewMaterial, onMaterialOpacity: _onMaterialOpacity });
    _listProfilesFromMemory(_memoryProfiles);

    profileSelect.disabled = false;
    newBtn.disabled        = false;
    addLayerBtn.disabled   = false;

    _openInitialProfile(activeProfileId);
  }

  // ── ?bundle=terraced-house.oebf&profile=profile-cavity-250 ──────────────────────────
  // Opens a bundle served beside the app. There is no page to send edits back to, so Save downloads the profile.
  async function _openFromUrl(name, profileId) {
    try {
      if (!BUNDLE_NAME.test(name)) throw new Error(`"${name}" is not a bundle name`);
      const adapter = await HttpAdapter.open(`${import.meta.env.BASE_URL}${name}/`, name.replace(/\.oebf$/, ''));
      const ctx = await loadDetailContext(adapter);
      _openMemoryBundle({ profiles: ctx.profiles, matMap: ctx.materials, activeProfileId: profileId, projectName: adapter.name ?? name });
      if (profileId && !ctx.profiles[profileId]) _setStatus(`Profile "${profileId}" is not in ${name}`);
    } catch (err) { _setError(`Could not open ${name}: ${err.message}`); }
  }
  const _query = new URLSearchParams(window.location.search);
  if (hosted) { /* the host opens the bundle and hands its session over (api.useSession) */ }
  else if (sessionIdFromUrl()) _joinFromUrl(sessionIdFromUrl(), _query.get('profile'));
  else if (_query.has('bundle')) _openFromUrl(_query.get('bundle'), _query.get('profile'));

  /** ?session=<id>: the bundle another window has open (#223), shared live with it. */
  async function _joinFromUrl(id, profileId) {
    const timer = createJoinTimer({ label: 'profile editor join' });
    timer.mark('page');
    try {
      _setStatus('Joining the bundle open in another window…');
      _useSession(await joinSession(id, { onRetry: (n, of) => _setStatus(joinRetryText(n, of)), timer }));
      _setStatus('Loading the bundle…');
      await _loadBundle(profileId);
      timer.mark('loaded');
      _setStatus(profileId && ![...profileSelect.options].some((o) => o.value === profileId) ? `Profile "${profileId}" is not in this bundle` : '');
      afterNextFrame().then(() => timer.finish('drawn'));
    } catch (err) { timer.finish('failed', err.message); _setError(`Could not open the bundle: ${err.message}`); }
  }

  function _download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  }


  renderIcons();
  _renderCanvas();
  if (!hosted) tidyToolbarSeparators($('header'));

  // ── what a host page uses (the workspace, #225) ─────────────────────────────
  return {
    /** Work on the host's session (it opens and closes it), and read its materials and profiles. */
    async useSession(s) {
      _flushRecord();
      _useSession(s);
      clearGuides();
      _clearEditor({ silent: true });   // another bundle: the host opens what it shows of it
      await _loadBundle();
    },
    /** Open a profile of the bundle, re-reading the materials and the profile list first; false when it stays. */
    async open(id) {
      if (!adapter) return false;
      if (id === currentId) return true;
      await _refreshLists();
      if (![...profileSelect.options].some((o) => o.value === id)) { _setError(`Profile "${id}" is not in this bundle`); return false; }
      profileSelect.value = id;
      return _openProfile(id);
    },
    current: () => currentId,
    /** The index of the selected layer or region (in the layer list), or null. */
    selected: () => selectedLayerIndex,
    /** Select a layer or region by its index (null: none), as a click on the drawing would. */
    select(index) {
      selectedLayerIndex = Number.isInteger(index) && index >= 0 && index < getLayers(layerList).length ? index : null;
      highlightRow(layerList, selectedLayerIndex);
      _renderCanvas();
    },
    /** The profile on screen as JSON, unsaved edits and all (null when none is open). */
    profileJson() {
      if (!currentId) return null;
      return buildJson({ layers: getLayers(layerList), originX, id: currentId, description: currentDesc, profileType, alignment, planWidth, ffl_m, height_limit_m, detail, lineweights });
    },
    materials: () => matMap,
    /** New profile, as the New button does: asks for its id, then shows it (hooks.onOpen). */
    create: () => newBtn.click(),
    redraw: () => _renderCanvas(),
    fit: () => _fit(),
    status: (msg, error = false) => (error ? _setError(msg) : _setStatus(msg)),
    // the host's Save, Undo and Redo (hooks.hostHistory, #233)
    /** Record the edit under way (one waiting for the changes to pause) as a step now. */
    flush: () => _flushRecord(),
    /** An edit is waiting to be recorded. */
    pending: () => _recordTimer !== null,
    canUndo: () => !!currentId && _history.canUndo,
    canRedo: () => !!currentId && _history.canRedo,
    undo: () => _undo(),
    redo: () => _redo(),
    /** The profile on screen differs from the one last saved (or was never saved). */
    dirty: () => !!currentId && _history.dirty,
    /** Save, as the Save button does; true when saved. */
    save: () => _save(),
  };
}
