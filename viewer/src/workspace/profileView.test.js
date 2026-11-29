import { describe, it, expect } from 'vitest';
import { profileViewHtml, detailsUsingProfile } from './profileView.js';

const profile = {
  description: 'Cavity <wall>', width: 0.29,
  assembly: [{ name: 'Brick', function: 'finish', material_id: 'mat-brick', thickness: 0.102 }, { layer: 2, material_id: 'mat-x', thickness: 0.075 }],
};
const materials = { 'mat-brick': { name: 'Common Brick', colour_hex: '#a0522d' } };

describe('profileViewHtml', () => {
  it('lists the layers with their materials and thicknesses, escaped, and offers the profile editor', () => {
    const html = profileViewHtml('profile-cavity', profile, { materials, usedBy: ['detail-a'] });
    expect(html).toContain('Cavity &lt;wall&gt;');
    expect(html).toContain('Width 290 mm');
    expect(html).toContain('Common Brick');
    expect(html).toContain('102 mm');
    expect(html).toContain('Layer 2');
    expect(html).toContain('mat-x');
    expect(html).toContain('<code>detail-a</code>');
    expect(html).toContain('data-profile="profile-cavity"');
    expect(html).toContain('Edit profile');
  });
  it('says when the profile could not be read or no detail uses it', () => {
    expect(profileViewHtml('p', undefined)).toContain('could not be read');
    expect(profileViewHtml('p', { assembly: [] })).toContain('No detail in this bundle uses this profile');
  });
});

describe('detailsUsingProfile', () => {
  it('finds the details whose members use the profile', () => {
    const details = [{ id: 'b', members: [{ profile_id: 'p' }] }, { id: 'a', members: [{ profile_id: 'p' }, { profile_id: 'q' }] }, { id: 'c' }];
    expect(detailsUsingProfile('p', details)).toEqual(['a', 'b']);
    expect(detailsUsingProfile('z', details)).toEqual([]);
  });
});
