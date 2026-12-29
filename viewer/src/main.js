/**
 * main.js — OEBF Viewer entry point
 *
 * Sets up the Three.js scene, camera, lights, orbit controls, and resize
 * handling. Bundle loading (Tasks 11, 17) wires into loadBundle() / loadBundleZstd().
 *
 * Coordinate system: right-hand, Z-up (matches OEBF convention).
 * Camera.up is set to Z; the grid lies in the XY plane.
 *
 * renderer.localClippingEnabled = true is required for junction trim planes
 * (material.clippingPlanes) to function — see junction-trimmer.js and
 * docs/decisions/2026-03-02-junction-trim-algorithm.md
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { loadBundle }           from './loader/loadBundle.js';
import { coursingOn, setCoursing, initCoursing, onCoursingChange } from './scene/coursing.js';
import { loadBundleZstd }       from './loader/loadBundleZstd.js';
import { resetDepthBias } from './scene/buildMesh.js';
import { buildBundleGroup, placeGroup, disposeGroup } from './scene/buildBundleGroup.js';
import { alignment } from './geo/georeference.js';
import { renderIcons } from './ui/icons.js';
import { gridDrop } from './scene/renderMode.js';
import { fitPerspective } from './scene/fitCamera.js';
import { createLiveReload, formatLastUpdated } from './desktop/liveReload.js';
import { isDesktop, initialBundle, openBundle, readBundleJson, onBundleChanged } from './desktop/tauriBridge.js';
import { starterFor } from './editor/starters.js';
import { spacesShown, setSpacesShown, initSpacesShown } from './spaces/spacesSetting.js';

renderIcons();

// --- Renderer ---
const canvas = document.getElementById('canvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.localClippingEnabled = true; // required for junction trim planes

// --- Scene ---
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1a1a1a);
scene.add(new THREE.AmbientLight(0xffffff, 0.6));
const dirLight = new THREE.DirectionalLight(0xffffff, 0.8);
dirLight.position.set(10, 20, 10);
scene.add(dirLight);

// --- Camera (Z-up) ---
const camera = new THREE.PerspectiveCamera(45, (canvas.clientWidth || window.innerWidth) / (canvas.clientHeight || window.innerHeight), 0.1, 300);
camera.position.set(10, -10, 8);
camera.up.set(0, 0, 1);

// --- Controls ---
const controls = new OrbitControls(camera, canvas);
controls.target.set(2.7, 4.25, 1.2);
controls.update();
window.__viewer = { camera, controls, scene: () => currentGroup, second: () => second?.group ?? null };

// --- Ground grid (XY plane, 1 m cells, 20 m span) ---
const grid = new THREE.GridHelper(20, 20, 0x444444, 0x333333);
grid.rotation.x = Math.PI / 2;
scene.add(grid);
/** The bundle's grid axes, at Z 0: lowered under the ground slab each frame, as the ground grid is (#173). */
let referenceGrid = null;

// --- A second bundle beside the first, lined up by georeference (#352); declared before the render loop reads it ---
/** The first bundle on screen: { georeference, name, status, box }, or null. */
let first = null;
/** The second: { result, reload, group, referenceGrid, spaceOverlay, box }, or null. */
let second = null;
/** Bumped when a second bundle still loading is no longer wanted: a new first bundle, another second, or removal. */
let secondSeq = 0;

