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
import { buildThreeMesh, resetDepthBias } from './scene/buildMesh.js';
import { applyOpacity } from './scene/materialOpacity.js';
import { applyJunctionClipping, buildCustomJunctionMesh, buildJunctionDetailMeshes } from './junction-renderer.js';
import { ensureDetailMaterials } from './detail/detailMaterials.js';
import { applyCsgJunctions } from './junction-csg.js';
import { buildObjectGroup, colourLookup, opacityLookup } from './loader/loadObject.js';
import { cutOpenings, openingFaces } from './geometry/openingCut.js';
import { buildOpeningOutline } from './loader/loadOpening.js';
import { buildArrayGroup }       from './array/arrayRenderer.js';
import { buildSymbolGeometries, symbolMaterials } from './loader/loadSymbol.js';
import { buildGridLineSegments } from './loader/loadGrid.js';
import { renderIcons } from './ui/icons.js';
import { gridDrop } from './scene/renderMode.js';
import { fitPerspective } from './scene/fitCamera.js';
import { createLiveReload, formatLastUpdated } from './desktop/liveReload.js';
import { isDesktop, initialBundle, openBundle, readBundleJson, onBundleChanged } from './desktop/tauriBridge.js';
import { starterFor } from './editor/starters.js';
import { buildSpaceOverlay } from './spaces/spaceOverlay.js';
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
window.__viewer = { camera, controls, scene: () => currentGroup };

// --- Ground grid (XY plane, 1 m cells, 20 m span) ---
const grid = new THREE.GridHelper(20, 20, 0x444444, 0x333333);
grid.rotation.x = Math.PI / 2;
scene.add(grid);
/** The bundle's grid axes, at Z 0: lowered under the ground slab each frame, as the ground grid is (#173). */
let referenceGrid = null;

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
/** The space overlay of the scene on screen, or null when the model has no spaces. */
let spaceOverlay = null;
const spacesBtn = document.getElementById('spaces-btn');
initSpacesShown();
function _syncSpaces() {
  if (spaceOverlay) spaceOverlay.visible = spacesShown();
  spacesBtn.disabled = !spaceOverlay;
  spacesBtn.classList.toggle('active', spacesShown());
  spacesBtn.setAttribute('aria-pressed', String(spacesShown()));
}
_syncSpaces();
spacesBtn.addEventListener('click', () => { setSpacesShown(!spacesShown()); _syncSpaces(); });

function _clearScene() {
  if (!currentGroup) return;
  scene.remove(currentGroup);
  currentGroup.traverse(child => {
    if (child.geometry) child.geometry.dispose();
    if (child.isSprite) child.material.map?.dispose();   // a space label's canvas (#302)
    if (child.material) child.material.dispose();
  });
  currentGroup = null;
}

