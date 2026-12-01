/**
 * aiDiff.js — A line diff of one bundle file, for the AI command palette's confirm step. Pure; no DOM.
 *
 * The palette shows each file the agent wrote as a unified diff (three lines of context, hunks headed "@@") so the
 * user can read what will change before confirming. Entity files are small, so a longest-common-subsequence table is
 * fast enough; a pair of very long files falls back to "all removed, all added".
 */

const CONTEXT = 3;
const MAX_CELLS = 4_000_000;   // n × m above this: no LCS table, whole-file replace

/**
 * @typedef {{ kind: ' '|'+'|'-', text: string }} DiffLine
 * @typedef {{ kind: '@', text: string }} HunkHeader
 */

/** Edit script between two line arrays: equal, removed and added lines in order. */
export function diffLines(a, b) {
  const n = a.length, m = b.length;
  if (n * m > MAX_CELLS) {
    return [...a.map((text) => ({ kind: '-', text })), ...b.map((text) => ({ kind: '+', text }))];
  }
  // lcs[i][j] = length of the LCS of a[i..] and b[j..]
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ kind: ' ', text: a[i] }); i++; j++; }
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) out.push({ kind: '-', text: a[i++] });
    else out.push({ kind: '+', text: b[j++] });
  }
  while (i < n) out.push({ kind: '-', text: a[i++] });
  while (j < m) out.push({ kind: '+', text: b[j++] });
  return out;
}

const splitLines = (text) => (text == null || text === '' ? [] : text.replace(/\n$/, '').split('\n'));

/**
 * A unified diff of one file. `before` null: a new file; `after` null: a deleted file.
 *
 * @param {string|null} before
 * @param {string|null} after
 * @returns {(DiffLine|HunkHeader)[]} lines with their kind; empty when nothing changed
 */
export function unifiedDiff(before, after) {
  const ops = diffLines(splitLines(before), splitLines(after));
  if (!ops.some((o) => o.kind !== ' ')) return [];
  // mark the lines within CONTEXT of a change, then cut the script into hunks of marked lines
  const keep = new Array(ops.length).fill(false);
  ops.forEach((o, k) => {
    if (o.kind === ' ') return;
    for (let d = Math.max(0, k - CONTEXT); d <= Math.min(ops.length - 1, k + CONTEXT); d++) keep[d] = true;
  });
  const out = [];
  let aLine = 1, bLine = 1;
  for (let k = 0; k < ops.length;) {
    if (!keep[k]) { if (ops[k].kind !== '+') aLine++; if (ops[k].kind !== '-') bLine++; k++; continue; }
    const start = k, aStart = aLine, bStart = bLine;
    let aCount = 0, bCount = 0;
    while (k < ops.length && keep[k]) {
      if (ops[k].kind !== '+') { aCount++; aLine++; }
      if (ops[k].kind !== '-') { bCount++; bLine++; }
      k++;
    }
    out.push({ kind: '@', text: `@@ -${aCount ? aStart : aStart - 1},${aCount} +${bCount ? bStart : bStart - 1},${bCount} @@` });
    out.push(...ops.slice(start, k));
  }
  return out;
}

/** Counts of added and removed lines, for a one-line summary ("+4 −1"). */
export function diffStats(lines) {
  let added = 0, removed = 0;
  for (const l of lines) { if (l.kind === '+') added++; else if (l.kind === '-') removed++; }
  return { added, removed };
}
