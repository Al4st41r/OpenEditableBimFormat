/**
 * junctionEditor.js — Auto-detect element intersections and offer junction editing.
 */

import * as THREE from 'three';
import { writeEntity } from './bundleWriter.js';

const DETECT_RADIUS = 0.05;
const JUNCTION_RULES = ['butt', 'mitre', 'lap', 'halving', 'notch', 'custom'];

function _uuid() { return Math.random().toString(36).slice(2, 10); }

export class JunctionEditor {
  constructor(overlayGroup, propsPanel, adapter) {
    this._overlayGroup = overlayGroup;
    this._propsPanel   = propsPanel;
    this._adapter    = adapter;
    this.onOpenDetail  = null; // (detailId) => void, set by editor.js
    this.onFocusJunction = null; // (junctionId) => void, set by editor.js
    this.beginProps    = null; // (title) => HTMLElement: a fresh section of the props panel for the rows, set by editor.js
    this._elements     = []; // { id, pathData }
    this._junctions    = []; // { id, elementIds, point, rule, sprite }
  }

  setAdapter(a) { this._adapter = a; }

  /** Register an element path for junction detection. */
  addElement(elementId, pathData) {
    this._elements.push({ id: elementId, pathData });
    this._detectJunctions();
  }

  /**
   * Load junctions from the bundle.
   *
   * @param {object[]} junctionEntities
   * @param {(junction: object) => ({x, y, z}|null|undefined)} [positionOf] where to put each marker
   *   (see detail/junctionPosition.js); without a position the marker sits at the origin
   */
  loadJunctions(junctionEntities, positionOf) {
    for (const j of junctionEntities) {
      const p = positionOf?.(j);
      const pt = new THREE.Vector3(p?.x ?? 0, p?.y ?? 0, p?.z ?? 0);
      this._addJunctionSprite(j.id, j.elements, pt, j.rule ?? 'butt', j.detail_id ?? null);
    }
  }

  _detectJunctions() {
    for (let i = 0; i < this._elements.length; i++) {
      for (let j = i + 1; j < this._elements.length; j++) {
        const a = this._elements[i];
        const b = this._elements[j];
        const endpointsA = _getEndpoints(a.pathData);
        const endpointsB = _getEndpoints(b.pathData);
        for (const pa of endpointsA) {
          for (const pb of endpointsB) {
            if (pa.distanceTo(pb) < DETECT_RADIUS) {
              const existing = this._junctions.find(
                x => x.elementIds.includes(a.id) && x.elementIds.includes(b.id)
              );
              if (!existing) {
                const mid = pa.clone().add(pb).multiplyScalar(0.5);
                const id  = `junction-${_uuid()}`;
                this._addJunctionSprite(id, [a.id, b.id], mid, 'butt');
              }
            }
          }
        }
      }
    }
  }

