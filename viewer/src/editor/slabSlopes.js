/**
 * slabSlopes.js — keeps the edge slopes of the slabs on a boundary path in step with its nodes (#371).
 */

import { readEntity, writeEntity } from './bundleWriter.js';

/**
 * Apply `follow(slopes)` to the `edge_slopes_deg` of each of these slabs and save the ones that change.
 * @returns {Promise<string[]>} the ids of the slabs written
 */
export async function followSlabSlopes(adapter, slabIds, follow) {
  const changed = [];
  for (const id of slabIds) {
    const rel = `slabs/${id}.json`;
    const slab = await readEntity(adapter, rel);
    if (!Array.isArray(slab.edge_slopes_deg)) continue;
    const slopes = follow(slab.edge_slopes_deg);
    if (JSON.stringify(slopes) === JSON.stringify(slab.edge_slopes_deg)) continue;
    await writeEntity(adapter, rel, { ...slab, edge_slopes_deg: slopes });
    changed.push(id);
  }
  return changed;
}

/**
 * A queue for path edits: each runs after the one before has finished, also after one that failed, so no edit's slopes
 * are read before the earlier one's are written.
 * @returns {(task: () => Promise<void>) => Promise<void>} rejects when the task does
 */
export function createEditQueue() {
  let tail = Promise.resolve();
  return (task) => {
    const run = tail.then(task);
    tail = run.catch(() => {});
    return run;
  };
}
