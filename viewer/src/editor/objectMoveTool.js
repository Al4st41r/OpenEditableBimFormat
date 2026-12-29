/**
 * objectMoveTool.js — Drag the selected free-standing object in the 3D view to move it, or its handle to turn it (#350).
 *
 * Only the attached (selected) object can be dragged. A press on its body, where it is the nearest pickable thing, and
 * a drag moves it in the horizontal plane through its position.z; the handle beside it turns it about its position.
 * The object's group is transformed as a preview and nothing is written until release. A press that moves less than
 * DRAG_PX is left to the ordinary click handler. The pure maths is exported for tests.
 */

import * as THREE from 'three';
import { metresPerPixel } from './planSnap.js';
import { toDisplay, unitLabel } from './units.js';

export const DRAG_PX = 4;            // less than this is a click
export const HANDLE_HIT_PX = 10;     // reach of the turn handle on screen
export const HANDLE_GAP_M = 0.4;     // handle beyond the end of the width
export const TURN_STEP_DEG = 15;     // with Shift
const HANDLE_SIZE_PX = 12;
const SNAP_PIXELS = 10;
const HANDLE_COLOUR = 0xffaa22;
const LINE_COLOUR = 0x6fc0ff;

/** Degrees in [0, 360). */
export const normaliseDegrees = (deg) => ((deg % 360) + 360) % 360;

/** Where the turn handle stands: along the turned width from the pivot, HANDLE_GAP_M past the symbol's end. */
export function handlePosition(position, rotationDeg, width) {
  const a = (rotationDeg * Math.PI) / 180, reach = width / 2 + HANDLE_GAP_M;
  return { x: position.x + reach * Math.cos(a), y: position.y + reach * Math.sin(a), z: position.z };
}

/** The position under a move: the pointer's point on the plane plus the offset held since the press; z is kept. */
export function movedPosition(pointer, offset, z) {
  return { x: pointer.x + offset.x, y: pointer.y + offset.y, z };
}

/**
 * The rotation under a turn: the starting rotation plus the angle swept about the pivot from the press to the pointer,
 * to a whole multiple of `step` degrees, in [0, 360). Sweeping across ±180° needs no special case.
 */
export function turnedAngle(pivot, start, current, fromDeg, step = 1) {
  const bearing = (p) => Math.atan2(p.y - pivot.y, p.x - pivot.x);
  const swept = ((bearing(current) - bearing(start)) * 180) / Math.PI;
  return normaliseDegrees(Math.round((fromDeg + swept) / step) * step);
}

/**
 * The group transform that shows an object drawn at `from` as if it stood at `to`: turned by the change of rotation
 * about Z, then shifted so its own position lands on the new one.
 * @param {{ position: {x: number, y: number}, rotation_deg: number }} from
 * @param {{ position: {x: number, y: number}, rotation_deg: number }} to
 * @returns {{ x: number, y: number, angle: number }} angle in radians
 */
export function previewTransform(from, to) {
  const angle = ((to.rotation_deg - from.rotation_deg) * Math.PI) / 180;
  const c = Math.cos(angle), s = Math.sin(angle), p = from.position;
  return { x: to.position.x - (c * p.x - s * p.y), y: to.position.y - (s * p.x + c * p.y), angle };
}

