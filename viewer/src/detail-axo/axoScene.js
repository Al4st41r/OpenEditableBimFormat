/**
 * axoScene.js
 *
 * Three.js scene for the axonometric detail viewer: an orthographic camera, orbit controls and the
 * prisms from buildAxoModel extruded into meshes. Z is up in both plan and section details.
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { AXO_VIEWS, clipPolygon, guideSegments } from './detailAxo.js';
import { signedArea } from '../detail/regionGeometry.js';
import { priorityOf, paintOrder, bbox, visibleArea } from '../detail-review/visibleArea.js';
import { NONE_COLOUR } from '../detail-review/overlays.js';
import { MEMBRANE_INK, isMembranePrism, axoMaterialParams, AXO_HIGHLIGHT_OFFSET, AXO_OVERLAP_STEP } from '../membrane.js';
import { applyOpacity, materialOpacityIn } from '../scene/materialOpacity.js';

const FALLBACK_COLOUR = '#999999';
const OVERLAP_EPS = 1e-9;

/**
 * The polygon offset of each solid's faces, in prism order (#264). Each solid starts at its class's offset (member,
 * region or membrane: axoMaterialParams). Two solids that overlap (in plan and across w) and have the same offset
 * would have coincident faces at one depth (a region drawn over another, two member layers that run into each other):
 * which one shows would then change as the view moves, and a face flickers. So a solid under another is pushed at
 * least AXO_OVERLAP_STEP further back than the one over it. Which is under is the 2D drawing's rule, whatever the
 * classes of the two (#374): membranes are over every other solid; otherwise the 2D paint order (paintOrder: priority,
 * then the smaller over the larger). So a member can be in front of a region. Solids that overlap nothing keep their
 * class's offset.
 *
 * @param {Array<{ kind?: string, points: Array<{x,y}>, w0: number, w1: number }>} prisms
 * @param {boolean[]} [membranes] - per prism: whether it is a membrane (isMembranePrism)
 * @returns {number[]}
 */
export function axoOffsets(prisms, membranes = []) {
  const off = prisms.map((p, i) => axoMaterialParams({ region: p.kind === 'region', membrane: !!membranes[i] }).polygonOffsetFactor);
  const rank = new Map(paintOrder(prisms).map((p, k) => [p, k]));
  // bottom first: membranes last (on top), otherwise the 2D paint order
  const order = prisms.map((_, i) => i).sort((a, b) => !!membranes[a] - !!membranes[b] || rank.get(prisms[a]) - rank.get(prisms[b]));
  const boxes = prisms.map((p) => bbox(p.points));
  const areas = prisms.map((p) => Math.abs(signedArea(p.points)));
  const overlap = (i, j) => {
    const a = prisms[i], b = prisms[j], ba = boxes[i], bb = boxes[j];
    if (Math.min(a.w1, b.w1) - Math.max(a.w0, b.w0) <= OVERLAP_EPS) return false;
    if (Math.min(ba.maxX, bb.maxX) - Math.max(ba.minX, bb.minX) <= OVERLAP_EPS) return false;
    if (Math.min(ba.maxY, bb.maxY) - Math.max(ba.minY, bb.minY) <= OVERLAP_EPS) return false;
    return areas[i] - visibleArea(a.points, [b.points]) > OVERLAP_EPS;
  };
  for (let k = order.length - 2; k >= 0; k--) {
    const i = order[k];
    for (let m = k + 1; m < order.length; m++) {
      const j = order[m];
      if (off[j] + AXO_OVERLAP_STEP > off[i] && overlap(i, j)) off[i] = off[j] + AXO_OVERLAP_STEP;
    }
  }
  return off;
}

/**
 * Extruded geometry for one prism, already in world space (matches toWorld). A plan prism with a `topPlane` (a wall's
 * sloping top, #253) has its top cap moved onto the plane, w = c0 + cx * x + cy * y, kept within w0..w1.
 */
export function prismGeometry(plane, prism) {
  const shape = new THREE.Shape(prism.points.map((p) => new THREE.Vector2(p.x, p.y)));
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: prism.w1 - prism.w0, bevelEnabled: false });
  if (plane === 'plan') {
    geometry.translate(0, 0, prism.w0);
    const t = prism.topPlane;
    if (t) {
      const pos = geometry.attributes.position;
      const eps = 1e-5 * Math.max(1, Math.abs(prism.w1));   // positions are float32
      for (let i = 0; i < pos.count; i++) {
        if (Math.abs(pos.getZ(i) - prism.w1) > eps) continue;
        const w = t.c0 + t.cx * pos.getX(i) + t.cy * pos.getY(i);
        pos.setZ(i, Math.min(prism.w1, Math.max(prism.w0, w)));
      }
      pos.needsUpdate = true;
      geometry.computeVertexNormals();
    }
  } else {
    geometry.rotateX(Math.PI / 2);        // local y -> world z, local z -> world -y
    geometry.translate(0, -prism.w0, 0);
  }
  return geometry;
}

