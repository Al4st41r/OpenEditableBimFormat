import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';
import { PathEditTool, snapToTargets } from './pathEditTool.js';

// Pure path manipulation functions extracted for testability
function insertNode(segments, segIdx) {
  const seg = segments[segIdx];
  const mid = {
    x: (seg.start.x + seg.end.x) / 2,
    y: (seg.start.y + seg.end.y) / 2,
    z: ((seg.start.z ?? 0) + (seg.end.z ?? 0)) / 2,
  };
  const newSeg = { type: 'line', start: { ...mid }, end: { ...seg.end } };
  seg.end = { ...mid };
  segments.splice(segIdx + 1, 0, newSeg);
}

function deleteNode(segments, segIdx, role) {
  if (segments.length <= 1) return;
  if (role === 'start' && segIdx === 0) {
    segments.shift();
  } else if (role === 'end' && segIdx === segments.length - 1) {
    segments.pop();
  } else if (role === 'end') {
    if (segIdx + 1 < segments.length) segments[segIdx + 1].start = { ...segments[segIdx].start };
    segments.splice(segIdx, 1);
  } else {
    segments[segIdx].start = { ...segments[segIdx - 1].start };
    segments.splice(segIdx - 1, 1);
  }
}

function makeSeg(x1, y1, x2, y2) {
  return { type: 'line', start: { x: x1, y: y1, z: 0 }, end: { x: x2, y: y2, z: 0 } };
}

// ── Minimal stub replicating PathEditTool's onEditCommitted wiring ────────────
// Replicates only the relevant callback logic; the drag tests at the end of
// this file use the real class.
class PathEditToolStub {
  constructor() {
    this.onEditCommitted = null;
    this._pathData = null;
    this._adapter  = null;
    this._pathId   = null;
  }
  _buildHandles() {}
  async _save() { /* no-op for tests */ }
  async _insertNode(midIdx) {
    const { segIdx, midPos } = this._midHandles[midIdx];
    const seg = this._pathData.segments[segIdx];
    const newSeg = { type: 'line', start: { ...midPos }, end: { ...seg.end } };
    seg.end = { ...midPos };
    this._pathData.segments.splice(segIdx + 1, 0, newSeg);
    this._buildHandles();
    await this._save();
    this.onEditCommitted?.();
  }
}

describe('pathEditTool — onEditCommitted callback', () => {
  test('onEditCommitted is called after _insertNode', async () => {
    const tool = new PathEditToolStub();
    let callCount = 0;
    tool.onEditCommitted = () => { callCount += 1; };
    tool._pathData = {
      segments: [
        { type: 'line', start: { x: 0, y: 0, z: 0 }, end: { x: 4, y: 0, z: 0 } },
      ],
    };
    tool._midHandles = [
      { segIdx: 0, midPos: { x: 2, y: 0, z: 0 } },
    ];
    await tool._insertNode(0);
    expect(callCount).toBe(1);
    expect(tool._pathData.segments.length).toBe(2); // confirms insert happened
  });

  test('onEditCommitted is not required (null is safe)', async () => {
    const tool = new PathEditToolStub();
    tool._pathData = {
      segments: [
        { type: 'line', start: { x: 0, y: 0, z: 0 }, end: { x: 4, y: 0, z: 0 } },
      ],
    };
    tool._midHandles = [
      { segIdx: 0, midPos: { x: 2, y: 0, z: 0 } },
    ];
    // Should not throw when onEditCommitted is null
    await expect(tool._insertNode(0)).resolves.toBeUndefined();
  });
});

describe('pathEditTool — node manipulation', () => {
  test('insertNode splits segment at midpoint', () => {
    const segs = [makeSeg(0, 0, 4, 0)];
    insertNode(segs, 0);
    expect(segs.length).toBe(2);
    expect(segs[0].end.x).toBe(2); // midpoint
    expect(segs[1].start.x).toBe(2);
    expect(segs[1].end.x).toBe(4);
  });

  test('insertNode on second segment of two-segment path', () => {
    const segs = [makeSeg(0,0,4,0), makeSeg(4,0,4,3)];
    insertNode(segs, 1);
    expect(segs.length).toBe(3);
    expect(segs[1].end.y).toBeCloseTo(1.5);
    expect(segs[2].start.y).toBeCloseTo(1.5);
  });

  test('deleteNode removes first segment', () => {
    const segs = [makeSeg(0,0,4,0), makeSeg(4,0,4,3)];
    deleteNode(segs, 0, 'start');
    expect(segs.length).toBe(1);
    expect(segs[0].start.x).toBe(4);
  });

  test('deleteNode removes last segment', () => {
    const segs = [makeSeg(0,0,4,0), makeSeg(4,0,4,3)];
    deleteNode(segs, 1, 'end');
    expect(segs.length).toBe(1);
    expect(segs[0].end.x).toBe(4);
  });

  test('deleteNode on only segment does nothing', () => {
    const segs = [makeSeg(0,0,4,0)];
    deleteNode(segs, 0, 'start');
    expect(segs.length).toBe(1);
  });

  test('deleteNode middle-end heals gap', () => {
    const segs = [makeSeg(0,0,2,0), makeSeg(2,0,4,0), makeSeg(4,0,4,3)];
    deleteNode(segs, 1, 'end'); // remove end of seg 1 (middle node at x=4,y=0)
    expect(segs.length).toBe(2);
    expect(segs[1].start.x).toBe(2);
  });

  test('deleteNode removes a middle segment via start role', () => {
    const segs = [makeSeg(0,0, 1,0), makeSeg(1,0, 2,0), makeSeg(2,0, 3,0)];
    deleteNode(segs, 1, 'start');
    expect(segs.length).toBe(2);
    expect(segs[0].start).toEqual({ x:0, y:0, z:0 });
    expect(segs[0].end).toEqual({ x:2, y:0, z:0 });
  });
});

