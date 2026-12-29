import { describe, test, expect } from 'vitest';
import { nodeList, moveNode, insertNode, deleteNode, slopesAfterInsert, slopesAfterDelete } from './pathNodes.js';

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

describe('edge slopes follow the boundary (#371)', () => {
  const S = [10, null, 30, 40];

  test('insert: both halves take the edge slope; gable halves stay null', () => {
    expect(slopesAfterInsert(ring(4), S, 0)).toEqual([10, 10, null, 30, 40]);
    expect(slopesAfterInsert(ring(4), S, 1)).toEqual([10, null, null, 30, 40]);
    expect(slopesAfterInsert(ring(4), S, 3)).toEqual([10, null, 30, 40, 40]);
    expect(S).toEqual([10, null, 30, 40]);
  });

  /** A rectangle whose edge 1 is longer than its neighbours. */
  const oblong = () => {
    const pts = [[0, 0], [2, 0], [2, 5], [0, 5]];
    return { closed: true, segments: pts.map((p, i) => line(p, pts[(i + 1) % 4])) };
  };

  test('delete: the merged edge takes the slope of the longer one', () => {
    expect(slopesAfterDelete(oblong(), S, 0, 'end')).toEqual([null, 30, 40]);
    expect(slopesAfterDelete(oblong(), S, 1, 'end')).toEqual([10, null, 40]);
  });

  test('delete: the first edge wins a tie', () => {
    expect(slopesAfterDelete(ring(4), S, 1, 'end')).toEqual([10, null, 40]);
  });

  test('delete at node 0 wraps: the last and first edges merge in the last place', () => {
    // edges 3 (5 m) and 0 (2 m): the longer is 3
    expect(slopesAfterDelete(oblong(), S, 0, 'start')).toEqual([null, 30, 40]);
    const d = oblong();
    deleteNode(d, 0, 'start');
    expect(d.segments[2].start).toMatchObject({ x: 0, y: 5 });   // the merged edge is indeed the last
  });

  test('insert then delete is a no-op, also at the wrap', () => {
    for (let i = 0; i < 4; i++) {
      const d = oblong(), before = structuredClone(d);
      insertNode(d, i);
      expect(slopesAfterDelete(d, slopesAfterInsert(before, S, i), i, 'end')).toEqual(S);
    }
  });

  test('a list that did not match, a refused delete and an open path change nothing', () => {
    expect(slopesAfterInsert(ring(4), [45, 45], 0)).toEqual([45, 45]);
    expect(slopesAfterDelete(ring(4), [45], 0, 'end')).toEqual([45]);
    expect(slopesAfterDelete(ring(3), [1, 2, 3], 0, 'end')).toEqual([1, 2, 3]);
    expect(slopesAfterDelete(open3(), [1, 2, 3], 0, 'end')).toEqual([1, 2, 3]);
  });
});
