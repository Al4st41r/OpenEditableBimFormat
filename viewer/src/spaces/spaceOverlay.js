/**
 * spaceOverlay.js — How spaces (#302) are drawn in the viewer and the editor: each space's derived net boundary as a
 * line loop with a faint fill, a little above its storey level, and its number and name as a label. A space that is
 * not enclosed, or whose seed is in a wall, has no boundary: it is shown by a cross at its seed, in a warning colour.
 *
 * spaceOverlayItems() is pure (plain arrays); buildSpaceOverlay() turns the items into a THREE.Group. The label is a
 * sprite drawn on a canvas, made only where there is a DOM (makeTextSprite); without one the label is left out.
 *
 * Every pickable object carries userData.spaceId; each space's objects sit in their own group, which carries
 * userData.spaceId and userData.storeyId so a caller can hide the spaces of a hidden storey.
 */

import * as THREE from 'three';
import { pointInPolygon, signedArea } from './spaceBoundary.js';
import { SPACE_STATUS_TEXT } from './bundleSpaces.js';

/** How far above its storey level a space is drawn, so it is not lost in the floor's top face. */
export const SPACE_LIFT_M = 0.03;
/** Half the size of the cross at the seed of a space with no boundary. */
export const SEED_MARK_M = 0.2;
export const SPACE_COLOUR = 0x5fc8a0;
export const SPACE_WARN_COLOUR = 0xff9a3c;
export const SPACE_SELECTED_COLOUR = 0x6fc0ff;
const FILL_OPACITY = 0.12;
const SELECTED_FILL_OPACITY = 0.25;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** The label of a space: its number and name ("G01 Living Room"), or the name alone, or the id. */
export function spaceLabelText(space) {
  const name = String(space?.name ?? '').trim() || space?.id || 'Space';
  const n = space?.properties?.number;
  const num = n === undefined || n === null ? '' : String(n).trim();
  return num ? `${num} ${name}` : name;
}

/** The area centroid of a polygon, or null when it has no area. */
export function polygonCentroid(poly) {
  const a = signedArea(poly);
  if (!poly?.length || Math.abs(a) < 1e-12) return null;
  let cx = 0, cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const c = p.x * q.y - q.x * p.y;
    cx += (p.x + q.x) * c;
    cy += (p.y + q.y) * c;
  }
  return { x: cx / (6 * a), y: cy / (6 * a) };
}

/** Where a space's label goes: the centroid of its boundary when that is inside it (an L-shaped room's may not be), else the seed. */
export function labelPoint(boundary, seed) {
  const c = boundary?.length >= 3 ? polygonCentroid(boundary) : null;
  if (c && pointInPolygon(c, boundary)) return c;
  return { x: seed?.x ?? 0, y: seed?.y ?? 0 };
}

/** A closed polygon as line segment pairs at height z (THREE.LineSegments positions). */
export function outlinePositions(poly, z) {
  const out = new Float32Array(poly.length * 6);
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    out.set([p.x, p.y, z, q.x, q.y, z], i * 6);
  }
  return out;
}

/** A cross at a plan point, at height z, as line segment pairs. */
export function seedMarkPositions(seed, z, size = SEED_MARK_M) {
  const { x, y } = seed;
  return new Float32Array([x - size, y - size, z, x + size, y + size, z, x - size, y + size, z, x + size, y - size, z]);
}

/**
 * What to draw for each derived space.
 *
 * @param {Array<object>} derived - deriveSpaces() / deriveOneSpace() results (bundleSpaces.js)
 * @param {{ lift?: number }} [options]
 * @returns {Array<{ id: string, storeyId: string, status: string, ok: boolean, label: string, z: number,
 *   boundary: Array<{x,y}>|null, outline: Float32Array|null, mark: Float32Array|null, seed: {x,y},
 *   labelAt: {x,y,z} }>}
 *   boundary and outline for an enclosed space, mark (a cross at the seed) for one that is not; the label of a space
 *   that is not enclosed says so
 */
export function spaceOverlayItems(derived = [], { lift = SPACE_LIFT_M } = {}) {
  const items = [];
  for (const d of derived) {
    const space = d?.space;
    if (!space?.id || !space.seed || !isNum(space.seed.x) || !isNum(space.seed.y)) continue;
    const z = (isNum(d.elevation_m) ? d.elevation_m : 0) + lift;
    const ok = d.status === 'ok' && Array.isArray(d.boundary) && d.boundary.length >= 3;
    const seed = { x: space.seed.x, y: space.seed.y };
    const at = ok ? labelPoint(d.boundary, seed) : seed;
    const warn = ok ? '' : ` (${SPACE_STATUS_TEXT[d.status] ?? d.status})`;
    items.push({
      id: space.id,
      storeyId: space.storey_id,
      status: d.status,
      ok,
      label: spaceLabelText(space) + warn,
      z,
      boundary: ok ? d.boundary : null,
      outline: ok ? outlinePositions(d.boundary, z) : null,
      mark: ok ? null : seedMarkPositions(seed, z),
      seed,
      labelAt: { x: at.x, y: at.y, z },
    });
  }
  return items;
}

