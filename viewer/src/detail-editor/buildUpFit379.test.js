// The NMB two-storey example's floors are one slab per layer (#345): the wall-to-floor junctions the survey finds are
// suggested for its two-member section details and fit them (#379).
import { describe, test, expect, beforeAll } from 'vitest';
import { resolve } from 'node:path';
import { loadDetailContext } from './detailStore.js';
import { makeFsAdapter } from './testUtils.js';
import { detailFit } from './junctionAssign.js';
import { findCandidates } from '../detail/detailUsage.js';
import { detectJunctions } from '../detail/junctionSurvey.js';

const adapter = makeFsAdapter(resolve(import.meta.dirname, '../../../example/nmb-two-storey.oebf'));

describe('nmb-two-storey: details for a layered floor or roof (#379)', () => {
  let elements, found;
  beforeAll(async () => {
    const ctx = await loadDetailContext(adapter);
    elements = { ...Object.fromEntries(ctx.survey.elements.map((e) => [e.id, e])), ...ctx.elements };
    found = detectJunctions(ctx.survey).map((d) => d.entity);
  });

  test.each([
    ['detail-nmb-ew-slab-edge-section', 'slab-ff-clt', ['east', 'north', 'south', 'west'].map((side) => `element-wall-${side}-gf`)],
    ['detail-nmb-roof-parapet-section', 'slab-roof-structure', []],   // drawn with the ground floor's wall profile
  ])('%s is suggested for junctions with the whole build-up', async (id, layer, fits) => {
    const detail = await adapter.readJson(`details/${id}.json`);
    const layered = findCandidates(detail, found, elements).filter((j) => j.elements.includes(layer) && j.elements.length > 2);
    expect(layered.length).toBeGreaterThan(0);
    // a wall may have another profile; never a wrong count, nor a wall compared with a slab
    for (const j of layered) {
      for (const w of detailFit(detail, j, elements)) {
        expect(w).toMatch(/^Member "(through|parapet)-wall" uses profile [\w-]+ but element-(wall|parapet)-[\w-]+ uses /);
      }
    }
    const fitting = layered.filter((j) => detailFit(detail, j, elements).length === 0).map((j) => j.elements[0]);
    expect(fitting).toEqual(fits);
  });
});
