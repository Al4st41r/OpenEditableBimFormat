/**
 * editor.js — Model editor orchestrator
 *
 * Wires UI, scene, bundle loading, and tool dispatch.
 * Each feature (storeys, grids, drawing) is handled by its own module.
 *
 * Storage backends:
 *   FsaAdapter    — FileSystemDirectoryHandle (Chrome/Edge, read/write to disk)
 *   MemoryAdapter — in-memory Map loaded from .oebfz or .oebf.zip (all browsers, save = .oebfz file)
 *   ServerAdapter — the private live copy on the server (?live); every write is stored as it is made
 */

import { IMPORTER } from '../appVersion.js';
import { RENDER_MODES } from '../scene/renderMode.js';
import { isMembrane } from '../membrane.js';
import { buildMaterialTreeItem } from './materialTreeItem.js';
import { initEditorScene } from './editorScene.js';
import { loadBundle }         from '../loader/loadBundle.js';
import { shapesForView, coursingOn, setCoursing, initCoursing, onCoursingChange } from '../scene/coursing.js';
import { buildThreeMesh, resetDepthBias } from '../scene/buildMesh.js';
import { applyOpacity } from '../scene/materialOpacity.js';
import { applyJunctionClipping, buildCustomJunctionMesh, buildJunctionDetailMeshes } from '../junction-renderer.js';
import { sweepOptionsFromElement } from '../geometry/sweep.js';
import { usesStackedProfile, buildStackedSlabMeshes } from '../geometry/slabProfile.js';
import { hasEdgeSlopes, roofFaces } from '../geometry/roofSlopes.js';
import { faceAlignedSlabProfileIds, isFaceAlignedSlabProfile, slabProfilePickerOptions, slabAxisOptions, withSlabProfile, withSlabAxis, axisFromAngle, angleOfAxis } from './slabProfileFields.js';
import {
  elementFieldSpecs, slabFieldSpecs, withMaterialOptions, withProfileMaterial, storeyFieldSpecs, parseFieldValue, applyFieldValue,
  pathSummary, storeyHeights, IFC_ELEMENT_TYPES, fieldValue, TOP_START, TOP_END, splitEndFields,
} from './entityFields.js';
import { ensureDetailMaterials } from '../detail/detailMaterials.js';
import { loadDetails, detailContext } from '../detail/loadDetails.js';
import { junctionPoint } from '../detail/junctionPosition.js';
import { detectJunctions, surveyJunctions, typeLabel, assignDetailToGroup, pathPolyline, surveyRoofFields } from '../detail/junctionSurvey.js';
import { surveySummary, addFoundLabel, distinctLevels, junctionsOfElement, formatDistance, createCycler } from './junctionSurveyView.js';
import { withStoreyGroups, loadStoreyGroups } from '../detail/levelResolver.js';
import { parsePath } from '../loader/loadPath.js';
import { refreshDetail, groupsForDetail } from './detailIntegration.js';
import { hostSession, joinSession, joinRetryText, sessionIdFromUrl, onRemoteChange, saveTarget, saveNote, SAVED_IN_WINDOWS } from '../store/session.js';
import { titleWithUnsaved, sessionUnsaved } from '../store/unsavedTitle.js';
import { createJoinTimer, afterNextFrame } from '../store/joinTiming.js';
import { MSG, ROLES, ROLE_PAGE, windowName, createPresence, openOrReuse } from '../store/windowLinks.js';
import { buildArrayGroup }    from '../array/arrayRenderer.js';
import { buildSymbolGeometries, symbolMaterials } from '../loader/loadSymbol.js';
import { buildGridLineSegments } from '../loader/loadGrid.js';
import { StoreyManager } from './storeyManager.js';
import { GridOverlayManager } from './gridOverlayManager.js';
import { STARTERS, starterFor } from './starters.js';
import { createJournal, journalled, pathOnlyRefresh } from './editJournal.js';
import { elementLabel, SHORTCUTS, shortcutFor, hasProfilePicker, profileOptions, elementMenuItems } from './editorUi.js';
import { showTreeMenu } from './treeMenu.js';
import { GuideManager } from './guideManager.js';
import { readEntity, writeEntity } from './bundleWriter.js';
import { WallTool } from './wallTool.js';
import { FloorTool } from './floorTool.js';
import { SpaceTool } from './spaceTool.js';
import { readSpaceInputs, deriveSpaces, SPACE_STATUS_TEXT } from '../spaces/bundleSpaces.js';
import { buildSpaceOverlay, setSpaceSelected, applySpaceVisibility, disposeSpaceOverlay, spaceLabelText } from '../spaces/spaceOverlay.js';
import { pickStack, nextPick, pickKey, isShown } from './pickStack.js';
import { nextSpaceId, nextSpaceName, newSpace, withSpaceRegistered, withSpaceUnregistered, spaceFieldSpecs, spaceFieldView, applySpaceField } from '../spaces/spaceModel.js';
import { DEFAULT_FRAME_PARAMS, uniquePrefix, buildFrame } from './frameGenerator.js';
import { openFramePanel, describeCounts } from './framePanel.js';
import { computeQuantities, readQuantityInputs } from '../quantities/quantities.js';
import { openQuantitiesPanel } from '../quantities/quantitiesPanel.js';
import { createDebouncedLatest } from '../quantities/debouncedLatest.js';
import { FramePreview } from './framePreview.js';
import { JunctionEditor } from './junctionEditor.js';
import { createPropsLayout } from './propsLayout.js';
import { DrawingTool } from './drawingTool.js';
import { PathEditTool } from './pathEditTool.js';
import { followSlabSlopes, createEditQueue } from './slabSlopes.js';
import { FsaAdapter, MemoryAdapter, ServerAdapter, liveCopyFor, liveRedirect, LIVE_ORIGIN, readJsonOr, readJsonSkippingMissing, newBundleFolder } from './storageAdapter.js';
import { ARCHIVE_ACCEPT } from '../loader/loadBundleZstd.js';
import { icon } from '../ui/icons.js';
import { materialLabel } from '../ui/materialNames.js';
import { mergeStoreyGroups, syncHierarchyStoreys, storeyGroupPaths } from '../detail/levelResolver.js';
import { buildOpeningOutline, isSlabOpening } from '../loader/loadOpening.js';
import { objectPlacement, buildObjectGroup, colourLookup, opacityLookup, isFreeObject } from '../loader/loadObject.js';
import { symbolParts } from '../loader/symbolParts.js';
import { cutOpenings, openingFaces } from '../geometry/openingCut.js';
import { nextObjectId, newObject, normaliseArray, placementProblems, instanceCount, withObjectRegistered, withObjectUnregistered, nextFreeObjectId, newFreeObject, freeObjectFieldSpecs, freeObjectFieldView, applyFreeObjectField, withFreePlacement, withObjectReparented, hierarchyHasNode } from './objectModel.js';
import { ObjectMoveTool } from './objectMoveTool.js';
import {
  assembliesOf, parentAssembly, assemblyTree, leafParts, createProblem, addProblem, newAssembly, nextAssemblyId,
  withAssemblyCreated, withPartsAdded, withPartRemoved, withIdUnlisted, withAssemblyDissolved, withAssemblyField,
} from './assemblyModel.js';
import { renderAssemblyTree } from './assemblyTree.js';
import { ASSEMBLY_CLASSES, NONE, assemblyFieldSpecs, assemblyFieldView } from './assemblyFields.js';
import { predefinedTypes } from '../ifc/predefinedTypes.js';
import {
  openingFieldSpecs, slabOpeningFieldSpecs, nextOpeningId, newOpening, openingProblems, openingsOf, overlappingOpenings,
  withOpeningRegistered, withOpeningUnregistered,
  nextSlabOpeningId, newSlabOpening, closedOutlinePath, slabOpeningProblems,
} from './openingModel.js';
import {
  JUNCTION_RULES, nextJunctionId, axisChoices, isTurnedGrid, meetingAxis, validateNewJunction, buildJunction, withJunctionRegistered,
} from './junctionModel.js';
import { intersectAxes, axesProblem, describeAxis } from '../grid/gridAxis.js';
import { createNewBundle } from './newBundle.js';
import { openLibraryBrowser, setAdapter as setLibraryAdapter } from './libraryBrowser.js';
import { setUnit, getUnit, toDisplay, fromDisplay, unitLabel } from './units.js';
import { moveNode } from './pathNodes.js';
import { snapPoint } from '../snap/snapEngine.js';
import { loadSettings, saveSettings, enabledKinds, TOGGLE_KINDS, KIND_LABELS, ANGLE_STEPS } from '../snap/snapSettings.js';
import { buildPlanSnapScene, setPathSegmentLength, setPathNodeWithFollowers } from './planSnap.js';
import { parseDimension } from '../snap/dimension.js';
import { withUnsetMaterial, withOpacityPercent, opacityPercent, normaliseColour } from './materialForm.js';
import { saveMaterialEdit } from '../detail-editor/detailStore.js';
import { elementMaterialIds } from './elementMaterials.js';
import { buildMaterialOpacityInput } from './materialOpacityInput.js';
import { askNewMaterial } from '../detail-editor/newMaterial.js';
import { importIfcText } from '../ifc/ifcImporter.js';
import { mergeMaterials } from '../ifc/ifcClassifications.js';
import { exportBundleToIfc } from '../ifc/ifcExporter.js';
import { ask, askForm, confirmDialog, notify, idValidator } from '../ui/dialog.js';
import { showImportReport, duplicatesText } from './importReportView.js';
import { tidyToolbarSeparators } from '../ui/toolbar.js';
import { noteSmallScreen } from '../ui/smallScreen.js';
import { enableTreeKeyboard } from '../ui/treeKeys.js';
import { showBusy, setBusy, hideBusy, showError } from '../ui/notice.js';
import { renderIcons } from '../ui/icons.js';
import * as THREE from 'three';
import { resolveTopAttach } from '../geometry/topAttach.js';
import { loadMapping } from '../ifc/ifcPsets.js';
import { groupProperties, propertyText } from './propertyGroups.js';


// ── DOM refs ─────────────────────────────────────────────────────────────────
const canvas      = document.getElementById('canvas');
const statusBar   = document.getElementById('status-bar');
// The properties panel: Properties, Element and Model tabs with folding sections, as the workspace's detail panel (#270)
const props = createPropsLayout({
  tabsRoot: document.getElementById('props-tabs'),
  content:  document.getElementById('props-content'),
  model:    document.getElementById('props-model'),
});
const treeFilename = document.getElementById('scene-tree-filename');
const treeVersion  = document.getElementById('scene-tree-version');
const openBtn     = document.getElementById('open-btn');
const saveBtn     = document.getElementById('save-btn');
const view3dBtn         = document.getElementById('view-3d');
const viewPlanBtn       = document.getElementById('view-plan');
const renderSolidBtn      = document.getElementById('render-solid');
const renderLinesBtn      = document.getElementById('render-lines');
const renderSolidEdgesBtn = document.getElementById('render-solid-edges');
const xrayBtn             = document.getElementById('xray-toggle');
const unitsSelect = document.getElementById('units-select');

// ── Welcome dialogue ──────────────────────────────────────────────────────────
function _dismissWelcome() {
  document.getElementById('welcome-overlay').classList.add('hidden');
}

// ── Version footer ────────────────────────────────────────────────────────────
/* global __APP_VERSION__ */
treeVersion.textContent = `v${__APP_VERSION__}`;

function _setBundleOpen(name) {
  treeFilename.textContent = name;
  statusBar.textContent = `Opened ${name}`;
  // what Save does with this kind of bundle, as the workspace says it (#229): never "Folder open" without a folder
  document.getElementById('status-mode').textContent = saveNote(adapter?.type);
  // a bundle in memory can become a folder (Chromium browsers only)
  document.getElementById('save-folder-btn').hidden = !(adapter?.type === 'memory' && window.showDirectoryPicker);
}

// ── Scene ────────────────────────────────────────────────────────────────────
const editorScene = initEditorScene(canvas);

// ── Storey manager ────────────────────────────────────────────────────────────
const storeyManager = new StoreyManager(
  editorScene.overlayGroup,
  document.getElementById('storeys-list'),
  (z) => editorScene.setStoreyZ(z),
);
storeyManager.onVisibilityChange = () => _applySpaceVisibility();   // a hidden storey hides its spaces (#302)

// A storey edit is registered in model.json at once (the list, and the hierarchy when there is one, which the resolvers read),
// so a reopened bundle keeps the new storey and its height.
storeyManager.onWritten = async () => {
  if (!adapter) return;
  try {
    await _updateModelJson((m) => {
      const all = storeyManager.getAll();
      const next = { ...m, storeys: all.map(s => s.id) };   // registered now, so a reload sees a storey made a moment ago
      if (m.hierarchy) next.hierarchy = syncHierarchyStoreys(m.hierarchy, all.map(s => ({ id: s.id, name: s.name, z_m: s.z_m })));
      return next;
    });
  } catch (e) { _reportError(`The storey was not registered in model.json: ${e.message}`); }
};
// A storey file is read and written in turn with the other edits of model.json and the group files (#380).
storeyManager.queue = (fn) => _editModelJson(fn);

document.getElementById('add-storey-btn').addEventListener('click', () => {
  if (!adapter) return;   // no bundle yet: the button is disabled until one has loaded
  journal.track(storeyManager.createStorey());   // the group file and model.json are one undo step (#230)
});

// ── In-memory model state ─────────────────────────────────────────────────────
// Tracks entity IDs created this session
const _modelState = {
  elements: [], slabs: [], junctions: [], arrays: [],
  grids: [], paths: [], groups: [], storeys: [],
};

// ── Grid manager ──────────────────────────────────────────────────────────────
const gridManager = new GridOverlayManager(
  editorScene.overlayGroup,
  document.getElementById('grids-list'),
  (gridId) => {
    if (!_modelState.grids.includes(gridId)) _modelState.grids.push(gridId);
    _queueModelSync();
  },
);

editorScene.onBeforeRender((view) => gridManager.placeLines(view));   // axis lines under the ground slab in 3D (#173)
document.getElementById('add-gridset-btn').addEventListener('click', () => journal.track(gridManager.addGrid()));
{
  const planesBtn = document.getElementById('grid-planes-btn');
  const showPlanesState = () => { planesBtn.style.opacity = gridManager.planesVisible ? '1' : '0.4'; };
  planesBtn.addEventListener('click', (e) => { e.stopPropagation(); gridManager.setPlanesVisible(!gridManager.planesVisible); showPlanesState(); });
  showPlanesState();
}

// A junction places its detail at grid axes; renaming or removing one of them would break that.
gridManager.isAxisUsed = (gridId, axisId) =>
  (_bundleCtx?.junctions ?? []).some(j => j.location?.grid_id === gridId && (j.location.axes ?? []).includes(axisId));

document.getElementById('add-grid-btn').addEventListener('click', () => {
  journal.track(gridManager.addAxisNumeric());
});

// ── Guide manager ─────────────────────────────────────────────────────────────
const guideManager = new GuideManager(
  editorScene.overlayGroup,
  document.getElementById('guides-list'),
  (pathId) => {
    if (!_modelState.paths.includes(pathId)) _modelState.paths.push(pathId);
    _queueModelSync();
  },
  (pathId) => {
    const i = _modelState.paths.indexOf(pathId);
    if (i >= 0) _modelState.paths.splice(i, 1);
  },
);
guideManager.updateModel = (change) => _updateModelJson(change);

// ── State ────────────────────────────────────────────────────────────────────
let adapter = null;

// ── Undo and redo: a journal of file writes, one step per user gesture (editJournal.js) ──
const journal = createJournal();
let _loading = false;       // a bundle is being read: its bookkeeping writes are not edits
let _restoring = false;     // an undo or redo is in progress
for (const type of ['pointerdown', 'keydown', 'change']) document.addEventListener(type, () => journal.begin(), true);
/** Use a storage adapter for the bundle, with its writes journalled. */
function _useAdapter(inner) { return _useSession(hostSession(inner)); }

// ── The shared bundle (#223): this window's edits go into a store shared live with the other windows on the bundle ──
/** @type {import('../store/session.js').Session|null} */
let session = null;
let _offRemote = () => {};
let _offSessionUi = () => {};
let _offFocus = () => {};
let _offShow = () => {};
/** The other windows on the session, by role (#226): is a workspace open on this bundle? */
let _presence = null;
/** Work on a session's bundle: the store is the adapter, with this window's writes journalled for undo. */
function _useSession(s) {
  _offRemote(); _offSessionUi(); _offFocus(); _offShow();
  _presence?.close();
  session?.close();
  session = s;
  adapter = journalled(s.adapter, journal);
  _offRemote = onRemoteChange(s.store, (paths) => _onRemoteEdits(paths));
  _offSessionUi = s.store.onChange((change) => { _syncJournalUi(); _scheduleQtyRefresh(); _scheduleSpaceRedraw(change?.paths); });
  // a detail editor or the review page on this bundle asks to show a junction here
  _offFocus = s.sync.on(MSG.FOCUS_JUNCTION, ({ junctionId } = {}) => { if (junctionId) { window.focus(); _focusJunction(junctionId); } });
  // the workspace's Show in model on a profile (#226)
  _offShow = s.sync.on(MSG.MODEL_SHOW, ({ kind, id } = {}) => {
    if (kind !== 'profile' || !id) return;
    window.focus();
    const count = _showProfileInModel(id);
    s.sync.send(MSG.MODEL_SHOWN, { kind, id, count });
  });
  // named after the session, so the workspace's Show in model finds this window instead of opening another
  try { window.name = windowName(ROLES.MODEL, s.id); } catch { /* optional */ }
  _presence = createPresence(s.sync, ROLES.MODEL);
  return adapter;
}
let activeProfileMap = {}; // materialId → material data
let wallTool = null;
let floorTool = null;
let guideTool = null;
let activeTool = null;
let junctionEditor = null;
/** What the detail refresh needs from the last loaded bundle. */
let _bundleCtx = null; // { junctions, grids, libraryMaterials, detailMatMap, details }
let pathEditTool = null;
let _pendingGuideName = null;
/** The element id currently selected in the elements tree. */
let _selectedElementId = null;
let _selectedAssemblyId = null;     // an assembly picked in the scene tree (#357)
const _picked = new Set();          // parts picked together with Ctrl+click, for an assembly (#357)
let _selectedFreeObjectId = null;   // a free-standing object picked in the scene tree or the view (#316, #350)
/** Prevents _onPathNodeSelected from firing during programmatic pathEditTool.deactivate(). */
let _suppressNodeSelectedCallback = false;
/** elementId → { pathData, profileId, description } */
const _elementRegistry = new Map();
/** Monotonic counter — guards against stale async renders in _reRenderElement */
let _renderGen = 0;

// ── Hidden file input for .oebfz loading (all browsers) ───────────────────────
const _fileInput = document.createElement('input');
_fileInput.type   = 'file';
_fileInput.accept = ARCHIVE_ACCEPT;
_fileInput.style.display = 'none';
document.body.appendChild(_fileInput);

_fileInput.addEventListener('change', async () => {
  const file = _fileInput.files[0];
  if (!file) return;
  statusBar.textContent = 'Loading…';
  try {
    _useAdapter(await MemoryAdapter.fromFile(file));
    await _loadAndRenderBundle(adapter);
    _enableEditorTools();
    _setBundleOpen(adapter.name);
    saveBtn.disabled = false;
  } catch (e) {
    _reportError(`Error: ${e.message}`);
  }
  _fileInput.value = '';
});

// ── Hidden file input for IFC import ─────────────────────────────────────────
const _ifcInput = document.createElement('input');
_ifcInput.type   = 'file';
_ifcInput.accept = '.ifc';
_ifcInput.style.display = 'none';
document.body.appendChild(_ifcInput);

_ifcInput.addEventListener('change', async () => {
  const file = _ifcInput.files[0];
  if (!file || !adapter) return;
  statusBar.textContent = 'Importing IFC…';
  // model.json is written here with the imported storeys: the automatic sync would rebuild the storey list from the
  // storey manager, which does not know them until the reload (#299)
  const wasHeld = _modelSyncHeld;
  _modelSyncHeld = true;
  try {
    const text = await file.text();
    const { elementIds, slabIds, openingIds, objectIds = [], spaceIds = [], groupIds = [], storeys = [], materials, report, warnings = [], georeference = null, hierarchy } = await importIfcText(text, adapter, { sourceFile: file.name });

    // Merge imported materials into library
    if (materials.length > 0) {
      const lib = await readJsonOr(adapter, 'materials/library.json', { materials: [] });   // only absent means new
      if (!Array.isArray(lib.materials)) lib.materials = [];
      mergeMaterials(lib.materials, materials);
      await adapter.writeJson('materials/library.json', lib);
    }

    // Record the importer and its version in the manifest, so the bundle says which build made it
    try {
      const manifest = await adapter.readJson('manifest.json');
      await adapter.writeJson('manifest.json', { ...manifest, importer: { ...IMPORTER } });
    } catch { /* no readable manifest: leave it */ }

    // Update model.json
    await _updateModelJson((model) => {
      model.elements = [...new Set([...(model.elements ?? []), ...elementIds])];
      model.slabs    = [...new Set([...(model.slabs    ?? []), ...slabIds])];
      if (openingIds.length) model.openings = [...new Set([...(model.openings ?? []), ...openingIds])];   // #181
      if (objectIds.length) model.objects = [...new Set([...(model.objects ?? []), ...objectIds])];   // doors, windows and other objects (#189)
      // map conversion, projected CRS and site reference: the bundle's own is kept (#360)
      if (georeference && !model.georeference) model.georeference = georeference;
      if (groupIds.length) model.groups = [...new Set([...(model.groups ?? []), ...groupIds])];   // IFC assemblies as groups (#324)
      if (spaceIds?.length) model.spaces = [...new Set([...(model.spaces ?? []), ...spaceIds])];   // IfcSpace as Space (#302)
      if (storeys.length) {   // the file's storeys (#299), merged with the bundle's in level order as _applyFrame does
        const existing = storeyManager.getAll().map((s) => ({ id: s.id, name: s.name, z_m: s.z_m }));
        const zOf = new Map([...existing, ...storeys].map((s) => [s.id, s.z_m]));
        const ids = [...new Set([...(model.storeys ?? existing.map((s) => s.id)), ...storeys.map((s) => s.id)])];
        model.storeys = ids.map((id, i) => ({ id, i })).sort((a, b) => (zOf.get(a.id) ?? 0) - (zOf.get(b.id) ?? 0) || a.i - b.i).map((s) => s.id);
        if (model.hierarchy) model.hierarchy = syncHierarchyStoreys(model.hierarchy, [...existing, ...storeys]);
      }
      return model;
    }, { hierarchy, elements: [], slabs: [], objects: [], arrays: [], junctions: [] });

    // Update _modelState
    for (const id of elementIds) if (!_modelState.elements.includes(id)) _modelState.elements.push(id);
    for (const id of slabIds)    if (!_modelState.slabs.includes(id))    _modelState.slabs.push(id);
    for (const id of groupIds)   if (!_modelState.groups.includes(id))   _modelState.groups.push(id);

    await _loadAndRenderBundle(adapter);
    _modelSyncHeld = wasHeld;   // the storey manager has the new storeys now
    const imported = `Imported ${elementIds.length} elements, ${slabIds.length} slabs${openingIds.length ? `, ${openingIds.length} openings` : ''}${objectIds.length ? `, ${objectIds.length} object${objectIds.length === 1 ? '' : 's'}` : ''}${spaceIds.length ? `, ${spaceIds.length} space${spaceIds.length === 1 ? '' : 's'}` : ''}${storeys.length ? `, ${storeys.length} storey${storeys.length === 1 ? '' : 's'}` : ''} from ${file.name}${report?.totals?.skipped > 0 ? `; ${report.totals.skipped} skipped` : ''}${duplicatesText(report)}`;
    statusBar.textContent = imported;
    if (report) await showImportReport(report, warnings);   // the table per IFC class and the warnings (#317)
    // Offer the junction survey when walls came in (#129): review the distinct junctions, then model their details
    const imports = new Set(elementIds);
    const walls = (await _surveyInputs()).elements.filter((e) => imports.has(e.id) && /^IfcWall/.test(e.ifc_type ?? '')).length;
    if (walls > 0) {
      await _openJunctionSurvey();
      statusBar.textContent = `${imported}. Junction survey: review where the ${walls === 1 ? 'imported wall meets the others' : `${walls} imported walls meet`}, then model a detail for each type.`;
    }
  } catch (e) {
    _reportError(`IFC import error: ${e.message}`);
  } finally {
    _modelSyncHeld = wasHeld;
  }
  _ifcInput.value = '';
});

// ── Library browser ───────────────────────────────────────────────────────────
document.getElementById('lib-btn').addEventListener('click', () => {
  openLibraryBrowser({
    onMaterialImported: (mat) => {
      activeProfileMap[mat.id] = mat;
      _addMaterialToTree(mat);
    },
  });
});

// ── IFC import / export ────────────────────────────────────────────────────
document.getElementById('ifc-btn').addEventListener('click', () => {
  _showIfcMenu();
});

function _showIfcMenu() {
  document.getElementById('_ifc-menu')?.remove();

  const menu = document.createElement('div');
  menu.id = '_ifc-menu';
  menu.style.cssText = [
    'position:fixed', 'top:36px', 'z-index:1000',
    'background:#2a2a2a', 'border:1px solid #555', 'border-radius:4px',
    'padding:4px 0', 'min-width:200px', 'box-shadow:0 4px 12px rgba(0,0,0,0.5)',
  ].join(';');

  // Position below the IFC button
  const ifcBtn = document.getElementById('ifc-btn');
  const rect = ifcBtn.getBoundingClientRect();
  menu.style.left = rect.left + 'px';

  function _menuItem(label, onclick) {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.style.cssText = [
      'display:block', 'width:100%', 'text-align:left',
      'padding:6px 14px', 'background:none', 'border:none',
      'color:#ddd', 'cursor:pointer', 'font-size:12px',
    ].join(';');
    btn.addEventListener('mouseenter', () => { btn.style.background = '#3a3a3a'; });
    btn.addEventListener('mouseleave', () => { btn.style.background = 'none'; });
    btn.addEventListener('click', () => { menu.remove(); onclick(); });
    return btn;
  }

  menu.appendChild(_menuItem('Import IFC…', () => {
    if (!adapter) { statusBar.textContent = 'Open a bundle first.'; return; }
    _ifcInput.click();
  }));

  // parts per piece: a wall of several pieces as an IfcWall with one IfcBuildingElementPart per piece (#202)
  const exportIfc = async (partsPerPiece, target = 'generic') => {
    if (!adapter) { statusBar.textContent = 'Open a bundle first.'; return; }
    statusBar.textContent = 'Exporting IFC…';
    try {
      const ifcText = await exportBundleToIfc(adapter, { partsPerPiece, target });
      let manifest = { project_name: 'model' };
      try { manifest = await adapter.readJson('manifest.json'); } catch { /* ok */ }
      const filename = (manifest.project_name || 'model').replace(/[^a-z0-9_-]/gi, '_') + (target === 'archicad' ? '-archicad' : '') + '.ifc';
      const blob = new Blob([ifcText], { type: 'application/x-step' });
      const url  = URL.createObjectURL(blob);
      const a    = document.createElement('a');
      a.href = url; a.download = filename; a.click();
      URL.revokeObjectURL(url);
      statusBar.textContent = `Exported ${filename}`;
    } catch (e) {
      _reportError(`IFC export error: ${e.message}`);
    }
  };
  menu.appendChild(_menuItem('Survey junctions…', () => {
    if (!adapter) { statusBar.textContent = 'Open a bundle first.'; return; }
    _openJunctionSurvey();
  }));
  menu.appendChild(_menuItem('Export IFC', () => exportIfc(false)));
  menu.appendChild(_menuItem('Export IFC (parts per piece)', () => exportIfc(true)));
  menu.appendChild(_menuItem('Export IFC for Archicad', () => exportIfc(false, 'archicad')));

  document.body.appendChild(menu);

  setTimeout(() => {
    document.addEventListener('click', function _close(e) {
      if (!menu.contains(e.target)) {
        menu.remove();
        document.removeEventListener('click', _close);
      }
    });
  }, 0);
}

// ── View toggle ───────────────────────────────────────────────────────────────
// each switch frames the model in the view switched to (#159); the 3D view keeps its angle
view3dBtn.addEventListener('click', () => {
  editorScene.setPlanView(false);
  editorScene.fitView({ plan: false, keepDirection: true });
  view3dBtn.classList.add('active');
  viewPlanBtn.classList.remove('active');
});

viewPlanBtn.addEventListener('click', () => {
  editorScene.setPlanView(true);
  editorScene.fitView({ plan: true });
  viewPlanBtn.classList.add('active');
  view3dBtn.classList.remove('active');
});

// ── Render mode buttons ───────────────────────────────────────────────────────
function _setRenderMode(mode) {
  editorScene.setRenderMode(mode);
  if (_selectedElementId) _setElementEdgeHighlight(_selectedElementId, true);
  _syncGroupHighlight();
  renderSolidBtn     .classList.toggle('active', mode === 'solid');
  renderLinesBtn     .classList.toggle('active', mode === 'lines');
  renderSolidEdgesBtn.classList.toggle('active', mode === 'solid+edges');
  localStorage.setItem('oebf-render-mode', mode);
}

const _validModes = RENDER_MODES;
const _storedMode = localStorage.getItem('oebf-render-mode');
_setRenderMode(_validModes.includes(_storedMode) ? _storedMode : 'solid+edges');

renderSolidBtn     .addEventListener('click', () => _setRenderMode('solid'));
renderLinesBtn     .addEventListener('click', () => _setRenderMode('lines'));
renderSolidEdgesBtn.addEventListener('click', () => _setRenderMode('solid+edges'));

// X-ray (#172): objects inside walls (ties, doors with no opening) shown through them; off by default, kept per browser
function _setXray(on) {
  editorScene.setXray(on);
  xrayBtn.classList.toggle('active', on);
  xrayBtn.setAttribute('aria-pressed', String(on));
  try { localStorage.setItem('oebf-xray', on ? '1' : '0'); } catch { /* storage blocked: not remembered */ }
}
let _storedXray = null;
try { _storedXray = localStorage.getItem('oebf-xray'); } catch { /* storage blocked */ }
_setXray(_storedXray === '1');
xrayBtn.addEventListener('click', () => _setXray(!editorScene.getXray()));

// Coursing in the building views (#201): off by default (plain layers); `?courses=1` starts it on
const coursesBtn = document.getElementById('courses-toggle');
initCoursing();
function _syncCoursesBtn() {
  coursesBtn.classList.toggle('active', coursingOn());
  coursesBtn.setAttribute('aria-pressed', String(coursingOn()));
}
_syncCoursesBtn();
coursesBtn.addEventListener('click', () => setCoursing(!coursingOn()));
onCoursingChange(() => {
  _syncCoursesBtn();
  if (!adapter) return;
  statusBar.textContent = coursingOn() ? 'Drawing coursing…' : 'Drawing plain layers…';
  _reloadKeepingView().catch((err) => console.warn('[OEBF] coursing reload failed:', err));
});

// ── Units selector ────────────────────────────────────────────────────────────
unitsSelect.addEventListener('change', () => {
  setUnit(unitsSelect.value);
  localStorage.setItem('oebf-units', unitsSelect.value);
  storeyManager.refreshList();
  gridManager.refreshList();
});

const _storedUnit = localStorage.getItem('oebf-units');
if (_storedUnit === 'mm' || _storedUnit === 'm') {
  setUnit(_storedUnit);
  unitsSelect.value = _storedUnit;
}

// ── Open bundle ───────────────────────────────────────────────────────────────
const fsaSupported = typeof window.showDirectoryPicker === 'function';

openBtn.addEventListener('click', async () => {
  if (fsaSupported) {
    _showOpenMenu();
  } else {
    // Firefox and other non-FSA browsers: go straight to .oebfz file picker
    _fileInput.click();
  }
});

/** Ask for a project name; null if cancelled. */
function _askProjectName() {
  return ask('Project name', 'New project', { title: 'New project', ok: 'Create' });
}

document.getElementById('new-btn').addEventListener('click', async () => {
  const name = await _askProjectName();
  if (!name) return;
  _useAdapter(createNewBundle(name));
  await _loadAndRenderBundle(adapter);
  _enableEditorTools();
  saveBtn.disabled = false;
  _setBundleOpen(adapter.name);
});

document.getElementById('welcome-new').addEventListener('click', async () => {
  const name = await _askProjectName();
  if (!name) return;
  _dismissWelcome();
  _useAdapter(createNewBundle(name));
  await _loadAndRenderBundle(adapter);
  _enableEditorTools();
  saveBtn.disabled = false;
  _setBundleOpen(adapter.name);
});

document.getElementById('welcome-open').addEventListener('click', () => {
  _dismissWelcome();
  openBtn.click();
});

