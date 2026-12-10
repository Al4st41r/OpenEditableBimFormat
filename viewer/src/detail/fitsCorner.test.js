import { describe, test, expect } from 'vitest';
import { fitsCorner } from './cornerContext.js';
import { loadDetailContext } from '../detail-editor/detailStore.js';
import { makeFsAdapter } from '../detail-editor/testUtils.js';

const CORNERS = ['junction-ne-corner', 'junction-nw-corner', 'junction-se-corner', 'junction-sw-corner'];

const setup = async () => {
  const c = await loadDetailContext(makeFsAdapter());
  const ctx = { elements: c.elements, elementPaths: c.elementPaths, profiles: c.profiles };
  const detail = (id) => c.details.find((d) => d.id === id);
  const junction = (id) => c.junctions.find((j) => j.id === id);
  return { ctx, detail, junction };
};

describe('fitsCorner (#276)', () => {
  test('the butt corner detail fits all four corner junctions', async () => {
    const { ctx, detail, junction } = await setup();
    for (const id of CORNERS) {
      expect(fitsCorner(detail('detail-corner-cavity-butt'), junction(id), ctx), id).toBe(true);
    }
  });

  test('plain objects work as well as Maps', async () => {
    const { ctx, detail, junction } = await setup();
    const asObj = (m) => (m instanceof Map ? Object.fromEntries(m) : m);
    const plain = { elements: asObj(ctx.elements), elementPaths: asObj(ctx.elementPaths), profiles: asObj(ctx.profiles) };
    expect(fitsCorner(detail('detail-corner-cavity-butt'), junction(CORNERS[0]), plain)).toBe(true);
  });

  test('a section detail does not fit a corner', async () => {
    const { ctx, detail, junction } = await setup();
    expect(fitsCorner(detail('detail-wall-cavity-section'), junction(CORNERS[0]), ctx)).toBe(false);
  });

  test('a detail whose plane is changed to section does not fit', async () => {
    const { ctx, detail, junction } = await setup();
    const d = structuredClone(detail('detail-corner-cavity-butt'));
    d.plane = 'section';
    expect(fitsCorner(d, junction(CORNERS[0]), ctx)).toBe(false);
  });

  test('without element paths there is no fit', async () => {
    const { ctx, detail, junction } = await setup();
    expect(fitsCorner(detail('detail-corner-cavity-butt'), junction(CORNERS[0]), { ...ctx, elementPaths: undefined })).toBe(false);
  });

  test('a missing detail or junction does not fit', async () => {
    const { ctx, detail, junction } = await setup();
    expect(fitsCorner(null, junction(CORNERS[0]), ctx)).toBe(false);
    expect(fitsCorner(detail('detail-corner-cavity-butt'), null, ctx)).toBe(false);
  });
});