export class ObjectMoveTool {
  /**
   * @param {object} deps
   * @param {THREE.Group} deps.overlayGroup
   * @param {HTMLElement} deps.canvas
   * @param {() => THREE.Camera} deps.getCamera
   * @param {() => boolean} deps.isEnabled - false while a drawing tool is active or a bundle is loading
   * @param {(event: PointerEvent) => string|null} deps.pickTop - the free object nearest under the pointer, or null
   * @param {Function} [deps.snapFn] - as PathEditTool's
   * @param {() => void} deps.requestRender
   * @param {(id: string, placement: { position: object, rotation_deg: number }) => Promise<void>|void} deps.onCommit
   *   write the new placement; a rejection puts the drawing back
   * @param {(text: string) => void} [deps.onStatus]
   */
  constructor({ overlayGroup, canvas, getCamera, isEnabled, pickTop, snapFn, requestRender, onCommit, onStatus = () => {} }) {
    Object.assign(this, { _overlay: overlayGroup, _canvas: canvas, _getCamera: getCamera, _isEnabled: isEnabled, _pickTop: pickTop, _snapFn: snapFn, _requestRender: requestRender, _onCommit: onCommit, _onStatus: onStatus });
    this._target = null;    // { id, group, width, placement, busy }
    this._drag = null;
    this._swallow = false;  // the click that follows a drag is not a pick
    this._cursorSet = false;
    this._ray = new THREE.Raycaster();

    this._handle = new THREE.Group();
    this._handle.name = 'object-turn-handle';
    this._handle.visible = false;
    const geometry = () => new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    this._line = new THREE.Line(geometry(), new THREE.LineBasicMaterial({ color: LINE_COLOUR, depthTest: false }));
    this._dot = new THREE.Points(geometry(), new THREE.PointsMaterial({ color: HANDLE_COLOUR, size: HANDLE_SIZE_PX, sizeAttenuation: false, depthTest: false }));
    this._dot.geometry.setDrawRange(0, 1);
    for (const o of [this._line, this._dot]) { o.renderOrder = 10; o.frustumCulled = false; this._handle.add(o); }
    this._overlay.add(this._handle);

    this._onDown = this._onDown.bind(this);
    this._onClick = this._onClick.bind(this);
    this._onHover = this._onHover.bind(this);
    this._onMove = this._onMove.bind(this);
    this._onUp = this._onUp.bind(this);
    this._onCancel = this._onCancel.bind(this);
    this._onKey = this._onKey.bind(this);
    // capture, so a press on the object or its handle never reaches OrbitControls
    canvas.addEventListener('pointerdown', this._onDown, true);
    canvas.addEventListener('click', this._onClick, true);
    canvas.addEventListener('pointermove', this._onHover);
  }

  /** Attach to the selected object: its entity, the group drawn for it and its placement (loadObject.objectPlacement). */
  attach(id, object, group, placement) {
    this.detach();
    const at = object.position;
    this._target = { id, group, width: placement.width, busy: false,
      placement: { position: { x: at.x ?? 0, y: at.y ?? 0, z: at.z ?? 0 }, rotation_deg: object.rotation_deg ?? 0 } };
    this._show(this._target.placement);
  }

  /** Let go of the object; a drag in progress is put back and writes nothing. */
  detach() {
    this._cancel();
    this._target = null;
    this._handle.visible = false;
    this._setCursor('');
    this._requestRender();
  }

  dispose() {
    this.detach();
    this._canvas.removeEventListener('pointerdown', this._onDown, true);
    this._canvas.removeEventListener('click', this._onClick, true);
    this._canvas.removeEventListener('pointermove', this._onHover);
    this._overlay.remove(this._handle);
    for (const o of [this._line, this._dot]) { o.geometry.dispose(); o.material.dispose(); }
  }

  /** World position of the turn handle as drawn, or null. */
  handleWorldPosition() {
    if (!this._target) return null;
    const p = this._dot.geometry.attributes.position;
    return { x: p.getX(0), y: p.getY(0), z: p.getZ(0) };
  }

  // ── Private ────────────────────────────────────────────────────────────────

  /** Draw the object and the handle at `placement`. */
  _show(placement) {
    const t = this._target;
    const move = previewTransform(t.placement, placement);
    t.group.position.set(move.x, move.y, 0);
    t.group.rotation.z = move.angle;
    t.group.updateMatrixWorld(true);   // picking may come before the next frame
    const h = handlePosition(placement.position, placement.rotation_deg, t.width);
    const p = placement.position;
    // the dot reads vertex 0 (the handle); the line runs from there to the pivot
    for (const o of [this._dot, this._line]) {
      const a = o.geometry.attributes.position;
      a.setXYZ(0, h.x, h.y, h.z);
      a.setXYZ(1, p.x, p.y, p.z);
      a.needsUpdate = true;
    }
    this._handle.visible = true;
    this._requestRender();
  }

  _rect() { return this._canvas.getBoundingClientRect(); }