document.addEventListener('keydown', e => {
  const overlay = document.getElementById('welcome-overlay');
  if (overlay.classList.contains('hidden')) return;
  if (e.key === 'Enter') document.getElementById('welcome-new').click();
  if (e.key === 'Escape') _dismissWelcome();
});

function _showOpenMenu() {
  document.getElementById('_open-menu')?.remove();

  const menu = document.createElement('div');
  menu.id = '_open-menu';
  menu.style.cssText = [
    'position:fixed', 'top:36px', 'left:12px', 'z-index:1000',
    'background:#2a2a2a', 'border:1px solid #555', 'border-radius:4px',
    'padding:4px 0', 'min-width:240px', 'box-shadow:0 4px 12px rgba(0,0,0,0.5)',
  ].join(';');

  function _menuItem(label, onclick) {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.style.cssText = [
      'display:block', 'width:100%', 'text-align:left',
      'padding:6px 14px', 'background:none', 'border:none',
      'color:#ddd', 'cursor:pointer', 'font-size:12px',
    ].join(';');
    btn.addEventListener('mouseenter', () => { btn.style.background = '#3a3a3a'; });
    btn.addEventListener('mouseleave', () => { btn.style.background = 'none'; });
    btn.addEventListener('click', () => { menu.remove(); onclick(); });
    return btn;
  }

  menu.appendChild(_menuItem('Open .oebf folder (Chrome/Edge)', async () => {
    try {
      const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
      _useAdapter(new FsaAdapter(handle));
      statusBar.textContent = 'Loading…';
      await _loadAndRenderBundle(adapter);
      _enableEditorTools();
      _setBundleOpen(adapter.name);
      saveBtn.disabled = false;
    } catch (e) {
      if (e.name !== 'AbortError') _reportError(`Error: ${e.message}`);
    }
  }));

  menu.appendChild(_menuItem('Open .oebfz or .zip file (all browsers)', () => {
    _fileInput.click();
  }));

  document.body.appendChild(menu);

  setTimeout(() => {
    document.addEventListener('click', function _close(e) {
      if (!menu.contains(e.target)) {
        menu.remove();
        document.removeEventListener('click', _close);
      }
    });
  }, 0);
}

// ── Tool management ───────────────────────────────────────────────────────────
function _setActiveTool(tool, buttonEl) {
  if (activeTool && activeTool !== tool) activeTool.deactivate?.();
  activeTool = tool;
  document.querySelectorAll('#toolbar button[id^="tool-"]').forEach(b => b.classList.remove('active'));   // tools only: the view and render buttons show their own state
  if (buttonEl) buttonEl.classList.add('active');
  document.getElementById('snap-toggle')?.classList.toggle('active', _snapOn);   // a setting, not a tool

  // The Wall and Floor tools show the Model tab, with their default profiles, while they are on (#270)
  props.peek(tool && (tool === wallTool || tool === floorTool) ? 'model' : null);
}

// ── Guide and grid tool handlers ──────────────────────────────────────────────
document.getElementById('add-guide-btn').addEventListener('click', async () => {
  if (!adapter) return;
  const name = await ask('Guide name', 'Guide', { title: 'Add guide', ok: 'Place' });
  if (!name) return;
  _pendingGuideName = name;
  document.getElementById('tool-guide').click();
  statusBar.textContent = 'Click to place guide points. Double-click or Enter to finish.';
});

document.getElementById('add-height-guide-btn').addEventListener('click', () => { if (adapter) journal.track(_addHeightGuide()); });
async function _addHeightGuide() {
  const v = await askForm({
    title: 'Add height guide',
    ok: 'Add',
    fields: [
      { name: 'name', label: 'Name', value: 'Height guide', required: true },
      { name: 'z', label: `Height (${unitLabel()})`, type: 'number', value: '0', required: true },
    ],
  });
  if (!v) return;
  const name = v.name;
  const z_m = fromDisplay(Number(v.z));
  await guideManager.addZGuide(name, z_m);
  statusBar.textContent = `Height guide added: ${name}`;
}

document.getElementById('tool-guide').addEventListener('click', () => {
  if (!adapter) return;
  if (!guideTool) {
    guideTool = new DrawingTool(
      editorScene.scene,
      editorScene.getActiveCamera,
      editorScene.constructionPlane,
      canvas,
    );
    guideTool.snapFn = _planSnap;
    guideTool.onCommit = (points) => journal.track((async () => {
      const name = _pendingGuideName ?? 'guide';
      _pendingGuideName = null;
      await guideManager.addGuideFromPoints(points, name);   // registers its path (onGuideAdded)
      statusBar.textContent = `Guide added: ${name}`;
    })());
    guideTool.onCancel = () => { statusBar.textContent = 'Guide cancelled'; };
  }
  _setActiveTool(guideTool, document.getElementById('tool-guide'));
  guideTool.activate();
  statusBar.textContent = 'Guide tool: click to place points, double-click or Enter to finish';
});

document.getElementById('tool-grid').addEventListener('click', () => {
  if (!adapter) return;
  _setActiveTool(null, document.getElementById('tool-grid'));
  journal.track(gridManager.addAxisNumeric());   // as the tree's add button: one undo step (#230)
});

document.getElementById('tool-select').addEventListener('click', () => {
  if (_selectedElementId) _setElementEdgeHighlight(_selectedElementId, false);
  if (pathEditTool) pathEditTool.deactivate();
  _setActiveTool(null, document.getElementById('tool-select'));
});

document.getElementById('tool-path-edit').addEventListener('click', () => {
  if (!pathEditTool) return;
  _setActiveTool('path-edit', document.getElementById('tool-path-edit'));
  // Re-activate for currently selected element (if any)
  if (_selectedElementId && _elementRegistry.has(_selectedElementId)) {
    const reg = _elementRegistry.get(_selectedElementId);
    const pathId = reg.pathData?.id;
    if (pathId) pathEditTool.activate(pathId, reg.pathData, _selectedElementId);
  }
  statusBar.textContent = 'Path edit: drag a node to move, click a midpoint to insert, Delete to remove.';
});


document.getElementById('tool-wall').addEventListener('click', async () => {
  if (!wallTool) return;
  let created;
  try { created = await _ensureDefaultProfile(); }
  catch (e) { _reportError(`The default profile could not be made: ${e.message}`); return; }
  if (created) statusBar.textContent = 'Default profile created — edit it in the Details panel.';
  _setActiveTool(wallTool, document.getElementById('tool-wall'));
  wallTool.activate();
});

document.getElementById('tool-floor').addEventListener('click', async () => {
  if (!floorTool) return;
  let created;
  try { created = await _ensureDefaultProfile(); }
  catch (e) { _reportError(`The default profile could not be made: ${e.message}`); return; }
  if (created) statusBar.textContent = 'Default profile created — edit it in the Details panel.';
  _setActiveTool(floorTool, document.getElementById('tool-floor'));
  floorTool.activate();
});

// ── Grid frame generator (#104) ───────────────────────────────────────────────
// The panel floats over the 3D view with a live preview; Apply writes the frame's files and model.json, then reloads.
let _framePanel = null;
let _framePreview = null;
let _frameApplying = false;
/** The frame "tool": activating another tool cancels the panel. */
const frameTool = { deactivate: () => _closeFramePanel() };

function _closeFramePanel() {
  _framePanel?.close();
  _framePanel = null;
  _framePreview?.dispose();
  _framePreview = null;
}

/** Every id the bundle uses: what model.json lists, and the files in each entity folder. */
async function _bundleIds() {
  const model = await readJsonOr(adapter, 'model.json', {});
  const ids = new Set();
  for (const v of Object.values(model)) if (Array.isArray(v)) for (const id of v) if (typeof id === 'string') ids.add(id);
  for (const dir of ['elements', 'slabs', 'junctions', 'grids', 'paths', 'profiles', 'groups', 'objects', 'openings', 'arrays', 'details', 'symbols', 'spaces']) {
    for (const name of await adapter.listDir(dir)) ids.add(name.replace(/\.(json|svg)$/, ''));
  }
  for (const s of storeyManager.getAll()) ids.add(s.id);
  return ids;
}

document.getElementById('tool-frame').addEventListener('click', async () => {
  if (!adapter) return;
  if (_framePanel) { _framePanel.element.querySelector('input')?.focus(); return; }
  let existingIds;
  try {
    await _ensureUnsetMaterial();
    if (!activeProfileMap['mat-unset']) {
      const lib = await readJsonOr(adapter, 'materials/library.json', { materials: [] });
      for (const m of lib.materials ?? []) if (!activeProfileMap[m.id]) activeProfileMap[m.id] = m;
    }
    existingIds = await _bundleIds();
  } catch (e) { _reportError(`The frame generator could not read the bundle: ${e.message}`); return; }
  _setActiveTool(frameTool, document.getElementById('tool-frame'));
  const materials = Object.values(activeProfileMap)
    .map((m) => ({ id: m.id, name: materialLabel(m.id, activeProfileMap) }))
    .sort((a, b) => (a.id === 'mat-unset' ? -1 : b.id === 'mat-unset' ? 1 : a.name.localeCompare(b.name)));
  const initial = structuredClone(DEFAULT_FRAME_PARAMS);
  initial.prefix = uniquePrefix('frame', [...existingIds]);
  _framePreview = new FramePreview(editorScene.overlayGroup, () => editorScene.requestRender());
  _framePanel = openFramePanel({
    parent: document.getElementById('viewport'),
    materials,
    initial,
    units: { toDisplay, fromDisplay, label: unitLabel() },
    onChange: (params) => {
      try { _framePreview?.update(params); }
      catch (e) { statusBar.textContent = `The frame preview could not be drawn: ${e.message}`; }
    },
    onApply: (params) => _applyFrame(params),
    onCancel: () => {
      _framePanel = null;
      _closeFramePanel();
      _setActiveTool(null, document.getElementById('tool-select'));
      statusBar.textContent = 'Frame cancelled';
    },
  });
  statusBar.textContent = 'Grid frame: set the grid, levels and members, then Apply';
});

/**
 * Write a generated frame into the bundle: every entity and profile file, then model.json with the new ids merged
 * in and the new storeys in level order. The writes follow the Apply click, so they are one undo step.
 */
async function _applyFrame(params) {
  if (!adapter || _frameApplying) return;
  _frameApplying = true;
  // model.json is written here, once, with the new storeys: the automatic sync would rebuild the storey list from
  // the storey manager, which does not know them until the reload
  const wasHeld = _modelSyncHeld;
  _modelSyncHeld = true;
  try {
    await _modelQueue;   // what other actions are writing to model.json is in it before it is read here
    const model = await readJsonOr(adapter, 'model.json', {});
    const existingIds = await _bundleIds();
    const existingStoreys = storeyManager.getAll().map((s) => ({ id: s.id, name: s.name, z_m: s.z_m }));
    const result = buildFrame(params, { existingIds: [...existingIds], existingStoreys });
    for (const f of result.files) {
      if (f.data !== undefined) await writeEntity(adapter, f.path, f.data);
      else await adapter.writeRaw(f.path, f.text);
    }
    const ids = result.modelIds;
    const merged = (key) => [...new Set([...(model[key] ?? []), ...(ids[key] ?? [])])];
    const next = { ...model };
    for (const key of ['elements', 'slabs', 'junctions', 'grids', 'paths', 'groups']) {
      if ((ids[key] ?? []).length || model[key]) next[key] = merged(key);
    }
    // the storeys in level order: the ones the editor has, and the new ones at the levels their group files give
    const zOf = new Map(existingStoreys.map((s) => [s.id, s.z_m]));
    const newStoreys = [];
    for (const id of ids.storeys ?? []) {
      const g = result.files.find((f) => f.path === `groups/${id}.json`)?.data;
      zOf.set(id, g?.z_m ?? g?.elevation ?? 0);
      newStoreys.push({ id, name: g?.name ?? id, z_m: zOf.get(id) });
    }
    const storeyIds = [...new Set([...(model.storeys ?? existingStoreys.map((s) => s.id)), ...(ids.storeys ?? [])])];
    next.storeys = storeyIds.map((id, i) => ({ id, i })).sort((a, b) => (zOf.get(a.id) ?? 0) - (zOf.get(b.id) ?? 0) || a.i - b.i).map((s) => s.id);
    next.units = getUnit();
    if (model.hierarchy) next.hierarchy = syncHierarchyStoreys(model.hierarchy, [...existingStoreys, ...newStoreys]);
    await writeEntity(adapter, 'model.json', next);
    // the session's own lists keep the new ids if model.json is written again from them before the reload ends
    for (const key of ['elements', 'slabs', 'junctions', 'grids', 'paths', 'groups']) {
      for (const id of ids[key] ?? []) if (!_modelState[key].includes(id)) _modelState[key].push(id);
    }
    _framePanel?.close();
    _framePanel = null;
    _closeFramePanel();
    _setActiveTool(null, document.getElementById('tool-select'));
    await _reloadKeepingView();
    statusBar.textContent = `Frame generated: ${describeCounts(result.summary)}`;
  } catch (e) {
    _reportError(`The frame was not generated: ${e.message}`);
  } finally {
    _modelSyncHeld = wasHeld;
    _frameApplying = false;
    _syncJournalUi();
  }
}

// ── Quantities and embodied carbon (#117) ─────────────────────────────────────
// A read-only panel over the 3D view. It reads through the bundle store, so unsaved edits are counted; Refresh
// recomputes. Not a tool: drawing and selecting carry on while it is open.
let _qtyPanel = null;
const _qtyBtn = document.getElementById('tool-quantities');

function _closeQtyPanel() {
  _qtyAuto.cancel();
  _qtyPanel?.close();
  _qtyPanel = null;
  _qtyBtn.setAttribute('aria-pressed', 'false');
}

async function _computeQuantities() {
  return computeQuantities(await readQuantityInputs(adapter));
}

// Self-refresh (#235): every change to the shared bundle store (local edits, undo and redo, saves, remote windows)
// schedules one debounced recompute while the panel is open; a stale result is dropped.
const _qtyAuto = createDebouncedLatest({
  delay: 400,
  run: () => _computeQuantities(),
  onResult: (result) => { _qtyPanel?.update(result); },
  onBusy: (busy) => { _qtyPanel?.setBusy(busy); },
  onError: (e) => { _qtyPanel?.setBusy(false); statusBar.textContent = `The quantities could not be updated: ${e.message}`; },
});
function _scheduleQtyRefresh() { if (adapter && _qtyPanel) _qtyAuto.schedule(); }

async function _refreshQuantities() {
  if (!adapter || !_qtyPanel) return;
  _qtyAuto.cancel();   // a pending automatic run is superseded
  try {
    _qtyPanel.update(await _computeQuantities());
    statusBar.textContent = 'Quantities recomputed';
  } catch (e) { _reportError(`The quantities could not be worked out: ${e.message}`); }
}

_qtyBtn.addEventListener('click', async () => {
  if (!adapter) return;
  if (_qtyPanel) { _closeQtyPanel(); return; }
  let result;
  try { result = await _computeQuantities(); }
  catch (e) { _reportError(`The quantities could not be worked out: ${e.message}`); return; }
  if (_qtyPanel) return;   // a second click while reading
  _qtyPanel = openQuantitiesPanel({
    parent: document.getElementById('viewport'),
    result,
    name: adapter.name ?? 'bundle',
    onClose: () => { _qtyPanel = null; _qtyBtn.setAttribute('aria-pressed', 'false'); _qtyBtn.focus(); },
    onRefresh: () => _refreshQuantities(),
  });
  _qtyBtn.setAttribute('aria-pressed', 'true');
  statusBar.textContent = `Quantities: ${result.rows.length} material${result.rows.length === 1 ? '' : 's'}, `
    + `${Math.round(result.totals.carbonKg).toLocaleString('en-GB')} kgCO2e A1-A3`;
});

// ── Load and render bundle ────────────────────────────────────────────────────
/** An error the user should see: in the status bar, and in a banner that stays until dismissed. */
function _reportError(message) {
  statusBar.textContent = message;
  showError(message);
}

async function _loadAndRenderBundle(adapter, { keepView = false } = {}) {
  _loading = true;
  journal.setSuspended(true);         // what loading writes (registrations, defaults) is bookkeeping, not an edit
  if (!keepView && _framePanel) { _closeFramePanel(); _setActiveTool(null, document.getElementById('tool-select')); }   // a frame for another bundle
  if (!keepView) _closeQtyPanel();   // quantities of another bundle
  if (!keepView) {
    showBusy(document.getElementById('viewport'), `Opening ${adapter.name ?? 'bundle'}…`);
    await new Promise((r) => requestAnimationFrame(() => r()));   // let the veil paint before the heavy work
  }
  try { await _loadAndRenderBundleInner(adapter, keepView); }
  finally {
    hideBusy();
    if (!keepView) journal.clear();   // a newly opened bundle starts with nothing to undo
    journal.setSuspended(false);
    _loading = false;
    _syncJournalUi();
    editorScene.requestRender();
  }
}

async function _loadAndRenderBundleInner(adapter, keepView) {
  _dismissWelcome();
  // Clear existing model group
  editorScene.modelGroup.traverse(child => {
    if (child.geometry) child.geometry.dispose();
    if (child.material) child.material.dispose();
  });
  editorScene.modelGroup.clear();

  if (junctionEditor) junctionEditor.clear();

  // Reset session state for this bundle
  _selectedElementId = null;
  _elementRegistry.clear();
  _clearOpenings();
  _clearObjects();
  if (!keepView) _selectedSpaceId = null;   // an undo or a remote edit keeps the space selected
  if (!keepView) _selectedFreeObjectId = null;   // and the free-standing object (#350)
  if (!keepView) { _selectedAssemblyId = null; _openAssemblies.clear(); }   // and the assembly (#357)
  _picked.clear();
  resetDepthBias();   // ranks by order of appearance in this bundle, the same on every load
  _modelState.elements.length  = 0;
  _modelState.slabs.length     = 0;
  _modelState.junctions.length = 0;
  _modelState.arrays.length    = 0;
  _modelState.grids.length     = 0;
  _modelState.paths.length     = 0;
  _modelState.groups.length    = 0;
  _modelState.storeys.length   = 0;
  _ifcMapping = await loadMapping(adapter);   // absent: an empty mapping (#323)

  let bundleData;
  if (adapter.type === 'fsa') {
    bundleData = await loadBundle(null, { readJson: (p) => adapter.readJson(p) });   // through the store: unsaved edits included
  } else {
    bundleData = await _loadBundleFromAdapter(adapter);
  }
  const { meshes, junctions, arrays, grids, details = [], materials: libraryMaterials } = bundleData;
  setBusy(`Building ${meshes.length} meshes…`);

  for (const meshData of meshes) {
    editorScene.modelGroup.add(buildThreeMesh(meshData));
  }
  applyJunctionClipping(editorScene.modelGroup, junctions);

  const matMap = new Map();
  for (const meshData of meshes) {
    if (meshData.materialId && !matMap.has(meshData.materialId)) {
      matMap.set(meshData.materialId, applyOpacity(new THREE.MeshStandardMaterial({
        color:               new THREE.Color(meshData.colour ?? '#888888'),
        roughness:           0.8,
        metalness:           0.0,
        side:                THREE.DoubleSide,
        polygonOffset:       true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits:  1,
      }), meshData.opacity));
    }
  }
  for (const junction of junctions) {
    if (junction.rule === 'custom' && junction.geomData) {
      editorScene.modelGroup.add(buildCustomJunctionMesh(junction.geomData, matMap));
    }
  }
  const detailMatMap = new Map(); // own map: pulled forward so faces flush against a wall do not z-fight
  ensureDetailMaterials(detailMatMap, junctions, libraryMaterials, _makeDetailMaterial);
  for (const group of buildJunctionDetailMeshes(junctions, detailMatMap)) editorScene.modelGroup.add(group);
  _bundleCtx = { junctions, grids, libraryMaterials, detailMatMap, details };
  for (const { arrayDef, pathPoints, symbolDef } of arrays) {
    try {
      const symMat = symbolMaterials(symbolDef, libraryMaterials);
      const sourceGeoms = buildSymbolGeometries(symbolDef, symMat);
      editorScene.modelGroup.add(buildArrayGroup(arrayDef, pathPoints, sourceGeoms));
    } catch { /* skip */ }
  }
  for (const grid of grids) {
    const { positions } = buildGridLineSegments(grid);
    if (!positions.length) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const lines = new THREE.LineSegments(
      geo, new THREE.LineBasicMaterial({ color: 0x555555, opacity: 0.5, transparent: true })
    );
    lines.userData.gridId = grid.id;
    editorScene.modelGroup.add(lines);
  }

  // Apply current render mode to all just-loaded meshes (edges hidden by
  // default in buildThreeMesh; setRenderMode makes them visible if needed)
  editorScene.setRenderMode(editorScene.getRenderMode());

  // Load storeys and grids from model.json
  // only a missing model.json is a new or minimal bundle: a failed read stops the load rather than show (and later
  // write back) a model with no storeys or grids (#141)
  const model = await readJsonOr(adapter, 'model.json', {});

  // Load units setting from model
  if (model.units === 'mm' || model.units === 'm') {
    setUnit(model.units);
    unitsSelect.value = model.units;
  }

  // Load storeys
  storeyManager.setAdapter(adapter);
  setLibraryAdapter(adapter);
  // Only a missing group file is skipped. Any other failure stops the load, as a failed model.json read does: the
  // storey would otherwise be left out here and its id dropped by the next model.json sync (#171).
  const storeyGroups = await readJsonSkippingMissing(adapter, storeyGroupPaths(model));
  try {
    // Bundles that describe their levels in model.hierarchy (the examples) have no group files: take them from there.
    storeyManager.loadFromBundle(mergeStoreyGroups(model, storeyGroups));
  } catch { /* ignore */ }

  // Load reference grids
  gridManager.setAdapter(adapter);
  try {
    const gridIds = model.grids ?? [];
    const gridEntities = [];
    for (const id of gridIds) {
      try { gridEntities.push(await readEntity(adapter, `grids/${id}.json`)); }
      catch { /* skip */ }
    }
    gridManager.loadFromBundle(gridEntities);
  } catch { /* ignore */ }

  // Load guide paths
  guideManager.setAdapter(adapter);
  try {
    const guidePaths = [];
    for (const pathId of (model.paths ?? [])) {
      try {
        const path = await readEntity(adapter, `paths/${pathId}.json`);
        if (path.guide) guidePaths.push(path);
      } catch { /* skip */ }
    }
    guideManager.loadFromBundle(guidePaths);
  } catch { /* ignore */ }

  // Load materials map
  activeProfileMap = {};
  document.getElementById('materials-list').innerHTML = '';
  try {
    const matsData = await readEntity(adapter, 'materials/library.json');
    for (const m of (matsData.materials ?? [])) {
      activeProfileMap[m.id] = m;
      _addMaterialToTree(m);
    }
  } catch { /* ignore — bundle may have no materials */ }

  // Populate profile dropdowns
  const wallSel = document.getElementById('default-wall-profile');
  const slabSel = document.getElementById('default-slab-profile');
  wallSel.innerHTML = '';
  _resetSlabProfileList(slabSel);
  document.getElementById('details-list').innerHTML = '';
  document.getElementById('subassemblies-list').innerHTML = '';
  for (const d of details) _addDetailToTree(d.id);
  try {
    const profileNames = await adapter.listDir('profiles');
    for (const name of profileNames) {
      if (!name.endsWith('.json')) continue;
      const id = name.replace('.json', '');
      const data = await readEntity(adapter, `profiles/${id}.json`);
      if (data.detail) { _addSubassemblyToTree(id); continue; }
      const opt = document.createElement('option');
      opt.value = id; opt.textContent = id;
      wallSel.appendChild(opt);
      _offerSlabProfile(slabSel, { ...data, id });
    }
  } catch { /* no profiles dir */ }

  // Populate elements-list from loaded bundle
  document.getElementById('elements-list').innerHTML = '';
  for (const elementId of (model.elements ?? [])) {
    try {
      const el   = await readEntity(adapter, `elements/${elementId}.json`);
      const path = await readEntity(adapter, `paths/${el.path_id}.json`);
      _elementRegistry.set(elementId, { pathData: path, profileId: el.profile_id, description: el.description ?? 'Wall', kind: 'element', sweep: sweepOptionsFromElement(el) });
      _addElementToTree(elementId, 'Wall');
    } catch { /* skip missing */ }
  }
  for (const slabId of (model.slabs ?? [])) {
    try {
      const slab = await readEntity(adapter, `slabs/${slabId}.json`);
      const path = await readEntity(adapter, `paths/${slab.boundary_path_id}.json`);
      _elementRegistry.set(slabId, { pathData: path, profileId: slab.profile_id, description: slab.description ?? 'Slab', kind: 'slab' });
      _addElementToTree(slabId, 'Slab');
    } catch { /* skip missing */ }
  }

  await _loadOpenings(model);
  _cutOpenings();
  await _loadObjects(model);
  await _loadAssemblies(model);
  await _redrawSpaces();
  _populateJunctionList();

  // Create wall tool bound to this bundle
  wallTool = new WallTool({
    snapFn:            _planSnap,
    scene:             editorScene.scene,
    getCamera:         editorScene.getActiveCamera,
    constructionPlane: editorScene.constructionPlane,
    canvas,
    modelGroup:        editorScene.modelGroup,
    adapter,
    getDefaultProfile: () => document.getElementById('default-wall-profile').value,
    getStoreyZ:        () => storeyManager.getActive()?.z_m ?? 0,
    getStoreyId:       () => storeyManager.getActive()?.id ?? null,
    readProfile:       (path) => readEntity(adapter, path),
    matMap:            activeProfileMap,
    track:             (p) => journal.track(p),   // the path, the element and model.json are one undo step (#230)
    onElementCreated:  (info) => {
      _modelState.elements.push(info.id);
      _modelState.paths.push(info.pathId);
      _queueModelSync();
      if (junctionEditor) junctionEditor.addElement(info.id, info.pathData);
      _elementRegistry.set(info.id, { pathData: info.pathData, profileId: info.profileId, description: 'Wall', kind: 'element', sweep: sweepOptionsFromElement({}) });
      _addElementToTree(info.id, 'Wall');
      _selectElement(info.id);
      editorScene.setRenderMode(editorScene.getRenderMode());
    },
  });

  // Create floor tool bound to this bundle
  floorTool = new FloorTool({
    snapFn:              _planSnap,
    scene:               editorScene.scene,
    getCamera:           editorScene.getActiveCamera,
    constructionPlane:   editorScene.constructionPlane,
    canvas,
    modelGroup:          editorScene.modelGroup,
    adapter,
    getDefaultSlabProfile: () => document.getElementById('default-slab-profile').value,
    onNotice:            (message) => { statusBar.textContent = message; },
    getStoreyZ:          () => storeyManager.getActive()?.z_m ?? 0,
    getStoreyId:         () => storeyManager.getActive()?.id ?? null,
    readProfile:         (path) => readEntity(adapter, path),
    ensureUnsetMaterial: _ensureUnsetMaterial,
    matMap:              activeProfileMap,
    track:               (p) => journal.track(p),
    onElementCreated:    (info) => {
      if (info.type === 'slab') {
        _modelState.slabs.push(info.id);
      } else {
        _modelState.elements.push(info.id);
      }
      _modelState.paths.push(info.pathId);
      _queueModelSync();
      const label = info.type === 'slab' ? 'Slab' : 'Floor';
      _elementRegistry.set(info.id, { pathData: info.pathData, profileId: info.profileId, description: label, kind: info.type === 'slab' ? 'slab' : 'element', sweep: sweepOptionsFromElement({}) });
      _addElementToTree(info.id, label);
      _selectElement(info.id);
      editorScene.setRenderMode(editorScene.getRenderMode());
    },
  });

  // Reset guide tool (re-created on next use with current adapter context)
  guideTool = null;

  // Create path edit tool bound to this bundle
  if (pathEditTool) pathEditTool.dispose();
  pathEditTool = new PathEditTool(
    editorScene.overlayGroup,
    editorScene.scene,
    canvas,
    () => editorScene.getActiveCamera(),
    (nodeInfo) => _onPathNodeSelected(nodeInfo),
    () => _collectSnapTargets(),
  );
  pathEditTool.setAdapter(adapter);
  pathEditTool.snapFn = _planSnap;
  const queueEdit = createEditQueue();
  pathEditTool.onEditCommitted = async (change) => {
    const elementId = pathEditTool._elementId;
    if (elementId && _openings.has(elementId)) { await _slabOpeningOutlineEdited(elementId, pathEditTool._pathData); return; }   // #313
    // every slab on this boundary follows: the layers of a build-up share it (#371)
    const pathId = pathEditTool._pathId;
    const pathData = structuredClone(pathEditTool._pathData);
    const slabs = [..._elementRegistry].filter(([, r]) => r.kind === 'slab' && pathId && r.pathData?.id === pathId);
    for (const [, r] of slabs) r.pathData = pathData;
    const slabIds = slabs.map(([id]) => id);
    // one edit at a time, its slope files written before they are drawn from; tracked, so it is in the edit's undo step
    await journal.track(queueEdit(async () => {
      let changed = [];
      try {
        if (change?.followSlopes) changed = await followSlabSlopes(adapter, slabIds, change.followSlopes);
      } catch (e) { _reportError(`The roof's edge slopes were not updated: ${e.message}`); }
      for (const id of changed) _bundleCtx?._survey?.ifcTypes.delete(id);   // the junction survey reads it again
      for (const id of new Set([elementId, ...slabIds])) if (id) await _reRenderElement(id, pathData);
      await _syncJunctionMarkers();
      // the panel may have been filled before the file was written
      if (changed.includes(_selectedElementId) && !pathEditTool?._selectedHandle) await _reshowElementProps(_selectedElementId);
    }));
  };
  pathEditTool.onDragStart = () => { editorScene.controls.enabled = false; };
  pathEditTool.onDragEnd   = () => { editorScene.controls.enabled = true; };

  // Create junction editor bound to this bundle
  junctionEditor = new JunctionEditor(
    editorScene.overlayGroup,
    document.getElementById('props-content'),
    adapter,
  );
  const elementPaths = new Map([..._elementRegistry].map(([id, reg]) => [id, parsePath(reg.pathData).points]));
  _bundleCtx.positionCtx = { model: withStoreyGroups(model, await loadStoreyGroups((p) => adapter.readJson(p), model)), grids, elementPaths };
  const survey = await _markerSurvey();
  junctionEditor.loadJunctions(junctions, (j) => junctionPoint(j, { ..._bundleCtx.positionCtx, survey }));
  junctionEditor.onOpenDetail = (detailId) => _openDetailEditor(detailId);
  junctionEditor.beginProps = (title) => props.begin(title).fold('properties', 'junction.main', 'General', { open: true });
  junctionEditor.onFocusJunction = (id) => _focusJunction(id);

  // Frame the loaded model in both views (#159), but not after an undo: the view stays where the user left it
  if (!keepView) {
    editorScene.fitView({ plan: false });
    editorScene.fitView({ plan: true });
  }
}

