/**
 * guideManager.js — Reference line (guide) management.
 *
 * Guide lines are Path entities with guide:true.
 * Rendered: blue dashed lines in plan, translucent blue vertical planes in 3D.
 */

import * as THREE from 'three';
import { writeEntity } from './bundleWriter.js';
import { fatSegments } from './fatLine.js';
import { toDisplay, unitLabel, fromDisplay } from './units.js';
import { wireRow, makeRemoveButton, treeItemMeta } from './treeMenu.js';
import { askForm, confirmDialog } from '../ui/dialog.js';

const GUIDE_COLOUR       = 0x7090e8;
const GUIDE_OPACITY      = 0.12;
const GUIDE_HEIGHT       = 10;
const GUIDE_LINE_PX      = 1.5;  // width of the dashed guide line, screen pixels
const GUIDE_PLANE_SIZE   = 50; // metres — horizontal Z-guide plane extent

export class GuideManager {
  constructor(overlayGroup, listEl, onGuideAdded, onGuideRemoved) {
    this._overlayGroup  = overlayGroup;
    this._listEl        = listEl;
    this._onGuideAdded  = onGuideAdded ?? null;
    this._onGuideRemoved = onGuideRemoved ?? null;
    this._guides        = [];
    this._adapter     = null;
  }

  setAdapter(a) { this._adapter = a; }

  /** Idempotent load from bundle — clears before populating. */
  loadFromBundle(guidePaths) {
    // Clear existing
    for (const g of this._guides) {
      g.object3d.traverse(child => {
        if (child.geometry) child.geometry.dispose();
        if (child.material) child.material.dispose();
      });
      this._overlayGroup.remove(g.object3d);
    }
    this._guides = [];

    for (const path of guidePaths) {
      if (path.guide_axis === 'z') {
        this._addZGuideInternal(path.id, path.description ?? path.id, path.z_m ?? 0, true);
      } else {
        this._addGuide(path.id, path.description ?? path.id, path.segments ?? [], true);
      }
    }
  }

  /**
   * Add a horizontal guide plane at a specific Z height.
   * @param {string} name
   * @param {number} z_m — height in metres
   */
  async addZGuide(name, z_m) {
    const id = `guide-z-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${Date.now()}`;
    this._addZGuideInternal(id, name, z_m, true);
    if (this._adapter) {
      await writeEntity(this._adapter, `paths/${id}.json`, {
        '$schema': 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/path.schema.json',
        id, type: 'Path', guide: true, guide_axis: 'z', z_m,
        description: name,
        closed: false, segments: [],
      });
    }
    if (this._onGuideAdded) this._onGuideAdded(id);
    return id;
  }

  /**
   * Add a guide from an array of THREE.Vector3 points.
   * Called by the drawing tool on commit (Task 37).
   */
  async addGuideFromPoints(points, name) {
    const id       = `guide-${(name ?? 'guide').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${Date.now()}`;
    const segments = _pointsToSegments(points);
    this._addGuide(id, name ?? id, segments, true);
    if (this._adapter) {
      await writeEntity(this._adapter, `paths/${id}.json`, {
        '$schema': 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/path.schema.json',
        id, type: 'Path', guide: true,
        description: name ?? id,
        closed: false, segments,
      });
    }
    if (this._onGuideAdded) this._onGuideAdded(id);
    return id;
  }

  toggleVisibility(id) {
    const g = this._guides.find(x => x.id === id);
    if (!g) return;
    g.visible = !g.visible;
    g.object3d.visible = g.visible;
    this._renderList();
  }

  getGuides() { return this._guides; }

  /** Prompt to rename a guide (and change the height of a Z guide), then save. */
  async editGuide(id) {
    const g = this._guides.find(x => x.id === id);
    if (!g) return;
    const fields = [{ name: 'name', label: 'Name', value: g.name, required: true }];
    if (g.isZGuide) fields.push({ name: 'z', label: `Height (${unitLabel()})`, type: 'number', value: String(toDisplay(g.z_m)), required: true });
    const v = await askForm({ title: 'Edit guide', ok: 'Save', fields });
    if (!v) return;
    const name = v.name;
    const z_m = g.isZGuide ? fromDisplay(Number(v.z)) : g.z_m;
    g.name = name;
    if (g.isZGuide && z_m !== g.z_m) {
      g.z_m = z_m;
      this._overlayGroup.remove(g.object3d);
      g.object3d.traverse(c => { c.geometry?.dispose(); c.material?.dispose(); });
      g.object3d = _buildZGuideObject(z_m);
      g.object3d.visible = g.visible;
      this._overlayGroup.add(g.object3d);
    }
    this._renderList();
    if (!this._adapter) return;
    const file = `paths/${id}.json`;
    let entity;
    try { entity = await this._adapter.readJson(file); }
    catch { return; }
    entity.description = name;
    if (g.isZGuide) entity.z_m = z_m;
    await writeEntity(this._adapter, file, entity);
  }

  /** Remove a guide from the scene, the bundle's path file and model.json. */
  async removeGuide(id) {
    const i = this._guides.findIndex(x => x.id === id);
    if (i < 0) return;
    const g = this._guides[i];
    if (!await confirmDialog(`Remove guide "${g.name}"?`, { ok: 'Remove', danger: true })) return;
    this._overlayGroup.remove(g.object3d);
    g.object3d.traverse(c => { c.geometry?.dispose(); c.material?.dispose(); });
    this._guides.splice(i, 1);
    this._renderList();
    if (this._onGuideRemoved) this._onGuideRemoved(id);
    if (!this._adapter) return;
    try {
      const unlist = (model) => ({ ...model, paths: (model.paths ?? []).filter(p => p !== id) });
      if (this.updateModel) await this.updateModel(unlist);   // the editor's one model.json writer (#230)
      else await writeEntity(this._adapter, 'model.json', unlist(await this._adapter.readJson('model.json')));
      await this._adapter.deleteFile?.(`paths/${id}.json`);
    } catch { /* bundle not yet saved: nothing to remove */ }
  }