  _addJunctionSprite(id, elementIds, point, rule, detailId = null) {
    const geo  = new THREE.PlaneGeometry(0.15, 0.15);
    const mat  = new THREE.MeshBasicMaterial({ color: 0xffcc00, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(point);
    mesh.rotation.z = Math.PI / 4;
    mesh.userData   = { junctionId: id, elementIds, rule, detailId };
    this._overlayGroup.add(mesh);
    this._junctions.push({ id, elementIds, point, rule, detailId, sprite: mesh });
  }

  /** Ids of the other junctions that use the same detail as this one (none when it has no detail). */
  otherUsages(junctionId) {
    const j = this._junctions.find((x) => x.id === junctionId);
    if (!j?.detailId) return [];
    return this._junctions.filter((x) => x.id !== junctionId && x.detailId === j.detailId).map((x) => x.id);
  }

  /** Show a junction in the properties panel; returns its point (null when unknown) so the caller can frame it. */
  focus(junctionId) {
    const j = this._junctions.find((x) => x.id === junctionId);
    if (!j) return null;
    this._showProps(j.id, j.elementIds, j.rule);
    return j.point;
  }

  /** The detail editor (re)assigned a detail to this junction; optionally move its marker. */
  setDetail(junctionId, detailId, position) {
    const j = this._junctions.find((x) => x.id === junctionId);
    if (!j) return false;
    j.detailId = detailId ?? null;
    j.sprite.userData.detailId = j.detailId;
    if (position) {
      j.point = new THREE.Vector3(position.x, position.y, position.z);
      j.sprite.position.copy(j.point);
    }
    return true;
  }

  /** Returns true if a junction sprite was clicked. */
  trySelectJunction(raycaster) {
    const sprites = this._junctions.map(j => j.sprite);
    const hits    = raycaster.intersectObjects(sprites);
    if (!hits.length) return false;
    const { junctionId, elementIds, rule } = hits[0].object.userData;
    this._showProps(junctionId, elementIds, rule);
    return true;
  }

  _showProps(id, elementIds, currentRule) {
    const junc = this._junctions.find(x => x.id === id);

    // Rebuild the props panel with createElement (no innerHTML with user data). With beginProps (the editor's tabbed
    // panel, #270) the rows go in the section it gives; without, the panel is cleared and takes them.
    const panel = this.beginProps?.('Junction') ?? this._propsPanel;
    if (!this.beginProps) {
      while (panel.firstChild) panel.removeChild(panel.firstChild);
      const h3 = document.createElement('h3');
      h3.textContent = 'Junction';
      panel.appendChild(h3);
    }

    // Elements row
    const elemsRow = document.createElement('div');
    elemsRow.className = 'prop-row';
    const elemsLabel = document.createElement('label');
    elemsLabel.textContent = 'Elements';
    const elemsVal = document.createElement('div');
    elemsVal.style.cssText = 'font-size:11px;opacity:0.7';
    elemsVal.textContent = elementIds.join(', ');
    elemsRow.append(elemsLabel, elemsVal);
    panel.appendChild(elemsRow);

    // Rule row
    const ruleRow = document.createElement('div');
    ruleRow.className = 'prop-row';
    const ruleLabel = document.createElement('label');
    ruleLabel.textContent = 'Rule';
    const ruleSel = document.createElement('select');
    ruleSel.id = 'junction-rule';
    for (const r of JUNCTION_RULES) {
      const opt = document.createElement('option');
      opt.value = r;
      opt.textContent = r;
      if (r === currentRule) opt.selected = true;
      ruleSel.appendChild(opt);
    }
    ruleRow.append(ruleLabel, ruleSel);
    panel.appendChild(ruleRow);

    // Detail link row (the junction's reusable detail, opened in the workspace, #226)
    if (junc?.detailId) {
      const detailRow = document.createElement('div');
      detailRow.className = 'prop-row';
      const detailLabel = document.createElement('label');
      detailLabel.textContent = 'Detail';
      const detailVal = document.createElement('div');
      detailVal.style.cssText = 'font-size:11px;opacity:0.7';
      detailVal.textContent = junc.detailId;
      const openBtn = document.createElement('button');
      openBtn.textContent = 'Edit detail';
      openBtn.title = 'Edit this detail in the workspace on this bundle';
      openBtn.addEventListener('click', () => this.onOpenDetail?.(junc.detailId));
      detailRow.append(detailLabel, detailVal, openBtn);
      panel.appendChild(detailRow);
    }

    // Other places this detail is used: one button each, to move between instances
    const others = junc ? this.otherUsages(junc.id) : [];
    if (others.length) {
      const usedRow = document.createElement('div');
      usedRow.className = 'prop-row';
      const usedLabel = document.createElement('label');
      usedLabel.textContent = `Also used at (${others.length})`;
      usedRow.appendChild(usedLabel);
      for (const otherId of others) {
        const b = document.createElement('button');
        b.textContent = otherId;
        b.style.cssText = 'display:block;width:100%;margin-top:2px;font-size:11px;text-align:left';
        b.addEventListener('click', () => this.onFocusJunction?.(otherId));
        usedRow.appendChild(b);
      }
      panel.appendChild(usedRow);
    }

    // Apply button row
    const applyRow = document.createElement('div');
    applyRow.className = 'prop-row';
    const applyBtn = document.createElement('button');
    applyBtn.textContent = 'Apply';
    applyBtn.addEventListener('click', async () => {
      const rule = ruleSel.value;
      if (junc) {
        junc.rule = rule;
        junc.sprite.userData.rule = rule;
      }
      if (this._adapter) {
        // Keep everything else on an existing junction (priority, trim planes, detail link,
        // location, overrides); only a junction with no file yet gets the defaults.
        let existing = null;
        try { existing = await this._adapter.readJson(`junctions/${id}.json`); } catch { /* new junction */ }
        await writeEntity(this._adapter, `junctions/${id}.json`, existing
          ? { ...existing, rule }
          : {
            $schema:  'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/junction.schema.json',
            id,
            type:     'Junction',
            rule,
            elements: elementIds,
            priority: [],
            trim_planes: [],
            description: '',
          });
      }
    });
    applyRow.appendChild(applyBtn);
    panel.appendChild(applyRow);
  }

  /** Clear all junction sprites and state. */
  clear() {
    for (const j of this._junctions) {
      j.sprite.geometry.dispose();
      j.sprite.material.dispose();
      this._overlayGroup.remove(j.sprite);
    }
    this._junctions = [];
    this._elements  = [];
  }
}

function _getEndpoints(pathData) {
  const segs = pathData.segments ?? [];
  if (!segs.length) return [];
  const first = segs[0].start;
  const last  = segs.at(-1).end;
  return [
    new THREE.Vector3(first.x, first.y, first.z ?? 0),
    new THREE.Vector3(last.x,  last.y,  last.z  ?? 0),
  ];
}
