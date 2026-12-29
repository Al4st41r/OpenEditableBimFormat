/**
 * ifcGeoreference.js — georeferencing in IFC and in model.json's optional `georeference` block (spec/schema/model.schema.json).
 *
 * Reading (readGeoreference): IFC4 and IFC4X3 IfcMapConversion with its IfcProjectedCRS; IFC2X3 (or an IFC4 file without an
 * IfcMapConversion) the ePSet_MapConversion and ePSet_ProjectedCRS property sets on the IfcSite or IfcProject; and the
 * IfcSite reference latitude, longitude and elevation. The rules are shared with the Python importer (ifc_georeference).
 * Writing: georeferenceEntities (IfcProjectedCRS and IfcMapConversion) and siteReference (the IfcSite attributes).
 */

const SI_PREFIX = { EXA: 1e18, PETA: 1e15, TERA: 1e12, GIGA: 1e9, MEGA: 1e6, KILO: 1e3, HECTO: 1e2, DECA: 10,
  DECI: 1e-1, CENTI: 1e-2, MILLI: 1e-3, MICRO: 1e-6, NANO: 1e-9, PICO: 1e-12 };
const SI_LENGTH = new RegExp(`^(${Object.keys(SI_PREFIX).join('|')})?METRE$`);

const CRS_FIELDS = ['name', 'description', 'geodetic_datum', 'vertical_datum', 'map_projection', 'map_zone'];
const PSET_CRS = ['Name', 'Description', 'GeodeticDatum', 'VerticalDatum', 'MapProjection', 'MapZone'];

const round = (n, places) => { const k = 10 ** places; return Math.round(n * k) / k; };
const isRef = (v) => v && typeof v === 'object' && v.type === 'ref';
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const text = (v) => (typeof v === 'string' && v !== '' ? v : null);

/** Degrees, minutes, seconds and optional millionths of a second (IfcCompoundPlaneAngleMeasure) as signed decimal degrees. */
export function compoundToDegrees(list) {
  if (!Array.isArray(list)) return null;
  const parts = list.slice(0, 4).map(v => (typeof v === 'number' ? v : 0));
  if (!parts.length || !list.some(v => typeof v === 'number')) return null;
  const [d = 0, m = 0, s = 0, u = 0] = parts;
  const first = parts.find(v => v !== 0);
  const sign = first < 0 ? -1 : 1;
  return round(sign * (Math.abs(d) + Math.abs(m) / 60 + Math.abs(s) / 3600 + Math.abs(u) / 3.6e9), 9);
}

/** Signed decimal degrees as [deg, min, sec, millionths of a second], every non-zero part carrying the sign. */
export function degreesToCompound(deg) {
  const total = Math.round(Math.abs(deg) * 3.6e9);
  const sign = deg < 0 ? -1 : 1;
  const d = Math.floor(total / 3.6e9);
  let rest = total - d * 3.6e9;
  const m = Math.floor(rest / 6e7);
  rest -= m * 6e7;
  const s = Math.floor(rest / 1e6);
  const u = rest - s * 1e6;
  return [d, m, s, u].map(v => (v === 0 ? 0 : sign * v));
}

/** The name of a unit entity: IFCSIUNIT prefix and name ('MILLIMETRE'), IFCCONVERSIONBASEDUNIT its Name. */
function unitName(entities, e) {
  if (!e) return null;
  if (e.type === 'IFCSIUNIT') {
    const name = e.attrs[3]?.value;
    if (!name) return null;
    const prefix = e.attrs[2]?.value;
    return prefix ? `${prefix}${name}` : name;
  }
  if (e.type === 'IFCCONVERSIONBASEDUNIT') return text(e.attrs[2]);
  return null;
}

function labelUnit(label) {
  const up = label.toUpperCase();
  return SI_LENGTH.test(up) ? up : label;
}