// --- Resize ---
// ResizeObserver prevents the WebGL drawArraysInstanced viewport warning
// caused by a mismatch between canvas drawingBuffer and viewport size.
function _handleResize() {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (w === 0 || h === 0) return;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
new ResizeObserver(() => _handleResize()).observe(canvas);
_handleResize(); // ensure correct size on first frame

// --- Render loop ---
function animate() {
  requestAnimationFrame(animate);
  controls.update();
  const drop = gridDrop(camera.position.distanceTo(controls.target));
  grid.position.z = -drop;   // under the ground slab's top face (#152)
  if (referenceGrid) referenceGrid.position.z = -drop;   // the bundle's grid axes too (#173)
  if (second) second.referenceGrid.position.z = -drop;
  renderer.render(scene, camera);
}
animate();

// --- UI ---
const statusEl = document.getElementById('status');
const lastUpdatedEl = document.getElementById('last-updated');
statusEl.textContent = 'Viewer ready — open a .oebf folder to begin';

// --- Bundle loading ---

let currentGroup = null;
let currentDirHandle = null;
/** Name of the served demo bundle while loaded (eg 'terraced-house.oebf'), or null. */
let demoBundle = null;
const editProfilesBtn = document.getElementById('edit-profiles-btn');

// "Show spaces" (#339): only the overlay's visibility changes, so nothing is loaded again
/** The first bundle's space overlay, or null when it has no spaces. */
let spaceOverlay = null;
const spacesBtn = document.getElementById('spaces-btn');
initSpacesShown();
function _syncSpaces() {
  const overlays = [spaceOverlay, second?.spaceOverlay].filter(Boolean);
  for (const o of overlays) o.visible = spacesShown();
  spacesBtn.disabled = !overlays.length;
  spacesBtn.classList.toggle('active', spacesShown());
  spacesBtn.setAttribute('aria-pressed', String(spacesShown()));
}
_syncSpaces();
spacesBtn.addEventListener('click', () => { setSpacesShown(!spacesShown()); _syncSpaces(); });

// --- The first bundle, and the second ---
const addBtn = document.getElementById('add-bundle-btn');

function _drop(group) {
  scene.remove(group);
  disposeGroup(group);
}

function _removeSecond() {
  secondSeq++;
  if (!second) return;
  _drop(second.group);
  second = null;
  _syncSpaces();
  _syncAddPanel();
}

const _refusal = (result, reason) => `Cannot show ${result.manifest.project_name} with ${first.name}: ${reason}`;

function _distance(m) {
  return m >= 10000 ? `${(m / 1000).toFixed(1)} km` : `${m.toFixed(1)} m`;
}

function _pairStatus(result, matrix) {
  const turn = Math.abs(Math.atan2(matrix[1], matrix[0]) * 180 / Math.PI);
  const unnamed = !first.georeference.projected_crs?.name?.trim() && !result.georeference.projected_crs?.name?.trim();
  return `${first.name} + ${result.manifest.project_name} — lined up by georeference: origins ${_distance(Math.hypot(matrix[12], matrix[13]))} apart, turned ${turn.toFixed(1)}°`
    + (unnamed ? ' (neither names a CRS, so the same one was assumed)' : '');
}

/** Draw a second bundle beside the first, replacing any other; one that cannot be lined up is not drawn. */
function _showSecond(result, reload) {
  const { matrix, reason } = alignment(first.georeference, result.georeference);
  if (!matrix) return reason;
  if (second) _drop(second.group);
  const built = buildBundleGroup(result);
  placeGroup(built.group, matrix);
  scene.add(built.group);
  const box = new THREE.Box3().setFromObject(built.group);
  if (built.spaceOverlay) built.group.add(built.spaceOverlay);
  second = { ...built, result, reload, box };
  _syncSpaces();
  _syncAddPanel();
  statusEl.textContent = _pairStatus(result, matrix);
  return null;
}

/** keepSecond: the first bundle is the same one drawn again (coursing, desktop live reload), so a second stays. */
function _buildScene(result, { frame = true, keepSecond = false } = {}) {
  if (!keepSecond) _removeSecond();
  if (currentGroup) _drop(currentGroup);

  resetDepthBias();
  const built = buildBundleGroup(result);
  currentGroup = built.group;
  referenceGrid = built.referenceGrid;
  scene.add(currentGroup);

  // Frame the whole model (#159); a desktop live reload keeps the user's view
  const box = new THREE.Box3().setFromObject(currentGroup);

  // Spaces (#302): each room's outline and name on its storey, derived from the walls by the loader. Added after the
  // model is measured, so a label does not widen the framing.
  spaceOverlay = built.spaceOverlay;
  if (spaceOverlay) currentGroup.add(spaceOverlay);
  _syncSpaces();
  if (frame) _frame(box);

  const { manifest, meshes } = result;
  first = { name: manifest.project_name, georeference: result.georeference, box, status: `${manifest.project_name} — ${meshes.length} mesh(es) loaded` };
  addBtn.disabled = false;
  statusEl.textContent = first.status;

  if (second) {
    const why = _showSecond(second.result, second.reload);   // placed again against the new georeference
    if (why) {
      first.status = `Second bundle removed. ${_refusal(second.result, why)}`;
      _removeSecond();
      statusEl.textContent = first.status;
    } else first.status = statusEl.textContent;
  }
}

function _frame(box) {
  if (box.isEmpty()) return;
  fitPerspective(camera, controls.target, box.getBoundingSphere(new THREE.Sphere()));
  controls.update();
}

/** Load a second bundle with `reload` and show it, unless it is no longer wanted by the time it has loaded. */
async function _addSecond(reload) {
  const seq = ++secondSeq;
  statusEl.textContent = 'Loading the second bundle…';
  try {
    let result, courses;
    do {   // "Show coursing" may be toggled while it loads
      courses = coursingOn();
      result = await reload();
      if (seq !== secondSeq) return;
    } while (courses !== coursingOn());
    const why = _showSecond(result, reload);
    if (why) { statusEl.textContent = _refusal(result, why); return; }
    first.status = statusEl.textContent;
    _frame(first.box.clone().union(second.box));
  } catch (err) {
    if (seq !== secondSeq) return;
    statusEl.textContent = `Error: could not open the second bundle: ${err.message}`;
    console.error(err);
  }
}

// --- Desktop (Tauri) live reload (#10) ---
const desktop = isDesktop();
let liveReload = null;
let unlistenChanges = null;

// Reads the bundle on screen again (the "Show coursing" toggle draws it with or without coursing, #201)
let reloadSource = null;

async function _loadDesktopBundle({ frame }) {
  reloadSource = () => loadBundle(null, { readJson: (rel) => readBundleJson(rel) });
  const r = await reloadSource();
  _buildScene(r, { frame, keepSecond: !frame });   // only a live reload keeps the view, and the second bundle
  return r;
}

function _showLoaded(when) {
  statusEl.textContent = first.status;
  lastUpdatedEl.textContent = formatLastUpdated(when);
}

/** Stop following the open folder: the demo or an archive replaces it. */
function _stopLiveReload() {
  if (liveReload) { liveReload.dispose(); liveReload = null; }
  if (unlistenChanges) { unlistenChanges(); unlistenChanges = null; }
  if (lastUpdatedEl) lastUpdatedEl.textContent = '';
}

async function _startLiveReload() {
  _stopLiveReload();
  const live = createLiveReload({
    reload: () => _loadDesktopBundle({ frame: false }),
    onReloaded: (when) => _showLoaded(when),
    onError: (err) => {
      statusEl.textContent = `Reload failed: ${err.message} (showing the last good model)`;
      console.error(err);
    },
  });
  liveReload = live;
  const unlisten = await onBundleChanged((paths) => live.notify(paths));
  if (liveReload === live) unlistenChanges = unlisten; else unlisten();
}

async function _openDesktopBundle(path) {
  statusEl.textContent = 'Opening…';
  try {
    const opened = await openBundle(path);
    if (!opened) {
      statusEl.textContent = first ? first.status : 'Viewer ready — open a .oebf folder to begin';
      return;
    }
    currentDirHandle = null;
    demoBundle = null;
    editProfilesBtn.disabled = true; // the workspace cannot read a desktop folder yet
    statusEl.textContent = 'Loading…';
    await _loadDesktopBundle({ frame: true });
    _showLoaded(new Date());
    await _startLiveReload();
  } catch (err) {
    statusEl.textContent = `Error: ${err.message}`;
    console.error(err);
  }
}

async function _loadDemo(id = null) {
  const starter = starterFor(id);
  _stopLiveReload();
  statusEl.textContent = `Loading ${starter.title.toLowerCase()}…`;
  try {
    const resp = await fetch(import.meta.env.BASE_URL + starter.file);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const blob = await resp.blob();
    const file = new File([blob], starter.file);
    reloadSource = () => loadBundleZstd(file);
    const result = await reloadSource();
    _buildScene(result);
    currentDirHandle = null;
    demoBundle = `${starter.id}.oebf`;
    editProfilesBtn.disabled = false;
  } catch (err) {
    statusEl.textContent = `Error: ${err.message}`;
    console.error(err);
  }
}

const coursesBtn = document.getElementById('courses-btn');
initCoursing();
function _syncCoursesBtn() {
  coursesBtn.classList.toggle('active', coursingOn());
  coursesBtn.setAttribute('aria-pressed', String(coursingOn()));
}
_syncCoursesBtn();
coursesBtn.addEventListener('click', () => setCoursing(!coursingOn()));
onCoursingChange(async () => {
  _syncCoursesBtn();
  if (!reloadSource) return;
  statusEl.textContent = coursingOn() ? 'Drawing coursing…' : 'Drawing plain layers…';
  try {
    const r = await reloadSource();
    const other = second;
    if (other) {
      const again = await other.reload();
      if (second === other) other.result = again;
    }
    _buildScene(r, { frame: false, keepSecond: true });
  } catch (err) {
    statusEl.textContent = `Error: ${err.message}`;
    console.error(err);
  }
});

if (desktop) {
  initialBundle().then((path) => { if (path) return _openDesktopBundle(path); }).catch((err) => console.error(err));
} else {
  const params = new URLSearchParams(window.location.search);
  if (params.has('demo')) _loadDemo(params.get('demo'));
}

document.getElementById('open-dir-btn').addEventListener('click', async () => {
  if (desktop) { await _openDesktopBundle(null); return; }
  if (!window.showDirectoryPicker) {
    statusEl.textContent = 'Your browser does not support folder opening (Firefox). Use "Open archive" instead.';
    return;
  }
  statusEl.textContent = 'Opening…';
  try {
    const dirHandle = await window.showDirectoryPicker({ mode: 'read' });
    currentDirHandle = dirHandle;
    demoBundle = null;
    editProfilesBtn.disabled = false;
    statusEl.textContent = 'Loading…';
    reloadSource = () => loadBundle(dirHandle);
    _buildScene(await reloadSource());
  } catch (err) {
    if (err.name !== 'AbortError') {
      statusEl.textContent = `Error: ${err.message}`;
      console.error(err);
    } else {
      statusEl.textContent = 'Viewer ready — open a .oebf folder to begin';
    }
  }
});

// --- "Add second bundle" (#352) ---
const addPanel = document.getElementById('add-bundle-panel');
const removeBtn = document.getElementById('remove-second-btn');
// in the desktop app, opening a folder replaces the watched one, so only an archive can be added
document.getElementById('add-folder-btn').hidden = desktop;

function _syncAddPanel() {
  removeBtn.hidden = !second;
}

function _openAddPanel(open) {
  addPanel.hidden = !open;
  addBtn.setAttribute('aria-expanded', String(open));
  if (!open) return;
  // under its button, and on screen on a phone
  addPanel.style.top = `${addBtn.offsetTop + addBtn.offsetHeight + 4}px`;
  addPanel.style.left = `${Math.max(0, Math.min(addBtn.offsetLeft, window.innerWidth - addPanel.parentElement.offsetLeft - addPanel.offsetWidth - 8))}px`;
  addPanel.querySelector('button:not([hidden])').focus();
}

addBtn.addEventListener('click', () => _openAddPanel(addPanel.hidden));
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || addPanel.hidden) return;
  _openAddPanel(false);
  addBtn.focus();
});
document.addEventListener('pointerdown', (e) => {
  if (!addPanel.hidden && !addPanel.contains(e.target) && !addBtn.contains(e.target)) _openAddPanel(false);
});