/** Geometry for a solid already swept in world space (a profile's sample sweep, #225): { vertices, normals, indices }. */
export function meshGeometry(mesh) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(mesh.vertices, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3));
  geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  return geometry;
}

/**
 * The material of a solid: its colour, its material's own opacity (#269: below 1 see-through and writing no depth, as
 * scene/buildMesh.js does; air is 0.15) and its polygon offset (axoOffsets, #264).
 */
export function axoSolidMaterial({ colour, opacity, offset }) {
  return applyOpacity(new THREE.MeshStandardMaterial({
    color: colour ?? FALLBACK_COLOUR, roughness: 0.85, metalness: 0, side: THREE.DoubleSide,
    ...axoMaterialParams({ offset }),
  }), opacity);
}

/**
 * The material of a solid in a review overlay. A solid with an overlay colour keeps its own material's opacity; one
 * outside the overlay (NONE_COLOUR) or with no data (no colour) is faded, never more opaque than its own material.
 */
export function axoOverlayMaterial({ colour, opacity = 1, offset }) {
  const faded = !colour || colour === NONE_COLOUR;
  const own = Math.min(1, Math.max(0, opacity));
  return axoSolidMaterial({ colour: colour ?? '#cfcfcf', opacity: faded ? Math.min(own, colour ? 0.22 : 0.5) : own, offset });
}

