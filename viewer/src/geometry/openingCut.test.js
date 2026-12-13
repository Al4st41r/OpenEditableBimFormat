import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { cutOpenings, openingBox, openingFaces } from './openingCut.js';

const path = { id: 'p', segments: [{ type: 'line', start: { x: 0, y: 0, z: 0 }, end: { x: 10, y: 0, z: 0 } }] };
const opening = { id: 'o', host_element_id: 'wall', path_id: 'p', path_position: 4, width_m: 1, height_m: 2, sill_height_m: 0 };

// a wall 10 m long, 0.3 m thick, 3 m high, centred on the path
function wallMesh(elementId = 'wall') {
  const g = new THREE.BoxGeometry(10, 0.3, 3);
  g.translate(5, 0, 1.5);
  g.deleteAttribute('uv');
  const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  mesh.userData.elementId = elementId;
  return mesh;
}
const hits = (mesh, x, z) => {
  mesh.updateMatrixWorld(true);
  const ray = new THREE.Raycaster(new THREE.Vector3(x, -5, z), new THREE.Vector3(0, 1, 0));
  return ray.intersectObject(mesh).length;
};

describe('openingBox', () => {
  it('stands the cutter on the sill, centred on the opening along the wall', () => {
    const b = openingBox({ ...opening, sill_height_m: 0.9 }, path);
    expect(b).toMatchObject({ width: 1, height: 2 });
    expect(b.x).toBeCloseTo(4.5);
    expect(b.z).toBeCloseTo(0.9 + 1);
  });
});

describe('cutOpenings', () => {
  it('makes a hole through the wall where the opening is, and leaves the rest', () => {
    const root = new THREE.Group(); const wall = wallMesh(); root.add(wall);
    expect(hits(wall, 4.5, 1)).toBe(2);                 // solid before: a ray in and out of the wall
    expect(cutOpenings(root, [{ opening, pathData: path }])).toBe(1);
    expect(hits(wall, 4.5, 1)).toBe(0);                 // through the opening
    expect(hits(wall, 2, 1)).toBe(2);                   // beside it: still wall
    expect(hits(wall, 4.5, 2.6)).toBe(2);               // above the lintel: still wall
  });

  it('cuts every layer mesh of the host, and only the host', () => {
    const root = new THREE.Group();
    const layers = [wallMesh('wall'), wallMesh('wall'), wallMesh('other')];
    layers.forEach((m) => root.add(m));
    expect(cutOpenings(root, [{ opening, pathData: path }])).toBe(2);
    expect(hits(layers[0], 4.5, 1) + hits(layers[1], 4.5, 1)).toBe(0);
    expect(hits(layers[2], 4.5, 1)).toBe(2);
  });

  it('a sill leaves wall below a window', () => {
    const root = new THREE.Group(); const wall = wallMesh(); root.add(wall);
    cutOpenings(root, [{ opening: { ...opening, sill_height_m: 0.9, height_m: 1.2 }, pathData: path }]);
    expect(hits(wall, 4.5, 0.5)).toBe(2);               // below the sill
    expect(hits(wall, 4.5, 1.5)).toBe(0);               // the window
  });

  it('an opening beside the wall, or none at all, changes nothing', () => {
    const root = new THREE.Group(); root.add(wallMesh());
    expect(cutOpenings(root, [])).toBe(0);
    expect(cutOpenings(root, [{ opening: { ...opening, path_position: 40 }, pathData: path }])).toBe(0);
  });

  it('keeps the edge overlay in step with the new shape', () => {
    const root = new THREE.Group(); const wall = wallMesh();
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(wall.geometry, 15)); edges.name = 'edges'; wall.add(edges);
    root.add(wall);
    const before = edges.geometry.getAttribute('position').count;
    cutOpenings(root, [{ opening, pathData: path }]);
    expect(wall.getObjectByName('edges').geometry.getAttribute('position').count).toBeGreaterThan(before);
  });

  it('draws no triangle diagonals across the cut faces (#153)', () => {
    const root = new THREE.Group(); const wall = wallMesh();
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(wall.geometry, 15)); edges.name = 'edges'; wall.add(edges);
    root.add(wall);
    cutOpenings(root, [{ opening, pathData: path }]);
    const a = wall.getObjectByName('edges').geometry.getAttribute('position').array;
    for (let i = 0; i < a.length; i += 6) {
      const changes = [0, 1, 2].filter((k) => Math.abs(a[i + k] - a[i + 3 + k]) > 1e-6).length;
      expect(changes).toBe(1);   // every edge of a box with a box-shaped hole runs along one axis
    }
    // the hole is outlined: its head runs along x at z = 2 on the wall face
    const head = (y) => { for (let i = 0; i < a.length; i += 6) if (Math.abs(a[i + 1] - y) < 1e-6 && Math.abs(a[i + 4] - y) < 1e-6 && Math.abs(a[i + 2] - 2) < 1e-6 && Math.abs(a[i + 5] - 2) < 1e-6) return true; return false; };
    expect(head(-0.15)).toBe(true);
    expect(head(0.15)).toBe(true);
  });
});

