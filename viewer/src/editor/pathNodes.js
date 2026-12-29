/**
 * pathNodes.js — pure node manipulation for line-segment paths (no DOM, no Three.js).
 *
 * An open path is a chain of segments (each start joined to the previous end).
 * A closed path (`pathData.closed === true`) is a ring: the last segment's end
 * equals the first segment's start. For a closed path that shared point is a
 * single node, reported once with role 'start' on segment 0.
 */

const isClosed = (pathData) => pathData.closed === true;
const copyPos = (p) => ({ x: p.x, y: p.y, z: p.z ?? 0 });

/** Minimum number of segments a closed path may keep. */
export const MIN_CLOSED_SEGMENTS = 3;

/**
 * One entry per distinct node of `line` segments. Open paths: seg 0 start plus
 * every segment end. Closed paths: the closing end (last segment) is omitted
 * because it coincides with seg 0's start.
 *
 * @returns {{segIdx:number, role:'start'|'end', pos:{x:number,y:number,z:number}}[]}
 */
export function nodeList(pathData) {
  const segs = pathData.segments ?? [];
  const closed = isClosed(pathData);
  const out = [];
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (seg.type !== 'line') continue;
    if (i === 0) out.push({ segIdx: 0, role: 'start', pos: copyPos(seg.start) });
    if (closed && i === segs.length - 1) continue;
    out.push({ segIdx: i, role: 'end', pos: copyPos(seg.end) });
  }
  return out;
}

/**
 * Move a node, keeping the adjoining segment ends joined (wrapping for closed
 * paths). Mutates `pathData`.
 */
export function moveNode(pathData, segIdx, role, pos) {
  const segs = pathData.segments;
  const n = segs.length;
  const closed = isClosed(pathData);
  const set = (p) => { p.x = pos.x; p.y = pos.y; p.z = pos.z ?? 0; };
  const seg = segs[segIdx];
  if (!seg) return;
  if (role === 'start') {
    set(seg.start);
    if (segIdx > 0) set(segs[segIdx - 1].end);
    else if (closed) set(segs[n - 1].end);
  } else {
    set(seg.end);
    if (segIdx < n - 1) set(segs[segIdx + 1].start);
    else if (closed) set(segs[0].start);
  }
}

/** Split segment `segIdx` at its midpoint. Mutates `pathData`. Returns the new node position. */
export function insertNode(pathData, segIdx) {
  const seg = pathData.segments[segIdx];
  const mid = {
    x: (seg.start.x + seg.end.x) / 2,
    y: (seg.start.y + seg.end.y) / 2,
    z: ((seg.start.z ?? 0) + (seg.end.z ?? 0)) / 2,
  };
  const newSeg = { type: 'line', start: { ...mid }, end: { ...seg.end } };
  seg.end = { ...mid };
  pathData.segments.splice(segIdx + 1, 0, newSeg);
  return mid;
}

/**
 * Delete a node. Mutates `pathData`. Returns false (and changes nothing) when
 * refused: an open path with a single segment, or a closed path with
 * MIN_CLOSED_SEGMENTS or fewer segments.
 */
export function deleteNode(pathData, segIdx, role) {
  const segs = pathData.segments;
  const n = segs.length;
  if (!segs[segIdx]) return false;

  if (isClosed(pathData)) {
    if (n <= MIN_CLOSED_SEGMENTS) return false;
    // a ends at the node, b starts at it; merge b into a, wrapping round.
    const a = role === 'end' ? segIdx : (segIdx - 1 + n) % n;
    const b = (a + 1) % n;
    segs[a].end = { ...segs[b].end };
    segs.splice(b, 1);
    return true;
  }

  if (n <= 1) return false;
  if (role === 'start' && segIdx === 0) {
    segs.shift();
  } else if (role === 'end' && segIdx === n - 1) {
    segs.pop();
  } else if (role === 'end') {
    segs[segIdx + 1].start = { ...segs[segIdx].start };
    segs.splice(segIdx, 1);
  } else {
    segs[segIdx].start = { ...segs[segIdx - 1].start };
    segs.splice(segIdx - 1, 1);
  }
  return true;
}

// ── A roof's edge slopes (#371): one value per boundary segment, following nodes added and removed ──
// `before` is the path as it was. A list that did not match it is left alone (the slab is drawn flat either way).

/** The list after insertNode(before, segIdx): both halves of the split edge take its slope. */
export function slopesAfterInsert(before, slopes, segIdx) {
  if (slopes.length !== before.segments.length) return slopes;
  return slopes.toSpliced(segIdx + 1, 0, slopes[segIdx]);
}

/**
 * The list after deleteNode(before, segIdx, role) on a closed path: the two edges at the node become one, which takes
 * the slope of the longer of them (the first on a tie), so deleting a node just inserted changes nothing.
 */
export function slopesAfterDelete(before, slopes, segIdx, role) {
  const segs = before.segments, n = segs.length;
  if (!isClosed(before) || n <= MIN_CLOSED_SEGMENTS || slopes.length !== n) return slopes;
  const a = role === 'end' ? segIdx : (segIdx - 1 + n) % n;
  const b = (a + 1) % n;
  const length = (s) => Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y);
  const out = slopes.slice();
  out[a] = slopes[length(segs[b]) > length(segs[a]) + 1e-9 ? b : a];
  out.splice(b, 1);
  return out;
}