describe('pathEditTool — snapToTargets', () => {
  test('returns null when no targets within radius', () => {
    const pos = { x: 0, y: 0, z: 0 };
    expect(snapToTargets(pos, [{ x: 5, y: 0, z: 0 }], 0.1)).toBeNull();
  });

  test('returns nearest target within radius', () => {
    const pos = { x: 1.05, y: 0, z: 0 };
    const targets = [{ x: 1, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }];
    const result = snapToTargets(pos, targets, 0.1);
    expect(result).toEqual({ x: 1, y: 0, z: 0 });
  });

  test('preserves z from position when target has no z', () => {
    const pos = { x: 0.05, y: 0, z: 3 };
    const target = { x: 0, y: 0 };
    const result = snapToTargets(pos, [target], 0.1);
    expect(result?.z).toBe(3);
  });

  test('returns null for empty target list', () => {
    expect(snapToTargets({ x: 0, y: 0, z: 0 }, [], 0.1)).toBeNull();
  });
});

describe('PathEditTool — dragging keeps the node on its level (#347)', () => {
  beforeEach(() => vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} }));
  afterEach(() => vi.unstubAllGlobals());

  const RECT = { left: 10, top: 20, width: 800, height: 600 };

  function setup(points, getSnapTargets) {
    const camera = new THREE.PerspectiveCamera(45, RECT.width / RECT.height, 0.1, 500);
    camera.up.set(0, 0, 1);
    camera.position.set(12, -14, 18);
    camera.lookAt(2, 1, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const canvas = { style: {}, getBoundingClientRect: () => RECT, addEventListener() {}, removeEventListener() {} };
    const overlay = new THREE.Group();
    const tool = new PathEditTool(overlay, new THREE.Scene(), canvas, () => camera, null, getSnapTargets);
    const segments = points.slice(1).map((p, i) => ({ type: 'line', start: { ...points[i] }, end: { ...p } }));
    tool.activate('path-1', { id: 'path-1', segments }, 'element-1');
    overlay.updateMatrixWorld(true);
    const eventAt = (p) => {
      const v = new THREE.Vector3(p.x, p.y, p.z).project(camera);
      return {
        button: 0,
        clientX: RECT.left + ((v.x + 1) / 2) * RECT.width,
        clientY: RECT.top + ((1 - v.y) / 2) * RECT.height,
      };
    };
    /** Drag the node at `from` so that the mouse is over `to`. */
    const drag = (from, to) => {
      tool._onMouseDown(eventAt(from));
      tool._onMouseMove(eventAt(to));
      tool._onMouseUp(eventAt(to));
    };
    return { tool, drag, segs: () => tool._pathData.segments };
  }

  function expectAt(p, x, y, z) {
    expect(p.x).toBeCloseTo(x);
    expect(p.y).toBeCloseTo(y);
    expect(p.z).toBe(z);
  }

  const A = { x: 0, y: 0, z: 3 };
  const B = { x: 4, y: 0, z: 3 };
  const C = { x: 4, y: 3, z: 3 };

  test('an upper-storey node lands under the mouse at its own height, in perspective', () => {
    const { drag, segs } = setup([A, B, C]);
    drag(B, { x: 5, y: 1, z: 3 });
    expectAt(segs()[0].end, 5, 1, 3);
    expectAt(segs()[1].start, 5, 1, 3);
    expect(segs()[0].start).toEqual(A);
    expect(segs()[1].end).toEqual(C);
  });

  test('a node on a path with varying heights keeps its own', () => {
    const low = { x: 0, y: 0, z: 2.7 };
    const high = { x: 4, y: 0, z: 4.1 };
    const { drag, segs } = setup([low, high]);
    drag(high, { x: 5, y: 2, z: 4.1 });
    expectAt(segs()[0].end, 5, 2, 4.1);
    expect(segs()[0].start).toEqual(low);
  });

  test('a basement node stays below ground', () => {
    const { drag, segs } = setup([{ x: 0, y: 0, z: -2.5 }, { x: 4, y: 0, z: -2.5 }]);
    drag({ x: 4, y: 0, z: -2.5 }, { x: 3, y: 2, z: -2.5 });
    expectAt(segs()[0].end, 3, 2, -2.5);
  });

  test('snapping to a target at another height takes x and y only', () => {
    const { tool, drag, segs } = setup([A, B], () => [{ x: 5, y: 1, z: 0 }]);
    drag(B, { x: 5.03, y: 1, z: 3 });
    expect(segs()[0].end).toEqual({ x: 5, y: 1, z: 3 });
    expect(tool._snapIndicator.position.toArray()).toEqual([5, 1, 3]);
  });

  test('the smart cursor gets the point on the node level, and z is kept', () => {
    const { tool, drag, segs } = setup([A, B]);
    tool.snapFn = vi.fn(() => ({ point: { x: 6, y: 2 }, snapped: true }));
    tool._showTip = () => {};
    drag(B, { x: 5, y: 1, z: 3 });
    const [point] = tool.snapFn.mock.calls[0];
    expect(point.x).toBeCloseTo(5);
    expect(point.y).toBeCloseTo(1);
    expect(segs()[0].end).toEqual({ x: 6, y: 2, z: 3 });
  });
});