export class AxoViewer {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#f2f1ed');
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -100, 100);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = false;
    this.controls.addEventListener('change', () => this.render());

    this.scene.add(new THREE.HemisphereLight('#ffffff', '#b8b4a8', 1.1));
    const sun = new THREE.DirectionalLight('#ffffff', 1.4);
    sun.position.set(-3, -5, 8);
    this.scene.add(sun);

    this.group = null;
    this.target = new THREE.Vector3();
    this.radius = 1;
    this.show = { members: true, regions: true, edges: true, guides: true, clip: true };
    this.guides = null;
    this.view = 'iso-se';
    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  /**
   * @param {object} model - from buildAxoModel, or a profile's sample sweep (workspace/sampleSweep.js), whose solids
   *   carry a world-space `mesh` and which has `lines` of its own (the height limit, the FFL)
   * @param {(id: string) => string} colourOf
   * @param {boolean} [keepCamera]
   * @param {object|Map} [bundleMaterials] - material id -> material, for the membrane test (#127); without it only
   *   `function === 'membrane'` marks a membrane. Kept for the re-clip in setShow.
   */
  setModel(model, colourOf, keepCamera = false, bundleMaterials = this.materials) {
    this.model = model; this.colourOf = colourOf; this.materials = bundleMaterials;
    if (this.group) {
      this.scene.remove(this.group);
      this.group.traverse((o) => { o.geometry?.dispose(); if (o.material?.dispose) o.material.dispose(); });
    }
    this.group = new THREE.Group();
    const materials = new Map();
    this.solidMaterials = materials;   // key -> material, restyled in place when the library changes (restyle)
    const materialFor = (id, offset) => {
      const key = `${id}|${offset}`;
      if (!materials.has(key)) {
        const material = axoSolidMaterial({ colour: colourOf(id), opacity: materialOpacityIn(this.materials, id), offset });
        material.userData.materialId = id;
        materials.set(key, material);
      }
      return materials.get(key);
    };
    const membranes = model.prisms.map((p) => isMembranePrism(p, this.materials ?? {}));
    const offsets = axoOffsets(model.prisms, membranes);
    const edgeMaterial = new THREE.LineBasicMaterial({ color: '#2a2a2a' });
    const membraneEdgeMaterial = new THREE.LineBasicMaterial({ color: MEMBRANE_INK });

    model.prisms.forEach((prism, index) => {
      if (!(prism.points.length >= 3) || !(prism.w1 > prism.w0)) return;
      let geometry;
      if (prism.mesh) {
        if (!prism.mesh.indices.length) return;
        geometry = meshGeometry(prism.mesh);
      } else {
        // The clip cuts the polygon itself, so the solid is closed at the cut line.
        const points = this.show.clip ? clipPolygon(prism.points, model.clip) : prism.points;
        if (points.length < 3) return;
        geometry = prismGeometry(model.plane, { ...prism, points });
      }
      const membrane = membranes[index], offset = offsets[index];
      const mesh = new THREE.Mesh(geometry, materialFor(prism.materialId, offset));
      mesh.userData = { kind: prism.kind, edges: false, membrane, offset, materialId: prism.materialId, itemId: prism.id, baseMaterial: mesh.material, materialColour: mesh.material, area: Math.abs(signedArea(prism.points)), priority: priorityOf(prism) };
      this.group.add(mesh);
      // A membrane's outline is always drawn (it is all that shows of a sub-pixel sheet), with every edge of a thin band.
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry, membrane ? 1 : 25), membrane ? membraneEdgeMaterial : edgeMaterial);
      edges.userData = { kind: prism.kind, edges: true, membrane, materialId: prism.materialId };
      this.group.add(edges);
      // the joints of a coursed layer (sample sweep): the same item, so a pick of the mortar picks the layer
      if (prism.joints?.mesh?.indices.length) {
        const jm = new THREE.Mesh(meshGeometry(prism.joints.mesh), materialFor(prism.joints.materialId, offset));
        jm.userData = { ...mesh.userData, materialId: prism.joints.materialId, baseMaterial: jm.material, materialColour: jm.material };
        this.group.add(jm);
      }
    });
    this.scene.add(this.group);
    this.setGuides(model);
    this.applyVisibility();

    if (keepCamera) { this.applyVisibility(); return; }
    const box = new THREE.Box3().setFromObject(this.group);
    if (box.isEmpty()) { this.target.set(0, 0, 0); this.radius = 1; } else {
      box.getCenter(this.target);
      this.radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.1);
    }
    this.setView(this.view);
  }

  /** Reference lines (red, dashed) and the clip box (grey) as 3D lines. Rebuilt with each model. */
  setGuides(model) {
    if (this.guides) { this.scene.remove(this.guides); this.guides.traverse((o) => { o.geometry?.dispose(); o.material?.dispose?.(); }); }
    this.guides = new THREE.Group();
    const { refs, clipBox } = guideSegments(model);
    const lines = (segs, material, kind) => {
      if (!segs.length) return;
      const pts = segs.flatMap((s) => [new THREE.Vector3(s.a.x, s.a.y, s.a.z), new THREE.Vector3(s.b.x, s.b.y, s.b.z)]);
      const l = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), material);
      l.computeLineDistances();
      l.userData = { guide: kind };
      this.guides.add(l);
    };
    const dash = (colour, dashSize, gapSize) => new THREE.LineDashedMaterial({ color: colour, dashSize, gapSize });
    const unit = Math.max(this.radius, 0.1) * 0.03;
    lines(refs, dash('#d33', unit * 3, unit), 'refs');
    lines(clipBox, dash('#777', unit * 2, unit * 1.5), 'clip');
    // a profile's sample sweep: its height limit (orange, as the profile editor draws it) and FFL (blue)
    lines((model.lines ?? []).filter((l) => l.kind === 'limit'), dash('#cc8800', unit * 2, unit), 'refs');
    lines((model.lines ?? []).filter((l) => l.kind === 'ffl'), dash('#3a7bd5', unit * 2, unit), 'refs');
    this.scene.add(this.guides);
  }

  /**
   * Colour every solid from an overlay (solid id -> colour, null = no data), or pass null to restore the material colours.
   * Keeps the selection highlight.
   */
  setOverlay(colours, selectedId = null) {
    this.overlayColours = colours;
    if (!this.group) return;
    this.overlayCache ??= new Map();
    const made = (key, make) => { if (!this.overlayCache.has(key)) this.overlayCache.set(key, make()); return this.overlayCache.get(key); };
    for (const o of this.group.children) {
      if (o.userData.edges || !o.isMesh) continue;
      if (!colours) { o.userData.baseMaterial = o.userData.materialColour; }
      else {
        const c = colours.get(o.userData.itemId);
        // Solids outside the overlay ("none") and with no data are faded, so the ones that matter show through; each
        // keeps its own material's opacity (air stays see-through, #269).
        const opacity = materialOpacityIn(this.materials, o.userData.materialId);
        o.userData.baseMaterial = made(`${c ?? 'nodata'}|${o.userData.offset}|${opacity}`, () => axoOverlayMaterial({ colour: c, opacity, offset: o.userData.offset }));
      }
    }
    this.setSelected(selectedId);
  }

  /** Highlight one item (by prism id), several (an array or a Set: a whole member, #224), or none. */
  setSelected(id) {
    this.selectedId = id;
    const chosen = id instanceof Set ? id : new Set([id ?? []].flat());
    if (!this.group) return;
    this.highlight ??= new THREE.MeshStandardMaterial({ color: '#e0523d', emissive: '#a02010', emissiveIntensity: 0.6, roughness: 0.6, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: AXO_HIGHLIGHT_OFFSET, polygonOffsetUnits: AXO_HIGHLIGHT_OFFSET });
    for (const o of this.group.children) {
      if (o.userData.edges || !o.isMesh) continue;
      o.material = chosen.has(o.userData.itemId) ? this.highlight : o.userData.baseMaterial;
    }
    this.render();
  }

  /** The id of the item under a pointer position, or null. Hidden items are skipped. */
  pick(clientX, clientY) {
    if (!this.group) return null;
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -(((clientY - r.top) / r.height) * 2 - 1));
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const meshes = this.group.children.filter((o) => o.isMesh && o.visible);
    const hits = ray.intersectObjects(meshes, false);
    if (!hits.length) return null;
    // Overlapping solids (a region drawn over a member) have faces at the same depth: take the one painted on top
    // (paintOrder: the highest priority, then the smallest, the most specific).
    const front = hits.filter((h) => h.distance <= hits[0].distance + 1e-3);
    front.sort((a, b) => b.object.userData.priority - a.object.userData.priority || a.object.userData.area - b.object.userData.area);
    return front[0].object.userData.itemId;
  }

  /**
   * The materials changed (a colour or an opacity edited in the library, #269): restyle the solids in place, keeping
   * the camera, the overlay and the selection.
   * @param {object|Map} [bundleMaterials]
   * @param {(id: string) => string} [colourOf]
   */
  restyle(bundleMaterials = this.materials, colourOf = this.colourOf) {
    this.materials = bundleMaterials; this.colourOf = colourOf;
    if (!this.group) return;
    for (const m of this.solidMaterials?.values() ?? []) {
      const id = m.userData.materialId;
      m.color.set(this.colourOf?.(id) ?? FALLBACK_COLOUR);
      applyOpacity(m, materialOpacityIn(this.materials, id));
    }
    for (const m of this.overlayCache?.values() ?? []) m.dispose();
    this.overlayCache?.clear();
    if (this.overlayColours) this.setOverlay(this.overlayColours, this.selectedId ?? null);
    this.applyVisibility();
  }

  applyVisibility() {
    if (!this.group) return;
    for (const o of this.group.children) {
      const kindOn = o.userData.kind === 'region' ? this.show.regions : this.show.members;
      // a solid of opacity 0 draws no faces: its outline stays, so it can still be seen and picked (#269)
      const outlineOnly = o.userData.edges && materialOpacityIn(this.materials, o.userData.materialId) === 0;
      o.visible = kindOn && (!o.userData.edges || this.show.edges || !!o.userData.membrane || outlineOnly);
    }
    for (const g of this.guides?.children ?? []) g.visible = g.userData.guide === 'clip' ? this.show.clip : this.show.guides;
    this.render();
  }

  setShow(patch) {
    const reclip = 'clip' in patch && patch.clip !== this.show.clip && this.model;
    Object.assign(this.show, patch);
    if (reclip) {
      this.setModel(this.model, this.colourOf, true, this.materials);   // the cut is in the geometry
      this.setOverlay(this.overlayColours ?? null, this.selectedId ?? null);   // the new meshes lost the overlay and highlight
    }
    this.applyVisibility();
  }

  setView(key) {
    const v = AXO_VIEWS[key] ?? AXO_VIEWS['iso-se'];
    this.view = key in AXO_VIEWS ? key : 'iso-se';
    const az = (v.azimuth * Math.PI) / 180, el = (v.elevation * Math.PI) / 180;
    const d = this.radius * 4;
    this.camera.position.set(
      this.target.x + d * Math.sin(az) * Math.cos(el),
      this.target.y - d * Math.cos(az) * Math.cos(el),
      this.target.z + d * Math.sin(el),
    );
    this.controls.target.copy(this.target);
    this.camera.near = -this.radius * 10;
    this.camera.far = this.radius * 10;
    this.camera.zoom = 1;
    this.fit();
  }

  fit() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    const aspect = w > 0 && h > 0 ? w / h : 1;
    const half = this.radius * 1.15;
    this.camera.left = -half * Math.max(aspect, 1);
    this.camera.right = half * Math.max(aspect, 1);
    this.camera.top = half * Math.max(1 / aspect, 1);
    this.camera.bottom = -half * Math.max(1 / aspect, 1);
    this.camera.zoom = 1;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.render();
  }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.fit();
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }

  /** PNG of the current view. */
  snapshot() {
    this.render();
    return new Promise((resolve) => this.canvas.toBlob(resolve, 'image/png'));
  }
}
