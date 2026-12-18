import { describe, test, expect } from 'vitest';
import { nodeList, moveNode, insertNode, deleteNode } from './pathNodes.js';

const P = (x, y) => ({ x, y, z: 0 });
const line = (a, b) => ({ type: 'line', start: P(...a), end: P(...b) });

const open3 = () => ({ segments: [line([0, 0], [1, 0]), line([1, 0], [1, 1]), line([1, 1], [0, 1])] });
const ring = (n = 4) => {
  const pts = [[0, 0], [2, 0], [2, 2], [0, 2], [-1, 1]].slice(0, n);
  return { closed: true, segments: pts.map((p, i) => line(p, pts[(i + 1) % n])) };
};
const joined = (d) => d.segments.every((s, i, a) => {
  const nx = a[(i + 1) % a.length];
  return s.end.x === nx.start.x && s.end.y === nx.start.y;
});

describe('nodeList', () => {
  test('open path: start plus every end', () => {
    expect(nodeList(open3()).map(n => `${n.segIdx}${n.role}`)).toEqual(['0start', '0end', '1end', '2end']);
  });
  test('closed path: no duplicate closing node', () => {
    const l = nodeList(ring(4));
    expect(l.map(n => `${n.segIdx}${n.role}`)).toEqual(['0start', '0end', '1end', '2end']);
  });
});

describe('moveNode', () => {
  test('open: middle node moves both neighbours', () => {
    const d = open3();
    moveNode(d, 0, 'end', P(5, 5));
    expect(d.segments[0].end).toEqual(P(5, 5));
    expect(d.segments[1].start).toEqual(P(5, 5));
  });
  test('open: first node does not wrap', () => {
    const d = open3();
    moveNode(d, 0, 'start', P(-1, -1));
    expect(d.segments[2].end).toEqual(P(0, 1));
  });
  test('closed: moving first node also moves last segment end', () => {
    const d = ring(4);
    moveNode(d, 0, 'start', P(-3, -3));
    expect(d.segments[0].start).toEqual(P(-3, -3));
    expect(d.segments[3].end).toEqual(P(-3, -3));
    expect(joined(d)).toBe(true);
  });
  test('closed: moving the closing end also moves seg 0 start', () => {
    const d = ring(4);
    moveNode(d, 3, 'end', P(9, 9));
    expect(d.segments[0].start).toEqual(P(9, 9));
  });
});

describe('insertNode', () => {
  test('splits at the midpoint', () => {
    const d = open3();
    insertNode(d, 0);
    expect(d.segments).toHaveLength(4);
    expect(d.segments[0].end).toEqual(P(0.5, 0));
    expect(d.segments[1].start).toEqual(P(0.5, 0));
    expect(d.segments[1].end).toEqual(P(1, 0));
  });
  test('closing edge of a ring stays closed', () => {
    const d = ring(4);
    insertNode(d, 3);
    expect(d.segments).toHaveLength(5);
    expect(d.segments[3].end).toEqual(P(0, 1));
    expect(d.segments[4].end).toEqual(P(0, 0));
    expect(joined(d)).toBe(true);
  });
});

describe('deleteNode', () => {
  test('open: refuses a single segment', () => {
    const d = { segments: [line([0, 0], [1, 0])] };
    expect(deleteNode(d, 0, 'end')).toBe(false);
    expect(d.segments).toHaveLength(1);
  });
  test('open: first, last and middle behave as before', () => {
    let d = open3();
    expect(deleteNode(d, 0, 'start')).toBe(true);
    expect(d.segments).toHaveLength(2);
    d = open3();
    expect(deleteNode(d, 2, 'end')).toBe(true);
    expect(d.segments).toHaveLength(2);
    d = open3();
    expect(deleteNode(d, 0, 'end')).toBe(true);
    expect(d.segments).toHaveLength(2);
    expect(d.segments[0].start).toEqual(P(0, 0));
    expect(d.segments[0].end).toEqual(P(1, 1));
  });
  test('closed: deleting node 0 of a 4-edge ring leaves a joined 3-edge ring', () => {
    const d = ring(4);
    expect(deleteNode(d, 0, 'start')).toBe(true);
    expect(d.segments).toHaveLength(3);
    expect(joined(d)).toBe(true);
    expect(d.closed).toBe(true);
    expect(nodeList(d).map(n => n.pos)).toEqual([P(2, 0), P(2, 2), P(0, 2)]);
  });
  test('closed: deleting by the closing end role is the same node', () => {
    const d = ring(4);
    expect(deleteNode(d, 3, 'end')).toBe(true);
    expect(d.segments).toHaveLength(3);
    expect(joined(d)).toBe(true);
  });
  test('closed: deleting a middle node keeps the ring joined', () => {
    const d = ring(5);
    expect(deleteNode(d, 1, 'end')).toBe(true);
    expect(d.segments).toHaveLength(4);
    expect(joined(d)).toBe(true);
  });
  test('closed: refuses at 3 edges', () => {
    const d = ring(3);
    expect(deleteNode(d, 0, 'start')).toBe(false);
    expect(d.segments).toHaveLength(3);
  });
});