  // ── Private ────────────────────────────────────────────────────────────────

  _addGuide(id, name, segments, visible) {
    const object3d = _buildGuideObject(segments);
    object3d.visible = visible;
    this._overlayGroup.add(object3d);
    this._guides.push({ id, name, segments, visible, object3d });
    this._renderList();
  }

  _addZGuideInternal(id, name, z_m, visible) {
    const object3d = _buildZGuideObject(z_m);
    object3d.visible = visible;
    this._overlayGroup.add(object3d);
    this._guides.push({ id, name, z_m, visible, object3d, isZGuide: true });
    this._renderList();
  }

  _renderList() {
    this._listEl.innerHTML = '';
    for (const g of this._guides) {
      const item = document.createElement('div');
      item.className = 'tree-item';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'tree-item-name';
      if (g.isZGuide) nameSpan.append(`${g.name} `, treeItemMeta(`(Z=${toDisplay(g.z_m)} ${unitLabel()})`));
      else nameSpan.textContent = g.name;

      const eyeBtn = document.createElement('button');
      eyeBtn.className = 'tree-item-eye';
      eyeBtn.title = 'Toggle visibility';
      eyeBtn.textContent = g.visible ? '●' : '○';

      eyeBtn.addEventListener('click', e => {
        e.stopPropagation();
        this.toggleVisibility(g.id);
      });

      item.append(nameSpan, eyeBtn, makeRemoveButton(() => this.removeGuide(g.id)));
      wireRow(item, { onEdit: () => this.editGuide(g.id), onRemove: () => this.removeGuide(g.id) });
      this._listEl.appendChild(item);
    }
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function _buildGuideObject(segments) {
  const group = new THREE.Group();
  if (!segments.length) return group;

  // Collect line points from segments
  const pts3 = [];
  for (const seg of segments) {
    // Only 'line' segments rendered; arc/bezier/spline not yet supported for guides.
    if (seg.type === 'line') {
      pts3.push(new THREE.Vector3(seg.start.x, seg.start.y, seg.start.z ?? 0));
      pts3.push(new THREE.Vector3(seg.end.x,   seg.end.y,   seg.end.z   ?? 0));
    }
  }

  if (pts3.length >= 2) {
    // Dashed line in plan view, a fixed number of pixels wide at any zoom
    group.add(fatSegments(pts3.flatMap((p) => [p.x, p.y, p.z]), { color: GUIDE_COLOUR, widthPx: GUIDE_LINE_PX, dash: 0.4, gap: 0.2 }));

    // Translucent blue plane spanning guide extent (3D view)
    const xs = pts3.map(p => p.x);
    const ys = pts3.map(p => p.y);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const len = Math.sqrt(
      (Math.max(...xs) - Math.min(...xs)) ** 2 +
      (Math.max(...ys) - Math.min(...ys)) ** 2
    ) || 1;
    const planeMat = new THREE.MeshBasicMaterial({
      color: GUIDE_COLOUR, transparent: true,
      opacity: GUIDE_OPACITY, side: THREE.DoubleSide, depthWrite: false,
    });
    const planeGeo = new THREE.PlaneGeometry(len, GUIDE_HEIGHT);
    const plane    = new THREE.Mesh(planeGeo, planeMat);
    const dx = pts3.at(-1).x - pts3[0].x;
    const dy = pts3.at(-1).y - pts3[0].y;
    if (Math.hypot(dx, dy) < 1e-9) return group; // zero-length guide: skip plane
    // Quaternion-based orientation — avoids Euler gimbal lock at angle=π/2 (Y-axis guide)
    const right  = new THREE.Vector3(dx, dy, 0).normalize();
    const up     = new THREE.Vector3(0, 0, 1);
    const normal = new THREE.Vector3().crossVectors(right, up);
    const m      = new THREE.Matrix4().makeBasis(right, up, normal);
    plane.quaternion.setFromRotationMatrix(m);
    // Position plane centred on the guide, standing vertically at mid-height
    plane.position.set(cx, cy, GUIDE_HEIGHT / 2);
    group.add(plane);
  }

  return group;
}

function _buildZGuideObject(z_m) {
  const group = new THREE.Group();
  const mat   = new THREE.MeshBasicMaterial({
    color: GUIDE_COLOUR, transparent: true,
    opacity: GUIDE_OPACITY, side: THREE.DoubleSide, depthWrite: false,
  });
  const geo   = new THREE.PlaneGeometry(GUIDE_PLANE_SIZE, GUIDE_PLANE_SIZE);
  const plane = new THREE.Mesh(geo, mat);
  plane.position.set(0, 0, z_m);
  // PlaneGeometry is in XY (horizontal) by default in Z-up — no rotation needed
  group.add(plane);
  return group;
}

function _pointsToSegments(points) {
  const segs = [];
  for (let i = 0; i < points.length - 1; i++) {
    segs.push({
      type: 'line',
      start: { x: points[i].x,     y: points[i].y,     z: points[i].z   ?? 0 },
      end:   { x: points[i+1].x,   y: points[i+1].y,   z: points[i+1].z ?? 0 },
    });
  }
  return segs;
}