describe('openingFaces (#153)', () => {
  it('finds the wall faces either side of the path at the hole', () => {
    const root = new THREE.Group(); root.add(wallMesh());
    const g = new THREE.BoxGeometry(10, 0.1, 3); g.translate(5, 0.25, 1.5); g.deleteAttribute('uv');   // an outer leaf, off the path
    const leaf = new THREE.Mesh(g); leaf.userData.elementId = 'wall'; root.add(leaf);
    cutOpenings(root, [{ opening, pathData: path }]);
    const faces = openingFaces(root, opening, path);
    expect(faces.near).toBeCloseTo(-0.15);
    expect(faces.far).toBeCloseTo(0.3);
  });

  it('is null where the host has nothing at the opening', () => {
    const root = new THREE.Group(); root.add(wallMesh('other'));
    expect(openingFaces(root, opening, path)).toBeNull();
  });
});

describe('slab openings (#258)', () => {
  const hole = { id: 'h', host_element_id: 'slab', boundary_path_id: 'ph' };
  const square = (x0, y0, x1, y1) => ({
    id: 'ph', closed: true,
    segments: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y], i, a) => ({ type: 'line', start: { x, y, z: 0 }, end: { x: a[(i + 1) % 4][0], y: a[(i + 1) % 4][1], z: 0 } })),
  });
  // a slab 4 x 2 in plan; a band from z0 to z1
  function slabMesh(z0, z1, elementId = 'slab') {
    const g = new THREE.BoxGeometry(4, 2, z1 - z0);
    g.translate(2, 1, (z0 + z1) / 2);
    g.deleteAttribute('uv');
    const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    mesh.userData.elementId = elementId;
    return mesh;
  }
  const down = (mesh, x, y) => {
    mesh.updateMatrixWorld(true);
    return new THREE.Raycaster(new THREE.Vector3(x, y, 10), new THREE.Vector3(0, 0, -1)).intersectObject(mesh).length;
  };
  // signed volume by the divergence theorem, indexed or not
  const volume = (mesh) => {
    const pos = mesh.geometry.getAttribute('position'), idx = mesh.geometry.getIndex();
    const n = idx ? idx.count : pos.count;
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    let v = 0;
    for (let i = 0; i < n; i += 3) {
      a.fromBufferAttribute(pos, idx ? idx.getX(i) : i);
      b.fromBufferAttribute(pos, idx ? idx.getX(i + 1) : i + 1);
      c.fromBufferAttribute(pos, idx ? idx.getX(i + 2) : i + 2);
      v += a.dot(b.clone().cross(c)) / 6;
    }
    return Math.abs(v);
  };

  it('cuts the outline through the slab: its volume drops by the prism inside it', () => {
    const root = new THREE.Group(); const slab = slabMesh(-0.15, 0); root.add(slab);
    const before = volume(slab);
    expect(before).toBeCloseTo(4 * 2 * 0.15, 6);
    expect(down(slab, 1.5, 0.5)).toBe(2);
    expect(cutOpenings(root, [{ opening: hole, pathData: square(1, 0.25, 2, 0.75) }])).toBe(1);
    expect(down(slab, 1.5, 0.5)).toBe(0);   // through the hole
    expect(down(slab, 3.13, 1.37)).toBe(2);     // beside it: still slab (off any triangle edge)
    expect(volume(slab)).toBeCloseTo(before - 1 * 0.5 * 0.15, 6);
  });

  it('cuts every band and region piece of the host slab, and nothing else; a wall opening is cut as before', () => {
    const root = new THREE.Group();
    const bands = [slabMesh(-0.05, 0), slabMesh(-0.25, -0.05)];
    const joist = slabMesh(-0.2, -0.05); joist.scale.set(1, 0.05, 1); joist.position.set(0, 0.45, 0);   // a narrow piece across y 0.5
    const other = slabMesh(-0.15, 0, 'other-slab');
    const wall = wallMesh();
    [...bands, joist, other, wall].forEach((m) => root.add(m));
    const wallBefore = volume(wall);
    const cut = cutOpenings(root, [{ opening: hole, pathData: square(1, 0.25, 2, 0.75) }, { opening, pathData: path }]);
    expect(cut).toBe(4);   // two bands, the joist and the wall
    for (const m of bands) expect(down(m, 1.5, 0.5)).toBe(0);
    expect(down(joist, 1.5, 0.5)).toBe(0);
    expect(down(other, 1.5, 0.5)).toBe(2);
    expect(hits(wall, 4.5, 1)).toBe(0);
    expect(volume(wall)).toBeCloseTo(wallBefore - 1 * 0.3 * 2, 5);
  });

  it('an opening partly outside the slab cuts only what it overlaps; one with no host meshes cuts nothing', () => {
    const root = new THREE.Group(); const slab = slabMesh(-0.15, 0); root.add(slab);
    const before = volume(slab);
    expect(cutOpenings(root, [{ opening: hole, pathData: square(3.5, 1.5, 4.5, 2.5) }])).toBe(1);
    expect(volume(slab)).toBeCloseTo(before - 0.25 * 0.15, 6);
    expect(cutOpenings(root, [{ opening: { ...hole, host_element_id: 'none' }, pathData: square(1, 0.25, 2, 0.75) }])).toBe(0);
  });

  it('openingFaces gives the host slab top and bottom', () => {
    const root = new THREE.Group(); root.add(slabMesh(-0.05, 0)); root.add(slabMesh(-0.25, -0.05));
    const f = openingFaces(root, hole, square(1, 0.25, 2, 0.75));
    expect(f.top).toBeCloseTo(0, 6);
    expect(f.bottom).toBeCloseTo(-0.25, 6);
    expect(openingFaces(new THREE.Group(), hole, square(1, 0.25, 2, 0.75))).toBeNull();
  });
});