// ── Geometry loading from MemoryAdapter ────────────────────────────────────────
async function _loadBundleFromAdapter(adapter) {
  const { parsePath }         = await import('../loader/loadPath.js');
  const { buildProfileShape } = await import('../loader/loadProfile.js');
  const { sweepProfile, meshesWithBeds, sweepOptionsFromElement } = await import('../geometry/sweep.js');
  const { junctionBonds }     = await import('../geometry/junctionBonds.js');
  const { buildSlabMeshData } = await import('../loader/loadSlab.js');

  const model    = await adapter.readJson('model.json');
  const matsData = await adapter.readJson('materials/library.json').catch(() => ({ materials: [] }));
  const matMap   = {};
  for (const m of (matsData.materials ?? [])) matMap[m.id] = m;

  const meshes = [];
  const prepared = [];   // elements read; swept below, once the junctions are known (#191)
  for (const elementId of (model.elements ?? [])) {
    try {
      const element       = await resolveTopAttach(await adapter.readJson(`elements/${elementId}.json`), (rel) => adapter.readJson(rel));   // #305
      const pathData      = await adapter.readJson(`paths/${element.path_id}.json`);
      const profData      = await adapter.readJson(`profiles/${element.profile_id}.json`);
      const parsedPath    = parsePath(pathData);
      const profileShapes = shapesForView(buildProfileShape(profData));
      prepared.push({ id: elementId, element, points: parsedPath.points, shapes: profileShapes, options: sweepOptionsFromElement(element), profile: profData });
    } catch (err) {
      console.warn(`[OEBF] Skipping element ${elementId}: ${err.message}`);
    }
  }

  const junctions = [];
  for (const junctionId of (model.junctions ?? [])) {
    try {
      const junction = await adapter.readJson(`junctions/${junctionId}.json`);
      if (junction.rule === 'custom' && junction.custom_geometry) {
        junction.geomData = await adapter.readJson(`junctions/${junction.custom_geometry}`);
      }
      junctions.push(junction);
    } catch (err) {
      console.warn(`[OEBF] Skipping junction ${junctionId}: ${err.message}`);
    }
  }

  // the details are read first, so a corner can take its layer ends from its detail (#206)
  const detailCtx = await detailContext((rel) => adapter.readJson(rel), model, new Map(prepared.map(p => [p.profile?.id, p.profile])));
  const bonds = junctionBonds(prepared, junctions, { ...detailCtx, courses: coursingOn() });
  for (const { id: elementId, element, points, shapes, options } of prepared) {
    try {
      const sweptMeshes = meshesWithBeds(sweepProfile(points, shapes, { ...options, bonds: bonds.get(elementId) }));
      for (const sm of sweptMeshes) {
        const mat = matMap[sm.materialId];
        meshes.push({ ...sm, elementId, colour: mat?.colour_hex ?? '#888888', opacity: mat?.opacity, membrane: isMembrane({ function: sm.function, material: mat }), description: element.description });
      }
    } catch (err) {
      console.warn(`[OEBF] Skipping element ${elementId}: ${err.message}`);
    }
  }

  for (const slabId of (model.slabs ?? [])) {
    try {
      const slab     = await adapter.readJson(`slabs/${slabId}.json`);
      const pathData = await adapter.readJson(`paths/${slab.boundary_path_id}.json`);
      const mat      = matMap[slab.material_id];
      const profile  = await _stackedSlabProfile(slab, (rel) => adapter.readJson(rel));
      if (profile) {   // laid up from a slab profile aligned to a face, as the viewer draws it (#221, #249)
        for (const entry of buildStackedSlabMeshes(slab, pathData, profile)) {
          const m = matMap[entry.materialId];
          meshes.push({ ...entry, colour: m?.colour_hex ?? '#888888', opacity: m?.opacity, membrane: isMembrane({ function: entry.function, material: m }) });
        }
        continue;
      }
      meshes.push({
        ...buildSlabMeshData(slab, pathData),
        colour: mat?.colour_hex ?? '#888888',
        opacity: mat?.opacity,
        membrane: isMembrane({ function: slab.function, material: mat }),
        description: slab.description ?? '',
      });
    } catch (err) {
      console.warn(`[OEBF] Skipping slab ${slabId}: ${err.message}`);
    }
  }

  const arrays = [];
  for (const arrayId of (model.arrays ?? [])) {
    try {
      const arrayDef   = await adapter.readJson(`arrays/${arrayId}.json`);
      const pathData   = await adapter.readJson(`paths/${arrayDef.path_id}.json`);
      const symbolDef  = await adapter.readJson(`symbols/${arrayDef.source_id}.json`);
      const parsedPath = parsePath(pathData);
      arrays.push({ arrayDef, pathPoints: parsedPath.points, symbolDef });
    } catch (err) {
      console.warn(`[OEBF] Skipping array ${arrayId}: ${err.message}`);
    }
  }

  const grids = [];
  for (const gridId of (model.grids ?? [])) {
    try { grids.push(await adapter.readJson(`grids/${gridId}.json`)); }
    catch (err) { console.warn(`[OEBF] Skipping grid ${gridId}: ${err.message}`); }
  }

  const details = await loadDetails({
    readJson: (rel) => adapter.readJson(rel),
    model, junctions, grids, details: detailCtx.details,
  });

  return { meshes, junctions, arrays, grids, details, materials: matsData.materials ?? [] };
}

// ── Enable editor tools after bundle load ─────────────────────────────────────
function _enableEditorTools() {
  document.getElementById('tool-wall').disabled  = false;
  document.getElementById('tool-floor').disabled = false;
  document.getElementById('tool-space').disabled = false;
  document.getElementById('tool-frame').disabled = false;
  _qtyBtn.disabled = false;
  document.getElementById('tool-grid').disabled  = false;
  document.getElementById('tool-guide').disabled     = false;
  document.getElementById('tool-path-edit').disabled = false;
  document.getElementById('add-storey-btn').disabled = false;   // after the bundle's storeys are registered (was enabled from page load, before any bundle)
  document.getElementById('add-grid-btn').disabled  = false;
  document.getElementById('add-gridset-btn').disabled = false;
  document.getElementById('add-guide-btn').disabled = false;
  document.getElementById('add-height-guide-btn').disabled = false;
  document.getElementById('add-detail-btn').disabled = false;
  document.getElementById('workspace-btn').disabled = false;
  document.getElementById('add-junction-btn').disabled = false;
  document.getElementById('add-free-object-btn').disabled = false;
  document.getElementById('add-assembly-btn').disabled = false;
  document.getElementById('survey-junctions-btn').disabled = false;
  document.getElementById('add-subassembly-btn').disabled = false;
  document.getElementById('add-material-btn').disabled = false;
  document.getElementById('default-wall-profile').disabled = false;
  document.getElementById('default-slab-profile').disabled = false;
  document.getElementById('scene-tree-body').classList.add('loaded');   // empty sections show their hints
}

// ── Default profile creation ───────────────────────────────────────────────────
async function _ensureDefaultProfile() {
  if (!adapter) return false;
  // adapter.listDir returns [] when the directory does not exist (both FsaAdapter and MemoryAdapter)
  const names = await adapter.listDir('profiles');
  // Any .json file in profiles/ means at least one profile exists — skip auto-creation.
  // We do not read each file to check detail:true; any profile is sufficient.
  const existingProfiles = names.filter(n => n.endsWith('.json'));
  if (existingProfiles.length > 0) return false;

  const profile = {
    $schema:   'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/profile.schema.json',
    id:        'default-wall',
    type:      'Profile',
    svg_file:  'profiles/default-wall.svg',
    width:     0.2,
    height:    null,
    origin:    { x: 0, y: 0 },
    alignment: 'center',
    assembly:  [
      { layer: 1, name: 'Structure', material_id: 'mat-unset', thickness: 0.2, function: 'structure' },
    ],
  };
  await _ensureUnsetMaterial();
  await writeEntity(adapter, 'profiles/default-wall.json', profile);
  // The profile schema requires the SVG it names: a single 200 mm strip, 2.7 m high, as the profile editor would draw it.
  await adapter.writeRaw?.('profiles/default-wall.svg',
    '<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0.200 2.700" width="200mm" height="2700mm">\n' +
    '  <rect x="0" y="0" width="0.200" height="2.700" fill="#888888" stroke="#888" stroke-width="0.002"/>\n</svg>\n');

  const opt = document.createElement('option');
  opt.value = 'default-wall';
  opt.textContent = 'default-wall';
  document.getElementById('default-wall-profile').appendChild(opt);   // a wall profile: not offered as a slab profile

  return true;
}

// ── Detail profile helpers ────────────────────────────────────────────────────
/** A single-profile sub-assembly (a profile with detail: true); opens in the profile editor. */
function _addSubassemblyToTree(id) {
  const el = document.createElement('div');
  el.className = 'tree-item';
  const span = document.createElement('span');
  span.className = 'tree-item-name';
  span.textContent = id;
  el.appendChild(span);
  el.addEventListener('click', () => _openDetailInProfileEditor(id));
  document.getElementById('subassemblies-list').appendChild(el);
}

/** A Detail entity: a reusable junction detail; opens in the detail editor. */
function _addDetailToTree(id) {
  const list = document.getElementById('details-list');
  if ([...list.children].some((c) => c.dataset.detailId === id)) return;
  const el = document.createElement('div');
  el.className = 'tree-item';
  el.dataset.detailId = id;
  const span = document.createElement('span');
  span.className = 'tree-item-name';
  span.textContent = id;
  const review = document.createElement('button');
  review.className = 'tree-item-btn';
  review.title = 'Open in Review mode (in the workspace): 3D axonometric and drawing';
  review.setAttribute('aria-label', `Review ${id} in 3D`);
  review.append(icon('model', 13));
  review.addEventListener('click', (e) => { e.stopPropagation(); _openDetailReview(id); });
  el.append(span, review);
  el.addEventListener('click', () => _openDetailEditor(id));
  list.appendChild(el);
}
/**
 * Open the workspace on this bundle with an item selected (#226): `kind` 'profile' or 'detail', `mode` 'edit' or
 * 'review'. There is one workspace per session: if it is open it comes forward and switches to the item (a
 * 'workspace-open' message), otherwise a new window opens on the session (it joins and is sent the bundle).
 */
function _openWorkspace(kind, id, mode = 'edit', action = null) {
  if (!adapter || !session) return null;
  const params = kind && id ? { [kind]: id, mode: kind === 'detail' && mode === 'review' ? 'review' : undefined } : {};
  if (action === 'new') params.new = kind;   // the workspace starts its New detail dialog
  const r = openOrReuse({
    windowRef: window,
    name: windowName(ROLES.WORKSPACE, session.id),
    url: `${import.meta.env.BASE_URL}${session.url(ROLE_PAGE.workspace, params)}`,
    page: ROLE_PAGE.workspace,
    known: !!_presence?.has(ROLES.WORKSPACE),
    message: () => session.sync.send(MSG.WORKSPACE_OPEN, { kind, id, mode, action }),
  });
  if (r === 'blocked') statusBar.textContent = 'Pop-up blocked — allow pop-ups for this site.';
  else if (r === 'messaged') statusBar.textContent = id ? `The workspace on this bundle shows ${id} (it is open in another window).` : 'The workspace on this bundle is open in another window.';
  return r;
}

/** Open the detail review (the workspace's review mode) on this bundle, with `detailId` selected. */
function _openDetailReview(detailId = null) {
  _openWorkspace('detail', detailId, 'review');
}

/** Open profile `id` in the workspace on this bundle. */
function _openDetailInProfileEditor(id) {
  _openWorkspace('profile', id);
}

/** Elements highlighted by the workspace's Show in model on a profile (#226). */
let _profileShown = { id: null, elementIds: [] };
function _clearProfileShown() {
  for (const id of _profileShown.elementIds) if (id !== _selectedElementId) _setElementEdgeHighlight(id, false);
  _profileShown = { id: null, elementIds: [] };
}
/**
 * Highlight every element (wall or slab) that uses profile `id` and frame them; the properties panel lists them.
 * @returns {number} how many elements use it
 */
function _showProfileInModel(id) {
  _clearProfileShown();
  _deselectGroup();
  if (_selectedElementId) { _setElementEdgeHighlight(_selectedElementId, false); _selectedElementId = null; }
  const ids = [..._elementRegistry].filter(([, reg]) => reg.profileId === id).map(([eid]) => eid);
  _profileShown = { id, elementIds: ids };
  for (const eid of ids) _setElementEdgeHighlight(eid, true);
  document.querySelectorAll('#elements-list .tree-item').forEach((item) => item.classList.toggle('active', ids.includes(item.dataset.elementId)));
  ++_propsGen;
  const panel = props.begin(`Profile ${id}`).fold('properties', 'profile.users', 'Used by', { open: true });
  const p = document.createElement('p');
  p.className = 'profile-users';
  p.textContent = ids.length ? `Used by ${ids.length} element${ids.length === 1 ? '' : 's'}, highlighted:` : 'No element uses this profile.';
  panel.append(p);
  for (const eid of ids) {
    const b = document.createElement('button');
    b.textContent = document.querySelector(`#elements-list .tree-item[data-element-id="${CSS.escape(eid)}"] .tree-item-name`)?.textContent ?? eid;
    b.dataset.elementId = eid;
    b.style.cssText = 'display:block;width:100%;margin-top:2px;font-size:11px;text-align:left';
    b.addEventListener('click', () => _selectElement(eid));
    panel.appendChild(b);
  }
  if (ids.length) {
    const meshes = editorScene.modelGroup.children.filter((c) => ids.includes(c.userData?.elementId));
    editorScene.fitView({ objects: meshes, keepDirection: true });
  }
  statusBar.textContent = ids.length ? `${ids.length} element${ids.length === 1 ? ' uses' : 's use'} profile ${id}` : `No element uses profile ${id}`;
  return ids.length;
}

document.getElementById('add-detail-btn').addEventListener('click', () => _openWorkspace('detail', null, 'edit', 'new'));
// The toolbar Workspace button (#236): open the workspace with nothing selected, or bring it forward on whatever it shows.
document.getElementById('workspace-btn').addEventListener('click', () => _openWorkspace(null, null));

document.getElementById('add-subassembly-btn').addEventListener('click', async () => {
  if (!adapter) return;
  const profileNames = await adapter.listDir('profiles');
  const slug = (raw) => raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const raw = await ask('Profile id', '', {
    title: 'Add sub-assembly profile',
    ok: 'Add',
    placeholder: 'eaves-standard',
    hint: 'Lowercase letters, numbers and hyphens; spaces become hyphens.',
    validate: (v) => idValidator((id) => profileNames.includes(`${id}.json`))(slug(v)),
  });
  if (!raw) return;
  const id = slug(raw);

  try { await _ensureUnsetMaterial(); }
  catch (e) { _reportError(`Add sub-assembly failed: the material library could not be read (${e.message})`); return; }
  await writeEntity(adapter, `profiles/${id}.json`, {
    $schema:   'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/profile.schema.json',
    id,
    type:      'Profile',
    detail:    true,
    svg_file:  `profiles/${id}.svg`,
    width:     0.001,
    height:    null,
    origin:    { x: 0, y: 0 },
    alignment: 'center',
    assembly:  [
      { layer: 1, name: 'Stub layer', material_id: 'mat-unset', thickness: 0.001, function: 'structure' },
    ],
  });

  _addSubassemblyToTree(id);
  _openDetailInProfileEditor(id);
});

/** Make sure the placeholder material the editor's defaults name is in the library. */
async function _ensureUnsetMaterial() {
  if (!adapter) return;
  const lib = await readJsonOr(adapter, 'materials/library.json', null);   // a failed read is thrown, not taken as no library
  const next = withUnsetMaterial(lib);
  if (next.materials.length !== (lib?.materials?.length ?? -1)) await writeEntity(adapter, 'materials/library.json', next);
}

