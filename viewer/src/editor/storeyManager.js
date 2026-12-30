/**
 * storeyManager.js — Storey creation, scene tree, and 3D plane management.
 */

import * as THREE from 'three';
import { writeEntity } from './bundleWriter.js';
import { readJsonOr } from './storageAdapter.js';
import { toDisplay, unitLabel, fromDisplay } from './units.js';
import { askForm } from '../ui/dialog.js';
import { treeItemMeta } from './treeMenu.js';

const STOREY_PLANE_SIZE    = 60;
const STOREY_PLANE_OPACITY = 0.08;
const STOREY_PLANE_COLOUR  = 0x888888;

/**
 * @typedef {object} StoreyState
 * @property {string} id
 * @property {string} name
 * @property {number} z_m
 * @property {boolean} visible
 * @property {THREE.Mesh} plane  — 3D scene object
 */

export class StoreyManager {
  /**
   * @param {THREE.Group}                overlayGroup
   * @param {HTMLElement}                listEl        — #storeys-list
   * @param {function(number): void}     onActiveChange  — called with new Z when active storey changes
   */
  constructor(overlayGroup, listEl, onActiveChange) {
    this._overlayGroup    = overlayGroup;
    this._listEl          = listEl;
    this._onActiveChange  = onActiveChange;
    /** @type {StoreyState[]} */
    this._storeys         = [];
    this._activeId        = null;
    this._adapter       = null;
    /** (storeyId) => Promise, set by the editor: called after a storey file is written. */
    this.onWritten      = null;
    /** Set by the editor: runs the read and write of a storey file in turn with its other edits of model.json and the group files. */
    this.queue          = (fn) => fn();
  }

  setAdapter(adapter) {
    this._adapter = adapter;
  }

  /** Load storeys from an already-parsed bundle (from model.json). */
  loadFromBundle(storeyGroups) {
    // Clear existing storeys (supports bundle re-open)
    for (const s of this._storeys) {
      this._overlayGroup.remove(s.plane);
      s.plane.geometry.dispose();
      s.plane.material.dispose();
    }
    this._storeys = [];
    this._activeId = null;

    for (const g of storeyGroups) {
      this._addStorey(g.id, g.name, g.z_m ?? g.elevation_m ?? 0, true);
    }
    if (this._storeys.length > 0) this._setActive(this._storeys[0].id);
  }

  /** Create a new storey interactively. */
  async createStorey() {
    const v = await askForm({
      title: 'Add storey',
      ok: 'Add',
      fields: [
        { name: 'name', label: 'Name', value: 'New storey', required: true },
        { name: 'z', label: `Floor level (${unitLabel()})`, type: 'number', value: '0', required: true },
      ],
    });
    if (!v) return;
    const name = v.name;
    const z = fromDisplay(Number(v.z));
    let id = `storey-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
    let counter = 2;
    while (this._storeys.some(x => x.id === id)) {
      id = `storey-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${counter++}`;
    }
    this._addStorey(id, name, z, true);
    this._setActive(id);
    if (this._adapter) await this._writeStorey(id, { fresh: true });
  }

  /** Update storey name or Z in properties panel. */
  async updateStorey(id, { name, z_m }) {
    const s = this._storeys.find(x => x.id === id);
    if (!s) return;
    if (name !== undefined) s.name = name;
    if (z_m  !== undefined) {
      s.z_m = z_m;
      s.plane.position.z = z_m;
    }
    this._renderList();
    if (id === this._activeId) this._onActiveChange(s.z_m);
    if (this._adapter) await this._writeStorey(id);
  }

  /** Toggle visibility of a storey plane. */
  toggleVisibility(id) {
    const s = this._storeys.find(x => x.id === id);
    if (!s) return;
    s.visible = !s.visible;
    s.plane.visible = s.visible;
    this._renderList();
    this.onVisibilityChange?.(id, s.visible);   // eg the editor hides the storey's spaces (#302)
  }

  getActive() {
    return this._storeys.find(x => x.id === this._activeId) ?? null;
  }

  getAll() { return this._storeys; }

  // ── Private ────────────────────────────────────────────────────────────────

  _addStorey(id, name, z_m, visible) {
    const geo  = new THREE.PlaneGeometry(STOREY_PLANE_SIZE, STOREY_PLANE_SIZE);
    const mat  = new THREE.MeshBasicMaterial({
      color: STOREY_PLANE_COLOUR, transparent: true,
      opacity: STOREY_PLANE_OPACITY, side: THREE.DoubleSide,
      depthWrite: false,
    });
    const plane = new THREE.Mesh(geo, mat);
    plane.renderOrder = -1;
    // PlaneGeometry is in the XY plane by default — no rotation needed for Z-up
    plane.position.z = z_m;
    plane.visible = visible;
    this._overlayGroup.add(plane);
    this._storeys.push({ id, name, z_m, visible, plane });
    this._renderList();
  }

  _setActive(id) {
    this._activeId = id;
    const s = this._storeys.find(x => x.id === id);
    if (s) this._onActiveChange(s.z_m);
    this._renderList();
  }

  _renderList() {
    this._listEl.innerHTML = '';
    for (const s of this._storeys) {
      const item = document.createElement('div');
      item.className = 'tree-item' + (s.id === this._activeId ? ' active' : '');

      const nameSpan = document.createElement('span');
      nameSpan.className = 'tree-item-name';
      nameSpan.append(`${s.name} `, treeItemMeta(`(${toDisplay(s.z_m)} ${unitLabel()})`));

      const eyeBtn = document.createElement('button');
      eyeBtn.className = 'tree-item-eye';
      eyeBtn.title = 'Show or hide the storey plane and the spaces on the storey';
      eyeBtn.textContent = s.visible ? '●' : '○';

      nameSpan.addEventListener('click', () => { this._setActive(s.id); this.onSelect?.(s.id); });
      eyeBtn.addEventListener('click', e => {
        e.stopPropagation();
        this.toggleVisibility(s.id);
      });

      item.append(nameSpan, eyeBtn);
      this._listEl.appendChild(item);
    }
  }

  refreshList() { this._renderList(); }

  /** Write the storey's group file, keeping what else it holds (children, properties, ...) unless `fresh`. */
  async _writeStorey(id, { fresh = false } = {}) {
    const s = this._storeys.find(x => x.id === id);
    if (!s) return;
    const path = `groups/${s.id}.json`;
    await this.queue(async () => {
      // A failed read throws, so a file that could not be read is never overwritten
      const existing = fresh ? null : await readJsonOr(this._adapter, path, null);
      // A description written alike to the name follows it; any other is kept
      const ownDescription = existing?.description && existing.description !== existing.name;
      const data = {
        '$schema': 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json',
        type: 'Group', ifc_type: 'IfcBuildingStorey',
        ...existing,
        id: s.id, name: s.name, z_m: s.z_m,
        description: ownDescription ? existing.description : s.name ?? '',
      };
      if (existing && 'elevation_m' in existing) data.elevation_m = s.z_m;
      await writeEntity(this._adapter, path, data);
    });
    await this.onWritten?.(id);   // outside the queue: it queues itself
  }
}
