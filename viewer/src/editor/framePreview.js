/**
 * framePreview.js — The grid frame generator's live preview (#104): translucent boxes for the columns, beams, slabs
 * and roof the frame panel's params would make, drawn in the editor's overlay group so they never mix with the model.
 *
 *   const preview = new FramePreview(editorScene.overlayGroup, () => editorScene.requestRender());
 *   preview.update(params);   // on every change in the panel
 *   preview.clear();          // on apply or cancel
 */

import * as THREE from 'three';
import { frameBoxes, normaliseFrameParams } from './frameGenerator.js';

/** Colours by kind: structure (style guide) for the columns and beams, a pale structure blue for the floors. */
export const PREVIEW_STYLE = {
  column: { colour: 0x6e8ec8, opacity: 0.55 },
  beam:   { colour: 0x6e8ec8, opacity: 0.55 },
  slab:   { colour: 0xa8b8d0, opacity: 0.22 },
  roof:   { colour: 0xa8b8d0, opacity: 0.28 },
};

export class FramePreview {
  /**
   * @param {THREE.Object3D} parentGroup - eg editorScene.overlayGroup
   * @param {() => void} [requestRender]
   */
  constructor(parentGroup, requestRender = () => {}) {
    this.group = new THREE.Group();
    this.group.name = 'frame-preview';
    this.group.userData.framePreview = true;
    parentGroup.add(this.group);
    this._parent = parentGroup;
    this._requestRender = requestRender;
    this._box = new THREE.BoxGeometry(1, 1, 1);   // one unit box, scaled per member
    this._materials = Object.fromEntries(Object.entries(PREVIEW_STYLE).map(([kind, s]) => [kind,
      new THREE.MeshBasicMaterial({ color: s.colour, transparent: true, opacity: s.opacity, depthWrite: false, side: THREE.DoubleSide })]));
  }

  /** Draw the frame for these params (they are normalised first, as buildFrame does). */
  update(params) {
    this._removeMeshes();
    const boxes = frameBoxes(normaliseFrameParams(params));
    for (const b of boxes) {
      const mesh = new THREE.Mesh(this._box, this._materials[b.kind] ?? this._materials.slab);
      mesh.scale.set(Math.max(b.max.x - b.min.x, 1e-4), Math.max(b.max.y - b.min.y, 1e-4), Math.max(b.max.z - b.min.z, 1e-4));
      mesh.position.set((b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, (b.min.z + b.max.z) / 2);
      mesh.userData.frameKind = b.kind;
      mesh.renderOrder = 2;   // drawn after the model, so the translucent boxes read over it
      this.group.add(mesh);
    }
    this._requestRender();
    return boxes.length;
  }

  /** Remove the boxes (the preview can be drawn again with update). */
  clear() {
    this._removeMeshes();
    this._requestRender();
  }

  /** Remove the preview for good and free its geometry and materials. */
  dispose() {
    this._removeMeshes();
    this._parent.remove(this.group);
    this._box.dispose();
    for (const m of Object.values(this._materials)) m.dispose();
    this._requestRender();
  }

  _removeMeshes() {
    // the geometry and materials are shared by every box, so they are kept until dispose
    this.group.clear();
  }
}