document.getElementById('add-material-btn').addEventListener('click', async () => {
  if (!adapter) return;
  // Read existing library (or start fresh)
  let lib;
  try { lib = await readJsonOr(adapter, 'materials/library.json', { '$schema': 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/materials.schema.json', materials: [] }); }
  catch (err) { _reportError(`Add material failed: the material library could not be read (${err.message})`); return; }
  if (!Array.isArray(lib.materials)) lib.materials = [];

  const mat = await askNewMaterial(lib.materials);   // the dialog the other editors use
  if (!mat) return;
  lib.materials.push(mat);
  try { await writeEntity(adapter, 'materials/library.json', lib); }
  catch (err) { _reportError(`Add material failed: ${err.message}`); return; }

  activeProfileMap[mat.id] = mat;
  _addMaterialToTree(mat);
  statusBar.textContent = `Material added: ${mat.name}`;
});

// ── Canvas click — element pick + junction pick (Select / Path Edit mode) ─────
/** The last pick in plan view, so a further click at the same place selects the thing below (#339). */
let _pickState = null;

/** A ray from the active camera through the pointer. */
function _pointerRay(e) {
  const rect = canvas.getBoundingClientRect();
  const mouse = new THREE.Vector2(
    ((e.clientX - rect.left) / rect.width)  * 2 - 1,
    -((e.clientY - rect.top)  / rect.height) * 2 + 1,
  );
  const camera = editorScene.getActiveCamera();
  camera.updateMatrixWorld();
  const ray = new THREE.Raycaster();
  ray.setFromCamera(mouse, camera);
  return ray;
}

/**
 * The ray hits on everything shown that a click can select, nearest first: elements, free-standing objects (#350;
 * hosted ones are left out, so a click on a door picks its wall) and spaces.
 */
function _pickHits(ray) {
  const meshes = [];
  for (const group of [editorScene.modelGroup, _objectGroup]) {
    group.traverse((c) => { if (c.isMesh && (c.userData.elementId || c.userData.freeObjectId) && isShown(c)) meshes.push(c); });
  }
  // a space (#302): its fill sits a little above the floor, so a click in the room picks it, a click on a wall the wall
  return ray.intersectObjects([...meshes, ..._spacePickables()], false);
}

/** The free-standing object that is the nearest pickable thing under the pointer, or null (#350). */
function _freeObjectUnderPointer(e) {
  const ray = _pointerRay(e);
  if (ray.intersectObjects(_spaceLabels(), false).length) return null;
  const top = pickStack(_pickHits(ray), (id) => _elementRegistry.has(id))[0];
  return top?.kind === 'object' ? top.id : null;
}

canvas.addEventListener('click', (e) => {
  if (activeTool) return; // drawing tool active

  const rect = canvas.getBoundingClientRect();
  const camera = editorScene.getActiveCamera();
  const ray = _pointerRay(e);

  // 1. A space's label is drawn over everything, so a click on it picks that space (#339)
  const label = ray.intersectObjects(_spaceLabels(), false)[0];
  if (label) {
    _pickState = null;
    _selectSpace(label.object.userData.spaceId);
    return;
  }

  // 2. Element, free-standing object and space picking
  const hits = _pickHits(ray);
  const stack = pickStack(hits, (id) => _elementRegistry.has(id));
  const top = hits[0]?.object.userData;

  // 3. Junction picking: nothing to select, or the nearest thing cannot be selected
  if (!stack.length || (!top.spaceId && !top.freeObjectId && !_elementRegistry.has(top.elementId))) {
    if (junctionEditor) junctionEditor.trySelectJunction(ray);
    return;
  }

  // Ctrl+click picks several things, for an assembly (#357)
  if (e.ctrlKey || e.metaKey) {
    const part = stack.find((s) => s.kind !== 'space');
    if (part) _togglePick(part.id);
    return;
  }

  // in plan view a roof or floor covers what is below it: a further click at the same place goes down the stack
  const plan = camera === editorScene.orthoCamera;
  let index = 0;
  if (plan) {
    if (e.detail === 2) return;   // the second click of a double click keeps what the first selected
    const next = nextPick(_pickState, stack, {
      x: e.clientX, y: e.clientY,
      view: [...camera.matrixWorld.elements, ...camera.projectionMatrix.elements, rect.width, rect.height].map((v) => v.toFixed(4)).join(),
      selected: _selectedSpaceId ? pickKey('space', _selectedSpaceId) : _selectedFreeObjectId ? pickKey('object', _selectedFreeObjectId)
        : _selectedElementId ? pickKey('element', _selectedElementId) : null,
    });
    index = next.index;
    _pickState = next.state;
  }
  const { kind, id, point } = stack[index];
  if (kind === 'space') _selectSpace(id);
  else if (kind === 'object') _selectFreeObject(id);
  else _selectElement(id, { clickPoint: point.clone() });   // the Junctions fold lists the nearest first (#129)
  if (plan && stack.length > 1) {
    const reg = _elementRegistry.get(id);
    const name = kind === 'space' ? spaceLabelText(_spaces.get(id)) : kind === 'object' ? (_objects.get(id).description || id) : elementLabel(id, reg.kind === 'slab' ? 'Slab' : 'Wall', reg.description);
    statusBar.textContent = `${name} selected (${index + 1} of ${stack.length} here); click again for the ${index + 1 < stack.length ? 'one below' : 'top one'}.`;
  }
});

// ── Element tree and properties ───────────────────────────────────────────────

/**
 * A row in the Elements list: the element's description when it has one, else its kind and id. The tooltip holds the
 * full name (a long one is cut off in the row) and the id; right-click offers the element's actions (issue #165).
 */
function _addElementToTree(id, label) {
  const el = document.createElement('div');
  el.className = 'tree-item';
  el.dataset.elementId = id;
  const name = elementLabel(id, label, _elementRegistry.get(id)?.description);
  el.title = name === id ? id : `${name}\n${id}`;
  const span = document.createElement('span');
  span.className = 'tree-item-name';
  span.textContent = name;
  span.title = el.title;
  el.appendChild(span);
  el.addEventListener('click', (e) => (e.ctrlKey || e.metaKey ? _togglePick(id) : _selectElement(id)));
  el.addEventListener('contextmenu', (e) => _showElementMenu(e, id));
  document.getElementById('elements-list').appendChild(el);
}

function _showElementMenu(e, id) {
  const reg = _elementRegistry.get(id);
  if (!reg) return;
  const actions = {
    select:      () => _selectElement(id),
    editPath:    () => { _selectElement(id); document.getElementById('tool-path-edit').click(); },
    editProfile: () => _openDetailInProfileEditor(reg.profileId),
    editWithAi:  () => _openAiPalette(id),
    copyId:      async () => {
      try { await navigator.clipboard.writeText(id); statusBar.textContent = `Copied ${id}`; }
      catch { statusBar.textContent = `Could not copy; the id is ${id}`; }
    },
  };
  const items = elementMenuItems({ kind: reg.kind, hasProfile: !!reg.profileId, hasPath: !!reg.pathData?.id });
  const whole = parentAssembly(_assemblies, id);
  showTreeMenu(e, [
    ...items.map(({ label, action }) => ({ label, action: actions[action] })),
    ...(whole ? [{ label: 'Select assembly', action: () => _selectAssembly(whole) }] : []),
  ]);
}

// A name cut off in any tree row shows in full as a tooltip on the name (issue #165).
document.getElementById('scene-tree-body').addEventListener('mouseover', (e) => {
  const name = e.target.closest?.('.tree-item-name');
  if (!name || name.title) return;
  if (name.scrollWidth > name.clientWidth) name.title = name.textContent;
});

function _addMaterialToTree(mat) {
  document.getElementById('materials-list').appendChild(buildMaterialTreeItem(mat));
}

/** Where the selected element was clicked in 3D, for the element's Junctions fold (#129); null when picked otherwise. */
let _clickPoint = null;   // { elementId, point: { x, y, z } }

function _selectElement(id, { clickPoint = null } = {}) {
  _deselectSpace();
  _deselectFreeObject();
  _deselectGroup();
  _clickPoint = clickPoint ? { elementId: id, point: { x: clickPoint.x, y: clickPoint.y, z: clickPoint.z } } : null;
  _clearProfileShown();
  // Clear edge highlight on previously selected element
  if (_selectedElementId && _selectedElementId !== id) {
    _setElementEdgeHighlight(_selectedElementId, false);
  }
  _selectedElementId = id;
  document.querySelectorAll('#elements-list .tree-item').forEach(item => {
    item.classList.toggle('active', item.dataset.elementId === id);
  });
  // Deactivate path edit when switching elements; suppress the nodeSelected
  // callback so _showElementProps is not called twice (once from deactivate,
  // once below).
  if (pathEditTool) {
    _suppressNodeSelectedCallback = true;
    pathEditTool.deactivate();
    _suppressNodeSelectedCallback = false;
  }
  _setElementEdgeHighlight(id, true);
  _markAssemblyRows();
  _showElementProps(id);
  // Keep toolbar showing the select button as active
  document.querySelectorAll('#toolbar button[id^="tool-"]').forEach(b => b.classList.remove('active'));   // tools only: the view and render buttons show their own state
  document.getElementById('tool-select')?.classList.add('active');
}

/**
 * Show or hide the edge overlay on all meshes belonging to an element,
 * using a highlight colour when selected.
 */
function _setElementEdgeHighlight(elementId, selected) {
  if (!selected) editorScene.setRenderMode(editorScene.getRenderMode());   // edge colour and visibility back to the mode's
  editorScene.modelGroup.traverse(child => {
    if (!child.isMesh || child.userData?.elementId !== elementId) return;
    child.material.emissive.set(selected ? 0x245a8f : 0x000000);
    const edges = child.getObjectByName('edges');
    if (selected && edges && !edges.userData.joints) { edges.visible = true; edges.material.color.setHex(0x6fc0ff); }   // joints: no outline
  });
  editorScene.requestRender();
}

function _onPathNodeSelected(nodeInfo) {
  // nodeInfo: { segIdx, role, pos } or null
  if (_suppressNodeSelectedCallback) return;
  if (!nodeInfo) {
    if (_selectedElementId) _showElementProps(_selectedElementId);   // nothing selected (or a space): the panel stays
    return;
  }

  const roleLabel = nodeInfo.role === 'start' ? 'Start node' : 'End node';
  ++_propsGen;
  const panel = props.begin(roleLabel).fold('properties', 'node.position', 'Position', { open: true });

  const ul = unitLabel();

  function _makeAxisInput(axis) {
    const rawVal = nodeInfo.pos[axis] ?? 0;
    const inp = document.createElement('input');
    inp.type = 'number';
    inp.value = toDisplay(rawVal);
    inp.style.cssText = 'background:#2a2a2a;color:#ddd;border:1px solid #444;padding:4px 8px;border-radius:3px;font-size:12px;width:100%';
    inp.addEventListener('change', () => {
      if (!pathEditTool) return;
      const parsed = parseFloat(inp.value);
      if (!Number.isFinite(parsed)) return;
      const metres = fromDisplay(parsed);
      const seg = pathEditTool._pathData.segments[nodeInfo.segIdx];
      moveNode(pathEditTool._pathData, nodeInfo.segIdx, nodeInfo.role, { ...seg[nodeInfo.role], [axis]: metres });   // a ring stays closed (#313)
      pathEditTool._buildHandles();
      pathEditTool.onEditCommitted?.();
      writeEntity(adapter, `paths/${pathEditTool._pathId}.json`, pathEditTool._pathData)
        .catch(err => console.warn('[OEBF] node axis save failed:', err));
    });
    return inp;
  }

  _propRowWidget(panel, `X (${ul})`, _makeAxisInput('x'));
  _propRowWidget(panel, `Y (${ul})`, _makeAxisInput('y'));
  _propRowWidget(panel, `Z (${ul})`, _makeAxisInput('z'));
}

/**
 * The `bonds` for a wall (#191, #199): what junctionBonds makes of it and the walls it meets, from the registry, which
 * holds the paths as edited. `own` is the wall's own entry (undefined when it is bonded nowhere); `neighbours` are the
 * walls on its junctions, whose corner (bonded or filled out) may change with this one.
 * @returns {Promise<{own: object|undefined, neighbours: string[]}>}
 */
async function _bondsAround(elementId, ownPoints, ownShapes) {
  const { buildProfileShape } = await import('../loader/loadProfile.js');
  const { junctionBonds }     = await import('../geometry/junctionBonds.js');
  const own = _bundleCtx?.junctions?.filter(j => j.elements?.includes(elementId)) ?? [];
  const ids = new Set(own.flatMap(j => j.elements ?? []));
  ids.add(elementId);
  const items = [];
  const neighbours = [];
  for (const id of ids) {
    const r = _elementRegistry.get(id);
    if (!r || r.kind !== 'element' || !r.pathData) continue;
    try {
      let points = ownPoints, shapes = ownShapes;
      const profile = await readEntity(adapter, `profiles/${r.profileId}.json`).catch(() => null);
      if (id !== elementId) {
        points = parsePath(r.pathData).points;
        shapes = shapesForView(buildProfileShape(profile));
        neighbours.push(id);
      }
      items.push({ id, points, shapes, options: r.sweep ?? {}, ...(profile ? { profile } : {}) });
    } catch { /* a wall that cannot be read is left out */ }
  }
  // a corner takes its layer ends from its detail (#206); member profiles not used by these walls are read as needed
  const profiles = new Map();
  for (const d of _bundleCtx?.details ?? []) {
    for (const m of d.members ?? []) {
      if (!m.profile_id || profiles.has(m.profile_id)) continue;
      const p = await readEntity(adapter, `profiles/${m.profile_id}.json`).catch(() => null);
      if (p) profiles.set(m.profile_id, p);
    }
  }
  return { own: junctionBonds(items, own, { details: _bundleCtx?.details ?? [], profiles, courses: coursingOn() }).get(elementId), neighbours };
}

/**
 * Rebuild the Three.js mesh(es) for one element after its path has been edited.
 * Uses the in-memory pathData supplied by PathEditTool so the visual updates
 * immediately without a round-trip through the adapter.
 *
 * @param {string} elementId
 * @param {object} updatedPathData — the mutated path JSON from pathEditTool._pathData
 */
async function _reRenderElement(elementId, updatedPathData, { neighbours = true } = {}) {
  const reg = _elementRegistry.get(elementId);
  if (!reg || !updatedPathData) return;

  const gen = ++_renderGen;
  let bondedNeighbours = [];

  // Remove existing meshes for this element
  const toRemove = editorScene.modelGroup.children.filter(
    c => c.userData?.elementId === elementId
  );
  for (const m of toRemove) {
    editorScene.modelGroup.remove(m);
    m.traverse(child => {
      if (child.geometry) child.geometry.dispose();
      if (child.material) child.material.dispose();
    });
  }

  // Update the registry so future calls use the latest path
  reg.pathData = updatedPathData;
  _redrawOpeningsOf(elementId);

  try {
    const { parsePath }         = await import('../loader/loadPath.js');
    const { buildProfileShape } = await import('../loader/loadProfile.js');
    const { sweepProfile, meshesWithBeds } = await import('../geometry/sweep.js');

    if (gen !== _renderGen) return;

    if (reg.kind === 'slab') {
      // Slab: re-build from boundary path
      try {
        const slabJson = await readEntity(adapter, `slabs/${elementId}.json`);
        if (gen !== _renderGen) return;
        const matData  = activeProfileMap[slabJson.material_id];
        const colour   = matData?.colour_hex ?? '#888888';
        const { buildSlabMeshData: bsm } = await import('../loader/loadSlab.js');
        const profile  = await _stackedSlabProfile(slabJson, (rel) => readEntity(adapter, rel));
        if (gen !== _renderGen) return;
        reg.profileId = slabJson.profile_id;
        // a boundary node added or removed leaves edge_slopes_deg a value short or over (#338)
        const slopeError = hasEdgeSlopes(slabJson) ? roofFaces(slabJson, updatedPathData).error : null;
        if (slopeError) statusBar.textContent = `Slab "${elementId}" is drawn flat: its edge slopes give no roof (${slopeError})`;
        const entries = profile ? buildStackedSlabMeshes(slabJson, updatedPathData, profile) : [bsm(slabJson, updatedPathData)];
        for (const meshData of entries) {
          const m = profile ? activeProfileMap[meshData.materialId] : matData;
          editorScene.modelGroup.add(buildThreeMesh({ ...meshData, colour: profile ? (m?.colour_hex ?? '#888888') : colour, opacity: m?.opacity, elementId, description: reg.description }));
        }
      } catch (err) {
        console.warn(`[OEBF] _reRenderElement slab ${elementId}:`, err.message);
      }
    } else {
      // Wall / element: sweep profile along path
      const profileId = reg.profileId;
      if (!profileId) return;
      const profData = await readEntity(adapter, `profiles/${profileId}.json`);
      if (gen !== _renderGen) return;
      const profileShapes = shapesForView(buildProfileShape(profData));
      const { points: pathPoints } = parsePath(updatedPathData);
      const around = await _bondsAround(elementId, pathPoints, profileShapes);
      if (gen !== _renderGen) return;
      bondedNeighbours = neighbours ? around.neighbours : [];
      const layerMeshes = meshesWithBeds(sweepProfile(pathPoints, profileShapes, { ...reg.sweep, bonds: around.own }));
      if (gen !== _renderGen) return;
      for (const layerData of layerMeshes) {
        const matData = activeProfileMap[layerData.materialId];
        const colour  = matData?.colour_hex ?? '#888888';
        const mesh = buildThreeMesh({
          vertices:    layerData.vertices,
          normals:     layerData.normals,
          indices:     layerData.indices,
          colour,
          opacity:     matData?.opacity,
          elementId,
          description: reg.description,
          bondedEnds:  layerData.bondedEnds,
          cutEnds:     layerData.cutEnds,
          joints:      layerData.joints,
          layer:       layerData.layer,
        });
        // as on loading: the junctions' trim planes clip it, except at a bonded end
        applyJunctionClipping(mesh, _bundleCtx?.junctions ?? []);
        editorScene.modelGroup.add(mesh);
      }
    }
    _cutOpenings([elementId]);   // a wall's doors and windows, a slab's openings (#258)
    editorScene.setRenderMode(editorScene.getRenderMode());
    if (elementId === _selectedElementId) _setElementEdgeHighlight(elementId, true);
    _syncGroupHighlight();
    // the walls it meets are bonded to it, so they are drawn again (once: they do not pass it on)
    for (const id of bondedNeighbours) {
      const r = _elementRegistry.get(id);
      if (r?.pathData) await _reRenderElement(id, r.pathData, { neighbours: false });
    }
  } catch (err) {
    console.warn(`[OEBF] _reRenderElement ${elementId}:`, err.message);
  }
}

/** A slab's profile, read, when the slab is laid up from it (a slab profile aligned to a face); else null. */
async function _stackedSlabProfile(slab, read) {
  if (!slab?.profile_id) return null;
  const profile = await read(`profiles/${slab.profile_id}.json`).catch(() => null);
  if (usesStackedProfile(slab, profile)) return profile;
  console.warn(`[OEBF] Slab ${slab.id}: profile ${slab.profile_id} is missing or not a slab profile aligned to a face; drawn as a plain slab`);
  return null;
}

let _propsGen = 0;   // a slower, earlier call must not overwrite the panel of a later selection
let _ifcMapping = null;   // the bundle's ifc/mapping.json, read on open (and after an IFC import), for the property groups (#323)

/**
 * An entity's `properties`, read-only (#323), in the Properties tab unless `tab` says otherwise: grouped under
 * "IFC attributes", each property set ifc/mapping.json names and "Other" (propertyGroups.js); a flat "Properties" list when none of its keys is mapped
 * or an IFC attribute. `keyPrefix` names the folds (eg 'element'); `skip` lists keys shown elsewhere in the panel;
 * `into` nests the folds inside another fold; `open` is their state until one is kept. Returns the folds made.
 */
function _addPropertyGroups(view, keyPrefix, properties, { skip = [], tab = 'properties', into, open = true } = {}) {
  const shown = Object.fromEntries(Object.entries(properties ?? {}).filter(([k]) => !skip.includes(k)));
  return groupProperties(shown, _ifcMapping).map(({ heading, entries }) => {
    const panel = view.fold(tab, `${keyPrefix}.props.${heading ?? 'all'}`, heading ?? 'Properties', { open, into });
    panel.classList.add('prop-group');
    for (const [k, v] of entries) _propRow(panel, k, propertyText(v), true);
    return panel;
  });
}

/** An opening's `properties`, nested in the Openings fold (#383); closed at first, as a wall can have many openings. */
function _addOpeningPropertyGroups(view, panel, opening) {
  for (const d of _addPropertyGroups(view, 'opening', opening.properties, { tab: 'element', into: panel, open: false })) {
    d.dataset.openingProps = opening.id;
  }
}

/**
 * Show an element's panel again after an edit made from it, but only while it is still the selection: an edit that
 * re-renders many elements (a node move, a slab profile) can end after another element, a storey or a material has
 * been chosen, and must not replace that panel.
 */
async function _reshowElementProps(id) {
  if (_selectedElementId !== id) return;
  await _showElementProps(id);
}

async function _showElementProps(id) {
  const gen = ++_propsGen;
  const reg = _elementRegistry.get(id);
  if (!reg) { props.empty('Element not found.'); return; }

  // Properties tab: the element's own fields; Element tab: its dimensions, path, openings and objects (#270)
  const view = props.begin('Element');
  const panel = view.fold('properties', 'element.main', 'General', { open: true });

  // ID (read-only)
  _propRow(panel, 'ID', id, true);

  // Profile picker: elements only, a slab has no profile (issue #151)
  if (hasProfilePicker(reg.kind)) {
    const profileSel = document.createElement('select');
    profileSel.id = 'prop-profile';
    profileSel.style.cssText = 'background:#2a2a2a;color:#ddd;border:1px solid #444;padding:4px 8px;border-radius:3px;font-size:12px;width:100%';
    const ids = [];
    try {
      const profileNames = await adapter.listDir('profiles');
      for (const name of profileNames) {
        if (!name.endsWith('.json')) continue;
        const pid = name.replace('.json', '');
        try {
          const data = await readEntity(adapter, `profiles/${pid}.json`);
          if (!data.detail) ids.push(pid);
        } catch { /* skip */ }
      }
    } catch { /* no profiles dir */ }
    if (gen !== _propsGen) return;
    for (const o of profileOptions(ids, reg.profileId)) {
      profileSel.append(Object.assign(document.createElement('option'), { value: o.value, textContent: o.label, selected: o.selected, disabled: !!o.disabled }));
    }
    profileSel.addEventListener('change', () => _changeElementProfile(id, profileSel.value));
    _propRowWidget(panel, 'Profile', profileSel);
  }

  // Edit profile button, under the profile it edits
  if (adapter && reg.profileId) {
    const btn = document.createElement('button');
    btn.textContent = 'Edit profile';
    btn.className = 'edit-profile-btn';
    btn.addEventListener('click', () => _openDetailInProfileEditor(reg.profileId));
    panel.appendChild(btn);
  }

  // Entity fields (IFC type, description, sweep mode, caps, offsets; slab material), written back on change
  const entityPath = reg.kind === 'slab' ? `slabs/${id}.json` : `elements/${id}.json`;
  let entity = null;
  try { entity = await readEntity(adapter, entityPath); } catch { /* panel still shows the rest */ }
  if (gen !== _propsGen) return;
  // The slab's or element's profile; a slab's only when it is laid up from it (a slab profile aligned to a face)
  const profileId = reg.kind === 'slab' ? entity?.profile_id : reg.profileId;
  let profile = profileId ? await readEntity(adapter, `profiles/${profileId}.json`).catch(() => null) : null;
  if (gen !== _propsGen) return;
  if (reg.kind === 'slab' && !usesStackedProfile(entity, profile)) profile = null;   // drawn as a plain slab
  if (entity) {
    const specs = reg.kind === 'slab'
      // names in name order, the id stored (#178); read-only when the profile's layers decide what is drawn
      ? withProfileMaterial(withMaterialOptions(slabFieldSpecs(entity), activeProfileMap), profile ? profileId : null)
      : elementFieldSpecs(entity, reg.pathData);
    const commit = (key, value) => _commitEntityField(id, reg, entityPath, key, value);
    const { main, ends } = splitEndFields(specs);
    _fieldRows(panel, main, entity, commit);
    if (ends.length) _fieldRows(view.fold('properties', 'element.ends', 'Ends and top', { open: true }), ends, entity, commit);
    if (reg.kind === 'slab') {
      const profiles = await _readProfiles();
      if (gen !== _propsGen) return;
      _addSlabProfileRows(view, id, reg, entity, profiles);
    }
  }

  // Materials it uses, each with its opacity (#269): a library edit, so every use of the material changes
  const materialIds = elementMaterialIds(reg.kind, entity, profile);
  if (materialIds.length) {
    const mats = view.fold('properties', 'element.materials', 'Materials', { open: true });
    for (const mid of materialIds) _materialOpacityRow(mats, mid, { label: true });
  }
  _addPropertyGroups(view, reg.kind, entity?.properties);

  // Segment lengths: type a new length, 2400, 2.4m or 1200+300 (issue #105)
  _addLengthRows(view, id, reg);
  _addPathRows(view, id, reg);
  if (reg.kind === 'element') { _addOpeningRows(view, id, reg); _addObjectRows(view, id, reg); }
  else if (reg.kind === 'slab') _addSlabOpeningRows(view, id);
  await _addJunctionRows(view, id, gen);
}

/** Every profile in the bundle, read (a profile that cannot be read is left out). */
async function _readProfiles() {
  const out = [];
  try {
    for (const name of await adapter.listDir('profiles')) {
      if (!name.endsWith('.json')) continue;
      const p = await readEntity(adapter, `profiles/${name}`).catch(() => null);
      if (p) out.push({ ...p, id: p.id ?? name.replace('.json', '') });
    }
  } catch { /* no profiles dir */ }
  return out;
}

/**
 * A slab's profile (a slab profile aligned to a face, or none) and the plan direction of profile x: world +x, along
 * an edge of the boundary, or an angle (#249). Changes are written to the slab file and the slab is drawn again.
 */
function _addSlabProfileRows(view, id, reg, slab, profiles) {
  const panel = view.fold('properties', 'element.slab-profile', 'Slab profile', { open: true });
  const select = (elId, options) => {
    const sel = document.createElement('select');
    sel.id = elId;
    sel.style.cssText = FIELD_CSS;
    for (const o of options) sel.append(Object.assign(document.createElement('option'), { value: o.value, textContent: o.label, selected: o.selected, disabled: !!o.disabled }));
    return sel;
  };

  const ids = faceAlignedSlabProfileIds(profiles);
  const profileSel = select('field-slab-profile', slabProfilePickerOptions(ids, slab.profile_id));
  profileSel.title = 'A slab profile aligned to the top or bottom face; the slab takes its layers and band thickness';
  profileSel.addEventListener('change', () => {
    const pid = profileSel.value;
    _commitSlabEdit(id, reg, (s) => withSlabProfile(s, pid, profiles.find((p) => p.id === pid)),
      pid ? `Slab profile set to ${pid}` : 'Slab profile removed');
  });
  _propRowWidget(panel, 'Profile', profileSel);

  const hasProfile = !!slab.profile_id;
  const axisOpts = slabAxisOptions(slab, reg.pathData);
  const axisSel = select('field-slab-axis', axisOpts);
  axisSel.disabled = !hasProfile;
  axisSel.title = 'The plan direction of the profile\'s x: the way its width (and any joists) are laid across the slab';
  axisSel.addEventListener('change', () => {
    const o = axisOpts.find((x) => x.value === axisSel.value);
    _commitSlabEdit(id, reg, (s) => withSlabAxis(s, o?.axis ?? null),
      o?.axis ? `Profile x axis set ${o.label.toLowerCase()}` : 'Profile x axis set to world +x');
  });
  _propRowWidget(panel, 'Profile x axis', axisSel);

  const angle = document.createElement('input');
  angle.type = 'text';
  angle.id = 'field-slab-axis-angle';
  angle.style.cssText = FIELD_CSS;
  angle.disabled = !hasProfile;
  angle.title = 'Degrees anticlockwise from world +x; leave empty for world +x';
  const shown = slab.profile_x_axis ? String(angleOfAxis(slab.profile_x_axis)) : '';
  angle.value = shown;
  angle.addEventListener('change', () => {
    const text = angle.value.trim();
    const deg = Number(text);
    if (text !== '' && !Number.isFinite(deg)) { statusBar.textContent = `Could not read "${text}" as an angle in degrees.`; angle.value = shown; return; }
    _commitSlabEdit(id, reg, (s) => withSlabAxis(s, text === '' ? null : axisFromAngle(deg)),
      text === '' ? 'Profile x axis set to world +x' : `Profile x axis set to ${deg}°`);
  });
  _propRowWidget(panel, 'Profile x angle (°)', angle);
}

/** Change a slab's file with `edit`, draw it again and show its panel again (the thickness may follow the profile). */
async function _commitSlabEdit(id, reg, edit, message) {
  const rel = `slabs/${id}.json`;
  try {
    await writeEntity(adapter, rel, edit(await readEntity(adapter, rel)));
    _bundleCtx?._survey?.ifcTypes.delete(id);   // the junction survey reads the slab again
    await _reRenderElement(id, reg.pathData);
    await _syncSectionMarkers();
    statusBar.textContent = message;
    await _reshowElementProps(id);
  } catch (e) {
    statusBar.textContent = `Not saved: ${e.message}`;
  }
}

let _lengthAnchor = 'start';

function _addLengthRows(view, elementId, reg) {
  const segs = reg.pathData?.segments;
  if (!Array.isArray(segs) || segs.length === 0) return;
  const unit = getUnit();
  const panel = view.fold('element', 'element.dimensions', 'Dimensions', { open: true });

  const anchorSel = document.createElement('select');
  anchorSel.style.cssText = 'background:#2a2a2a;color:#ddd;border:1px solid #444;padding:4px 8px;border-radius:3px;font-size:12px;width:100%';
  for (const [v, t] of [['start', 'Start stays put'], ['end', 'End stays put'], ['centre', 'Centre stays put']]) {
    anchorSel.append(Object.assign(document.createElement('option'), { value: v, textContent: t, selected: v === _lengthAnchor }));
  }
  anchorSel.addEventListener('change', () => { _lengthAnchor = anchorSel.value; });
  _propRowWidget(panel, 'Hold fixed', anchorSel);

  segs.forEach((seg, i) => {
    if (seg.type !== 'line') return;
    const inp = document.createElement('input');
    inp.type = 'text'; inp.id = `seg-length-${i}`;
    const shown = String(toDisplay(Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y)));
    inp.value = shown;
    inp.title = 'Type a value: 2400, 2.4m or 1200+300';
    inp.style.cssText = 'background:#2a2a2a;color:#ddd;border:1px solid #444;padding:4px 8px;border-radius:3px;font-size:12px;width:100%';
    inp.addEventListener('change', () => _applySegmentLength(elementId, i, inp, shown));
    _propRowWidget(panel, segs.length > 1 ? `Length ${i + 1} (${unit})` : `Length (${unit})`, inp);
  });
}

/** The survey inputs that place section junction markers (#310), or null: the markers then go by the paths alone. */
async function _markerSurvey() {
  try { return await _surveyInputs(); }
  catch (err) {
    console.warn('[OEBF] section junction markers not placed:', err.message);
    return null;
  }
}

/** Move the markers of these junctions to where the elements are now. */
async function _placeJunctionMarkers(junctions) {
  _bundleCtx.positionCtx.elementPaths = new Map([..._elementRegistry].map(([id, reg]) => [id, parsePath(reg.pathData).points]));
  const survey = await _markerSurvey();
  for (const j of junctions) {
    const p = junctionPoint(j, { ..._bundleCtx.positionCtx, followElements: true, survey });
    const live = junctionEditor._junctions.find((x) => x.id === j.id);
    if (p && live) junctionEditor.setDetail(j.id, live.detailId, p);
  }
}

/** After a path moved, put each junction marker (and its detail geometry) where the walls now meet. */
async function _syncJunctionMarkers() {
  if (!junctionEditor || !_bundleCtx?.positionCtx) return;
  try {
    await _placeJunctionMarkers(_bundleCtx.junctions ?? []);
    const detailIds = [...new Set((_bundleCtx.junctions ?? []).map((j) => j.detail_id).filter(Boolean))];
    if (detailIds.length) await _refreshDetailScene(detailIds);
  } catch (err) {
    console.warn('[OEBF] junction markers not refreshed:', err.message);
  }
}

/**
 * After a level, thickness, type or profile changed: section junction markers depend on them. Only junctions without a
 * grid location are moved; those with one stay where the location puts them.
 */
async function _syncSectionMarkers() {
  if (!junctionEditor || !_bundleCtx?.positionCtx) return;
  try { await _placeJunctionMarkers((_bundleCtx.junctions ?? []).filter((j) => !j.location)); }
  catch (err) { console.warn('[OEBF] junction markers not refreshed:', err.message); }
}

async function _applySegmentLength(elementId, segIndex, inp, previous) {
  const reg = _elementRegistry.get(elementId);
  if (!reg) return;
  const metres = parseDimension(inp.value, { unit: getUnit() });
  if (metres === null || metres <= 0) {
    statusBar.textContent = `Could not read "${inp.value}" as a length. Try 2400, 2.4m or 1200+300.`;
    inp.value = previous;
    return;
  }
  try {
    const paths = [..._elementRegistry.values()].map((r) => r.pathData).filter(Boolean);
    const { changedPathIds } = setPathSegmentLength(paths, reg.pathData.id, segIndex, metres, _lengthAnchor);
    for (const pathId of changedPathIds) {
      const data = paths.find((p) => p.id === pathId);
      await writeEntity(adapter, `paths/${pathId}.json`, data);
      for (const [elId, r] of _elementRegistry) if (r.pathData?.id === pathId) await _reRenderElement(elId, data);
    }
    statusBar.textContent = `Length set to ${inp.value}${changedPathIds.length > 1 ? ` (${changedPathIds.length - 1} attached path${changedPathIds.length > 2 ? 's' : ''} followed)` : ''}`;
    await _syncJunctionMarkers();
    await _reshowElementProps(elementId);
  } catch (e) {
    statusBar.textContent = `Length not changed: ${e.message}`;
    inp.value = previous;
  }
}

/**
 * A material's Opacity (%) row (#269). With `label`, the row is labelled with the material's swatch and name (the
 * element panel's list); else "Opacity (%)" (the material's own panel). A material not in the library shows its id.
 */
function _materialOpacityRow(panel, id, { label = false } = {}) {
  const mat = activeProfileMap[id];
  const row = document.createElement('div');
  row.className = 'prop-row';
  const lbl = document.createElement('label');
  if (label) {
    lbl.style.cssText = 'display:flex;align-items:center;gap:6px';
    const swatch = document.createElement('span');
    swatch.className = 'mat-swatch';
    swatch.style.background = normaliseColour(mat?.colour_hex);
    const name = document.createElement('span');
    name.textContent = materialLabel(id, activeProfileMap);
    lbl.append(swatch, name);
    if (mat) lbl.title = `${id}: opacity (%)`;
  } else {
    lbl.textContent = 'Opacity (%)';
  }
  row.append(lbl);
  if (!mat) {
    const note = document.createElement('span');
    note.textContent = 'Not in the materials library';
    note.style.cssText = 'font-size:11px;opacity:0.6';
    row.append(note);
  } else {
    const input = buildMaterialOpacityInput(id, mat, {
      onChange: (percent) => _setMaterialOpacity(id, percent, { reshowMaterial: !label }),
      onProblem: (msg) => { statusBar.textContent = msg; },
    });
    input.style.cssText = FIELD_CSS;
    row.append(input);
  }
  panel.appendChild(row);
}

/**
 * Write a material's opacity to materials/library.json (#269), as the workspace does, then reload the scene so every
 * mesh that uses it (walls, slabs, junction details, objects) is drawn with it. The write goes through the journalled
 * adapter, so it is one undo step; other windows on the bundle see the change through the store and reload.
 */
async function _setMaterialOpacity(id, percent, { reshowMaterial = false } = {}) {
  if (!adapter || !activeProfileMap[id]) return;
  let material;
  try { material = await journal.track(saveMaterialEdit(adapter, id, (m) => withOpacityPercent(m, percent))); }
  catch (err) { _reportError(`Opacity not changed: ${err.message}`); return; }
  activeProfileMap[id] = material;
  await _reloadKeepingView();   // reads the library again, so every material map and mesh agrees with the file
  if (reshowMaterial) _showMaterialProps(id);
  statusBar.textContent = `${material.name ?? id}: opacity ${opacityPercent(material)} %.`;
}

/** A material from the scene tree (#269): its id, name and colour, and its opacity, which can be changed. */
function _showMaterialProps(id) {
  _clearProfileShown();
  _deselectGroup();
  if (_selectedElementId) { _setElementEdgeHighlight(_selectedElementId, false); _selectedElementId = null; }
  document.querySelectorAll('#elements-list .tree-item').forEach((item) => item.classList.remove('active'));
  document.querySelectorAll('#materials-list .tree-item').forEach((item) => item.classList.toggle('active', item.dataset.id === id));
  ++_propsGen;
  const mat = activeProfileMap[id];
  if (!mat) { props.empty('Material not found.'); return; }
  const panel = props.begin('Material').fold('properties', 'material.main', 'General', { open: true });
  _propRow(panel, 'ID', id, true);
  _propRow(panel, 'Name', mat.name ?? '', true);
  _propRow(panel, 'Colour', mat.colour_hex ?? '', true);
  _materialOpacityRow(panel, id);
}

// Clicking a material in the scene tree shows its panel (#269). The list is refilled on each load, so the click is
// taken on the list itself.
document.getElementById('materials-list').addEventListener('click', (e) => {
  const item = e.target.closest?.('.tree-item');
  if (item?.dataset.id) _showMaterialProps(item.dataset.id);
});

function _propRow(panel, label, value, readOnly = false) {
  const row = document.createElement('div');
  row.className = 'prop-row';
  const lbl = document.createElement('label');
  lbl.textContent = label;
  const inp = document.createElement('input');
  inp.type = 'text'; inp.value = value;
  inp.style.cssText = 'background:#2a2a2a;color:#ddd;border:1px solid #444;padding:4px 8px;border-radius:3px;font-size:12px;width:100%';
  if (readOnly) inp.readOnly = true;
  row.append(lbl, inp);
  panel.appendChild(row);
}

function _propRowWidget(panel, label, widget) {
  const row = document.createElement('div');
  row.className = 'prop-row';
  const lbl = document.createElement('label');
  lbl.textContent = label;
  row.append(lbl, widget);
  panel.appendChild(row);
}

async function _changeElementProfile(elementId, newProfileId) {
  if (!adapter || !newProfileId) return;
  const reg = _elementRegistry.get(elementId);
  if (!reg) return;

  try {
    const { parsePath }         = await import('../loader/loadPath.js');
    const { buildProfileShape } = await import('../loader/loadProfile.js');
    const { sweepProfile, meshesWithBeds } = await import('../geometry/sweep.js');

    const profData      = await readEntity(adapter, `profiles/${newProfileId}.json`);
    const profileShapes = shapesForView(buildProfileShape(profData));
    const { points: pathPoints } = parsePath(reg.pathData);
    const around        = await _bondsAround(elementId, pathPoints, profileShapes);
    const layerMeshes   = meshesWithBeds(sweepProfile(pathPoints, profileShapes, { ...reg.sweep, bonds: around.own }));

    if (layerMeshes.length === 0) {
      statusBar.textContent = 'Profile change: new profile produced no geometry.';
      return;
    }

    // Only remove old meshes after confirming new ones can be built
    const toRemove = editorScene.modelGroup.children.filter(
      c => c.userData?.elementId === elementId
    );
    for (const m of toRemove) {
      editorScene.modelGroup.remove(m);
      m.traverse(child => {
        if (child.geometry) child.geometry.dispose();
        if (child.material) child.material.dispose();
      });
    }

    for (const layerData of layerMeshes) {
      const matData = activeProfileMap[layerData.materialId];
      const colour  = matData?.colour_hex ?? '#888888';
      const mesh = buildThreeMesh({
        vertices:    layerData.vertices,
        normals:     layerData.normals,
        indices:     layerData.indices,
        colour,
        opacity:     matData?.opacity,
        elementId,
        description: reg.description,
        bondedEnds:  layerData.bondedEnds,
        cutEnds:     layerData.cutEnds,
        joints:      layerData.joints,
        layer:       layerData.layer,
      });
      applyJunctionClipping(mesh, _bundleCtx?.junctions ?? []);   // as on loading
      editorScene.modelGroup.add(mesh);
    }
    editorScene.setRenderMode(editorScene.getRenderMode());

    reg.profileId = newProfileId;
    // the walls it meets are bonded to the new profile (#199)
    for (const id of around.neighbours) {
      const r = _elementRegistry.get(id);
      if (r?.pathData) await _reRenderElement(id, r.pathData, { neighbours: false });
    }
    try {
      const existing = await readEntity(adapter, `elements/${elementId}.json`);
      await writeEntity(adapter, `elements/${elementId}.json`, { ...existing, profile_id: newProfileId });
    } catch { /* element not in bundle yet */ }
    await _syncSectionMarkers();   // the new profile's height moves a junction on its top

    statusBar.textContent = `Profile updated: ${newProfileId}`;
  } catch (e) {
    _reportError(`Profile change failed: ${e.message}`);
    console.error('[OEBF] _changeElementProfile:', e);
  }
}

// ── Profiles saved in another window come in through the store (#223): see _onRemoteEdits ──
/**
 * Offer a profile in the default wall profile list, when it is not there yet, and in the default slab profile list
 * when it is a slab profile aligned to a face (a profile that no longer is one leaves the slab list).
 */
async function _offerProfile(id) {
  const wallSel = document.getElementById('default-wall-profile');
  const slabSel = document.getElementById('default-slab-profile');
  if (![...wallSel.options].some(o => o.value === id)) {
    const opt = document.createElement('option');
    opt.value = id; opt.textContent = id;
    wallSel.appendChild(opt);
  }
  const data = await readEntity(adapter, `profiles/${id}.json`).catch(() => null);
  if (data?.detail) return;
  _offerSlabProfile(slabSel, data ? { ...data, id } : null, id);
}

/** Empty the default slab profile list to its "none" option (a plain slab, drawn in its own material). */
function _resetSlabProfileList(slabSel) {
  slabSel.innerHTML = '';
  slabSel.appendChild(Object.assign(document.createElement('option'), { value: '', textContent: '— none —' }));
}

/**
 * Add a profile to the default slab profile list, in id order after "none", when it is a slab profile aligned to a
 * face, as the slab panel's picker offers (slabProfileFields.js); otherwise take it out of the list.
 */
function _offerSlabProfile(slabSel, profile, id = profile?.id) {
  const existing = [...slabSel.options].find(o => o.value === id);
  if (!isFaceAlignedSlabProfile(profile)) {
    if (existing) { const wasSelected = existing.selected; existing.remove(); if (wasSelected) slabSel.value = ''; }
    return;
  }
  if (existing) return;
  const opt = Object.assign(document.createElement('option'), { value: id, textContent: id });
  const after = [...slabSel.options].slice(1).find(o => o.value > id);
  slabSel.insertBefore(opt, after ?? null);
}

// ── Save ──────────────────────────────────────────────────────────────────────
/**
 * Write model.json: what the bundle already lists, plus what this session added (elements, slabs, grids, paths,
 * junctions, storeys), and the display units. Save does this, and so does anything that reloads the bundle from its
 * files, so that nothing added since the last save is dropped by the reload.
 */
function _writeModelJson() { return _editModelJson(_writeModelJsonNow); }

// model.json is read, changed and written by one action at a time, and each change is tracked by the undo journal, so
// an action's undo step holds model.json as well as its entity files (#230). Writes are queued, never nested: a function
// given to _editModelJson must not call it (or _writeModelJson) itself.
let _modelQueue = Promise.resolve();
/**
 * Run `fn` when no other model.json change is running; the journal keeps its writes in the current step.
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
function _editModelJson(fn) {
  const run = _modelQueue.then(fn);
  _modelQueue = run.catch(() => {});
  return journal.track(run);
}
/** Read model.json, apply `change(model)` (which returns the new model), write it. Queued as _editModelJson. */
function _updateModelJson(change, fallback) {
  return _editModelJson(async () => {
    const m = fallback === undefined ? await readEntity(adapter, 'model.json') : await readJsonOr(adapter, 'model.json', fallback);
    const next = await change(m);
    await writeEntity(adapter, 'model.json', next);
    return next;
  });
}

async function _writeModelJsonNow() {
  // Only a model.json that is not there is a new bundle; a failed read (a server error, a file that does not parse)
  // is thrown, so the index is never rewritten from what this session alone knows (#141).
  const existingModel = await readJsonOr(adapter, 'model.json', {});

  const newModel = {
    ...existingModel,
    elements:  [...new Set([...(existingModel.elements  ?? []), ..._modelState.elements])],
    slabs:     [...new Set([...(existingModel.slabs     ?? []), ..._modelState.slabs])],
    junctions: [...new Set([...(existingModel.junctions ?? []), ..._modelState.junctions])],
    grids:     [...new Set([...(existingModel.grids     ?? []), ..._modelState.grids])],
    paths:     [...new Set([...(existingModel.paths     ?? []), ..._modelState.paths])],
    storeys:   storeyManager.getAll().map(s => s.id),
    units:     getUnit(),
  };
  if (existingModel.hierarchy) {
    newModel.hierarchy = syncHierarchyStoreys(existingModel.hierarchy, storeyManager.getAll().map(s => ({ id: s.id, name: s.name, z_m: s.z_m })));
  }
  await writeEntity(adapter, 'model.json', newModel);
  return newModel;
}

saveBtn.addEventListener('click', async () => {
  if (!adapter || !session) return;
  saveBtn.disabled = true;
  statusBar.textContent = 'Saving…';
  try {
    await _writeModelJson();
    // one shared unsaved state (#223): every window's changes to this bundle are written, and every window is clean.
    // What Save can do depends on the bundle, decided once for every window (saveTarget, #229).
    const target = saveTarget(adapter.type);
    const how = await session.save({ archive: target === 'archive' });
    if (how === 'cancelled') { statusBar.textContent = 'Save cancelled'; return; }   // nothing saved: the changes stay unsaved
    if (how !== 'unsaved') journal.markSaved();
    const now = new Date();
    const clock = `${now.getHours().toString().padStart(2,'0')}:${now.getMinutes().toString().padStart(2,'0')}`;
    statusBar.textContent = how === 'download' ? `Downloaded ${adapter.name}.oebfz ${clock}`
      : how === 'picker' ? `Saved ${adapter.name}.oebfz ${clock}`
      : target === 'windows' ? `${SAVED_IN_WINDOWS} A served example is never written: to keep the changes, open it from the welcome screen (Examples), where Save writes a .oebfz or a folder.`
      : how === 'unsaved' ? 'Not saved: the changes stay unsaved.'
      : `Saved ${clock}`;
  } catch (e) {
    _reportError(`Save failed: ${e.message}`);
  } finally {
    saveBtn.disabled = false;
    _syncJournalUi();
  }
});

// ── Undo, redo and unsaved work ───────────────────────────────────────────────
const undoBtn = document.getElementById('undo-btn');
const redoBtn = document.getElementById('redo-btn');

async function _undoRedo(kind) {
  if (!adapter || _restoring || _loading) return;
  await journal.idle();   // an add still writing (its model.json entry) finishes first, so its step is whole (#230)
  if (!adapter || _restoring || _loading) return;
  const label = kind === 'undo' ? journal.undoLabel() : journal.redoLabel();
  // set before undo() and redo(), which notify the journal's listeners: the model.json sync must not run against
  // the restore (it would write back the storeys the step removed, from the storey manager, before the reload)
  _restoring = true;
  const ops = kind === 'undo' ? journal.undo() : journal.redo();
  if (!ops) { _restoring = false; statusBar.textContent = kind === 'undo' ? 'Nothing to undo' : 'Nothing to redo'; return; }
  const done = `${kind === 'undo' ? 'Undone' : 'Redone'}: ${label}`;
  // A path edit (the commonest step) redraws only the elements swept along that path; anything else reloads the
  // bundle so the scene cannot drift from the files. The path tool holds its own copy of the path, so it reloads too.
  const ownedPaths = new Set([..._elementRegistry.values()].map((r) => r.pathData?.id).filter(Boolean));
  const targeted = activeTool === pathEditTool ? null : pathOnlyRefresh(ops, ownedPaths);
  if (targeted) {
    try {
      await adapter.restore(ops);
      for (const { pathId, pathData } of targeted) {
        for (const [elId, r] of _elementRegistry) if (r.pathData?.id === pathId) await _reRenderElement(elId, pathData);
      }
      if (_selectedElementId && _elementRegistry.has(_selectedElementId)) _selectElement(_selectedElementId);
      statusBar.textContent = done;
    } catch (e) {
      _reportError(`${kind === 'undo' ? 'Undo' : 'Redo'} failed: ${e.message}`);
    } finally {
      _restoring = false;
      _syncJournalUi();
    }
    return;
  }
  const view = {
    position: editorScene.perspCamera.position.clone(), target: editorScene.controls.target.clone(),
    orthoPosition: editorScene.orthoCamera.position.clone(), orthoZoom: editorScene.orthoCamera.zoom,
  };
  const selected = _selectedElementId;
  try {
    await adapter.restore(ops);
    await _loadAndRenderBundle(adapter, { keepView: true });
    editorScene.perspCamera.position.copy(view.position);
    editorScene.controls.target.copy(view.target);
    editorScene.controls.update();
    editorScene.orthoCamera.position.copy(view.orthoPosition);
    editorScene.orthoCamera.zoom = view.orthoZoom;
    editorScene.orthoCamera.updateProjectionMatrix();
    editorScene.requestRender();
    if (selected && _elementRegistry.has(selected)) _selectElement(selected);
    else if (_selectedSpaceId && _spaces.has(_selectedSpaceId)) _selectSpace(_selectedSpaceId);
    else if (_selectedFreeObjectId) _showFreeObjectProps(_selectedFreeObjectId);   // highlight and handle came with the objects (#350)
    else if (_selectedAssemblyId) _selectAssembly(_selectedAssemblyId);
    else props.empty('Select an element to see properties.');
    statusBar.textContent = done;
  } catch (e) {
    _reportError(`${kind === 'undo' ? 'Undo' : 'Redo'} failed: ${e.message}`);
  } finally {
    _restoring = false;
    _syncJournalUi();
  }
}
undoBtn.addEventListener('click', () => _undoRedo('undo'));
redoBtn.addEventListener('click', () => _undoRedo('redo'));

function _syncJournalUi() {
  document.getElementById('ai-btn').disabled = !adapter;
  undoBtn.disabled = !adapter || !journal.canUndo();
  redoBtn.disabled = !adapter || !journal.canRedo();
  const u = adapter && journal.undoLabel(), r = adapter && journal.redoLabel();
  undoBtn.title = u ? `Undo: ${u} (Ctrl+Z)` : 'Undo (Ctrl+Z)';
  redoBtn.title = r ? `Redo: ${r} (Ctrl+Shift+Z)` : 'Redo (Ctrl+Shift+Z)';
  // the bundle's shared unsaved state (#223): this window's edits and those made in other windows on it
  const unsaved = !!adapter && sessionUnsaved(session);
  saveBtn.classList.toggle('unsaved', unsaved);
  document.title = titleWithUnsaved(document.title, unsaved);   // ● in the tab bar, as in the workspace (#242)
}

// The model index (model.json) follows every edit, so the files always agree with each other and an undo step holds
// the whole change (#230). A write to any other file queues a sync; the ids an action registers after its writes (a
// wall once it is swept, a grid once it is written) queue one too. Syncs coalesce: one waits while one runs.
let _modelSyncHeld = false;   // an action is writing model.json itself (a generated frame)
let _modelSyncQueued = false;
function _queueModelSync() {
  if (_loading || _restoring || _modelSyncHeld || !adapter || _modelSyncQueued) return;
  _modelSyncQueued = true;
  _editModelJson(() => { _modelSyncQueued = false; return _writeModelJsonNow(); })
    .catch((e) => _reportError(`model.json was not updated: ${e.message}`));
}
journal.onChange((change) => {
  _syncJournalUi();
  if (change?.path && change.path !== 'model.json') _queueModelSync();
});
_syncJournalUi();

window.addEventListener('beforeunload', (e) => {
  if (adapter?.type !== 'server' && session?.store.isDirty()) { e.preventDefault(); e.returnValue = ''; }
});

// ── Keyboard shortcuts and help ───────────────────────────────────────────────
const SHORTCUT_ACTIONS = {
  save: () => saveBtn.click(),
  undo: () => _undoRedo('undo'),
  redo: () => _undoRedo('redo'),
  select: () => document.getElementById('tool-select').click(),
  edit: () => document.getElementById('tool-path-edit').click(),
  wall: () => document.getElementById('tool-wall').click(),
  floor: () => document.getElementById('tool-floor').click(),
  space: () => document.getElementById('tool-space').click(),
  snap: () => _snapBtn.click(),
  view3d: () => view3dBtn.click(),
  plan: () => viewPlanBtn.click(),
  help: () => _showHelp(),
  ai: () => _openAiPalette(_selectedElementId),
};

// ── AI command palette (Ctrl+K): an agent loop over the open bundle, staged until confirmed ──
// The palette, the Claude SDK and the validators load on first use, so the editor opens as fast as before.
let _aiPalette = null;
function _loadAiPalette() {
  _aiPalette ??= Promise.all([
    import('./commandPalette.js'), import('./aiContext.js'), import('./aiTools.js'), import('./aiValidate.js'),
    import('./aiCommands.js'), import('../../../spec/OEBF-GUIDE-template.md?raw'),
  ]).then(([{ createCommandPalette }, { buildContext }, { createStagingStore, createToolExecutor },
    { validateEntity, validateBundle, newProblems }, { applyCommands }, { default: guideTemplate }]) => createCommandPalette({
    dialog: document.getElementById('ai-palette'),
    canOpen: () => !!adapter,
    prepare: async ({ focusPaths }) => {
      // the agent reads the bundle through a staging store and writes only to it; every write is checked against the
      // schemas and the cross-references, and may not add a problem the bundle did not already have
      const base = adapter;
      const store = createStagingStore(base);
      const baseline = validateBundle(base).catch(() => []);
      const executor = createToolExecutor({ store, validateEntity, validateBundle, applyCommands, newProblems, baseline });
      const { system, tokens } = await buildContext(base, { guideFallback: guideTemplate, focusPaths });
      return { system, tokens, store, execute: executor.execute };
    },
    commit: (changes) => _commitAiChanges(changes),
  }));
  _aiPalette.catch(() => { _aiPalette = null; });
  return _aiPalette;
}
document.getElementById('ai-btn').addEventListener('click', () => _openAiPalette(_selectedElementId));

/** The files that give the AI an element in context: the entity, its path and its profile. */
function _aiFocusPaths(id) {
  const reg = id ? _elementRegistry.get(id) : null;
  if (!reg) return [];
  const paths = [`${reg.kind === 'slab' ? 'slabs' : 'elements'}/${id}.json`];
  if (reg.pathData?.id) paths.push(`paths/${reg.pathData.id}.json`);
  if (reg.profileId) paths.push(`profiles/${reg.profileId}.json`);
  return paths;
}

function _openAiPalette(id) {
  if (!adapter) return;
  const paths = _aiFocusPaths(id);
  _loadAiPalette()
    .then((palette) => palette.open({ paths, label: paths.length ? id : '' }))
    .catch((e) => _reportError(`The AI palette could not be loaded: ${e.message}`));
}

/**
 * Write the changes the user confirmed in the palette: every file in one undo step, then reload the scene. model.json
 * is among the files the agent may write, so the automatic model.json sync is held until the reload has read it.
 */
async function _commitAiChanges(changes) {
  if (!adapter) throw new Error('No bundle is open.');
  const wasHeld = _modelSyncHeld;
  _modelSyncHeld = true;
  try {
    await _modelQueue;
    await journal.idle();
    journal.begin();
    await journal.track((async () => {
      for (const c of changes) {
        if (c.after === null) await adapter.deleteFile(c.path);
        else if (c.path.endsWith('.json')) await adapter.writeJson(c.path, JSON.parse(c.after));
        else await adapter.writeRaw(c.path, c.after);
      }
    })());
    journal.begin();   // the next edit is a step of its own
    await _reloadKeepingView();
    statusBar.textContent = `AI edit written: ${changes.length} file${changes.length === 1 ? '' : 's'} (${changes.map((c) => c.path.replace(/^.*\//, '')).slice(0, 3).join(', ')}${changes.length > 3 ? ', …' : ''}). Ctrl+Z undoes all of it.`;
  } finally {
    _modelSyncHeld = wasHeld;
    _syncJournalUi();
  }
}

function _showHelp() {
  const dlg = document.getElementById('help-dialog');
  const mk = (tag, text, cls) => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };
  const close = mk('button', 'Close');
  close.addEventListener('click', () => dlg.close());
  dlg.replaceChildren(mk('h3', 'Shortcuts'), ...SHORTCUTS.flatMap(([title, rows]) => {
    const dl = mk('dl');
    for (const [keys, what] of rows) dl.append(mk('dt', keys), mk('dd', what));
    return [mk('h4', title), dl];
  }), close);
  dlg.showModal();
}
document.getElementById('help-btn').addEventListener('click', _showHelp);

document.addEventListener('keydown', (e) => {
  if (!document.getElementById('welcome-overlay').classList.contains('hidden')) return;
  if (document.querySelector('dialog[open]')) return;
  const typing = ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName);
  // a drawing tool reads typed coordinates, so plain letters belong to it while it is active
  const drawing = activeTool && activeTool !== 'path-edit';
  // Delete removes the selected space (#302); the path tool uses Delete for its nodes
  if (e.key === 'Delete' && !typing && !activeTool && _selectedSpaceId && adapter && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    _removeSpace(_selectedSpaceId);
    return;
  }
  const action = shortcutFor(e, { typing, drawing });
  if (!action) return;
  const btn = { edit: 'tool-path-edit', wall: 'tool-wall', floor: 'tool-floor', space: 'tool-space' }[action];
  if (btn && document.getElementById(btn).disabled) return;
  if (!adapter && action !== 'help') return;
  e.preventDefault();
  SHORTCUT_ACTIONS[action]();
});