function _buildScene(meshes, manifest, junctions, arrays, grids, openings = [], materials = [], objects = [], { frame = true, spaces = [] } = {}) {
  _clearScene();

  currentGroup = new THREE.Group();
  currentGroup.name = manifest.project_name;
  resetDepthBias();
  for (const meshData of meshes) currentGroup.add(buildThreeMesh(meshData));
  applyJunctionClipping(currentGroup, junctions);
  applyCsgJunctions(currentGroup, junctions);

  // Build material map for custom junction rendering
  const matMap = new Map();
  for (const meshData of meshes) {
    if (meshData.materialId && !matMap.has(meshData.materialId)) {
      matMap.set(meshData.materialId, applyOpacity(new THREE.MeshLambertMaterial({
        color: new THREE.Color(meshData.colour ?? '#888888'),
        side: THREE.DoubleSide,
      }), meshData.opacity));
    }
  }
  for (const junction of junctions) {
    if (junction.rule === 'custom' && junction.geomData) {
      const customMesh = buildCustomJunctionMesh(junction.geomData, matMap);
      currentGroup.add(customMesh);
    }
  }

  // Junctions drawn from reusable details (junction.detailGeometry, see detail/loadDetails.js).
  // Own material map with a polygon offset so faces flush against a wall do not z-fight.
  const detailMatMap = new Map();
  ensureDetailMaterials(detailMatMap, junctions, materials, (hex, m) => applyOpacity(new THREE.MeshLambertMaterial({
    color: new THREE.Color(hex), side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }), m?.opacity));
  for (const group of buildJunctionDetailMeshes(junctions, detailMatMap)) currentGroup.add(group);

  // Render arrays (InstancedMesh per symbol layer)
  for (const { arrayDef, pathPoints, symbolDef } of arrays) {
    try {
      const symMatMap = symbolMaterials(symbolDef, materials);
      const sourceGeometries = buildSymbolGeometries(symbolDef, symMatMap);
      const arrayGroup = buildArrayGroup(arrayDef, pathPoints, sourceGeometries);
      currentGroup.add(arrayGroup);
    } catch (err) {
      console.warn(`[OEBF] Skipping array render ${arrayDef.id}: ${err.message}`);
    }
  }

  // Render structural grids as subtle line segments
  referenceGrid = new THREE.Group();
  referenceGrid.name = 'reference-grid';
  currentGroup.add(referenceGrid);
  for (const grid of grids) {
    const { positions } = buildGridLineSegments(grid);
    if (positions.length === 0) continue;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const material = new THREE.LineBasicMaterial({ color: 0x555555, opacity: 0.5, transparent: true });
    const lines = new THREE.LineSegments(geometry, material);
    lines.userData.gridId = grid.id;
    referenceGrid.add(lines);
  }

  // doors and windows are holes in their walls; a slab opening is a hole through its slab (#258)
  cutOpenings(currentGroup, openings.filter((o) => o.opening).map(({ opening, pathData }) => ({ opening, pathData })));

  // Opening outlines (yellow), drawn on the wall faces round the hole now it is cut (#153), or at a slab's top and bottom
  for (const { positions: onPath, openingId, opening, pathData } of openings) {
    const faces = opening ? openingFaces(currentGroup, opening, pathData) : null;
    const positions = faces ? buildOpeningOutline(opening, pathData, faces).positions : onPath;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const lines = new THREE.LineSegments(
      geometry,
      new THREE.LineBasicMaterial({ color: 0xddaa44, linewidth: 2 }),
    );
    lines.userData.openingId = openingId;
    currentGroup.add(lines);
  }

  const objectColour = colourLookup(materials);
  const objectOpacity = opacityLookup(materials);   // a see-through material is drawn see-through on a door or tie (#272)
  for (const { object, placement, parts } of objects) currentGroup.add(buildObjectGroup(placement, object.id, parts, objectColour, objectOpacity));

  scene.add(currentGroup);

  // Frame the whole model (#159); a desktop live reload keeps the user's view
  const box = new THREE.Box3().setFromObject(currentGroup);

  // Spaces (#302): each room's outline and name on its storey, derived from the walls by the loader. Added after the
  // model is measured, so a label does not widen the framing.
  spaceOverlay = spaces.length ? buildSpaceOverlay(spaces) : null;
  if (spaceOverlay) currentGroup.add(spaceOverlay);
  _syncSpaces();
  if (frame && !box.isEmpty()) {
    fitPerspective(camera, controls.target, box.getBoundingSphere(new THREE.Sphere()));
    controls.update();
  }

  statusEl.textContent = `${manifest.project_name} — ${meshes.length} mesh(es) loaded`;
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
  _buildScene(r.meshes, r.manifest, r.junctions, r.arrays, r.grids, r.openings, r.materials, r.objects, { frame, spaces: r.derivedSpaces });
  return r;
}

function _showLoaded(r, when) {
  statusEl.textContent = `${r.manifest.project_name} — ${r.meshes.length} mesh(es) loaded`;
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
    reload: () => _loadDesktopBundle({ frame: false }).then((r) => { live.last = r; }),
    onReloaded: (when) => _showLoaded(live.last, when),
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
      statusEl.textContent = currentGroup ? `${currentGroup.name} — loaded` : 'Viewer ready — open a .oebf folder to begin';
      return;
    }
    currentDirHandle = null;
    demoBundle = null;
    editProfilesBtn.disabled = true; // the workspace cannot read a desktop folder yet
    statusEl.textContent = 'Loading…';
    const r = await _loadDesktopBundle({ frame: true });
    _showLoaded(r, new Date());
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
    _buildScene(result.meshes, result.manifest, result.junctions, result.arrays, result.grids, result.openings, result.materials, result.objects, { spaces: result.derivedSpaces });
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
    _buildScene(r.meshes, r.manifest, r.junctions, r.arrays, r.grids, r.openings, r.materials, r.objects, { frame: false, spaces: r.derivedSpaces });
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
    const { meshes, manifest, junctions, arrays, grids, openings, objects, materials, derivedSpaces } = await reloadSource();
    _buildScene(meshes, manifest, junctions, arrays, grids, openings, materials, objects, { spaces: derivedSpaces });
  } catch (err) {
    if (err.name !== 'AbortError') {
      statusEl.textContent = `Error: ${err.message}`;
      console.error(err);
    } else {
      statusEl.textContent = 'Viewer ready — open a .oebf folder to begin';
    }
  }
});

document.getElementById('load-demo-btn').addEventListener('click', () => _loadDemo());

document.getElementById('open-file-btn').addEventListener('click', () => {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.oebfz,.zip';
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    _stopLiveReload();
    statusEl.textContent = 'Loading…';
    try {
      reloadSource = () => loadBundleZstd(file);
      const result = await reloadSource();
      _buildScene(result.meshes, result.manifest, result.junctions, result.arrays, result.grids, result.openings, result.materials, result.objects, { spaces: result.derivedSpaces });
      currentDirHandle = null;
      demoBundle = null;
      editProfilesBtn.disabled = true;
    } catch (err) {
      statusEl.textContent = `Error: ${err.message}`;
      console.error(err);
    }
  };
  input.click();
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