/** { name: raw value } of the property set `psetName` on the IfcSite, else the IfcProject; a reference value is {ref}. */
function psetProps(entities, psetName) {
  const found = { IFCSITE: null, IFCPROJECT: null };
  for (const [, rel] of entities) {
    if (rel.type !== 'IFCRELDEFINESBYPROPERTIES') continue;
    const pset = isRef(rel.attrs[5]) ? entities.get(rel.attrs[5].id) : null;
    if (pset?.type !== 'IFCPROPERTYSET' || pset.attrs[2] !== psetName) continue;
    const owner = (Array.isArray(rel.attrs[4]) ? rel.attrs[4] : []).map(r => entities.get(r?.id)).find(
      o => o && (o.type === 'IFCSITE' || o.type === 'IFCPROJECT') && !found[o.type]);
    if (!owner) continue;
    const props = {};
    for (const ref of Array.isArray(pset.attrs[4]) ? pset.attrs[4] : []) {
      const p = isRef(ref) ? entities.get(ref.id) : null;
      if (!p || typeof p.attrs[0] !== 'string') continue;
      if (p.type === 'IFCPROPERTYSINGLEVALUE') props[p.attrs[0]] = p.attrs[2];
      else if (p.type === 'IFCPROPERTYREFERENCEVALUE') props[p.attrs[0]] = { ref: p.attrs[3] };
    }
    found[owner.type] = props;
  }
  return found.IFCSITE ?? found.IFCPROJECT;
}

/** The georeference block of an IFC file's parsed entities, or null. `unitScale` is metres per project length unit. */
export function readGeoreference(entities, unitScale = 1) {
  const u = unitScale > 0 ? unitScale : 1;
  let crs = null, conv = null, mapUnit;   // mapUnit: undefined = not given

  const fromEntities = () => {
    const found = [...entities.values()].filter(e => e.type === 'IFCMAPCONVERSION' || e.type === 'IFCMAPCONVERSIONSCALED')
      .map(e => ({ e, ctx: isRef(e.attrs[0]) ? entities.get(e.attrs[0].id) : null, target: isRef(e.attrs[1]) ? entities.get(e.attrs[1].id) : null }))
      .filter(c => c.ctx?.type === 'IFCGEOMETRICREPRESENTATIONCONTEXT' && c.target && /^IFC(PROJECTED|COORDINATEREFERENCESYSTEM|GEOGRAPHIC)/.test(c.target.type));
    if (!found.length) return false;
    const model = found.find(c => c.ctx.attrs[1] === 'Model' && c.ctx.attrs[2] === 3);
    const { e, target } = model ?? found[0];
    conv = { eastings: e.attrs[2], northings: e.attrs[3], orthogonal_height: e.attrs[4], x_axis_abscissa: e.attrs[5], x_axis_ordinate: e.attrs[6], scale: e.attrs[7] };
    crs = {};
    CRS_FIELDS.forEach((k, i) => { crs[k] = text(target.attrs[i]); });
    if (target.type === 'IFCPROJECTEDCRS') {
      crs.map_zone = text(target.attrs[5]);
      mapUnit = isRef(target.attrs[6]) ? unitName(entities, entities.get(target.attrs[6].id)) ?? undefined : undefined;
    }
    return true;
  };

  const fromPsets = () => {
    const c = psetProps(entities, 'ePSet_MapConversion');
    const p = psetProps(entities, 'ePSet_ProjectedCRS');
    if (!c && !p) return false;
    if (p) {
      crs = {};
      CRS_FIELDS.forEach((k, i) => { const v = p[PSET_CRS[i]]; crs[k] = typeof v === 'string' ? text(v) : null; });
      const mu = p.MapUnit;
      if (mu && typeof mu === 'object' && 'ref' in mu) mapUnit = unitName(entities, isRef(mu.ref) ? entities.get(mu.ref.id) : null) ?? undefined;
      else if (typeof mu === 'string' && mu) mapUnit = labelUnit(mu);
    }
    if (c && (num(c.Eastings) !== null || num(c.Northings) !== null)) {
      conv = { eastings: c.Eastings, northings: c.Northings, orthogonal_height: c.OrthogonalHeight, x_axis_abscissa: c.XAxisAbscissa, x_axis_ordinate: c.XAxisOrdinate, scale: c.Scale };
    }
    return true;
  };

  if (!fromEntities()) fromPsets();

  const out = {};
  if (crs && crs.name) {
    out.projected_crs = {};
    for (const k of CRS_FIELDS) if (crs[k]) out.projected_crs[k] = crs[k];
    out.projected_crs.map_unit = mapUnit ?? 'METRE';
  }
  if (conv) {
    const given = mapUnit !== undefined;
    const k = given ? 1 : u;   // no MapUnit: the map unit is the project unit, normalised to metres
    const scale = num(conv.scale) ?? 1;
    out.map_conversion = {
      eastings: round((num(conv.eastings) ?? 0) * k, 6),
      northings: round((num(conv.northings) ?? 0) * k, 6),
      orthogonal_height: round((num(conv.orthogonal_height) ?? 0) * k, 6),
      x_axis_abscissa: num(conv.x_axis_abscissa) ?? 1,
      x_axis_ordinate: num(conv.x_axis_ordinate) ?? 0,
      scale: round(given ? scale / u : scale, 12),
    };
  }

  const siteEntity = [...entities.values()].find(e => e.type === 'IFCSITE' && (Array.isArray(e.attrs[9]) || Array.isArray(e.attrs[10])));
  if (siteEntity) {
    const site = {};
    const lat = compoundToDegrees(siteEntity.attrs[9]);
    const lon = compoundToDegrees(siteEntity.attrs[10]);
    if (lat !== null) site.latitude_deg = lat;
    if (lon !== null) site.longitude_deg = lon;
    if (Object.keys(site).length) {
      const elevation = num(siteEntity.attrs[11]);
      if (elevation !== null) site.elevation_m = round(elevation * u, 6);
      out.site = site;
    }
  }
  return Object.keys(out).length ? out : null;
}