/**
 * Collect all path endpoints from the element registry as snap targets.
 * Excludes endpoints of the path currently being edited to avoid snapping to self.
 * @returns {{x:number,y:number,z:number}[]}
 */
// ── Smart cursor (issue #105) ─────────────────────────────────────────────────
let _snapOn = true;
try { _snapOn = localStorage.getItem('oebf-snap') !== 'off'; } catch { /* default on */ }
const _snapBtn = document.getElementById('snap-toggle');
_snapBtn.classList.toggle('active', _snapOn);
_snapBtn.addEventListener('click', () => {
  _snapOn = !_snapOn;
  _snapBtn.classList.toggle('active', _snapOn);
  try { localStorage.setItem('oebf-snap', _snapOn ? 'on' : 'off'); } catch { /* optional */ }
  statusBar.textContent = _snapOn ? 'Snapping on (hold Alt to suspend)' : 'Snapping off';
});

/** Snap function handed to the drawing tools: the shared engine over every path and grid axis. */
function _planSnap(point, { lastPoint = null, suspend = false, tolerance = 0.1, excludePathId } = {}) {
  if (!_snapOn) return { point, kind: 'none', label: '', source: null, guides: [], snapped: false };
  const scene = buildPlanSnapScene({
    paths: [..._elementRegistry.values()].map((r) => r.pathData).filter(Boolean),
    axes: gridManager.getAxes(),
    guides: guideManager.getGuides(),
    lastPoint,
    excludePathId,
    step: _snapSettings.step_m,
  });
  return snapPoint(point, scene, { tolerance, kinds: enabledKinds(_snapSettings), angleStep: _snapSettings.angleStep, suspend });
}

// ── snap settings (#82): which snaps are on, the grid spacing and the angle step ──────────────
let _snapSettings = loadSettings(localStorage);
const _snapDialog = document.getElementById('snap-dialog');
document.getElementById('snap-settings-btn').addEventListener('click', () => {
  const u = unitLabel();
  _snapDialog.innerHTML = `<h3>Snap settings</h3>
    ${TOGGLE_KINDS.map((k) => `<label><input type="checkbox" data-kind="${k}" ${_snapSettings.kinds.includes(k) ? 'checked' : ''}> ${KIND_LABELS[k] ?? k}</label>`).join('')}
    <label class="field">Grid spacing (${u}, 0 = off)<input type="number" id="snap-step" min="0" step="any" value="${toDisplay(_snapSettings.step_m)}"></label>
    <label class="field">Angle step<select id="snap-angle">${ANGLE_STEPS.map((a) => `<option value="${a}" ${a === _snapSettings.angleStep ? 'selected' : ''}>${a ? a + '°' : 'off'}</option>`).join('')}</select></label>
    <div class="actions"><button id="snap-done">Done</button></div>`;
  _snapDialog.showModal();
  _snapDialog.querySelector('#snap-done').addEventListener('click', () => _snapDialog.close());
});
_snapDialog.addEventListener('change', () => {
  const step = parseFloat(_snapDialog.querySelector('#snap-step').value);
  _snapSettings = {
    kinds: TOGGLE_KINDS.filter((k) => _snapDialog.querySelector(`[data-kind="${k}"]`).checked),
    step_m: Number.isFinite(step) && step > 0 ? fromDisplay(step) : 0,
    angleStep: parseInt(_snapDialog.querySelector('#snap-angle').value, 10),
  };
  saveSettings(localStorage, _snapSettings);
});

function _collectSnapTargets() {
  const targets = [];
  const editingPathId = pathEditTool?._pathId ?? null;
  for (const [, reg] of _elementRegistry) {
    const segs = reg.pathData?.segments;
    if (!Array.isArray(segs)) continue;
    if (reg.pathData?.id === editingPathId) continue; // skip self
    for (const seg of segs) {
      if (seg.type !== 'line') continue;
      targets.push(seg.start);
      targets.push(seg.end);
    }
  }
  return targets;
}

export { editorScene };


// ── Detail editor (reusable junction details, #81) ────────────────────────────
function _makeDetailMaterial(hex, libMaterial) {
  return applyOpacity(new THREE.MeshStandardMaterial({
    color: new THREE.Color(hex), roughness: 0.8, metalness: 0.0, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }), libMaterial?.opacity);   // air is see-through in a placed detail too (#269)
}

/**
 * Open the detail editor page on this bundle (#223). It joins the session; its edits (details, junctions, materials,
 * profiles) come back through the store and redraw here (_onRemoteEdits), and Show in 3D arrives as a
 * 'focus-junction' message on the session.
 */
function _openDetailEditor(detailId = null) {
  _openWorkspace('detail', detailId);
}
/** Select a junction (properties panel) and pan the views to it, keeping the current zoom and angle. */
function _focusJunction(junctionId) {
  const p = junctionEditor?.focus(junctionId);
  if (!p) { statusBar.textContent = `Junction ${junctionId} is not in this bundle.`; return; }
  const shift = new THREE.Vector3().subVectors(p, editorScene.controls.target);
  editorScene.perspCamera.position.add(shift);
  if (editorScene.orthoCamera) editorScene.orthoCamera.position.add(new THREE.Vector3(shift.x, shift.y, 0));
  editorScene.controls.target.copy(p);
  editorScene.controls.update();
  statusBar.textContent = `Junction ${junctionId}`;
}

/** Recompute junction geometry for these details and swap only their 3D groups. */
async function _refreshDetailScene(detailIds) {
  const model = await adapter.readJson('model.json');
  const { junctions, grids, libraryMaterials, detailMatMap } = _bundleCtx;
  let changed = 0;
  for (const detailId of detailIds) {
    const { affected } = await refreshDetail({ readJson: (p) => adapter.readJson(p), model, junctions, grids, detailId });
    for (const group of groupsForDetail(editorScene.modelGroup.children, detailId)) {
      editorScene.modelGroup.remove(group);
      group.traverse((c) => c.geometry?.dispose());
    }
    ensureDetailMaterials(detailMatMap, affected, libraryMaterials, _makeDetailMaterial);
    for (const group of buildJunctionDetailMeshes(affected, detailMatMap)) editorScene.modelGroup.add(group);
    changed += affected.length;
  }
  editorScene.setRenderMode(editorScene.getRenderMode());   // the new groups drawn as the rest are, eg in lines mode (#146)
  return changed;
}

/**
 * Edits made in another window on this bundle (#223). A change to details alone redraws only the junctions that use
 * them; anything else reloads the scene from the store, keeping the view and the selection. This window's undo
 * history is kept: it holds only this window's edits.
 */
let _remotePending = new Set();
async function _onRemoteEdits(paths) {
  for (const p of paths) _remotePending.add(p);
  if (_loading || _restoring) { setTimeout(() => _onRemoteEdits([]), 200); return; }   // after the load or undo in hand
  if (!adapter || !_bundleCtx) { _remotePending = new Set(); return; }                // the next load reads them anyway
  const changed = [..._remotePending];
  _remotePending = new Set();
  if (!changed.length) return;
  try {
    const detailIds = changed.map((p) => /^details\/(.+)\.json$/.exec(p)?.[1]);
    const knownDetails = new Set((_bundleCtx.details ?? []).map((d) => d.id));
    if (detailIds.every((id) => id && knownDetails.has(id))) {
      const count = await _refreshDetailScene(detailIds);
      statusBar.textContent = `Detail ${detailIds.join(', ')} updated in another window${count ? ` at ${count} junction${count === 1 ? '' : 's'}` : ''}.`;
      return;
    }
    await _reloadKeepingView();
    for (const p of changed) { const m = /^profiles\/(.+)\.json$/.exec(p); if (m) _offerProfile(m[1]); }
    statusBar.textContent = `${_describePaths(changed)} updated in another window.`;
  } catch (err) {
    _reportError(`An edit from another window could not be shown: ${err.message}`);
  }
}