/**
 * A label sprite: the text on a canvas, `height` metres tall in the model, facing the camera, standing on its point.
 * Null where there is no DOM (tests in node).
 */
export function makeTextSprite(text, { height = 0.28, colour = '#e8f6ef' } = {}) {
  if (typeof document === 'undefined' || !document.createElement) return null;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext?.('2d');
  if (!ctx) return null;
  const px = 48;
  const font = `600 ${px}px Barlow, sans-serif`;
  ctx.font = font;
  const w = Math.ceil(ctx.measureText(text).width) + px;
  canvas.width = w;
  canvas.height = Math.round(px * 1.5);
  ctx.font = font;
  ctx.fillStyle = 'rgba(20, 28, 26, 0.72)';
  const r = canvas.height / 4;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(0, 0, canvas.width, canvas.height, r);
  else ctx.rect(0, 0, canvas.width, canvas.height);
  ctx.fill();
  ctx.fillStyle = colour;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  // drawn over the floor and the walls, so a room's name can always be read; a hidden storey hides it
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true }));
  sprite.center.set(0.5, 0);
  sprite.scale.set(height * (canvas.width / canvas.height), height, 1);
  sprite.renderOrder = 4;
  return sprite;
}

/**
 * The spaces as a group of THREE objects.
 *
 * @param {Array<object>} derived - deriveSpaces() results
 * @param {{ lift?: number, selectedId?: string|null, labels?: boolean,
 *           makeLabel?: (text: string, opts: object) => THREE.Object3D|null }} [options]
 * @returns {THREE.Group} one child group per space (userData { spaceId, storeyId, status })
 */
export function buildSpaceOverlay(derived, { lift = SPACE_LIFT_M, selectedId = null, labels = true, makeLabel = makeTextSprite } = {}) {
  const group = new THREE.Group();
  group.name = 'spaces';
  for (const item of spaceOverlayItems(derived, { lift })) {
    const g = new THREE.Group();
    g.name = `space:${item.id}`;
    g.userData = { spaceId: item.id, storeyId: item.storeyId, status: item.status };
    const tag = (o) => { o.userData.spaceId = item.id; return o; };
    const colour = item.ok ? SPACE_COLOUR : SPACE_WARN_COLOUR;
    const lines = new THREE.BufferGeometry();
    lines.setAttribute('position', new THREE.BufferAttribute(item.outline ?? item.mark, 3));
    const line = tag(new THREE.LineSegments(lines, new THREE.LineBasicMaterial({ color: colour })));
    line.name = item.ok ? 'space-outline' : 'space-mark';
    line.userData.colour = colour;
    line.renderOrder = 3;
    g.add(line);
    if (item.ok) {
      // the fill is what a click in the room picks
      const shape = new THREE.Shape(item.boundary.map((p) => new THREE.Vector2(p.x, p.y)));
      const fill = tag(new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({
        color: colour, transparent: true, opacity: FILL_OPACITY, depthWrite: false, side: THREE.DoubleSide,
      })));
      fill.name = 'space-fill';
      fill.position.z = item.z;
      fill.renderOrder = 3;
      g.add(fill);
    } else {
      // no room to click in: an unseen disc at the seed is picked instead
      const disc = tag(new THREE.Mesh(new THREE.CircleGeometry(SEED_MARK_M * 1.5, 16), new THREE.MeshBasicMaterial({ visible: false })));
      disc.name = 'space-pick';
      disc.position.set(item.seed.x, item.seed.y, item.z);
      g.add(disc);
    }
    if (labels) {
      const label = makeLabel(item.label, { colour: item.ok ? '#e8f6ef' : '#ffd2a8' });
      if (label) {
        label.name = 'space-label';
        label.position.set(item.labelAt.x, item.labelAt.y, item.labelAt.z + 0.02);
        g.add(tag(label));
      }
    }
    group.add(g);
  }
  if (selectedId) setSpaceSelected(group, selectedId);
  return group;
}

/** Show one space as selected (none when id is null): its outline or cross and its fill in the selection colour. */
export function setSpaceSelected(group, id) {
  for (const g of group?.children ?? []) {
    const on = !!id && g.userData.spaceId === id;
    for (const c of g.children) {
      if (c.name === 'space-outline' || c.name === 'space-mark') c.material.color.setHex(on ? SPACE_SELECTED_COLOUR : c.userData.colour);
      if (c.name === 'space-fill') {
        c.material.color.setHex(on ? SPACE_SELECTED_COLOUR : SPACE_COLOUR);
        c.material.opacity = on ? SELECTED_FILL_OPACITY : FILL_OPACITY;
      }
    }
  }
}

/** Hide the spaces of the storeys `isVisible(storeyId)` says are hidden; a space on an unknown storey stays shown. */
export function applySpaceVisibility(group, isVisible) {
  for (const g of group?.children ?? []) g.visible = isVisible(g.userData.storeyId) !== false;
}

/** Free the geometries, materials and label textures of a group made by buildSpaceOverlay. */
export function disposeSpaceOverlay(group) {
  group?.traverse((c) => {
    c.geometry?.dispose();
    c.material?.map?.dispose();
    c.material?.dispose();
  });
}