document.getElementById('add-folder-btn').addEventListener('click', async () => {
  _openAddPanel(false);
  if (!window.showDirectoryPicker) {
    statusEl.textContent = 'Your browser does not support folder opening (Firefox). Use "Open archive" instead.';
    return;
  }
  let dirHandle;
  try {
    dirHandle = await window.showDirectoryPicker({ mode: 'read' });
  } catch (err) {
    if (err.name !== 'AbortError') statusEl.textContent = `Error: ${err.message}`;
    return;
  }
  await _addSecond(() => loadBundle(dirHandle));
});

document.getElementById('add-archive-btn').addEventListener('click', () => {
  _openAddPanel(false);
  _pickArchive((file) => _addSecond(() => loadBundleZstd(file)));
});

removeBtn.addEventListener('click', () => {
  _openAddPanel(false);
  _removeSecond();
  first.status = `${first.name} — second bundle removed`;
  statusEl.textContent = first.status;
  addBtn.focus();
});

function _pickArchive(onFile) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.oebfz,.zip';
  input.onchange = () => { if (input.files[0]) onFile(input.files[0]); };
  input.click();
}

document.getElementById('load-demo-btn').addEventListener('click', () => _loadDemo());

document.getElementById('open-file-btn').addEventListener('click', () => {
  _pickArchive(async (file) => {
    _stopLiveReload();
    statusEl.textContent = 'Loading…';
    try {
      reloadSource = () => loadBundleZstd(file);
      _buildScene(await reloadSource());
      currentDirHandle = null;
      demoBundle = null;
      editProfilesBtn.disabled = true;
    } catch (err) {
      statusEl.textContent = `Error: ${err.message}`;
      console.error(err);
    }
  });
});

editProfilesBtn.addEventListener('click', () => {
  // The profiles are edited in the workspace (#227). The served example opens there by name; a folder or archive the
  // viewer holds cannot be handed to another page (the viewer has no session), so it is opened again there.
  if (demoBundle) {
    window.open(`${import.meta.env.BASE_URL}workspace.html?bundle=${demoBundle}`, '_blank', 'noopener');
    return;
  }
  window.open(`${import.meta.env.BASE_URL}workspace.html`, '_blank', 'noopener');
  statusEl.textContent = 'The workspace opened in a new tab: open the same bundle there to edit its profiles.';
});

export { scene, renderer, camera, controls };
