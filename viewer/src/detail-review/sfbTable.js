/**
 * CI/SfB Table 1 (Elements), the 1976 edition, as transcribed on Wikipedia's CI/SfB page
 * (checked 2026-12-12, #168). Only the titled codes are listed; untitled codes such as (12) are vacant.
 * A group is written with a dash, for example (5-). See docs/sfb-codes.md.
 */
export const SFB_TABLE_1 = {
  '(1-)': 'Ground, substructure',
  '(11)': 'Ground', '(13)': 'Floor beds', '(16)': 'Retaining walls, foundations', '(17)': 'Pile foundations',
  '(18)': 'Other substructure elements', '(19)': 'Parts of elements (11) to (18)',
  '(2-)': 'Primary elements, carcass',
  '(21)': 'Walls, external walls', '(22)': 'Internal walls, partitions', '(23)': 'Floors, galleries',
  '(24)': 'Stairs, ramps', '(27)': 'Roofs', '(28)': 'Building frames, other primary elements',
  '(29)': 'Parts of elements (21) to (28)',
  '(3-)': 'Secondary elements, completion',
  '(31)': 'Secondary elements to external walls; external doors, windows',
  '(32)': 'Secondary elements to internal walls; internal doors', '(33)': 'Secondary elements to floors',
  '(34)': 'Secondary elements to stairs', '(35)': 'Suspended ceilings',
  '(37)': 'Secondary elements to roofs; rooflights, etc.', '(38)': 'Other secondary elements',
  '(39)': 'Parts of elements (31) to (38)',
  '(4-)': 'Finishes',
  '(41)': 'Wall finishes, external', '(42)': 'Wall finishes, internal', '(43)': 'Floor finishes',
  '(44)': 'Stair finishes', '(45)': 'Ceiling finishes', '(47)': 'Roof finishes',
  '(48)': 'Other finishes to structure', '(49)': 'Parts of elements (41) to (48)',
  '(5-)': 'Services, mainly piped and ducted',
  '(52)': 'Waste disposal, drainage', '(53)': 'Liquids supply', '(54)': 'Gases supply', '(55)': 'Space cooling',
  '(56)': 'Space heating', '(57)': 'Air conditioning, ventilation', '(58)': 'Other piped, ducted services',
  '(59)': 'Parts of elements (51) to (58)',
  '(6-)': 'Services, mainly electrical',
  '(61)': 'Electrical supply', '(62)': 'Power', '(63)': 'Lighting', '(64)': 'Communications', '(66)': 'Transport',
  '(68)': 'Security, control, other services', '(69)': 'Parts of elements (61) to (68)',
  '(7-)': 'Fittings',
  '(71)': 'Circulation fittings', '(72)': 'Rest, work fittings', '(73)': 'Culinary fittings',
  '(74)': 'Sanitary, hygiene fittings', '(75)': 'Cleaning, maintenance fittings', '(76)': 'Storage, screening fittings',
  '(77)': 'Special activity fittings', '(78)': 'Other fittings', '(79)': 'Parts of elements (71) to (78)',
  '(8-)': 'Loose furniture, equipment',
  '(81)': 'Circulation loose equipment', '(82)': 'Rest, work loose equipment', '(83)': 'Culinary loose equipment',
  '(84)': 'Sanitary, hygiene loose equipment', '(85)': 'Cleaning, maintenance loose equipment',
  '(86)': 'Storage, screening loose equipment', '(87)': 'Special activity loose equipment',
  '(88)': 'Other loose equipment', '(89)': 'Parts of elements (81) to (88)',
  '(9-)': 'External, other elements',
  '(90)': 'External works', '(98)': 'Other elements', '(99)': 'Parts of elements (91) to (98)',
};

/** The Table 1 title for a code, or null when the code is vacant or not a Table 1 code. */
export function sfbTitle(code) {
  return SFB_TABLE_1[code] ?? null;
}