/** "profile-a, detail-b and 3 more" from bundle paths. */
function _describePaths(paths) {
  const ids = [...new Set(paths.filter((p) => p !== 'model.json').map((p) => p.replace(/^.*\//, '').replace(/\.(json|svg)$/, '')))];
  if (!ids.length) return 'the model index';
  return ids.length <= 2 ? ids.join(' and ') : `${ids.slice(0, 2).join(', ')} and ${ids.length - 2} more`;
}

/** Reload the scene from the bundle, keeping the cameras where they are and the selection. */
async function _reloadKeepingView() {
  const view = {
    position: editorScene.perspCamera.position.clone(), target: editorScene.controls.target.clone(),
    orthoPosition: editorScene.orthoCamera.position.clone(), orthoZoom: editorScene.orthoCamera.zoom,
  };
  const selected = _selectedElementId;
  await _loadAndRenderBundle(adapter, { keepView: true });
  editorScene.perspCamera.position.copy(view.position);
  editorScene.controls.target.copy(view.target);
  editorScene.controls.update();
  editorScene.orthoCamera.position.copy(view.orthoPosition);
  editorScene.orthoCamera.zoom = view.orthoZoom;
  editorScene.orthoCamera.updateProjectionMatrix();
  editorScene.requestRender();
  if (selected && _elementRegistry.has(selected)) _selectElement(selected);
  else if (_selectedSpaceId && _spaces.has(_selectedSpaceId)) _selectSpace(_selectedSpaceId);
  else if (_selectedFreeObjectId) _showFreeObjectProps(_selectedFreeObjectId);   // (#350)
  else if (_selectedAssemblyId) _selectAssembly(_selectedAssemblyId);
  else props.empty('Select an element to see properties.');
}
// ── Demo mode and a read-only hook for headless checks ────────────────────────
window.__editor = {
  adapter: () => adapter,
  session: () => session,
  junctions: () => _bundleCtx?.junctions ?? [],
  detailGroups: (id) => groupsForDetail(editorScene.modelGroup.children, id),
  junctionMarkers: () => (junctionEditor?._junctions ?? []).map((j) => ({ id: j.id, x: j.point.x, y: j.point.y, z: j.point.z, detailId: j.detailId })),
  openDetailEditor: _openDetailEditor,
  openWorkspace: _openWorkspace,
  profileShown: () => ({ ..._profileShown }),
  hasWorkspace: () => !!_presence?.has(ROLES.WORKSPACE),
  focusJunction: _focusJunction,
  elementMeshes: (id) => editorScene.modelGroup.children.filter((c) => c.userData?.elementId === id).length,
  storeys: () => storeyManager,
  scene: () => editorScene.modelGroup,
  cameraTarget: () => ({ x: editorScene.controls.target.x, y: editorScene.controls.target.y, z: editorScene.controls.target.z }),
  showJunction: (id) => { const j = junctionEditor?._junctions.find((x) => x.id === id); if (j) junctionEditor._showProps(j.id, j.elementIds, j.rule); return !!j; },
  status: () => statusBar.textContent,
  renderFrames: () => editorScene.renderFrames,
  // For headless checks. Rendering is on demand, so the camera's world matrix is only refreshed when a frame is
  // drawn: update it here, or a worldToScreen or click straight after projects through the old view.
  lookAt: (eye, target) => { editorScene.perspCamera.position.set(...eye); editorScene.controls.target.set(...target); editorScene.controls.update(); editorScene.perspCamera.updateMatrixWorld(); },
  registryPaths: () => [..._elementRegistry.values()].map((r) => r.pathData).filter(Boolean),
  planSnap: _planSnap,
  junctionMarkers2: () => (junctionEditor?._junctions ?? []).map((j) => ({ id: j.id, x: j.point.x, y: j.point.y })),
  registry: () => [..._elementRegistry].map(([id, r]) => [id, r.pathData?.id, r.pathData?.segments?.map((g) => [g.start.x, g.start.y, g.end.x, g.end.y])]),
  selectedId: () => _selectedElementId,
  openingOutline: (id) => _openings.get(id)?.boundaryPath ?? null,   // for headless checks (#313)
  coursing: () => coursingOn(),
  setCoursing: (on) => setCoursing(on),
  meshInfo: (id) => editorScene.modelGroup.children.filter((c) => c.userData?.elementId === id).map((m) => ({ bondedEnds: m.userData.bondedEnds ?? [], vertices: m.geometry.attributes.position.count, planes: m.material.clippingPlanes?.length ?? 0 })),   // for headless checks (#199)
  setLength: (elementId, segIndex, text) => _applySegmentLength(elementId, segIndex, { value: text }, ''),   // for headless checks
  openJunctionDialog: _openJunctionDialog,
  openJunctionSurvey: _openJunctionSurvey,
  openings: () => [..._openings.values()].map((o) => ({ ...o.entity, drawn: !!o.object })),
  /** Spaces (#302) as drawn: the entity, its derived status and areas, and whether it is shown (its storey visible). */
  spaces: () => [..._derivedSpaces.values()].map((d) => ({
    ...d.space, status: d.status, net_area_m2: d.net_area_m2, gross_area_m2: d.gross_area_m2, net_perimeter_m: d.net_perimeter_m,
    boundary: d.boundary, shown: !!_spaceOverlay?.children.find((g) => g.userData.spaceId === d.space.id)?.visible,
  })),
  selectedSpaceId: () => _selectedSpaceId,
  freeObjects: () => [..._objects.values()].filter(isFreeObject),   // for headless checks (#350)
  selectedFreeObjectId: () => _selectedFreeObjectId,
  /** Assemblies (#357), for headless checks: the group files, the selection, and the parts drawn highlighted. */
  assemblies: () => [..._assemblies.values()],
  selectedAssemblyId: () => _selectedAssemblyId,
  pickedIds: () => [..._picked],
  highlighted: () => {
    const ids = new Set();
    for (const g of [editorScene.modelGroup, _objectGroup]) g.traverse((c) => { if (c.isMesh && c.material.emissive?.getHex()) ids.add(_partOfMesh(c)); });
    return [...ids].filter(Boolean).sort();
  },
  objectHandle: () => objectMoveTool.handleWorldPosition(),
  /** X-ray state (#172): how many object parts and outlines sit inside walls, and how many draw through them. */
  xray: () => {
    const parts = [];
    _objectGroup.traverse((c) => { if (c.userData.xrayable) parts.push(c); });
    return { on: editorScene.getXray(), inWalls: parts.length, throughWalls: parts.filter((c) => !c.material.depthTest).length };
  },
  worldToScreen: (x, y, z = 0) => {
    const r = canvas.getBoundingClientRect();
    const camera = editorScene.getActiveCamera();
    camera.updateMatrixWorld();   // as lookAt: no frame may have been drawn since the camera moved
    const v = new THREE.Vector3(x, y, z).project(camera);
    return { clientX: r.left + ((v.x + 1) / 2) * r.width, clientY: r.top + ((1 - v.y) / 2) * r.height };
  },
};

// ── Starter models (#118): the welcome overlay lists them; ?demo opens the default, ?demo=<id> another ─────
// Choosing one opens it in memory at once, as the workspace's File menu does (#237). Save writes it as a .oebfz;
// Save to folder (Chromium browsers) writes it into a new folder and carries on editing there.
async function _fetchStarter(starter) {
  const resp = await fetch(import.meta.env.BASE_URL + starter.file);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return MemoryAdapter.fromFile(new File([await resp.blob()], starter.file));
}

/** Write every file of an in-memory bundle into a folder and carry on editing there. */
async function _moveToFolder(memory, handle) {
  // the open bundle: its unsaved edits are written into its memory copy first
  if (memory === adapter && session) await session.store.flush();
  const files = memory === adapter && session ? session.store.base._map : memory._map;
  const folder = new FsaAdapter(handle);
  for (const [path, text] of files) await folder.writeRaw(path, text);
  _useAdapter(folder);
  await _loadAndRenderBundle(adapter);
  _enableEditorTools();
  _setBundleOpen(handle.name);
  saveBtn.disabled = false;
  return files.size;
}

/** What Save does with an example opened in memory. */
const STARTER_SAVE_NOTE = window.showDirectoryPicker
  ? 'Save writes it as a .oebfz file; Save to folder keeps working on it as files.'
  : 'Save writes it as a .oebfz file.';

/** Open an example in memory: from the welcome screen or a ?demo link. */
async function _openStarter(starter) {
  try {
    _dismissWelcome();
    statusBar.textContent = `Opening ${starter.title}…`;
    _useAdapter(await _fetchStarter(starter));
    await _loadAndRenderBundle(adapter);
    _enableEditorTools();
    _setBundleOpen(adapter.name);
    saveBtn.disabled = false;
    statusBar.textContent = `Opened the ${starter.title.toLowerCase()} example. ${STARTER_SAVE_NOTE}`;
  } catch (e) { _reportError(`The example did not open: ${e.message}`); }
}

document.getElementById('welcome-starters-note').textContent = `The example opens at once. ${STARTER_SAVE_NOTE}`;
for (const starter of STARTERS) {
  const btn = document.createElement('button');
  btn.className = 'welcome-starter';
  const title = document.createElement('strong'); title.textContent = starter.title;
  const about = document.createElement('span'); about.textContent = starter.description;
  btn.append(title, about);
  btn.addEventListener('click', () => _openStarter(starter));
  document.getElementById('welcome-starters').appendChild(btn);
}

{
  const params = new URLSearchParams(window.location.search);
  if (sessionIdFromUrl()) _joinFromUrl(sessionIdFromUrl());
  else if (params.has('live')) {
    // The live copy is served from its own origin once one is set (#150): go there, where the editor and API are same-origin.
    const to = liveRedirect(LIVE_ORIGIN, location);
    if (to) location.replace(to); else _openLive(params.get('live'));
  }
  else if (params.has('demo')) _openStarter(starterFor(params.get('demo')));
}

// ── ?session=<id>: a bundle another window has open (#223); this window joins its live sync ─────────
async function _joinFromUrl(id) {
  const timer = createJoinTimer({ label: 'model editor join' });
  timer.mark('page');
  try {
    statusBar.textContent = 'Joining the bundle open in another window…';
    _useSession(await joinSession(id, { onRetry: (n, of) => { statusBar.textContent = joinRetryText(n, of); }, timer }));
    statusBar.textContent = `Loading ${adapter.name ?? 'the bundle'}…`;
    await _loadAndRenderBundle(adapter);
    timer.mark('loaded');
    _enableEditorTools();
    _setBundleOpen(adapter.name);
    saveBtn.disabled = false;
    // opened by the workspace's Show in model (#226): show what it asked for
    const q = new URLSearchParams(window.location.search);
    if (q.get('profile')) session.sync.send(MSG.MODEL_SHOWN, { kind: 'profile', id: q.get('profile'), count: _showProfileInModel(q.get('profile')) });
    else if (q.get('junction')) _focusJunction(q.get('junction'));
    afterNextFrame().then(() => timer.finish('drawn'));
  } catch (e) { timer.finish('failed', e.message); _reportError(`The bundle did not open: ${e.message}`); }
}

// ── The private live copy (?live): a bundle on the server, behind a password, saved as it is edited ─────────
async function _openLive(which = '') {
  const copy = liveCopyFor(which);
  if (!copy) { _reportError(`There is no live copy called "${which}".`); return; }
  try {
    statusBar.textContent = 'Opening the live copy…';
    const live = new ServerAdapter(copy.base, copy.name);
    try { live.name = (await live.readJson('manifest.json')).project_name ?? live.name; } catch { /* keep the default name */ }
    _useAdapter(live);
    await _loadAndRenderBundle(adapter);
    _enableEditorTools();
    _setBundleOpen(`${adapter.name} (live)`);
    saveBtn.disabled = false;
  } catch (e) { _reportError(`The live copy did not open: ${e.message}. It needs its password and the oebf-live service.`); }
}

// ── Save to folder: a bundle held in memory is written into a new <name>.oebf folder inside the folder picked, and
// the editor carries on there. Never into an existing folder, whose leftover files would mix with this bundle (#147).
async function _saveToFolder() {
  if (adapter?.type !== 'memory') return;
  let parent;
  try { parent = await window.showDirectoryPicker({ mode: 'readwrite', id: 'oebf-save-folder', startIn: 'documents' }); }
  catch (e) { if (e.name !== 'AbortError') _reportError(`Save to folder failed: ${e.message}`); return; }
  try {
    statusBar.textContent = `Saving to ${parent.name}…`;
    await _writeModelJson();
    const handle = await newBundleFolder(parent, adapter.name);
    const count = await _moveToFolder(adapter, handle);
    statusBar.textContent = `Saved ${count} files to ${parent.name}/${handle.name}. Save now writes into that folder.`;
  } catch (e) { _reportError(`Save to folder failed: ${e.message}`); }
}
document.getElementById('save-folder-btn').addEventListener('click', _saveToFolder);

// ── Junctions: list, and make one by hand ─────────────────────────────────────

function _populateJunctionList() {
  const list = document.getElementById('junctions-list');
  list.innerHTML = '';
  for (const j of _bundleCtx?.junctions ?? []) {
    const el = document.createElement('div');
    el.className = 'tree-item';
    el.dataset.junctionId = j.id;
    const span = document.createElement('span');
    span.className = 'tree-item-name';
    span.textContent = j.id;
    span.title = [j.rule, j.detail_id].filter(Boolean).join(' · ');
    el.appendChild(span);
    el.addEventListener('click', () => _focusJunction(j.id));
    list.appendChild(el);
  }
}

document.getElementById('add-junction-btn').addEventListener('click', () => _openJunctionDialog());

/** A small form: elements, rule, a place on a grid at a level, and optionally a detail. Creates the Junction on OK. */
async function _openJunctionDialog() {
  if (!adapter) return;
  document.getElementById('junction-dialog')?.remove();

  let model = {};
  try { model = await readEntity(adapter, 'model.json'); } catch { /* new bundle */ }
  const elementIds = [..._elementRegistry].filter(([, r]) => r.kind === 'element').map(([id]) => id);
  const grids = gridManager.getGrids().map((g) => ({
    ...g, axes: gridManager.getAxes().filter((a) => a.gridId === g.id).map(({ key, gridId, visible, object3d, ...axis }) => axis),
  }));
  const levels = storeyManager.getAll();
  const detailIds = model.details ?? [];
  const existingIds = (_bundleCtx?.junctions ?? []).map((j) => j.id);

  const css = 'background:#2a2a2a;color:#ddd;border:1px solid #444;padding:4px 8px;border-radius:3px;font-size:12px;width:100%';
  const mk = (tag, props = {}, style) => { const n = Object.assign(document.createElement(tag), props); if (style) n.style.cssText = style; return n; };
  const options = (sel, items) => items.forEach(([value, text]) => sel.append(mk('option', { value, textContent: text })));
  const row = (label, ...controls) => {
    const r = mk('div', { className: 'prop-row' });
    r.append(mk('label', { textContent: label }), ...controls);
    return r;
  };

  const overlay = mk('div', { id: 'junction-dialog' }, 'position:fixed;inset:0;background:rgba(0,0,0,0.55);z-index:100;display:flex;align-items:center;justify-content:center');
  const box = mk('div', {}, 'background:#1e1e1e;border:1px solid #444;border-radius:6px;padding:16px 18px;width:420px;max-height:90vh;overflow:auto;color:#ddd;font-size:12px');
  box.append(mk('h3', { textContent: 'New junction' }, 'margin:0 0 10px;font-size:14px'));

  const elementSel = mk('select', { id: 'jd-elements', multiple: true, size: Math.min(8, Math.max(3, elementIds.length)) }, css);
  options(elementSel, elementIds.map((id) => [id, id]));
  const primarySel = mk('select', { id: 'jd-primary' }, css);
  const ruleSel = mk('select', { id: 'jd-rule' }, css);
  options(ruleSel, JUNCTION_RULES.map((r) => [r, r]));
  const detailSel = mk('select', { id: 'jd-detail' }, css);
  options(detailSel, [['', '(no detail)'], ...detailIds.map((d) => [d, d])]);

  const gridSel = mk('select', { id: 'jd-grid' }, css);
  options(gridSel, grids.map((g) => [g.id, g.description]));
  const nsSel = mk('select', { id: 'jd-axis-ns' }, css);
  const ewSel = mk('select', { id: 'jd-axis-ew' }, css);
  const levelSel = mk('select', { id: 'jd-level' }, css);
  options(levelSel, levels.map((s) => [s.id, `${s.name} (${toDisplay(s.z_m)} ${unitLabel()})`]));
  const offsetInp = mk('input', { id: 'jd-offset', type: 'text', value: '0', title: 'Above (or below) the level, eg 1000 for 1 m' }, css);
  const idInp = mk('input', { id: 'jd-id', type: 'text' }, css);
  const where = mk('div', { id: 'jd-where' }, 'opacity:0.65;margin:2px 0 6px');
  const errors = mk('div', { id: 'jd-errors' }, 'color:#fc6;margin:8px 0;min-height:16px');

  const nsRow = row('North-south axis', nsSel);
  const ewRow = row('East-west axis', ewSel);
  const gridNow = () => grids.find((x) => x.id === gridSel.value);
  const axisNow = (sel) => gridNow()?.axes.find((a) => a.id === sel.value);
  const axisText = (a) => {
    if (a.direction === 'x' || a.direction === 'y') return `${a.id} (${a.direction === 'y' ? 'x' : 'y'}=${toDisplay(a.offset_m)} ${unitLabel()})`;
    return `${a.id} (${describeAxis(a, (m) => `${toDisplay(m)} ${unitLabel()}`)})`;
  };
  // the second axis follows the first when the two do not meet
  const meetSecond = () => {
    const a = axisNow(nsSel), b = axisNow(ewSel);
    if (a && b && !axesProblem(a, b)) return;
    const next = meetingAxis(a, axisChoices(gridNow()).second);
    if (next) ewSel.value = next.id;
  };
  const fillAxes = () => {
    const g = gridNow();
    const { first, second } = axisChoices(g);
    nsSel.replaceChildren(); ewSel.replaceChildren();
    options(nsSel, first.map((a) => [a.id, axisText(a)]));
    options(ewSel, second.map((a) => [a.id, axisText(a)]));
    const turned = isTurnedGrid(g);
    nsRow.firstChild.textContent = turned ? 'First axis' : 'North-south axis';
    ewRow.firstChild.textContent = turned ? 'Second axis' : 'East-west axis';
    meetSecond();
  };
  const spec = () => {
    const picked = [...elementSel.selectedOptions].map((o) => o.value);
    const chosen = picked.includes(primarySel.value) ? [primarySel.value, ...picked.filter((x) => x !== primarySel.value)] : picked;
    const useLocation = gridSel.value && nsSel.value && ewSel.value && levelSel.value;
    const offset = parseDimension(offsetInp.value || '0', { unit: getUnit() });
    return {
      elements: chosen, rule: ruleSel.value, detail_id: detailSel.value || null,
      location: useLocation ? { grid_id: gridSel.value, axes: [nsSel.value, ewSel.value], level_id: levelSel.value, level_offset_m: offset ?? NaN } : null,
    };
  };
  const fillPrimary = () => {
    const picked = [...elementSel.selectedOptions].map((o) => o.value);
    const keep = picked.includes(primarySel.value) ? primarySel.value : picked[0];
    primarySel.replaceChildren();
    options(primarySel, picked.map((id) => [id, id]));
    if (keep) primarySel.value = keep;
  };
  const refresh = () => {
    const s = spec();
    const ns = axisNow(nsSel), ew = axisNow(ewSel);
    const lv = levels.find((l) => l.id === levelSel.value);
    where.textContent = '';
    if (ns && ew && lv && s.location && Number.isFinite(s.location.level_offset_m)) {
      try {
        const at = intersectAxes(ns, ew);
        where.textContent = `At x ${toDisplay(at.x)}, y ${toDisplay(at.y)}, z ${toDisplay(lv.z_m + s.location.level_offset_m)} ${unitLabel()}`;
      } catch (err) { where.textContent = err.message; }
    }
    if (!idInp.dataset.touched) idInp.value = nextJunctionId(existingIds, s);
  };
  gridSel.addEventListener('change', () => { fillAxes(); refresh(); });
  elementSel.addEventListener('change', () => { fillPrimary(); refresh(); });
  nsSel.addEventListener('change', meetSecond);
  for (const c of [primarySel, ruleSel, detailSel, nsSel, ewSel, levelSel, offsetInp]) c.addEventListener('change', refresh);
  offsetInp.addEventListener('input', refresh);
  idInp.addEventListener('input', () => { idInp.dataset.touched = '1'; });

  box.append(
    row('Elements', elementSel),
    mk('div', { textContent: 'Ctrl-click to pick several (at least two).' }, 'opacity:0.55;margin:0 0 6px'),
    row('Primary member', primarySel),
    row('Rule', ruleSel),
    row('Detail', detailSel),
    mk('h3', { textContent: 'Place on a grid' }, 'margin:10px 0 4px;font-size:12px;opacity:0.7'),
    row('Grid', gridSel), nsRow, ewRow,
    row('Level', levelSel), row(`Offset (${unitLabel()})`, offsetInp), where,
    row('ID', idInp), errors,
  );
  const buttons = mk('div', {}, 'display:flex;gap:8px;justify-content:flex-end');
  const create = mk('button', { id: 'jd-create', textContent: 'Create' }, 'padding:5px 14px;cursor:pointer;background:#2a4a2a;color:#8f8;border:1px solid #555;border-radius:3px');
  const cancel = mk('button', { id: 'jd-cancel', textContent: 'Cancel' }, 'padding:5px 14px;cursor:pointer;background:#333;color:#ddd;border:1px solid #555;border-radius:3px');
  buttons.append(cancel, create);
  box.append(buttons);
  overlay.append(box);
  document.body.append(overlay);

  cancel.addEventListener('click', () => overlay.remove());
  create.addEventListener('click', async () => {
    const s = spec();
    const problems = validateNewJunction(s, { elementIds, grids, levelIds: levels.map((l) => l.id), detailIds });
    const id = idInp.value.trim();
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) problems.push({ field: 'id', message: 'The id uses lower-case letters, numbers and hyphens.' });
    else if (existingIds.includes(id)) problems.push({ field: 'id', message: `A junction called ${id} already exists.` });
    errors.textContent = problems.map((p) => p.message).join(' ');
    if (problems.length) return;
    try {
      await _createJunction(id, s);
      overlay.remove();
    } catch (err) {
      errors.textContent = `Not created: ${err.message}`;
    }
  });

  fillAxes();
  refresh();
  elementSel.focus();
}

function _createJunction(id, spec) { return journal.track(_createJunctionNow(id, spec)); }   // one undo step (#230)
async function _createJunctionNow(id, spec) {
  const entity = buildJunction(id, spec);
  await writeEntity(adapter, `junctions/${id}.json`, entity);
  await _updateModelJson((m) => withJunctionRegistered(m, id));
  await _writeModelJson();            // elements, grids and storeys added this session are in the files before the reload
  await _loadAndRenderBundle(adapter, { keepView: true });
  _focusJunction(id);
  statusBar.textContent = `Junction ${id} made${entity.detail_id ? ` with ${entity.detail_id}` : ''}.`;
}

// ── Junction survey: find where walls meet, group by type, apply a detail per type (#129) ──

/**
 * The survey's inputs: every element and slab as a polyline of its path's segment ends with its IFC type and profile
 * (slabs with their elevation, thickness and boundary path, #310, #345, and edge slopes; walls with what their top is
 * attached to, #371), the profile widths and heights, and the bundle's junctions.
 * Entities are read once per load (an edit here drops its entry); profiles every time, as a library import can
 * overwrite one without a reload.
 */
async function _surveyInputs() {
  const cache = (_bundleCtx._survey ??= { ifcTypes: new Map(), slabLevels: new Map(), attached: new Map() });
  const elements = [];
  for (const [id, reg] of _elementRegistry) {
    if (!reg.pathData || (reg.kind !== 'element' && reg.kind !== 'slab')) continue;
    if (!cache.ifcTypes.has(id)) {
      const entity = await readEntity(adapter, reg.kind === 'slab' ? `slabs/${id}.json` : `elements/${id}.json`).catch(() => null);
      cache.ifcTypes.set(id, entity?.ifc_type ?? (reg.kind === 'slab' ? 'IfcSlab' : null));
      cache.attached.set(id, entity?.top_attach);
      if (reg.kind === 'slab') cache.slabLevels.set(id, { elevation_m: entity?.elevation_m, thickness_m: entity?.thickness_m, boundary_path_id: entity?.boundary_path_id, edge_slopes_deg: entity?.edge_slopes_deg });
    }
    const el = { id, ifc_type: cache.ifcTypes.get(id), profile_id: reg.profileId ?? null, points: pathPolyline(reg.pathData) };
    if (reg.kind !== 'slab') {
      const attach = cache.attached.get(id);
      elements.push(attach ? { ...el, top_attach: attach } : el);
      continue;
    }
    const { edge_slopes_deg, ...levels } = cache.slabLevels.get(id);
    elements.push({ ...el, ...levels, ...surveyRoofFields({ edge_slopes_deg }, reg.pathData) });
  }
  const profiles = {};
  for (const pid of new Set(elements.map((e) => e.profile_id).filter(Boolean))) {
    const p = await readEntity(adapter, `profiles/${pid}.json`).catch(() => null);
    profiles[pid] = { width: p?.width ?? null, height: p?.height_limit_m ?? null };
  }
  const junctions = (_bundleCtx.junctions ?? []).filter((j) => Array.isArray(j.elements));
  return { elements, profiles, junctions };
}

/** Element id -> half its profile width, for placing T junctions (junctionPoint's halfWidths). */
function _halfWidths({ elements, profiles }) {
  return new Map(elements.filter((e) => profiles[e.profile_id]).map((e) => [e.id, profiles[e.profile_id].width / 2]));
}

const _surveyCycler = createCycler();

/** Write new junction entities, registered in model.json, as one undo step; then reload keeping the view. */
function _writeSurveyJunctions(created, updated = []) { return journal.track(_writeSurveyJunctionsNow(created, updated)); }
async function _writeSurveyJunctionsNow(created, updated) {
  for (const e of [...created, ...updated]) await writeEntity(adapter, `junctions/${e.id}.json`, e);
  if (created.length) await _updateModelJson((m) => created.reduce((acc, e) => withJunctionRegistered(acc, e.id), m));
  await _writeModelJson();            // elements, grids and storeys added this session are in the files before the reload
  await _loadAndRenderBundle(adapter, { keepView: true });
}

/** The Junction survey panel: counts, the junctions found where walls meet, and one row per type of junction. */
async function _openJunctionSurvey() {
  if (!adapter || !_bundleCtx) { statusBar.textContent = 'Open a bundle first.'; return; }
  document.getElementById('junction-survey')?.remove();

  const css = 'background:#2a2a2a;color:#ddd;border:1px solid #444;padding:3px 6px;border-radius:3px;font-size:12px';
  const btnCss = 'padding:3px 10px;cursor:pointer;background:#333;color:#ddd;border:1px solid #555;border-radius:3px;font-size:12px';
  const mk = (tag, props = {}, style) => { const n = Object.assign(document.createElement(tag), props); if (style) n.style.cssText = style; return n; };

  // A floating panel, not a modal: Show pans the 3D view behind it
  const panel = mk('div', { id: 'junction-survey' }, 'position:fixed;top:56px;right:16px;z-index:100;background:#1e1e1e;border:1px solid #444;border-radius:6px;padding:12px 14px;width:min(640px,calc(100vw - 32px));max-height:80vh;overflow:auto;color:#ddd;font-size:12px;box-shadow:0 4px 16px rgba(0,0,0,0.5)');
  const head = mk('div', {}, 'display:flex;align-items:center;justify-content:space-between;margin-bottom:8px');
  const close = mk('button', { id: 'js-close', textContent: 'Close', title: 'Close the junction survey' }, btnCss);
  head.append(mk('h3', { textContent: 'Junction survey' }, 'margin:0;font-size:14px'), close);
  const summary = mk('div', { id: 'js-summary' }, 'margin:0 0 8px');
  const actions = mk('div', {}, 'display:flex;gap:10px;align-items:center;margin:0 0 8px;flex-wrap:wrap');
  const addBtn = mk('button', { id: 'js-add-found' }, 'padding:4px 12px;cursor:pointer;background:#2a4a2a;color:#8f8;border:1px solid #555;border-radius:3px;font-size:12px');
  const overwrite = mk('input', { id: 'js-overwrite', type: 'checkbox' });
  const overwriteLabel = mk('label', { title: 'Apply to all also replaces a detail a junction already has' }, 'display:flex;gap:4px;align-items:center;cursor:pointer');
  overwriteLabel.append(overwrite, document.createTextNode('Replace existing details'));
  actions.append(addBtn, overwriteLabel);
  const table = mk('table', { id: 'js-types' }, 'width:100%;border-collapse:collapse');
  const note = mk('div', { id: 'js-note' }, 'opacity:0.6;margin-top:8px');
  note.textContent = 'Model a detail for a type (New detail), come back and Apply it to all the junctions of that type. Apply to all also adds the found junctions of that type.';
  panel.append(head, summary, actions, table, note);
  document.body.append(panel);
  close.addEventListener('click', () => panel.remove());

  const busy = (on) => panel.querySelectorAll('button:not(#js-close), select').forEach((b) => { b.disabled = on; });

  const render = async () => {
    const inputs = await _surveyInputs();
    const found = detectJunctions(inputs);
    const all = [...inputs.junctions, ...found.map((f) => f.entity)];
    const groups = surveyJunctions(all, inputs);
    const foundById = new Map(found.map((f) => [f.id, f]));
    const existingById = new Map(inputs.junctions.map((j) => [j.id, j]));
    const posCtx = { ..._bundleCtx.positionCtx, followElements: true, halfWidths: _halfWidths(inputs), survey: inputs };
    let detailIds = [];
    try { detailIds = (await readEntity(adapter, 'model.json')).details ?? []; } catch { /* no model yet */ }
    if (!panel.isConnected) return;

    summary.textContent = surveySummary({ existing: inputs.junctions.length, found: found.length, types: groups.length });
    const addLabel = addFoundLabel(found.length);
    addBtn.textContent = addLabel ?? 'No junctions to add';
    addBtn.disabled = !addLabel;
    addBtn.onclick = async () => {
      busy(true);
      try {
        await _writeSurveyJunctions(found.map((f) => f.entity));
        statusBar.textContent = `Added ${found.length} junction${found.length === 1 ? '' : 's'} where walls meet.`;
      } catch (err) { _reportError(`Junctions not added: ${err.message}`); }
      await render();
    };

    table.replaceChildren();
    const hr = mk('tr');
    for (const h of ['Type', 'Count', 'With detail', 'Levels', 'Detail', '']) hr.append(mk('th', { textContent: h }, 'text-align:left;padding:3px 4px;border-bottom:1px solid #444;opacity:0.7;font-weight:normal'));
    table.append(hr);
    if (!groups.length) {
      const tr = mk('tr');
      tr.append(mk('td', { colSpan: 6, textContent: 'No junctions yet, and no walls that meet.' }, 'padding:6px 4px;opacity:0.7'));
      table.append(tr);
    }

    for (const group of groups) {
      const tr = mk('tr', { className: 'js-row' }, 'border-bottom:1px solid #333');
      tr.dataset.key = group.key;
      const cell = (content, style = '') => { const td = mk('td', {}, `padding:4px;vertical-align:middle;${style}`); td.append(content); tr.append(td); return td; };
      const unadded = group.junction_ids.filter((id) => foundById.has(id)).length;

      cell(mk('span', { className: 'js-label', textContent: typeLabel(group), title: group.key }));
      cell(mk('span', { className: 'js-count', textContent: unadded ? `${group.junction_ids.length} (${unadded} found)` : String(group.junction_ids.length) }));
      cell(mk('span', { className: 'js-with-detail', textContent: `${group.with_detail}${group.detail_ids.length ? ` (${group.detail_ids.join(', ')})` : ''}` }));
      const points = group.junction_ids.map((id) => {
        const f = foundById.get(id);
        return f ? f.point : junctionPoint(existingById.get(id), posCtx);
      });
      cell(mk('span', { textContent: distinctLevels(points).map((z) => toDisplay(z)).join(', ') + ` ${unitLabel()}` }), 'white-space:nowrap');

      const sel = mk('select', { className: 'js-detail' }, css);
      for (const [value, text] of [['', '(none)'], ...detailIds.map((d) => [d, d])]) sel.append(mk('option', { value, textContent: text }));
      if (group.detail_ids.length === 1 && detailIds.includes(group.detail_ids[0])) sel.value = group.detail_ids[0];
      cell(sel);

      const buttons = mk('div', {}, 'display:flex;gap:4px;flex-wrap:wrap');
      const apply = mk('button', { className: 'js-apply', textContent: 'Apply to all', title: 'Use the chosen detail at every junction of this type (adds the found ones too)' }, btnCss);
      const show = mk('button', { className: 'js-show', textContent: 'Show', title: 'Show the junctions of this type in turn' }, btnCss);
      const newDetail = mk('button', { className: 'js-new-detail', textContent: 'New detail', title: 'Model a detail for this type in the workspace' }, btnCss);
      buttons.append(apply, show, newDetail);
      cell(buttons);
      table.append(tr);

      apply.addEventListener('click', async () => {
        const detailId = sel.value;
        if (!detailId) { statusBar.textContent = 'Choose a detail to apply first.'; return; }
        busy(true);
        try {
          // The files as they are, not the loaded junctions (those carry computed geometry)
          const raw = [];
          for (const id of group.junction_ids) {
            if (existingById.has(id)) raw.push(await readEntity(adapter, `junctions/${id}.json`));
          }
          const updated = assignDetailToGroup(raw, group, detailId, { overwrite: overwrite.checked });
          const created = group.junction_ids.filter((id) => foundById.has(id)).map((id) => ({ ...foundById.get(id).entity, detail_id: detailId }));
          if (!updated.length && !created.length) {
            statusBar.textContent = `Every junction of this type already has a detail${overwrite.checked ? '' : '; tick Replace existing details to change them'}.`;
          } else {
            await _writeSurveyJunctions(created, updated);
            const n = updated.length + created.length;
            statusBar.textContent = `${detailId} applied at ${n} junction${n === 1 ? '' : 's'}.`;
          }
        } catch (err) { _reportError(`Detail not applied: ${err.message}`); }
        await render();
      });

      show.addEventListener('click', () => {
        const ids = group.junction_ids.filter((id) => existingById.has(id));
        const id = _surveyCycler.next(group.key, ids);
        if (!id) { statusBar.textContent = 'These junctions are only found, not yet in the bundle: add them first.'; return; }
        _focusJunction(id);
        statusBar.textContent = `Junction ${id} (${ids.indexOf(id) + 1} of ${ids.length}): ${typeLabel(group)}`;
      });

      newDetail.addEventListener('click', () => {
        _openDetailEditor(null);
        const kind = group.plane ? `${group.plane} detail` : 'detail';
        statusBar.textContent = `Model the ${kind} for "${typeLabel(group)}" in the workspace, then come back to the junction survey and apply it.`;
      });
    }
  };

  try { await render(); } catch (err) { _reportError(`Junction survey failed: ${err.message}`); }
}

document.getElementById('survey-junctions-btn').addEventListener('click', () => _openJunctionSurvey());

/** The element panel's Junctions fold: the junctions this element is in, nearest to where it was clicked first (#129). */
async function _addJunctionRows(view, id, gen) {
  if (!adapter || !_bundleCtx) return;
  let inputs;
  try { inputs = await _surveyInputs(); } catch { return; }
  if (gen !== _propsGen) return;
  const fold = view.fold('properties', 'element.junctions', 'Junctions', { open: true });
  const btnCss = 'padding:2px 8px;cursor:pointer;background:#333;color:#ddd;border:1px solid #555;border-radius:3px;font-size:11px';
  const mk = (tag, props = {}, style) => { const n = Object.assign(document.createElement(tag), props); if (style) n.style.cssText = style; return n; };

  const posCtx = { ..._bundleCtx.positionCtx, followElements: true, halfWidths: _halfWidths(inputs), survey: inputs };
  const click = _clickPoint?.elementId === id ? _clickPoint.point : null;
  const rows = junctionsOfElement(inputs.junctions, id, (j) => junctionPoint(j, posCtx), click);
  if (!rows.length) {
    const empty = mk('div', { className: 'ej-empty' }, 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;opacity:0.85');
    const survey = mk('button', { className: 'ej-survey', textContent: 'Survey junctions…' }, btnCss);
    survey.addEventListener('click', () => _openJunctionSurvey());
    empty.append(mk('span', { textContent: 'No junctions on this element.' }), survey);
    fold.append(empty);
    return;
  }
  rows.forEach(({ junction: j, distance }, i) => {
    const row = mk('div', { className: 'ej-row' }, 'padding:4px 0;border-bottom:1px solid #333');
    row.dataset.junctionId = j.id;
    const label = typeLabel(surveyJunctions([j], inputs)[0]);   // a group of one: its profiles split as the key joins them
    row.append(mk('div', { textContent: j.id }, 'font-weight:bold'));
    row.append(mk('div', { className: 'ej-type', textContent: label }, 'opacity:0.8'));
    row.append(mk('div', { className: 'ej-detail', textContent: j.detail_id ?? 'no detail' }, j.detail_id ? '' : 'opacity:0.6'));
    if (i === 0 && distance != null) row.append(mk('div', { className: 'ej-distance', textContent: formatDistance(distance, toDisplay, unitLabel()) }, 'opacity:0.6'));
    const buttons = mk('div', {}, 'display:flex;gap:4px;margin-top:3px');
    const show = mk('button', { className: 'ej-show', textContent: 'Show' }, btnCss);
    show.addEventListener('click', () => _focusJunction(j.id));
    buttons.append(show);
    if (j.detail_id) {
      const edit = mk('button', { className: 'ej-edit-detail', textContent: 'Edit detail' }, btnCss);
      edit.addEventListener('click', () => _openDetailEditor(j.detail_id));
      buttons.append(edit);
    }
    row.append(buttons);
    fold.append(row);
  });
}

// ── Openings: doors and windows cut into a wall, holes through a slab (#258) ──

const _openingGroup = new THREE.Group();
_openingGroup.name = 'openings';
editorScene.overlayGroup.add(_openingGroup);
/**
 * boundaryPath: a slab opening's plan outline (its boundary_path_id), read when the opening is loaded; a wall opening
 * is drawn from its host's path in _elementRegistry instead.
 * @type {Map<string, { entity: object, object: THREE.LineSegments|null, boundaryPath?: object|null }>}
 */
const _openings = new Map();

/** The path an opening is drawn and cut from: a slab opening's own outline, a wall opening's host path. */
function _openingPathData(entity) {
  if (isSlabOpening(entity)) return _elementRegistry.has(entity.host_element_id) ? (_openings.get(entity.id)?.boundaryPath ?? null) : null;
  return _elementRegistry.get(entity.host_element_id)?.pathData ?? null;
}

function _removeOpeningObject(id) {
  const o = _openings.get(id)?.object;
  if (!o) return;
  _openingGroup.remove(o);
  o.geometry.dispose();
  o.material.dispose();
}

function _clearOpenings() {
  for (const id of [..._openings.keys()]) _removeOpeningObject(id);
  _openings.clear();
}

/** Cut the openings of the given walls and slabs (all of them when none are named) through their meshes. The meshes must be freshly built: a cut mesh cannot be cut again. */
function _cutOpenings(hostIds) {
  const cuts = [..._openings.values()]
    .filter(({ entity }) => !hostIds || hostIds.includes(entity.host_element_id))
    .map(({ entity }) => ({ opening: entity, pathData: _openingPathData(entity) }))
    .filter((c) => c.pathData);
  cutOpenings(editorScene.modelGroup, cuts);
  for (const { opening } of cuts) _drawOpening(opening);   // now the hole is there, frame it on the wall faces (#153)
}

/** Rebuild a wall's meshes without its holes, then cut them again: after an opening is added, moved, resized or removed. */
async function _recutWall(hostId) {
  const reg = _elementRegistry.get(hostId);
  if (reg?.pathData) await _reRenderElement(hostId, reg.pathData);   // re-cuts as its last step
}

/**
 * (Re)draw one opening's outline on its host wall or slab. An opening whose host (or, for a slab opening, outline) is
 * missing is kept, undrawn. `boundaryPath` is a slab opening's outline; it is kept from the last call when not given.
 */
function _drawOpening(entity, boundaryPath = _openings.get(entity.id)?.boundaryPath ?? null) {
  _removeOpeningObject(entity.id);
  _openings.set(entity.id, { entity, object: null, boundaryPath });
  const pathData = _openingPathData(entity);
  let object = null;
  if (pathData) {
    try {
      const { positions } = buildOpeningOutline(entity, pathData, openingFaces(editorScene.modelGroup, entity, pathData));
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      // depth-tested: drawn over everything, the outline of an opening in a far wall showed on a near wall that has no
      // hole there (#165)
      object = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: 0xffb000 }));
      object.renderOrder = 2;
      object.userData.openingId = entity.id;
      _openingGroup.add(object);
    } catch (err) {
      console.warn(`[OEBF] opening ${entity.id} not drawn:`, err.message);
    }
  }
  _openings.set(entity.id, { entity, object, boundaryPath });
}

function _redrawOpeningsOf(hostId) {
  for (const { entity } of [..._openings.values()]) if (entity.host_element_id === hostId) _drawOpening(entity);
}

// Objects: doors and windows on a wall are edited from the wall's panel; free-standing ones also in the view (#350)
const _objectGroup = new THREE.Group();
_objectGroup.name = 'objects';
editorScene.overlayGroup.add(_objectGroup);
editorScene.addRenderModeGroup(_objectGroup);   // doors and windows follow Solid / Lines / Edges (#139)

function _clearObjects() {
  objectMoveTool.detach();   // its group is about to go (#350)
  for (const o of [..._objectGroup.children]) {
    _objectGroup.remove(o);
    o.traverse((c) => { c.geometry?.dispose(); c.material?.dispose(); });
  }
}

const _objects = new Map();   // object id -> entity, for the wall panel

/** Drag to move or turn the selected free-standing object (#350). */
const objectMoveTool = new ObjectMoveTool({
  overlayGroup: editorScene.overlayGroup,
  canvas,
  getCamera: () => editorScene.getActiveCamera(),
  isEnabled: () => !!adapter && !activeTool && !_loading && !_restoring,
  pickTop: _freeObjectUnderPointer,
  snapFn: _planSnap,
  requestRender: () => editorScene.requestRender(),
  onCommit: (id, placement) => journal.track(_commitObjectPlacement(id, placement)),   // one undo step (#230)
  onStatus: (text) => { statusBar.textContent = text; },
});

/** Write where a drag left a free-standing object (#350). Throws when not saved, so the drawing is put back. */
async function _commitObjectPlacement(id, placement) {
  try {
    await writeEntity(adapter, `objects/${id}.json`, withFreePlacement(await readEntity(adapter, `objects/${id}.json`), placement));
  } catch (e) {
    statusBar.textContent = `Not saved: ${e.message}`;
    throw e;
  }
  await _reloadObjects();
  if (_selectedFreeObjectId === id) _showFreeObjectProps(id);
  statusBar.textContent = `${id} moved`;
}

function _setFreeObjectHighlight(id, on) {
  _objectGroup.children.find((g) => g.userData.objectId === id)?.traverse((c) => { if (c.isMesh) c.material.emissive.set(on ? 0x245a8f : 0x000000); });
  editorScene.requestRender();
}

/** Highlight the selected free-standing object and give it its handle; clear a selection whose object has gone (#350). */
function _syncFreeObjectSelection() {
  const id = _selectedFreeObjectId;
  if (!id) return;
  const object = _objects.get(id);
  if (!isFreeObject(object)) {
    _selectedFreeObjectId = null;
    props.empty('Select an element to see properties.');
    return;
  }
  _setFreeObjectHighlight(id, true);
  const group = _objectGroup.children.find((g) => g.userData.objectId === id);
  if (group) objectMoveTool.attach(id, object, group, group.userData.placement);
}

async function _reloadObjects() {
  _clearObjects();
  await _loadObjects(await readEntity(adapter, 'model.json'));
}

async function _loadObjects(model) {
  _objects.clear();
  let library = [];
  try { library = (await readEntity(adapter, 'materials/library.json')).materials ?? []; } catch { /* no library: default colour */ }
  const colourOf = colourLookup(library);
  const opacityOf = opacityLookup(library);   // a see-through material is drawn see-through on a door or tie (#272)
  for (const id of model.objects ?? []) {
    try {
      const object = await readEntity(adapter, `objects/${id}.json`);
      _objects.set(id, object);
      const symbolDef = await readEntity(adapter, `symbols/${object.symbol_id}.json`);
      // a free-standing object (#316) has a position and no host path or opening
      const free = isFreeObject(object);
      const pathData = free ? null : await readEntity(adapter, `paths/${object.path_id}.json`);
      const openingDef = !free && object.opening_id ? await readEntity(adapter, `openings/${object.opening_id}.json`) : null;
      const placement = objectPlacement(object, symbolDef, pathData, openingDef);
      const group = buildObjectGroup(placement, object.id, symbolParts(symbolDef, object.parameter_overrides ?? {}), colourOf, opacityOf);
      group.userData.placement = placement;
      if (free) group.traverse((c) => { if (c.isMesh) c.userData.freeObjectId = object.id; });   // pickable (#350)
      _objectGroup.add(group);
    } catch (err) {
      console.warn(`[OEBF] object ${id} not drawn:`, err.message);
    }
  }
  editorScene.setRenderMode(editorScene.getRenderMode());   // new objects take the current mode
  _syncFreeObjectSelection();
  _syncGroupHighlight();
  _renderFreeObjectTree();
  _renderAssemblyTree();
}

async function _loadOpenings(model) {
  for (const id of model.openings ?? []) {
    let entity;
    try { entity = await readEntity(adapter, `openings/${id}.json`); }
    catch { continue; /* a listed opening with no file is skipped */ }
    // a slab opening is drawn from its own outline (#258); one whose outline cannot be read is kept, undrawn
    const boundaryPath = isSlabOpening(entity) ? await readEntity(adapter, `paths/${entity.boundary_path_id}.json`).catch(() => null) : null;
    _drawOpening(entity, boundaryPath);
  }
}

function _setOpeningRegistered(id, on) {
  return _updateModelJson((m) => (on ? withOpeningRegistered(m, id) : withOpeningUnregistered(m, id)));
}

/** Add or remove an opening as one undo step: its file, model.json and the wall (#230). */
function _addOpening(hostId, ifcType) { return journal.track(_addOpeningNow(hostId, ifcType)); }
function _removeOpening(id, hostId) { return journal.track(_removeOpeningNow(id, hostId)); }

async function _addOpeningNow(hostId, ifcType) {
  const reg = _elementRegistry.get(hostId);
  if (!adapter || !reg?.pathData) return;
  const id = nextOpeningId([..._openings.keys()], hostId, ifcType);
  const entity = newOpening({ id, hostId, pathId: reg.pathData.id, pathLength: pathSummary(reg.pathData).length, ifcType });
  await writeEntity(adapter, `openings/${id}.json`, entity);
  await _setOpeningRegistered(id, true);
  _drawOpening(entity);
  await _recutWall(hostId);
  await _reloadObjects();
  statusBar.textContent = `Added ${id}. Set its position and size in the panel.`;
  await _showElementProps(hostId);
}

async function _removeOpeningNow(id, hostId) {
  if (!await confirmDialog(`Remove opening ${id}?`, { ok: 'Remove', danger: true })) return;
  const entity = _openings.get(id)?.entity;
  await adapter.deleteFile(`openings/${id}.json`);
  await _setOpeningRegistered(id, false);
  // a slab opening's outline goes with it, unless something else is drawn from that path (#313)
  const outlineId = isSlabOpening(entity) ? entity.boundary_path_id : null;
  if (outlineId && !_outlineInUse(outlineId, id)) {
    await adapter.deleteFile(`paths/${outlineId}.json`).catch(() => {});
    _modelState.paths = _modelState.paths.filter((p) => p !== outlineId);
    await _updateModelJson((m) => (m.paths ? { ...m, paths: m.paths.filter((p) => p !== outlineId) } : m));
  }
  _removeOpeningObject(id);
  _openings.delete(id);
  await _recutWall(hostId);
  await _reloadObjects();
  statusBar.textContent = `Removed ${id}`;
  await _reshowElementProps(hostId);
}

/** Whether a path other than as `exceptOpeningId`'s outline is used: by a wall, a slab or another opening. */
function _outlineInUse(pathId, exceptOpeningId) {
  for (const reg of _elementRegistry.values()) if (reg.pathData?.id === pathId) return true;
  for (const [oid, o] of _openings) if (oid !== exceptOpeningId && (o.entity.boundary_path_id === pathId || o.entity.path_id === pathId)) return true;
  return false;
}

async function _commitOpeningField(id, key, value) {
  try {
    const entity = applyFieldValue(await readEntity(adapter, `openings/${id}.json`), key, value);
    if (isSlabOpening(entity) && !['ifc_type', 'description'].includes(key)) throw new Error(`a slab opening has no ${key}`);
    await writeEntity(adapter, `openings/${id}.json`, entity);
    _drawOpening(entity);
    await _recutWall(entity.host_element_id);
    await _reloadObjects();
    const reg = _elementRegistry.get(entity.host_element_id);
    const problems = openingProblems(entity, reg?.pathData ? pathSummary(reg.pathData).length : undefined);
    statusBar.textContent = problems.length ? `${id}: ${problems[0]}` : `${key.replace(/_/g, ' ')} set to ${value}`;
    if (key === 'path_position' || key === 'width_m') await _reshowElementProps(entity.host_element_id);
  } catch (e) {
    statusBar.textContent = `Not saved: ${e.message}`;
  }
}

/** The wall's openings, each with editable fields, plus Add door and Add window. */
function _addOpeningRows(view, hostId, reg) {
  const panel = view.fold('element', 'element.openings', 'Openings', { open: true });

  const pathLength = pathSummary(reg.pathData).length;
  const mine = openingsOf([..._openings.values()].map((o) => o.entity), hostId);
  const clashes = new Set(overlappingOpenings(mine).flat());
  for (const entity of mine) {
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:700;font-size:12px;margin:8px 0 2px;word-break:break-all';
    title.textContent = entity.id;
    panel.appendChild(title);
    _fieldRows(panel, openingFieldSpecs(), entity, (key, value) => _commitOpeningField(entity.id, key, value), `${entity.id}-`);
    const problems = openingProblems(entity, pathLength);
    if (clashes.has(entity.id)) problems.push('Overlaps another opening on this wall.');
    for (const p of problems) {
      const note = document.createElement('div');
      note.style.cssText = 'color:#fc6;font-size:12px;margin:2px 0';
      note.textContent = p;
      panel.appendChild(note);
    }
    _addOpeningPropertyGroups(view, panel, entity);
    const del = document.createElement('button');
    del.textContent = 'Remove opening';
    del.style.cssText = 'padding:4px 10px;cursor:pointer;background:#4a2a2a;color:#f88;border:1px solid #555;border-radius:3px;font-size:12px;margin:4px 0 8px;width:100%';
    del.addEventListener('click', () => _removeOpening(entity.id, hostId));
    panel.appendChild(del);
  }
  if (!mine.length) {
    const none = document.createElement('div');
    none.style.cssText = 'opacity:0.55;font-size:12px;margin:2px 0 6px';
    none.textContent = 'None on this wall.';
    panel.appendChild(none);
  }
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;gap:6px;margin-top:6px';
  for (const [label, type] of [['Add door', 'IfcDoor'], ['Add window', 'IfcWindow']]) {
    const b = document.createElement('button');
    b.textContent = label;
    b.dataset.addOpening = type;
    b.style.cssText = 'flex:1;padding:5px 10px;cursor:pointer;background:#2a3a4a;color:#9cf;border:1px solid #555;border-radius:3px;font-size:12px';
    b.addEventListener('click', () => _addOpening(hostId, type));
    row.appendChild(b);
  }
  panel.appendChild(row);
}

/**
 * A slab's openings (#258): each with its host, its outline (boundary path), IFC type and description, Edit outline
 * (node editing of the boundary path) and Remove; then Draw opening, which draws a new outline on the slab (#313).
 */
function _addSlabOpeningRows(view, slabId) {
  const panel = view.fold('element', 'element.openings', 'Openings', { open: true });
  const slabPath = _elementRegistry.get(slabId)?.pathData ?? null;
  const mine = [..._openings.values()].map((o) => o.entity).filter((o) => o.host_element_id === slabId).sort((a, b) => a.id.localeCompare(b.id));
  const btnCss = 'padding:4px 10px;cursor:pointer;border:1px solid #555;border-radius:3px;font-size:12px;flex:1';
  for (const entity of mine) {
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:700;font-size:12px;margin:8px 0 2px;word-break:break-all';
    title.textContent = entity.id;
    panel.appendChild(title);
    _propRow(panel, 'Host slab', slabId, true);
    _propRow(panel, 'Outline', entity.boundary_path_id ?? '', true);
    _fieldRows(panel, slabOpeningFieldSpecs(), entity, (key, value) => _commitOpeningField(entity.id, key, value), `${entity.id}-`);
    const outline = _openings.get(entity.id)?.boundaryPath;
    const problems = !outline ? [`Outline path ${entity.boundary_path_id} not found, so nothing is cut.`]
      : slabPath ? slabOpeningProblems(outline, slabPath) : [];
    for (const p of problems) {
      const note = document.createElement('div');
      note.className = 'slab-opening-problem';
      note.style.cssText = 'color:#fc6;font-size:12px;margin:2px 0';
      note.textContent = p;
      panel.appendChild(note);
    }
    _addOpeningPropertyGroups(view, panel, entity);
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:6px;margin:4px 0 8px';
    if (outline) {
      const edit = document.createElement('button');
      edit.textContent = 'Edit outline';
      edit.dataset.editSlabOpening = entity.id;
      edit.style.cssText = `${btnCss};background:#2a3a4a;color:#9cf`;
      edit.addEventListener('click', () => _editSlabOpeningOutline(entity.id));
      row.appendChild(edit);
    }
    const del = document.createElement('button');
    del.textContent = 'Remove opening';
    del.style.cssText = `${btnCss};background:#4a2a2a;color:#f88`;
    del.addEventListener('click', () => _removeOpening(entity.id, slabId));
    row.appendChild(del);
    panel.appendChild(row);
  }
  if (!mine.length) {
    const none = document.createElement('div');
    none.style.cssText = 'opacity:0.55;font-size:12px;margin:2px 0 6px';
    none.textContent = 'None in this slab.';
    panel.appendChild(none);
  }
  const draw = document.createElement('button');
  draw.textContent = 'Draw opening';
  draw.dataset.drawSlabOpening = slabId;
  draw.title = 'Draw the outline of a stair well, rooflight or service opening on this slab';
  draw.style.cssText = 'width:100%;padding:5px 10px;cursor:pointer;background:#2a3a4a;color:#9cf;border:1px solid #555;border-radius:3px;font-size:12px;margin-top:6px';
  draw.addEventListener('click', () => _startSlabOpeningDraw(slabId));
  panel.appendChild(draw);
}

// ── Drawing and editing a slab opening's outline (#313) ──────────────────────

let _slabOpeningTool = null;   // a DrawingTool for closed outlines, made on first use
let _slabOpeningHost = null;   // the slab the outline being drawn will cut

/** Draw a closed outline on a slab: commit writes the Path and the Opening, registers it and re-cuts the slab. */
function _startSlabOpeningDraw(slabId) {
  if (!adapter || _elementRegistry.get(slabId)?.kind !== 'slab') return;
  if (!_slabOpeningTool) {
    _slabOpeningTool = new DrawingTool(editorScene.scene, editorScene.getActiveCamera, editorScene.constructionPlane, canvas);
    _slabOpeningTool.snapFn = _planSnap;
    _slabOpeningTool.onCommit = (points, closed) => journal.track(_commitSlabOpening(_slabOpeningHost, points, closed));   // one undo step (#230)
    _slabOpeningTool.onCancel = () => { statusBar.textContent = 'Slab opening cancelled'; _endSlabOpeningDraw(); };
  }
  _slabOpeningHost = slabId;
  _setActiveTool(_slabOpeningTool, null);
  _slabOpeningTool.activate({ closeable: true });
  statusBar.textContent = `Slab opening in ${slabId}: click the corners, then click the first point, press C or double-click to close. Esc cancels.`;
}

/** Back to Select, with the slab's panel showing its openings. */
function _endSlabOpeningDraw() {
  const slabId = _slabOpeningHost;
  _slabOpeningHost = null;
  if (activeTool === _slabOpeningTool) {
    _setActiveTool(null, document.getElementById('tool-select'));
  }
  if (slabId && _elementRegistry.has(slabId)) _selectElement(slabId);
}

async function _commitSlabOpening(slabId, points, closed) {
  const reg = _elementRegistry.get(slabId);
  if (!adapter || !reg) return;
  const ring = closed && points.length > 1 ? points.slice(0, -1) : points;
  let pathData;
  const id = nextSlabOpeningId([..._openings.keys()], slabId);
  try {
    let pathId = `path-${id}`;
    const taken = new Set(await adapter.listDir('paths'));
    for (let n = 2; taken.has(`${pathId}.json`); n++) pathId = `path-${id}-${n}`;
    // z is not used by a slab opening (its outline is taken straight down); the slab outline's level keeps it readable
    pathData = closedOutlinePath(pathId, ring, reg.pathData?.segments?.[0]?.start?.z ?? 0);
  } catch (e) {
    statusBar.textContent = `No opening drawn: ${e.message}`;
    _endSlabOpeningDraw();
    return;
  }
  const entity = newSlabOpening({ id, slabId, pathId: pathData.id });
  try {
    await writeEntity(adapter, `paths/${pathData.id}.json`, pathData);
    await writeEntity(adapter, `openings/${id}.json`, entity);
    _modelState.paths.push(pathData.id);
    await _setOpeningRegistered(id, true);
  } catch (e) {
    _reportError(`The slab opening was not saved: ${e.message}`);
    _endSlabOpeningDraw();
    return;
  }
  _drawOpening(entity, pathData);
  await _recutWall(slabId);
  const problems = reg.pathData ? slabOpeningProblems(pathData, reg.pathData) : [];
  _endSlabOpeningDraw();
  statusBar.textContent = problems.length ? `Added ${id}. ${problems[0]}` : `Added ${id}. Edit outline moves its corners.`;
}

/** Node editing of a slab opening's outline: drag a corner, click a midpoint to add one, Delete to remove one. */
function _editSlabOpeningOutline(openingId) {
  const o = _openings.get(openingId);
  if (!pathEditTool || !o?.boundaryPath) return;
  _setActiveTool('path-edit', document.getElementById('tool-path-edit'));
  pathEditTool.activate(o.boundaryPath.id, o.boundaryPath, openingId);
  statusBar.textContent = `Editing the outline of ${openingId}: drag a corner, click a midpoint to add one, Delete to remove one.`;
}

/** After a node edit of a slab opening's outline (the path file is written by the tool): redraw and re-cut its slab. */
async function _slabOpeningOutlineEdited(openingId, pathData) {
  const o = _openings.get(openingId);
  if (!o) return;
  o.boundaryPath = JSON.parse(JSON.stringify(pathData));
  await _recutWall(o.entity.host_element_id);
  const slabPath = _elementRegistry.get(o.entity.host_element_id)?.pathData;
  const problems = slabPath ? slabOpeningProblems(o.boundaryPath, slabPath) : [];
  statusBar.textContent = problems.length ? `${openingId}: ${problems[0]}` : `Outline of ${openingId} updated`;
}

// ─── Objects on a wall: place a symbol, alone or in a grid, and remove it ────

async function _symbolsOfBundle() {
  const out = {};
  try {
    for (const name of (await adapter.listDir('symbols')).filter((n) => n.endsWith('.json'))) {
      try { out[name.replace(/\.json$/, '')] = await readEntity(adapter, `symbols/${name}`); } catch { /* unreadable symbol: not offered */ }
    }
  } catch { /* no symbols folder */ }
  return out;
}

/** The wall's objects, each with Remove, plus Add object (a symbol with spacing for a grid of them). */
function _addObjectRows(view, hostId, reg) {
  const panel = view.fold('element', 'element.objects', 'Objects');
  const mine = [..._objects.values()].filter((o) => !isFreeObject(o) && o.host_element_id === hostId);
  for (const o of mine) {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:6px;align-items:center;margin:4px 0;font-size:12px';
    const n = instanceCount(o.array);
    const text = document.createElement('span');
    text.style.cssText = 'flex:1;word-break:break-all';
    text.textContent = `${o.id}${n > 1 ? ` (${n})` : ''}`;
    const del = document.createElement('button');
    del.textContent = 'Remove';
    del.style.cssText = 'padding:3px 8px;cursor:pointer;background:#4a2a2a;color:#f88;border:1px solid #555;border-radius:3px;font-size:11px';
    del.addEventListener('click', () => _removeObject(o.id, hostId));
    row.append(text, del);
    panel.appendChild(row);
  }
  if (!mine.length) {
    const none = document.createElement('div');
    none.style.cssText = 'opacity:0.55;font-size:12px;margin:2px 0 6px';
    none.textContent = 'None on this wall.';
    panel.appendChild(none);
  }
  const b = document.createElement('button');
  b.textContent = 'Add object…';
  b.id = 'add-object-btn';
  b.style.cssText = 'width:100%;margin-top:6px;padding:5px 10px;cursor:pointer;background:#2a3a4a;color:#9cf;border:1px solid #555;border-radius:3px;font-size:12px';
  b.addEventListener('click', () => _openPlaceObject(hostId));
  panel.appendChild(b);
}

function _removeObject(id, hostId) { return journal.track(_removeObjectNow(id, hostId)); }   // one undo step (#230)
async function _removeObjectNow(id, hostId) {
  if (!await confirmDialog(`Remove object ${id}?`, { ok: 'Remove', danger: true })) return;
  const wasSelected = _selectedFreeObjectId === id;
  await _unlistFromGroupFile(_objects.get(id)?.parent_group_id, id);   // a storey file may list it (#350)
  await adapter.deleteFile(`objects/${id}.json`);
  // an assembly, a system or a zone may list it too (#357)
  await _changeGroups((model, groups) => ({ model: withObjectUnregistered(model, id), changed: withIdUnlisted(groups, id) }));
  await _reloadObjects();
  statusBar.textContent = `Removed ${id}`;
  if (hostId) await _reshowElementProps(hostId);
  else if (wasSelected) props.empty('Removed.');
}

// ─── Free-standing objects (#316): a symbol with a position and no host wall ──


/** The Free-standing objects list in the scene tree; hosted objects are listed in their wall's panel. */
function _renderFreeObjectTree() {
  const list = document.getElementById('free-objects-list');
  if (!list) return;
  list.replaceChildren();
  for (const o of _objects.values()) {
    if (!isFreeObject(o)) continue;
    const n = instanceCount(o.array);
    const item = document.createElement('div');
    item.className = 'tree-item' + (o.id === _selectedFreeObjectId || _picked.has(o.id) ? ' active' : '');
    item.dataset.objectId = o.id;
    const span = document.createElement('span');
    span.className = 'tree-item-name';
    span.textContent = `${o.description || o.id}${n > 1 ? ` (${n})` : ''}`;
    item.title = `${span.textContent}\n${o.id}`;
    span.title = item.title;
    item.appendChild(span);
    item.addEventListener('click', (e) => (e.ctrlKey || e.metaKey ? _togglePick(o.id) : _selectFreeObject(o.id)));
    item.addEventListener('contextmenu', (e) => showTreeMenu(e, [
      { label: 'Select', action: () => _selectFreeObject(o.id) },
      { label: 'Remove…', action: () => _removeObject(o.id, null) },
    ]));
    list.appendChild(item);
  }
}

/** Clear the free-standing object selection (another thing has been selected). */
function _deselectFreeObject() {
  if (!_selectedFreeObjectId) return;
  _setFreeObjectHighlight(_selectedFreeObjectId, false);
  objectMoveTool.detach();
  _selectedFreeObjectId = null;
  _markAssemblyRows();
  document.querySelectorAll('#free-objects-list .tree-item').forEach((i) => i.classList.remove('active'));
}

function _selectFreeObject(id) {
  if (!isFreeObject(_objects.get(id))) return;
  _deselectSpace();
  _deselectFreeObject();
  _deselectGroup();
  if (_selectedElementId) {
    _setElementEdgeHighlight(_selectedElementId, false);
    _selectedElementId = null;
    document.querySelectorAll('#elements-list .tree-item').forEach((i) => i.classList.remove('active'));
  }
  _clickPoint = null;
  if (pathEditTool) {
    _suppressNodeSelectedCallback = true;
    pathEditTool.deactivate();
    _suppressNodeSelectedCallback = false;
  }
  if (activeTool === 'path-edit') _setActiveTool(null, document.getElementById('tool-select'));
  _selectedFreeObjectId = id;
  _syncFreeObjectSelection();
  document.querySelectorAll('#free-objects-list .tree-item').forEach((i) => i.classList.toggle('active', i.dataset.objectId === id));
  _markAssemblyRows();
  _showFreeObjectProps(id);
  document.querySelectorAll('#toolbar button[id^="tool-"]').forEach((b) => b.classList.remove('active'));
  document.getElementById('tool-select')?.classList.add('active');
}

/** A free-standing object's fields: description, position X, Y, Z, rotation and storey, and Remove. */
function _showFreeObjectProps(id) {
  ++_propsGen;   // an element panel still being built must not replace this one
  const object = _objects.get(id);
  if (!object) { props.empty('Object not found.'); return; }
  const view = props.begin('Object');
  const panel = view.fold('properties', 'object.main', 'General', { open: true });
  _propRow(panel, 'ID', id, true);
  _propRow(panel, 'Symbol', object.symbol_id, true);
  const n = instanceCount(object.array);
  if (n > 1) _propRow(panel, 'Instances', String(n), true);
  const storeys = storeyManager.getAll().map((s) => ({ id: s.id, name: s.name }));
  _fieldRows(panel, freeObjectFieldSpecs(storeys), freeObjectFieldView(object), (key, value) => _commitFreeObjectField(id, key, value), 'object-');
  const tip = document.createElement('div');
  tip.className = 'note';
  tip.textContent = 'In the view, drag the object to move it or the handle beside it to turn it.';
  panel.appendChild(tip);
  const del = document.createElement('button');
  del.id = 'remove-object-btn';
  del.textContent = 'Remove object';
  del.style.cssText = 'padding:4px 10px;cursor:pointer;background:#4a2a2a;color:#f88;border:1px solid #555;border-radius:3px;font-size:12px;margin:8px 0;width:100%';
  del.addEventListener('click', () => _removeObject(id, null));
  panel.appendChild(del);
  _addPropertyGroups(view, 'object', object.properties);
}

/** Write one field of a free-standing object and redraw the objects: one undo step. */
function _commitFreeObjectField(id, key, value) { return journal.track(_commitFreeObjectFieldNow(id, key, value)); }
async function _commitFreeObjectFieldNow(id, key, value) {
  try {
    if (key === 'parent_group_id') await _reparentObject(id, value);
    else await writeEntity(adapter, `objects/${id}.json`, applyFreeObjectField(await readEntity(adapter, `objects/${id}.json`), key, value));
    await _reloadObjects();
    statusBar.textContent = `${id}: ${key === 'parent_group_id' ? 'storey' : key.replace(/_/g, ' ')} set`;
    if (_selectedFreeObjectId !== id) return;
    const focused = document.activeElement?.id;   // tabbing on to the next field survives the rebuild
    _showFreeObjectProps(id);
    if (focused) document.getElementById(focused)?.focus();
  } catch (e) {
    statusBar.textContent = `Not saved: ${e.message}`;
  }
}

/** Take an id out of groups/<groupId>.json, when that file lists it (#350). */
async function _unlistFromGroupFile(groupId, id) {
  if (!groupId) return;
  const group = await readJsonOr(adapter, `groups/${groupId}.json`, null);
  if (group?.children?.includes(id)) await writeEntity(adapter, `groups/${groupId}.json`, { ...group, children: group.children.filter((c) => c !== id) });
}

/** List an id in groups/<groupId>.json, when the hierarchy has no node for that group (#380). */
async function _listInGroupFile(model, groupId, id) {
  if (!groupId || hierarchyHasNode(model.hierarchy, groupId)) return;
  const group = await readJsonOr(adapter, `groups/${groupId}.json`, null);
  if (group && !group.children?.includes(id)) await writeEntity(adapter, `groups/${groupId}.json`, { ...group, children: [...(group.children ?? []), id] });
}

/**
 * Put a free-standing object on another storey (#350): its parent_group_id, and its id moved from the old parent's
 * children to the new storey's, in the model hierarchy or else the storey's group file. It does not move.
 */
function _reparentObject(id, groupId) {
  return _editModelJson(async () => {
    const object = await readEntity(adapter, `objects/${id}.json`);
    const model = await readEntity(adapter, 'model.json');
    await writeEntity(adapter, `objects/${id}.json`, { ...object, parent_group_id: groupId });
    if (object.parent_group_id !== groupId) await _unlistFromGroupFile(object.parent_group_id, id);
    if (model.hierarchy) await writeEntity(adapter, 'model.json', withObjectReparented(model, id, groupId));
    await _listInGroupFile(model, groupId, id);
  });
}

// ─── Assemblies (#357): groups of parts kept as one IFC product (IfcRoof, IfcElementAssembly, …; #324) ──

/** Every group file model.json lists, by id and in that order: assemblies, and the IFC groups that may list one. */
let _groups = new Map();
/** The assemblies among them (assembliesOf). */
let _assemblies = new Map();
/** The assemblies whose parts are shown in the tree. */
const _openAssemblies = new Set();

/** The group files `model` lists. A missing one is left out; any other failure is thrown, so no edit is made on part of them. */
async function _readGroups(model) {
  const docs = await readJsonSkippingMissing(adapter, (model.groups ?? []).map((id) => `groups/${id}.json`));
  return new Map(docs.map((d) => [d.id, d]));
}

/** Ids of the objects (project, site, building, storeys) of the hierarchy: a group with one of them is no assembly. */
function _hierarchyIds(node, out = new Set()) {
  if (!node || typeof node !== 'object') return out;
  if (node.id) out.add(node.id);
  for (const c of node.children ?? []) _hierarchyIds(c, out);
  return out;
}

async function _loadAssemblies(model) {
  try { _groups = await _readGroups(model); }
  catch (err) { _groups = new Map(); console.warn('[OEBF] assemblies not shown:', err.message); }
  _assemblies = assembliesOf(_groups, _hierarchyIds(model.hierarchy));
  if (_selectedAssemblyId && !_assemblies.has(_selectedAssemblyId)) {
    _deselectGroup();
    props.empty('Select an element to see properties.');
  }
  _renderAssemblyTree();
}

/**
 * Change model.json and group files together: one undo step. `fn(model, groups)` gives what to write:
 * `{ model?, changed?: Map id -> group file, removed?: string[] }`. The assemblies are read again after.
 */
function _changeGroups(fn) {
  return journal.track((async () => {
    const next = await _editModelJson(async () => {
      const model = await readEntity(adapter, 'model.json');
      const { model: after = model, changed = new Map(), removed = [] } = fn(model, await _readGroups(model));
      for (const [id, doc] of changed) await writeEntity(adapter, `groups/${id}.json`, doc);
      if (after !== model) await writeEntity(adapter, 'model.json', after);   // before the files it no longer lists go
      for (const id of removed) await adapter.deleteFile(`groups/${id}.json`);
      return after;
    });
    await _loadAssemblies(next);
  })());
}

/** What a part or an assembly is called in the tree and the panel. */
function _partLabel(id) {
  const group = _assemblies.get(id);
  if (group) return group.name || group.description || id;
  const reg = _elementRegistry.get(id);
  if (reg) return elementLabel(id, reg.kind === 'slab' ? 'Slab' : 'Wall', reg.description);
  return _objects.get(id)?.description || id;
}

function _renderAssemblyTree() {
  renderAssemblyTree(document.getElementById('assemblies-list'), assemblyTree(_assemblies), {
    labelOf: _partLabel,
    open: _openAssemblies,
    isActive: _isPartActive,
    onToggle: (id) => {
      if (!_openAssemblies.delete(id)) _openAssemblies.add(id);
      const focused = document.activeElement?.closest?.('#assemblies-list .tree-item')?.dataset.partId;
      _renderAssemblyTree();
      if (focused) document.querySelector(`#assemblies-list .tree-item[data-part-id="${CSS.escape(focused)}"]`)?.focus();
    },
    onSelect: (id, _node, e) => (e.ctrlKey || e.metaKey ? _togglePick(id) : _selectPart(id)),
    onMenu: (e, id, _node, parentId) => showTreeMenu(e, [
      { label: 'Select', action: () => _selectPart(id) },
      ...(parentId ? [{ label: 'Take out of the assembly', action: () => _takeOutOfAssembly(id) }] : []),
      ...(_assemblies.has(id) ? [{ label: 'Dissolve…', action: () => _dissolveAssembly(id) }] : []),
    ]),
  });
}

const _isPartActive = (id) => id === _selectedAssemblyId || id === _selectedElementId || id === _selectedFreeObjectId || _picked.has(id);

/** Show the selection on the rows of the Assemblies list. */
function _markAssemblyRows() {
  document.querySelectorAll('#assemblies-list .tree-item').forEach((i) => i.classList.toggle('active', _isPartActive(i.dataset.partId)));
}

/** Select a row of the Assemblies list. An object on a wall has no panel of its own: its wall is selected. */
function _selectPart(id) {
  if (_assemblies.has(id)) { _selectAssembly(id); return; }
  if (_elementRegistry.has(id)) { _selectElement(id); return; }
  const object = _objects.get(id);
  if (isFreeObject(object)) _selectFreeObject(id);
  else if (_elementRegistry.has(object?.host_element_id)) {
    _selectElement(object.host_element_id);
    statusBar.textContent = `${_partLabel(id)} is on ${_partLabel(object.host_element_id)}, selected here; it is listed in the wall's panel.`;
  } else statusBar.textContent = `${id} is not drawn, so it cannot be selected.`;
}

/** The entity a mesh draws a part of: an element, a slab or an object. */
function _partOfMesh(mesh) {
  if (mesh.userData.elementId) return mesh.userData.elementId;
  for (let o = mesh; o; o = o.parent) if (o.userData.objectId) return o.userData.objectId;
  return null;
}

/** Highlight every part of the selected assembly, or the parts picked together. */
function _syncGroupHighlight() {
  if (!_selectedAssemblyId && !_picked.size) return;
  const ids = new Set([...(_selectedAssemblyId ? [_selectedAssemblyId] : []), ..._picked]
    .flatMap((id) => (_assemblies.has(id) ? leafParts(_assemblies, id) : [id])));
  for (const group of [editorScene.modelGroup, _objectGroup]) {
    group.traverse((c) => {
      if (!c.isMesh || !ids.has(_partOfMesh(c))) return;
      c.material.emissive?.set(0x245a8f);
      const edges = c.getObjectByName('edges');
      if (edges && !edges.userData.joints) { edges.visible = true; edges.material.color.setHex(0x6fc0ff); }
    });
  }
  editorScene.requestRender();
}

function _clearGroupHighlight() {
  for (const group of [editorScene.modelGroup, _objectGroup]) group.traverse((c) => { if (c.isMesh) c.material.emissive?.set(0x000000); });
  editorScene.setRenderMode(editorScene.getRenderMode());   // edge colour and visibility back to the mode's
}

/** Clear the assembly and the parts picked together (another thing has been selected). */
function _deselectGroup() {
  if (!_selectedAssemblyId && !_picked.size) return;
  _selectedAssemblyId = null;
  _picked.clear();
  _clearGroupHighlight();
  document.querySelectorAll('#elements-list .tree-item, #free-objects-list .tree-item, #assemblies-list .tree-item').forEach((i) => i.classList.remove('active'));
}

/** Clear whatever single thing is selected, before an assembly or several parts are. */
function _deselectSingle() {
  _deselectSpace();
  _deselectFreeObject();
  _clearProfileShown();
  if (_selectedElementId) {
    _setElementEdgeHighlight(_selectedElementId, false);
    _selectedElementId = null;
    document.querySelectorAll('#elements-list .tree-item').forEach((i) => i.classList.remove('active'));
  }
  _clickPoint = null;
  if (pathEditTool) {
    _suppressNodeSelectedCallback = true;
    pathEditTool.deactivate();
    _suppressNodeSelectedCallback = false;
  }
  if (activeTool === 'path-edit') _setActiveTool(null, document.getElementById('tool-select'));
}

/** Select a whole assembly: its parts, nested ones too, are highlighted and its fields shown. */
function _selectAssembly(id) {
  if (!_assemblies.has(id)) return;
  _deselectSingle();
  _deselectGroup();
  _selectedAssemblyId = id;
  _syncGroupHighlight();
  _markAssemblyRows();
  _showAssemblyProps(id);
}

/** Ctrl+click: add a part to the parts picked together, or take it out. What was selected alone is the first of them. */
function _togglePick(id) {
  if (!_picked.size) {
    const first = _selectedElementId ?? _selectedFreeObjectId ?? _selectedAssemblyId;
    if (first) _picked.add(first);
  }
  const ids = new Set(_picked);
  if (!ids.delete(id)) ids.add(id);
  _deselectSingle();
  _deselectGroup();
  for (const x of ids) _picked.add(x);
  _syncGroupHighlight();
  document.querySelectorAll('#elements-list .tree-item').forEach((i) => i.classList.toggle('active', _picked.has(i.dataset.elementId)));
  document.querySelectorAll('#free-objects-list .tree-item').forEach((i) => i.classList.toggle('active', _picked.has(i.dataset.objectId)));
  _markAssemblyRows();
  ++_propsGen;
  if (_picked.size) _showPickedProps(); else props.empty('Select an element to see properties.');
  statusBar.textContent = `${_picked.size} picked. Ctrl+click adds or takes out; + beside Assemblies makes an assembly of them.`;
}

function _panelButton(panel, id, text, action, danger = false) {
  const b = document.createElement('button');
  b.id = id;
  b.textContent = text;
  b.style.cssText = `padding:4px 10px;cursor:pointer;background:${danger ? '#4a2a2a;color:#f88' : '#2a2a2a;color:#ddd'};border:1px solid #555;border-radius:3px;font-size:12px;margin:8px 0 0;width:100%`;
  b.addEventListener('click', action);
  panel.appendChild(b);
}

/** The parts picked together: their names, and making an assembly of them or putting them in one. */
function _showPickedProps() {
  const ids = [..._picked];
  const panel = props.begin(`${ids.length} picked`).fold('properties', 'picked.main', 'Parts', { open: true });
  for (const id of ids.slice(0, 30)) {
    const row = document.createElement('div');
    row.className = 'picked-part';
    row.style.cssText = 'font-size:12px;padding:1px 0';
    row.textContent = _partLabel(id);
    row.title = id;
    panel.appendChild(row);
  }
  if (ids.length > 30) _propRow(panel, 'And', `${ids.length - 30} more`, true);
  _panelButton(panel, 'create-assembly-btn', 'Make an assembly…', () => _createAssembly());
  const targets = [..._assemblies.keys()].filter((id) => !_picked.has(id) && !addProblem(_assemblies, id, ids));
  if (!targets.length) return;
  const sel = document.createElement('select');
  sel.id = 'add-to-assembly';
  sel.style.cssText = FIELD_CSS;
  sel.append(new Option('Choose…', ''), ...targets.map((id) => new Option(_partLabel(id), id)));
  sel.addEventListener('change', () => { if (sel.value) _addToAssembly(sel.value, ids); });
  _propRowWidget(panel, 'Put in assembly', sel);
}

/** An assembly's fields, its parts and Dissolve. */
function _showAssemblyProps(id) {
  ++_propsGen;   // an element panel still being built must not replace this one
  const doc = _assemblies.get(id);
  if (!doc) { props.empty('Assembly not found.'); return; }
  const view = props.begin('Assembly');
  const panel = view.fold('properties', 'assembly.main', 'General', { open: true });
  _propRow(panel, 'ID', id, true);
  const storeys = storeyManager.getAll().map((s) => ({ id: s.id, name: s.name }));
  _fieldRows(panel, assemblyFieldSpecs(doc, storeys), assemblyFieldView(doc), (key, value) => _commitAssemblyField(id, key, value), 'assembly-');
  const whole = parentAssembly(_assemblies, id);
  if (whole) _propRow(panel, 'Part of', _partLabel(whole), true);
  _propRow(panel, 'Parts', String(leafParts(_assemblies, id).length), true);
  _panelButton(panel, 'dissolve-assembly-btn', 'Dissolve assembly', () => _dissolveAssembly(id), true);
  _addPropertyGroups(view, 'assembly', doc.properties);
}

/** Run an assembly edit; a failure is told in the status bar. True when it was written. */
async function _assemblyEdit(fn) {
  try { await _changeGroups(fn); return true; }
  catch (e) { statusBar.textContent = `Not saved: ${e.message}`; return false; }
}

async function _commitAssemblyField(id, key, value) {
  const v = value === NONE ? '' : value;
  const saved = await _assemblyEdit((_model, groups) => {
    const doc = groups.get(id);
    if (!doc) throw new Error(`${id} is no longer in the bundle`);
    return { changed: new Map([[id, withAssemblyField(doc, key, v, predefinedTypes(key === 'ifc_type' ? v : doc.ifc_type))]]) };
  });
  if (_selectedAssemblyId === id) {
    const focused = document.activeElement?.id;   // tabbing on to the next field survives the rebuild
    _showAssemblyProps(id);
    if (focused) document.getElementById(focused)?.focus();
  }
  if (saved) statusBar.textContent = `${_partLabel(id)} saved`;
}

/** The storey of the first of these parts that is on one the editor knows, or null. */
async function _storeyOfParts(ids) {
  const known = new Set(storeyManager.getAll().map((s) => s.id));
  for (const id of ids) {
    const reg = _elementRegistry.get(id);
    const doc = _assemblies.get(id) ?? _objects.get(id)
      ?? (reg ? await readEntity(adapter, `${reg.kind === 'slab' ? 'slabs' : 'elements'}/${id}.json`).catch(() => null) : null);
    if (known.has(doc?.parent_group_id)) return doc.parent_group_id;
  }
  return null;
}

/** Make an assembly of the parts picked, or of the one thing selected: asks its name and IFC type. One undo step. */
async function _createAssembly() {
  if (!adapter) return;
  const ids = _picked.size ? [..._picked] : [_selectedElementId ?? _selectedFreeObjectId ?? _selectedAssemblyId].filter(Boolean);
  if (!ids.length) { statusBar.textContent = 'Select the parts first: click one, then Ctrl+click the others, in the view or the scene tree.'; return; }
  const problem = createProblem(_assemblies, ids);
  if (problem) { statusBar.textContent = problem; return; }
  const v = await askForm({
    title: `Assembly of ${ids.length} part${ids.length === 1 ? '' : 's'}`,
    ok: 'Make',
    fields: [
      { name: 'name', label: 'Name', value: 'Assembly', required: true },
      { name: 'ifc_type', label: 'IFC type', type: 'select', value: ASSEMBLY_CLASSES[0], options: ASSEMBLY_CLASSES.map((c) => ({ value: c, label: c })) },
    ],
  });
  if (!v) return;
  let id;
  const saved = await journal.track((async () => {
    try {
      id = nextAssemblyId([...await _bundleIds()], v.name);
      const doc = newAssembly({ id, name: v.name, ifcType: v.ifc_type, storeyId: await _storeyOfParts(ids), children: ids });
      await _changeGroups((model, groups) => {
        const now = createProblem(assembliesOf(groups), ids);   // another window may have changed them meanwhile
        if (now) throw new Error(now);
        return withAssemblyCreated(model, groups, doc);
      });
      return true;
    } catch (e) { statusBar.textContent = `Not saved: ${e.message}`; return false; }
  })());
  if (!saved) return;
  for (let up = id; up; up = parentAssembly(_assemblies, up)) { if (up !== id && _openAssemblies.has(up)) break; _openAssemblies.add(up); }
  _renderAssemblyTree();
  _selectAssembly(id);
  statusBar.textContent = `Made ${v.name} of ${ids.length} part${ids.length === 1 ? '' : 's'}`;
}

/** Put parts in an assembly; one that is in another assembly leaves it. */
async function _addToAssembly(groupId, ids) {
  const saved = await _assemblyEdit((model, groups) => {
    const problem = addProblem(assembliesOf(groups), groupId, ids);
    if (problem) throw new Error(problem);
    return withPartsAdded(model, groups, groupId, ids);
  });
  if (!saved) return;
  _openAssemblies.add(groupId);
  _renderAssemblyTree();
  _selectAssembly(groupId);
  statusBar.textContent = `${ids.length} part${ids.length === 1 ? '' : 's'} put in ${_partLabel(groupId)}`;
}

async function _takeOutOfAssembly(id) {
  const from = parentAssembly(_assemblies, id);
  if (!await _assemblyEdit((_model, groups) => ({ changed: withPartRemoved(groups, id) }))) return;
  if (_selectedAssemblyId) _selectAssembly(_selectedAssemblyId);   // its highlight and part count
  statusBar.textContent = `${_partLabel(id)} taken out of ${_partLabel(from)}; it stays in the model`;
}

/** Dissolve an assembly: the group goes, its parts stay, in the assembly it was nested in when there is one. */
async function _dissolveAssembly(id) {
  const doc = _assemblies.get(id);
  if (!adapter || !doc) return;
  const name = _partLabel(id);
  if (!await confirmDialog(`Dissolve ${name}? Its parts stay in the model.`, { ok: 'Dissolve', danger: true })) return;
  if (!await _assemblyEdit((model, groups) => ({ ...withAssemblyDissolved(model, groups, id), removed: [id] }))) return;
  _openAssemblies.delete(id);
  if (_picked.has(id)) { _deselectGroup(); props.empty('Select an element to see properties.'); }
  else if (_selectedAssemblyId) _selectAssembly(_selectedAssemblyId);
  statusBar.textContent = `Dissolved ${name}`;
}
document.getElementById('add-assembly-btn').addEventListener('click', () => _createAssembly());


/** Place a free-standing object: a symbol at X, Y, Z on the active storey, turned about Z, alone or in a grid. */
async function _openPlaceFreeObject() {
  if (!adapter) return;
  const symbols = await _symbolsOfBundle();
  const ids = Object.keys(symbols);
  if (!ids.length) { statusBar.textContent = 'This bundle has no symbols. Make one with Objects in the workspace.'; return; }
  const storey = storeyManager.getActive();
  if (!storey) { statusBar.textContent = 'Add a storey first: a free-standing object is placed on the active storey.'; return; }
  const dlg = document.getElementById('object-dialog');
  const unit = getUnit();
  const mk = (tag, p = {}, ...kids) => { const e = Object.assign(document.createElement(tag), p); e.append(...kids); return e; };
  const row = (label, ...c) => mk('div', { className: 'row' }, mk('label', { textContent: label }), ...c);
  const symbol = mk('select', {}, ...ids.map((s) => mk('option', { value: s, textContent: s })));
  const len = (v) => mk('input', { type: 'text', value: String(toDisplay(v)) });
  const count = (v) => mk('input', { type: 'text', value: String(v) });
  const x = len(0), y = len(0), z = len(storey.z_m ?? 0), rot = count(0);
  const nAlong = count(1), stepAlong = len(1), nUp = count(1), stepUp = len(1);
  const problems = mk('div', { className: 'problems' });
  const place = mk('button', { textContent: 'Place', className: 'primary', type: 'button' });
  const cancel = mk('button', { textContent: 'Cancel', type: 'button' });
  const read = () => {
    const m = (el) => parseDimension(el.value, { unit });
    const n = (el) => parseInt(el.value, 10);
    const r = Number(rot.value.trim());
    return { position: { x: m(x), y: m(y), z: m(z) }, rotation: rot.value.trim() !== '' && Number.isFinite(r) ? r : null,
      grid: { count_along: n(nAlong), spacing_along_m: m(stepAlong), count_up: n(nUp), spacing_up_m: m(stepUp) } };
  };
  const check = () => {
    const { position, rotation, grid } = read();
    const bad = [];
    if ([position.x, position.y, position.z].some((v) => v === null)) bad.push('X, Y and Z must be lengths.');
    if (rotation === null) bad.push('Rotation must be a number of degrees.');
    if (![grid.count_along, grid.count_up].every((c) => Number.isInteger(c) && c >= 1)) bad.push('Counts must be whole numbers, 1 or more.');
    if (grid.spacing_along_m === null || grid.spacing_up_m === null) bad.push('Spacings must be numbers.');
    if (!bad.length) bad.push(...placementProblems({ position: 0, array: normaliseArray(grid) }));
    problems.replaceChildren(...bad.map((t) => mk('div', { textContent: t })));
    place.disabled = bad.length > 0;
    return bad.length === 0;
  };
  for (const el of [x, y, z, rot, nAlong, stepAlong, nUp, stepUp]) el.addEventListener('input', check);
  place.addEventListener('click', () => journal.track((async () => {   // the object and model.json: one undo step
    if (!check()) return;
    const { position, rotation, grid } = read();
    const id = nextFreeObjectId([..._objects.keys(), ...await _bundleIds()], symbol.value);
    const entity = newFreeObject({ id, symbolId: symbol.value, symbol: symbols[symbol.value], parentGroupId: storey.id, position, rotationDeg: rotation, array: grid });
    await writeEntity(adapter, `objects/${id}.json`, entity);
    await _updateModelJson(async (m) => {
      await _listInGroupFile(m, storey.id, id);
      return withObjectRegistered(m, id, storey.id);
    });
    dlg.close();
    await _reloadObjects();
    statusBar.textContent = `Placed ${id}${instanceCount(entity.array) > 1 ? ` (${instanceCount(entity.array)} instances)` : ''}.`;
    _selectFreeObject(id);
  })()));
  cancel.addEventListener('click', () => dlg.close());
  dlg.replaceChildren(
    mk('h3', { textContent: `Place a free-standing object on ${storey.name ?? storey.id}` }),
    row('Symbol', symbol),
    row(`X (${unitLabel()})`, x), row(`Y (${unitLabel()})`, y), row(`Z, absolute (${unitLabel()})`, z),
    row('Rotation (° anticlockwise)', rot),
    mk('div', { className: 'note', textContent: 'X, Y, Z is the centre of the bottom of the symbol. At rotation 0 its width runs along +X. Repeat in a grid by setting the numbers below: the rest go along the turned width and up.' }),
    row('Number along', nAlong), row(`Spacing along (${unitLabel()})`, stepAlong),
    row('Number of rows up', nUp), row(`Spacing up (${unitLabel()})`, stepUp),
    problems, mk('div', { className: 'actions' }, place, cancel));
  check();
  dlg.showModal();
}

document.getElementById('add-free-object-btn').addEventListener('click', () => _openPlaceFreeObject());

async function _openPlaceObject(hostId) {
  const reg = _elementRegistry.get(hostId);
  if (!adapter || !reg?.pathData) return;
  const symbols = await _symbolsOfBundle();
  const ids = Object.keys(symbols);
  if (!ids.length) { statusBar.textContent = 'This bundle has no symbols. Make one with Objects in the workspace.'; return; }
  const host = await readEntity(adapter, `elements/${hostId}.json`);
  const pathLength = pathSummary(reg.pathData).length;
  const dlg = document.getElementById('object-dialog');
  const unit = getUnit();
  const mk = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const row = (label, ...c) => mk('div', { className: 'row' }, mk('label', { textContent: label }), ...c);
  const symbol = mk('select', {}, ...ids.map((s) => mk('option', { value: s, textContent: s })));
  const len = (v) => mk('input', { type: 'text', value: String(toDisplay(v)) });
  const count = (v) => mk('input', { type: 'text', value: String(v) });
  const position = len(Math.min(0.45, pathLength / 2)), height = len(0);
  const nAlong = count(1), stepAlong = len(0.9), nUp = count(1), stepUp = len(0.45);
  const problems = mk('div', { className: 'problems' });
  const place = mk('button', { textContent: 'Place', className: 'primary', type: 'button' });
  const cancel = mk('button', { textContent: 'Cancel', type: 'button' });

  const read = () => {
    const m = (el) => parseDimension(el.value, { unit });
    const n = (el) => parseInt(el.value, 10);
    const grid = { count_along: n(nAlong), spacing_along_m: m(stepAlong), count_up: n(nUp), spacing_up_m: m(stepUp) };
    return { position: m(position), baseHeight: m(height), grid };
  };
  const check = () => {
    const { position: pos, baseHeight, grid } = read();
    const bad = [];
    if (pos === null || baseHeight === null) bad.push('Position and height must be numbers.');
    if (![grid.count_along, grid.count_up].every((c) => Number.isInteger(c) && c >= 1)) bad.push('Counts must be whole numbers, 1 or more.');
    if (grid.spacing_along_m === null || grid.spacing_up_m === null) bad.push('Spacings must be numbers.');
    if (!bad.length) bad.push(...placementProblems({ position: pos, array: normaliseArray(grid), pathLength }));
    problems.replaceChildren(...bad.map((t) => mk('div', { textContent: t })));
    place.disabled = bad.length > 0;
    return bad.length === 0;
  };
  for (const el of [position, height, nAlong, stepAlong, nUp, stepUp]) el.addEventListener('input', check);

  place.addEventListener('click', () => journal.track((async () => {   // the object and model.json: one undo step (#230)
    if (!check()) return;
    const { position: pos, baseHeight, grid } = read();
    const model = await readEntity(adapter, 'model.json');
    const id = nextObjectId([..._objects.keys(), ...(model.objects ?? [])], hostId, symbol.value);
    const entity = newObject({ id, symbolId: symbol.value, symbol: symbols[symbol.value], hostId, pathId: reg.pathData.id, parentGroupId: host.parent_group_id, position: pos, baseHeight, array: grid });
    await writeEntity(adapter, `objects/${id}.json`, entity);
    await _updateModelJson(async (m) => {
      await _listInGroupFile(m, host.parent_group_id, id);
      return withObjectRegistered(m, id, host.parent_group_id);
    });
    dlg.close();
    await _reloadObjects();
    statusBar.textContent = `Placed ${id}${instanceCount(entity.array) > 1 ? ` (${instanceCount(entity.array)} instances)` : ''}.`;
    await _showElementProps(hostId);
  })()));
  cancel.addEventListener('click', () => dlg.close());

  dlg.replaceChildren(
    mk('h3', { textContent: `Add object to ${hostId}` }),
    row('Symbol', symbol),
    row(`Position along wall (${unitLabel()})`, position),
    row(`Base height (${unitLabel()})`, height),
    mk('div', { className: 'note', textContent: 'Repeat in a grid (leave at 1 for a single object). The first one is at the position and height above; the rest go along the wall and up.' }),
    row('Number along the wall', nAlong), row(`Spacing along (${unitLabel()})`, stepAlong),
    row('Number of rows up', nUp), row(`Spacing up (${unitLabel()})`, stepUp),
    problems, mk('div', { className: 'actions' }, place, cancel));
  check();
  dlg.showModal();
}

// ─── Properties panel: generic fields, path nodes, storeys (#83) ─────────────

const FIELD_CSS = 'background:#2a2a2a;color:#ddd;border:1px solid #444;padding:4px 8px;border-radius:3px;font-size:12px;width:100%';

/**
 * One row per field spec. Edits are parsed and validated by parseFieldValue; a bad
 * value is reported in the status bar and the field reverts. `commit(key, value)`
 * does the write-back.
 */
function _fieldRows(panel, specs, entity, commit, idPrefix = '') {
  const unit = getUnit();
  for (const spec of specs) {
    if (spec.kind === 'note') {
      const note = document.createElement('div');
      note.className = 'note';
      note.textContent = spec.text;
      panel.appendChild(note);
      continue;
    }
    const current = fieldValue(entity, spec.key);
    let widget;
    if (spec.kind === 'enum') {
      widget = document.createElement('select');
      const options = [...(spec.options ?? [])];
      if (current && !options.includes(current)) options.unshift(current);
      for (const o of options) widget.append(Object.assign(document.createElement('option'), { value: o, textContent: spec.labels?.[o] ?? o, selected: o === current }));
    } else {
      widget = document.createElement('input');
      widget.type = 'text';
      if (spec.kind === 'ifc') {
        const listId = 'ifc-types-list';
        if (!document.getElementById(listId)) {
          const dl = document.createElement('datalist'); dl.id = listId;
          for (const t of IFC_ELEMENT_TYPES) dl.append(Object.assign(document.createElement('option'), { value: t }));
          document.body.appendChild(dl);
        }
        widget.setAttribute('list', listId);
      }
      widget.value = spec.kind === 'length'
        ? (current == null && spec.optional ? '' : String(toDisplay(current ?? 0)))
        : String(current ?? (spec.kind === 'number' ? 0 : ''));
    }
    widget.id = `field-${idPrefix}${spec.key}`;
    widget.style.cssText = FIELD_CSS;
    if (spec.hint) widget.title = spec.hint;
    if (spec.readOnly) widget.disabled = true;
    const shown = widget.value;
    widget.addEventListener('change', () => {
      const r = parseFieldValue(spec, widget.value, { unit });
      if (!r.ok) { statusBar.textContent = r.error; widget.value = shown; return; }
      commit(spec.key, r.value);
    });
    _propRowWidget(panel, spec.kind === 'length' ? `${spec.label} (${unitLabel()})` : spec.label, widget);
  }
}

/** Write one element or slab field back to its file and refresh whatever depends on it. */
async function _commitEntityField(id, reg, entityPath, key, value) {
  try {
    const entity = applyFieldValue(await readEntity(adapter, entityPath), key, value);
    await writeEntity(adapter, entityPath, entity);
    if (['ifc_type', 'elevation_m', 'thickness_m'].includes(key)) _bundleCtx?._survey?.ifcTypes.delete(id);   // the junction survey reads it again (#129, #310)
    if (reg.kind === 'slab') {
      if (['material_id', 'thickness_m', 'elevation_m'].includes(key)) await _reRenderElement(id, reg.pathData);
    } else {
      reg.sweep = sweepOptionsFromElement(entity);
      if (key === 'description') { reg.description = value; _renderAssemblyTree(); }
      if (['sweep_mode', 'cap_start', 'cap_end', 'start_offset', 'end_offset', 'twist_per_metre', TOP_START, TOP_END].includes(key)) {
        await _reRenderElement(id, reg.pathData);
      }
    }
    if (['ifc_type', 'elevation_m', 'thickness_m'].includes(key)) await _syncSectionMarkers();
    statusBar.textContent = key === 'material_id' ? `Material set to ${materialLabel(value, activeProfileMap)}`
      : value === null ? `${key.replace(/_/g, ' ')} cleared` : `${key.replace(/_/g, ' ')} set to ${value}`;
    if (key === 'sweep_mode') await _reshowElementProps(id);   // the twist rate row appears or goes
  } catch (e) {
    statusBar.textContent = `Not saved: ${e.message}`;
  }
}

/** Path id, total length and every node, each coordinate editable. */
function _addPathRows(view, elementId, reg) {
  const path = reg.pathData;
  if (!path?.segments?.length) return;
  const { length, nodes } = pathSummary(path);
  const unit = getUnit();
  const panel = view.fold('element', 'element.path', 'Path');
  _propRow(panel, 'Path ID', path.id ?? '', true);
  _propRow(panel, `Length (${unitLabel()})`, String(toDisplay(length)), true);

  nodes.forEach((node, n) => {
    const row = document.createElement('div');
    row.className = 'prop-row';
    const lbl = document.createElement('label');
    lbl.textContent = `Node ${n + 1}`;
    const axes = document.createElement('div');
    axes.style.cssText = 'display:flex;gap:4px';
    for (const axis of ['x', 'y', 'z']) {
      const inp = document.createElement('input');
      inp.type = 'text'; inp.id = `node-${n}-${axis}`; inp.title = `${axis.toUpperCase()} (${unitLabel()})`;
      inp.style.cssText = FIELD_CSS + ';min-width:0';
      const shown = String(toDisplay(node[axis]));
      inp.value = shown;
      inp.addEventListener('change', () => _applyNodeAxis(elementId, node, axis, inp, shown, unit));
      axes.appendChild(inp);
    }
    row.append(lbl, axes);
    panel.appendChild(row);
  });
}

async function _applyNodeAxis(elementId, node, axis, inp, previous, unit) {
  const reg = _elementRegistry.get(elementId);
  const metres = parseDimension(inp.value, { unit });
  if (!reg || metres === null) {
    statusBar.textContent = `Could not read "${inp.value}" as a coordinate.`;
    inp.value = previous;
    return;
  }
  try {
    const paths = [...new Map([..._elementRegistry.values()].map((r) => r.pathData).filter(Boolean).map((p) => [p.id, p])).values()];
    const { changedPathIds } = setPathNodeWithFollowers(paths, reg.pathData.id, node, axis, metres);
    for (const pathId of changedPathIds) {
      const data = paths.find((p) => p.id === pathId);
      await writeEntity(adapter, `paths/${pathId}.json`, data);
      for (const [elId, r] of _elementRegistry) if (r.pathData?.id === pathId) await _reRenderElement(elId, data);
    }
    await _syncJunctionMarkers();
    const followed = changedPathIds.length - 1;
    statusBar.textContent = `Node ${axis.toUpperCase()} set to ${inp.value}${followed ? ` (${followed} attached path${followed > 1 ? 's' : ''} followed)` : ''}`;
    await _reshowElementProps(elementId);
  } catch (e) {
    statusBar.textContent = `Node not changed: ${e.message}`;
    inp.value = previous;
  }
}

/** Storey: name and elevation editable; height (to the next storey) is derived. */
function _showStoreyProps(id) {
  const s = storeyManager.getAll().find((x) => x.id === id);
  ++_propsGen;
  if (!s) { props.empty('Storey not found.'); return; }
  const panel = props.begin('Storey').fold('properties', 'storey.main', 'General', { open: true });
  _propRow(panel, 'ID', s.id, true);
  _fieldRows(panel, storeyFieldSpecs(), { name: s.name, z_m: s.z_m }, async (key, value) => {
    await journal.track(storeyManager.updateStorey(id, { [key]: value }));   // the group file and model.json: one undo step
    statusBar.textContent = `${key === 'z_m' ? 'Elevation' : 'Name'} saved`;
    _showStoreyProps(id);
  });
  const height = storeyHeights(storeyManager.getAll()).get(id);
  _propRow(panel, `Height (${unitLabel()})`, height === null ? 'top storey' : String(toDisplay(height)), true);
}
storeyManager.onSelect = _showStoreyProps;

renderIcons();
tidyToolbarSeparators(document.getElementById('toolbar'));
noteSmallScreen('editor', 'The model editor is made for a larger screen. Here you can open and view a model; the panels open from the strips at each side.');
enableTreeKeyboard(document.getElementById('scene-tree-body'));

// ── Spaces (#302): a seed point on a storey; the outline, areas and perimeter are derived from the walls each time ──
const _spaceHolder = new THREE.Group();
_spaceHolder.name = 'spaces';
editorScene.overlayGroup.add(_spaceHolder);
/** The drawn spaces (spaceOverlay.js buildSpaceOverlay), rebuilt whenever a space or a wall it may depend on changes. */
let _spaceOverlay = null;
/** space id -> Space entity, as last read */
const _spaces = new Map();
/** space id -> deriveSpaces() result, as last derived */
const _derivedSpaces = new Map();
let _selectedSpaceId = null;
let _spaceGen = 0;
let _spaceTimer = null;
let spaceTool = null;
/** The read-only derived rows of the space shown in the panel, updated in place when the walls change. */
let _spacePropsRefs = null;

/** Files a space's outline depends on: the index, the spaces, the walls, their paths and profiles, and the storeys. */
const SPACE_INPUTS = /^(model\.json$|spaces\/|elements\/|paths\/|profiles\/|groups\/)/;

/** Redraw the spaces shortly after a change to the files they are derived from (`paths`: the files changed). */
function _scheduleSpaceRedraw(paths) {
  if (!adapter) return;
  if (Array.isArray(paths) && !paths.some((p) => SPACE_INPUTS.test(p))) return;
  clearTimeout(_spaceTimer);
  _spaceTimer = setTimeout(() => {
    _spaceTimer = null;
    _redrawSpaces().catch((e) => console.warn('[OEBF] spaces not redrawn:', e.message));
  }, 150);
}

let _spaceLatest = Promise.resolve();
/**
 * Read the spaces and the walls of their storeys through the store (unsaved edits included), derive and draw them.
 * Resolves once the newest redraw has finished, so a caller can rely on _spaces and _derivedSpaces after it.
 */
async function _redrawSpaces() {
  const gen = ++_spaceGen;
  const run = _redrawSpacesNow(gen);
  _spaceLatest = run;
  await run;
  for (let seen = run; _spaceLatest !== seen;) { seen = _spaceLatest; await seen; }   // a later redraw superseded it
}

async function _redrawSpacesNow(gen) {
  if (!adapter) return;
  const inputs = await readSpaceInputs((p) => adapter.readJson(p));
  if (gen !== _spaceGen) return;   // a later redraw has started
  const derived = deriveSpaces(inputs);
  _spaces.clear();
  _derivedSpaces.clear();
  for (const sp of inputs.spaces) _spaces.set(sp.id, sp);
  for (const d of derived) _derivedSpaces.set(d.space.id, d);
  if (_spaceOverlay) { _spaceHolder.remove(_spaceOverlay); disposeSpaceOverlay(_spaceOverlay); }
  if (_selectedSpaceId && !_spaces.has(_selectedSpaceId)) {
    _selectedSpaceId = null;
    if (_spacePropsRefs) { _spacePropsRefs = null; props.empty('Select an element to see properties.'); }
  }
  _spaceOverlay = buildSpaceOverlay(derived, { selectedId: _selectedSpaceId });
  _spaceHolder.add(_spaceOverlay);
  _applySpaceVisibility();
  _renderSpaceTree();
  _updateSpaceDerivedRows();
  editorScene.requestRender();
}

function _applySpaceVisibility() {
  if (!_spaceOverlay) return;
  const storeys = storeyManager.getAll();
  applySpaceVisibility(_spaceOverlay, (id) => storeys.find((s) => s.id === id)?.visible);
  editorScene.requestRender();
}

/** What a click can pick: the fills of the spaces shown, and the seed discs of those with no outline. */
function _spacePickables() {
  const out = [];
  for (const g of _spaceOverlay?.children ?? []) {
    if (!g.visible) continue;
    for (const c of g.children) if (c.isMesh) out.push(c);
  }
  return out;
}

/** The labels of the spaces shown (#339). */
function _spaceLabels() {
  const out = [];
  for (const g of _spaceOverlay?.children ?? []) {
    if (g.visible) out.push(...g.children.filter((c) => c.name === 'space-label'));
  }
  return out;
}

/** The Spaces list in the scene tree: number and name, with a warning for a space whose outline cannot be traced. */
function _renderSpaceTree() {
  const list = document.getElementById('spaces-list');
  list.replaceChildren();
  for (const [id, space] of _spaces) {
    const d = _derivedSpaces.get(id);
    const item = document.createElement('div');
    item.className = 'tree-item' + (id === _selectedSpaceId ? ' active' : '');
    item.dataset.spaceId = id;
    const span = document.createElement('span');
    span.className = 'tree-item-name';
    const warn = d && d.status !== 'ok' ? ` (${SPACE_STATUS_TEXT[d.status] ?? d.status})` : '';
    span.textContent = spaceLabelText(space) + warn;
    item.title = `${span.textContent}\n${id}`;
    span.title = item.title;
    item.appendChild(span);
    item.addEventListener('click', () => _selectSpace(id));
    item.addEventListener('contextmenu', (e) => showTreeMenu(e, [
      { label: 'Select', action: () => _selectSpace(id) },
      { label: 'Remove…', action: () => _removeSpace(id) },
      { label: 'Copy id', action: async () => {
        try { await navigator.clipboard.writeText(id); statusBar.textContent = `Copied ${id}`; }
        catch { statusBar.textContent = `Could not copy; the id is ${id}`; }
      } },
    ]));
    list.appendChild(item);
  }
}

/** Clear the space selection (another thing has been selected). */
function _deselectSpace() {
  if (!_selectedSpaceId) return;
  _selectedSpaceId = null;
  _spacePropsRefs = null;
  setSpaceSelected(_spaceOverlay, null);
  document.querySelectorAll('#spaces-list .tree-item').forEach((i) => i.classList.remove('active'));
  editorScene.requestRender();
}

/** Select a space: highlighted in the views and the tree, its fields in the panel. `keepTool`: the Space tool stays on. */
function _selectSpace(id, { keepTool = false } = {}) {
  if (!_spaces.has(id)) return;
  _deselectFreeObject();
  _deselectGroup();
  if (_selectedElementId) {
    _setElementEdgeHighlight(_selectedElementId, false);
    _selectedElementId = null;
    document.querySelectorAll('#elements-list .tree-item').forEach((i) => i.classList.remove('active'));
  }
  _clickPoint = null;
  if (pathEditTool) {
    _suppressNodeSelectedCallback = true;
    pathEditTool.deactivate();
    _suppressNodeSelectedCallback = false;
  }
  if (activeTool === 'path-edit') _setActiveTool(null, document.getElementById('tool-select'));
  _selectedSpaceId = id;
  setSpaceSelected(_spaceOverlay, id);
  document.querySelectorAll('#spaces-list .tree-item').forEach((i) => i.classList.toggle('active', i.dataset.spaceId === id));
  editorScene.requestRender();
  _showSpaceProps(id);
  if (!keepTool) {
    document.querySelectorAll('#toolbar button[id^="tool-"]').forEach((b) => b.classList.remove('active'));
    document.getElementById(activeTool === spaceTool && spaceTool ? 'tool-space' : 'tool-select')?.classList.add('active');
  }
}

const _fmt2 = (v) => (typeof v === 'number' && Number.isFinite(v) ? v.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '–');

/** A space's fields (name, number, storey, seed) and what is derived from the walls (areas, perimeter, status). */
function _showSpaceProps(id) {
  ++_propsGen;   // an element panel still being built must not replace this one
  const space = _spaces.get(id);
  if (!space) { props.empty('Space not found.'); return; }
  const view = props.begin('Space');
  const panel = view.fold('properties', 'space.main', 'General', { open: true });
  _propRow(panel, 'ID', id, true);
  const storeys = storeyManager.getAll().map((s) => ({ id: s.id, name: s.name }));
  _fieldRows(panel, spaceFieldSpecs(storeys), spaceFieldView(space), (key, value) => _commitSpaceField(id, key, value), 'space-');

  const derived = view.fold('properties', 'space.derived', 'Derived from the walls', { open: true });
  const row = (label, key) => {
    _propRow(derived, label, '', true);
    const input = derived.lastElementChild.querySelector('input');
    input.id = `prop-space-${key}`;
    return input;
  };
  _spacePropsRefs = {
    id,
    status: row('Status', 'status'),
    net: row('Net area (m²)', 'net-area'),
    gross: row('Gross area (m²)', 'gross-area'),
    perimeter: row('Net perimeter (m)', 'perimeter'),
  };
  const note = document.createElement('div');
  note.className = 'note';
  note.textContent = 'Net is bounded by the wall faces, gross by the wall paths. Worked out from the walls each time, never stored: move a wall and they follow.';
  derived.appendChild(note);
  _updateSpaceDerivedRows();

  const del = document.createElement('button');
  del.id = 'remove-space-btn';
  del.textContent = 'Remove space';
  del.style.cssText = 'padding:4px 10px;cursor:pointer;background:#4a2a2a;color:#f88;border:1px solid #555;border-radius:3px;font-size:12px;margin:8px 0;width:100%';
  del.addEventListener('click', () => _removeSpace(id));
  panel.appendChild(del);
  _addPropertyGroups(view, 'space', space.properties, { skip: ['number'] });   // the number is a field above
}

/** Put the latest derived values in the panel's read-only rows, without rebuilding it (a field may have the focus). */
function _updateSpaceDerivedRows() {
  const refs = _spacePropsRefs;
  if (!refs || refs.id !== _selectedSpaceId || !refs.status.isConnected) return;
  const d = _derivedSpaces.get(refs.id);
  const ok = d?.status === 'ok';
  refs.status.value = !d ? '' : ok ? 'enclosed' : (SPACE_STATUS_TEXT[d.status] ?? d.status);
  refs.status.style.color = ok || !d ? '' : '#fc6';
  refs.net.value = ok ? _fmt2(d.net_area_m2) : '–';
  refs.gross.value = ok ? _fmt2(d.gross_area_m2) : '–';
  refs.perimeter.value = ok ? _fmt2(d.net_perimeter_m) : '–';
}

/** Write one field of a space and redraw it (its outline is traced again round a moved seed or on another storey). */
function _commitSpaceField(id, key, value) { return journal.track(_commitSpaceFieldNow(id, key, value)); }
async function _commitSpaceFieldNow(id, key, value) {
  try {
    const entity = applySpaceField(await readEntity(adapter, `spaces/${id}.json`), key, value);
    await writeEntity(adapter, `spaces/${id}.json`, entity);
    _spaces.set(id, entity);
    await _redrawSpaces();
    const d = _derivedSpaces.get(id);
    statusBar.textContent = d && d.status !== 'ok'
      ? `${entity.name}: ${SPACE_STATUS_TEXT[d.status] ?? d.status}`
      : `${key === 'seed_x' ? 'Seed X' : key === 'seed_y' ? 'Seed Y' : key.replace(/_id$/, '').replace(/_/g, ' ')} set${d?.status === 'ok' ? `; net area ${_fmt2(d.net_area_m2)} m²` : ''}`;
    if (key === 'storey_id' && _selectedSpaceId === id) _showSpaceProps(id);
  } catch (e) {
    statusBar.textContent = `Not saved: ${e.message}`;
  }
}

/** Place a space at a seed point on the active storey: its file and its model.json entry are one undo step. */
function _addSpace(point) { return journal.track(_addSpaceNow(point)); }
async function _addSpaceNow(point) {
  const storey = storeyManager.getActive();
  if (!adapter || !storey) { statusBar.textContent = 'Add a storey first: a space is placed on the active storey.'; return; }
  const id = nextSpaceId([...await _bundleIds()]);
  const entity = newSpace({ id, name: nextSpaceName([..._spaces.values()]), storeyId: storey.id, seed: point });
  await writeEntity(adapter, `spaces/${id}.json`, entity);
  await _updateModelJson((m) => withSpaceRegistered(m, id), {});
  _selectedSpaceId = id;
  await _redrawSpaces();
  _selectSpace(id, { keepTool: activeTool === spaceTool });
  const d = _derivedSpaces.get(id);
  statusBar.textContent = d?.status === 'ok'
    ? `Placed ${entity.name} on ${storey.name}: ${_fmt2(d.net_area_m2)} m² net. Name it in the panel; click again for another, Esc to stop.`
    : `Placed ${entity.name} on ${storey.name}, but it is ${SPACE_STATUS_TEXT[d?.status] ?? 'not enclosed'}: click inside a room closed by walls, or move its seed in the panel.`;
}

/** Remove a space: its file and its model.json entry, one undo step. */
function _removeSpace(id) { return journal.track(_removeSpaceNow(id)); }
async function _removeSpaceNow(id) {
  const space = _spaces.get(id);
  if (!adapter || !space) return;
  if (!await confirmDialog(`Remove space ${spaceLabelText(space)}?`, { ok: 'Remove', danger: true })) return;
  await adapter.deleteFile(`spaces/${id}.json`);
  await _updateModelJson((m) => withSpaceUnregistered(m, id));
  if (_selectedSpaceId === id) {
    _selectedSpaceId = null;
    _spacePropsRefs = null;
    props.empty('Select an element to see properties.');
  }
  await _redrawSpaces();
  statusBar.textContent = `Removed ${spaceLabelText(space)}`;
}

document.getElementById('tool-space').addEventListener('click', () => {
  if (!adapter) return;
  const storey = storeyManager.getActive();
  if (!storey) { statusBar.textContent = 'Add a storey first: a space is placed on the active storey.'; return; }
  if (!spaceTool) {
    spaceTool = new SpaceTool(editorScene.scene, editorScene.getActiveCamera, editorScene.constructionPlane, canvas);
    spaceTool.snapFn = _planSnap;
    spaceTool.onCommit = ([p]) => { _addSpace(p).catch((e) => _reportError(`The space was not placed: ${e.message}`)); };
    spaceTool.onCancel = () => { document.getElementById('tool-select').click(); statusBar.textContent = 'Space tool off'; };
  }
  _setActiveTool(spaceTool, document.getElementById('tool-space'));
  spaceTool.activate();
  statusBar.textContent = `Space tool: click inside a room on ${storey.name} to place a space there. Esc to stop.`;
});