  /** Where the pointer meets the horizontal plane at height z, or null. */
  _planePoint(e, z) {
    const rect = this._rect();
    const camera = this._getCamera();
    camera.updateMatrixWorld();
    this._ray.setFromCamera(new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1), camera);
    return this._ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -z), new THREE.Vector3());
  }

  /** Whether the pointer is on the turn handle, measured on screen. */
  _onHandle(e) {
    const h = this.handleWorldPosition();
    if (!h) return false;
    const rect = this._rect();
    const camera = this._getCamera();
    camera.updateMatrixWorld();
    const v = new THREE.Vector3(h.x, h.y, h.z).project(camera);
    if (v.z < -1 || v.z > 1) return false;
    const x = rect.left + ((v.x + 1) / 2) * rect.width, y = rect.top + ((1 - v.y) / 2) * rect.height;
    return Math.hypot(e.clientX - x, e.clientY - y) <= HANDLE_HIT_PX;
  }

  _setCursor(cursor) {
    if (!cursor && !this._cursorSet) return;   // leave the other tools' cursors alone
    if (this._canvas.style) this._canvas.style.cursor = cursor;
    this._cursorSet = !!cursor;
  }

  _onHover(e) {
    if (this._drag || !this._target) return;
    this._setCursor(this._isEnabled() && this._onHandle(e) ? 'grab' : '');
  }

  _onDown(e) {
    if (this._drag) { e.stopImmediatePropagation(); return; }   // a second touch does not orbit
    this._swallow = false;
    const t = this._target;
    if (!t || t.busy || e.button !== 0 || !this._isEnabled()) return;
    const turn = this._onHandle(e);   // the handle wins over the body
    if (!turn && this._pickTop(e) !== t.id) return;
    const { position } = t.placement;
    const start = this._planePoint(e, position.z);
    if (!start) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    this._drag = { turn, pointerId: e.pointerId, x: e.clientX, y: e.clientY, start, moved: false, next: t.placement,
      offset: { x: position.x - start.x, y: position.y - start.y } };
    try { this._canvas.setPointerCapture(e.pointerId); } catch { /* a synthetic event has no active pointer */ }
    window.addEventListener('pointermove', this._onMove);
    window.addEventListener('pointerup', this._onUp);
    window.addEventListener('pointercancel', this._onCancel);
    window.addEventListener('keydown', this._onKey, true);
  }

  _onMove(e) {
    const d = this._drag;
    if (!d || e.pointerId !== d.pointerId) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_PX) return;
    d.moved = true;
    this._setCursor('grabbing');
    const { position, rotation_deg } = this._target.placement;
    const point = this._planePoint(e, position.z);
    if (!point) return;
    if (d.turn) {
      const deg = turnedAngle(position, d.start, point, rotation_deg, e.shiftKey ? TURN_STEP_DEG : 1);
      d.next = { position, rotation_deg: deg };
      this._onStatus(`Turning: ${deg}°`);
    } else {
      let next = movedPosition(point, d.offset, position.z);
      if (this._snapFn) {
        const camera = this._getCamera();
        const tolerance = SNAP_PIXELS * metresPerPixel(camera, this._rect().height, camera.position.distanceTo(point));
        const snap = this._snapFn({ x: next.x, y: next.y }, { suspend: !!e.altKey, tolerance });
        next = { x: snap.point.x, y: snap.point.y, z: position.z };
      }
      d.next = { position: next, rotation_deg };
      this._onStatus(`Moving: X ${toDisplay(next.x)} ${unitLabel()}, Y ${toDisplay(next.y)} ${unitLabel()}`);
    }
    this._show(d.next);
  }

  _onUp(e) {
    const d = this._drag;
    if (!d || e.pointerId !== d.pointerId) return;
    this._endDrag();
    if (!d.moved) return;   // a click: the ordinary click handler runs
    this._swallow = true;
    const t = this._target;
    const { position: a, rotation_deg: r } = t.placement, { position: b, rotation_deg: s } = d.next;
    if (a.x === b.x && a.y === b.y && normaliseDegrees(r) === normaliseDegrees(s)) { this._show(t.placement); return; }
    t.busy = true;   // until re-attached: another drag would start from the old entity
    const failed = () => { t.busy = false; if (this._target === t) this._show(t.placement); };
    try { Promise.resolve(this._onCommit(t.id, d.next)).catch(failed); }
    catch { failed(); }
  }

  _onCancel(e) {
    if (e.pointerId === this._drag?.pointerId) this._cancel();
  }

  _onKey(e) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    this._cancel();
  }

  /** Stop a drag, put the drawing back and write nothing. */
  _cancel() {
    const d = this._drag;
    if (!d) return;
    this._endDrag();
    this._swallow = true;   // the release that follows Esc is not a pick
    if (!d.moved) return;
    this._show(this._target.placement);
    this._onStatus(d.turn ? 'Turn cancelled' : 'Move cancelled');
  }

  _endDrag() {
    const { pointerId } = this._drag;
    this._drag = null;
    try { this._canvas.releasePointerCapture(pointerId); } catch { /* not captured */ }
    window.removeEventListener('pointermove', this._onMove);
    window.removeEventListener('pointerup', this._onUp);
    window.removeEventListener('pointercancel', this._onCancel);
    window.removeEventListener('keydown', this._onKey, true);
    this._setCursor('');
  }

  _onClick(e) {
    if (!this._swallow) return;
    this._swallow = false;
    e.stopImmediatePropagation();
  }
}