// ── writing ──────────────────────────────────────────────────────────────────

/** A STEP real, shortest form with a decimal point. */
function real(n) {
  const f = Number(Number(n).toFixed(12));
  if (!Number.isFinite(f) || f === 0) return '0.';
  let s = String(f);
  if (/e/i.test(s)) s = f.toFixed(12).replace(/0+$/, '');
  return s.includes('.') ? s : `${s}.`;
}

/** The prefix of an SI length unit name ('MILLI' for MILLIMETRE, null for METRE), or undefined when it is not one. */
export function siLengthParts(name) {
  const up = typeof name === 'string' ? name.toUpperCase() : '';
  const m = SI_LENGTH.exec(up);
  return m ? m[1] ?? null : undefined;
}

/**
 * Emits IFCPROJECTEDCRS and IFCMAPCONVERSION for `georef` (nothing without map_conversion, a named projected_crs and a non-zero x axis). `gen` supplies _id, _emit and
 * _ref; `ctxId` is the top-level 3D Model context. `quote` encodes a STEP string. Returns the map conversion id or null.
 */
export function georeferenceEntities(gen, ctxId, georef, quote) {
  const mc = georef?.map_conversion;
  if (!mc) return null;
  const crs = georef.projected_crs;
  if (!text(crs?.name)) {   // TargetCRS is mandatory, and a made-up name reads back as real
    console.warn('IFC export: georeference has a map_conversion but no projected_crs name; no IfcMapConversion is written');
    return null;
  }
  if ((mc.x_axis_abscissa ?? 1) === 0 && (mc.x_axis_ordinate ?? 0) === 0) {
    console.warn('IFC export: georeference map_conversion has a zero-length x axis; no IfcMapConversion is written');
    return null;
  }
  const str = (v) => (typeof v === 'string' && v ? `'${quote(v)}'` : '$');
  const prefix = siLengthParts(crs.map_unit ?? 'METRE');
  let unit = '$';
  if (prefix !== undefined) {
    unit = gen._ref(gen._emit(gen._id(), 'IFCSIUNIT', '*', '.LENGTHUNIT.', prefix ? `.${prefix}.` : '$', '.METRE.'));
  }
  const crsId = gen._emit(gen._id(), 'IFCPROJECTEDCRS', str(crs.name), str(crs.description), str(crs.geodetic_datum),
    str(crs.vertical_datum), str(crs.map_projection), str(crs.map_zone), unit);
  return gen._emit(gen._id(), 'IFCMAPCONVERSION', gen._ref(ctxId), gen._ref(crsId), real(mc.eastings), real(mc.northings),
    real(mc.orthogonal_height), real(mc.x_axis_abscissa ?? 1), real(mc.x_axis_ordinate ?? 0), real(mc.scale ?? 1));
}

/** The IfcSite attributes [RefLatitude, RefLongitude, RefElevation] as STEP text; '$' for each that is not set. */
export function siteReference(georef) {
  const site = georef?.site ?? {};
  const angle = (deg) => (typeof deg === 'number' ? `(${degreesToCompound(deg).join(',')})` : '$');
  return [angle(site.latitude_deg), angle(site.longitude_deg), typeof site.elevation_m === 'number' ? real(site.elevation_m) : '$'];
}
