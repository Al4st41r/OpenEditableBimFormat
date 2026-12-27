import { describe, test, expect } from 'vitest';
import { staleNotice } from './staleNotice.js';
import { drawnFor } from '../editor/aiRules.js';
import { loadDetailContext, markChecked } from './detailStore.js';
import { makeMemoryAdapter, readExample, thickerProfiles } from './testUtils.js';

const corner = () => readExample('details/detail-corner-cavity-butt.json');
const context = async () => loadDetailContext(await makeMemoryAdapter());

describe('staleNotice', () => {
  test('nothing for a detail that matches its profiles', async () => {
    const { profiles } = await context();
    expect(staleNotice(corner(), profiles)).toBeNull();
    expect(staleNotice(null, profiles)).toBeNull();
  });

  test('a line for each stale member and region', async () => {
    const { profiles } = await context();
    const d = corner();
    d.geometry.regions[0].stands_for = { profile_id: 'profile-cavity-250', layer: 2, drawn_for: drawnFor(profiles['profile-cavity-250']) };
    const change = 'was 290 mm wide (102, 75, 100, 13); now 315 mm (102, 100, 100, 13)';
    expect(staleNotice(d, thickerProfiles(profiles)).lines).toEqual([
      `through-wall: profile-cavity-250 ${change}`,
      `butting-wall: profile-cavity-250 ${change}`,
      `region 0 (mat-brick-common), layer 2 of profile-cavity-250: ${change}`,
    ]);
    expect(staleNotice(markChecked(d, thickerProfiles(profiles)), thickerProfiles(profiles))).toBeNull();
  });

  test('a line for the loose ends of a member without a record', async () => {
    const { profiles } = await context();
    const d = corner();
    for (const m of d.members) delete m.drawn_for;
    expect(staleNotice(d, profiles)).toBeNull();
    expect(staleNotice(d, thickerProfiles(profiles)).lines[1])
      .toBe('butting-wall: layer 1 near end is 25 mm from the nearest layer face (profile-cavity-250)');
  });
});
