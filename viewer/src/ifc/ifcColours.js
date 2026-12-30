/**
 * ifcColours.js — material colours from the surface styles of an IFC file (the browser half of the shared rule;
 * the Python importer, ifc-tools/src/oebf/ifc_importer.py, applies the same rule and fixtures/ifc/colours.json and
 * ifc-tools/tests/fixtures/buildingsmart/colours.json hold what both must give).
 *
 * 1. A material's own style: the first surface colour in an IfcMaterialDefinitionRepresentation's styled items.
 * 2. Otherwise the products' styles vote: each IfcProduct associated with the material (directly, or through its
 *    type) gives one vote for its colour; the most common colour wins, a tie goes to the colour seen first.
 *
 * The class tree (ifcClassTree.js) covers products only, so the few non-product subtype tests are by STEP name.
 */

import { isProduct } from './ifcClassTree.js';

const SHADING = new Set(['IFCSURFACESTYLESHADING', 'IFCSURFACESTYLERENDERING']);
const BOOLEAN = new Set(['IFCBOOLEANRESULT', 'IFCBOOLEANCLIPPINGRESULT']);

const isRef = (v) => v && typeof v === 'object' && v.type === 'ref';
const list = (v) => (Array.isArray(v) ? v : []);

const channel = (c) => Math.floor(Math.min(Math.max(c, 0), 1) * 255 + 0.5);
const hex2 = (n) => n.toString(16).padStart(2, '0');

/** The colour of an IfcStyledItem: {colour_hex, opacity?} or null. */
function surfaceColour(get, styled) {
  const seen = (style) => {
    if (!style) return null;
    if (style.type === 'IFCSURFACESTYLE') {
      for (const s of list(style.attrs[2]).map(get)) {
        if (s && SHADING.has(s.type)) return shading(s);
      }
    }
    return null;
  };
  const shading = (s) => {
    const c = get(s.attrs[0]);
    if (!c || c.type !== 'IFCCOLOURRGB') return null;
    const [r, g, b] = [c.attrs[1], c.attrs[2], c.attrs[3]];
    if (![r, g, b].every((n) => typeof n === 'number')) return null;
    const out = { colour_hex: `#${hex2(channel(r))}${hex2(channel(g))}${hex2(channel(b))}` };
    const t = s.attrs[1];
    if (typeof t === 'number' && t > 0) out.opacity = Math.round((1 - t) * 1000) / 1000;
    return out;
  };
  for (const entry of list(styled.attrs[1]).map(get)) {
    if (!entry) continue;
    if (entry.type === 'IFCPRESENTATIONSTYLEASSIGNMENT') {
      for (const inner of list(entry.attrs[0]).map(get)) { const c = seen(inner); if (c) return c; }
    } else {
      const c = seen(entry);
      if (c) return c;
    }
  }
  return null;
}

const key = (c) => `${c.colour_hex}|${c.opacity ?? ''}`;

/** Names of the materials a RelatingMaterial names, deduplicated, in order. */
function materialNames(get, rel) {
  const names = [];
  const walk = (e, depth = 0) => {
    if (!e || depth > 8) return;
    const A = e.attrs;
    switch (e.type) {
      case 'IFCMATERIAL': if (typeof A[0] === 'string' && A[0]) names.push(A[0]); break;
      case 'IFCMATERIALLAYERSETUSAGE': walk(get(A[0]), depth + 1); break;
      case 'IFCMATERIALLAYERSET': for (const l of list(A[0])) walk(get(l), depth + 1); break;
      case 'IFCMATERIALLAYER': walk(get(A[0]), depth + 1); break;
      case 'IFCMATERIALPROFILESETUSAGE':
      case 'IFCMATERIALPROFILESETUSAGETAPERING': walk(get(A[0]), depth + 1); break;
      case 'IFCMATERIALPROFILESET': for (const p of list(A[2])) walk(get(p), depth + 1); break;
      case 'IFCMATERIALPROFILE': walk(get(A[2]), depth + 1); break;
      case 'IFCMATERIALCONSTITUENTSET': for (const c of list(A[2])) walk(get(c), depth + 1); break;
      case 'IFCMATERIALCONSTITUENT': walk(get(A[2]), depth + 1); break;
      case 'IFCMATERIALLIST': for (const m of list(A[0])) walk(get(m), depth + 1); break;
      default: break;
    }
  };
  walk(rel);
  return [...new Set(names)];
}

/**
 * The colours products are drawn in, read once for the file: `colourOfProduct(id)` is as ifc_colours.product_colour,
 * {colour_hex, opacity?} of the product's body (else its type's), or null.
 *
 * @param {Map<number, {type:string, attrs:Array, id?:number}>} entities  the parsed STEP file
 */
export function colourIndex(entities) {
  const get = (ref) => (isRef(ref) ? entities.get(ref.id) ?? null : null);
  const ids = [...entities.keys()].sort((a, b) => a - b);
  for (const i of ids) entities.get(i).id = i;

  // styled items by the item they style
  const styledBy = new Map();
  for (const i of ids) {
    const e = entities.get(i);
    if (e.type === 'IFCSTYLEDITEM' && isRef(e.attrs[0])) {
      if (!styledBy.has(e.attrs[0].id)) styledBy.set(e.attrs[0].id, []);
      styledBy.get(e.attrs[0].id).push(e);
    }
  }
  const styleOf = (item) => {
    for (const s of styledBy.get(item.id) ?? []) { const c = surfaceColour(get, s); if (c) return c; }
    return null;
  };
  const itemColour = (item, depth = 0) => {
    if (!item || depth > 8) return null;
    const own = styleOf(item);
    if (own) return own;
    if (item.type === 'IFCMAPPEDITEM') return representationColour(get(get(item.attrs[0])?.attrs?.[1]), depth + 1);
    if (BOOLEAN.has(item.type)) return itemColour(get(item.attrs[1]), depth + 1);
    return null;
  };
  const representationColour = (rep, depth) => {
    for (const ref of list(rep?.attrs?.[3])) { const c = itemColour(get(ref), depth); if (c) return c; }
    return null;
  };

  const productColours = new Map();
  const typeColour = (type) => {
    for (const mref of list(type.attrs[6])) {
      const map = get(mref);
      const c = representationColour(get(map?.attrs?.[1]), 1);
      if (c) return c;
    }
    return null;
  };
  const typeOf = new Map();           // product id -> its type
  const typeProducts = new Map();     // type id -> products, in relationship order
  for (const i of ids) {
    const e = entities.get(i);
    if (e.type !== 'IFCRELDEFINESBYTYPE' || !isRef(e.attrs[5])) continue;
    const t = get(e.attrs[5]);
    for (const r of list(e.attrs[4])) {
      if (!isRef(r)) continue;
      if (!typeOf.has(r.id) && t) typeOf.set(r.id, { id: e.attrs[5].id, entity: t });
      if (!typeProducts.has(e.attrs[5].id)) typeProducts.set(e.attrs[5].id, []);
      typeProducts.get(e.attrs[5].id).push(r.id);
    }
  }
  const colourOfProduct = (pid) => {
    if (productColours.has(pid)) return productColours.get(pid);
    let colour = null;
    const p = entities.get(pid);
    const shape = get(p?.attrs?.[6]);
    const reps = list(shape?.attrs?.[2]).map(get).filter(Boolean);
    const body = reps.filter((r) => r.attrs[1] === 'Body');
    for (const rep of body.length ? body : reps) {
      colour = representationColour(rep, 1);
      if (colour) break;
    }
    if (!colour && typeOf.has(pid)) colour = typeColour(typeOf.get(pid).entity);
    productColours.set(pid, colour);
    return colour;
  };
  return { get, ids, typeProducts, colourOfProduct };
}

/**
 * @param {Map<number, {type:string, attrs:Array, id?:number}>} entities  the parsed STEP file
 * @param {string|null} schema  the file's FILE_SCHEMA
 * @param {ReturnType<typeof colourIndex>} [index]  the file's colour index, when the caller has one
 * @returns {Map<string, {colour_hex:string, opacity?:number, source:'material'|'products', products:number, other_colours:Object<string,number>}>}
 */
export function materialColours(entities, schema, index = colourIndex(entities)) {
  const { get, ids, typeProducts, colourOfProduct } = index;
  const result = new Map();

  // 1. the material's own style
  const named = (mat) => (mat && mat.type === 'IFCMATERIAL' && typeof mat.attrs[0] === 'string' ? mat.attrs[0] : null);
  for (const i of ids) {
    const e = entities.get(i);
    if (e.type !== 'IFCMATERIALDEFINITIONREPRESENTATION') continue;
    const name = named(get(e.attrs[3]));
    if (!name || result.has(name)) continue;
    let colour = null;
    for (const rref of list(e.attrs[2])) {
      for (const iref of list(get(rref)?.attrs?.[3])) {
        const item = get(iref);
        if (item?.type !== 'IFCSTYLEDITEM') continue;
        colour = surfaceColour(get, item);
        if (colour) break;
      }
      if (colour) break;
    }
    if (colour) result.set(name, { ...colour, source: 'material', products: 0, other_colours: {} });
  }

  // 2. the products' votes
  const associated = new Set();
  const rels = [];
  for (const i of ids) {
    const e = entities.get(i);
    if (e.type !== 'IFCRELASSOCIATESMATERIAL') continue;
    rels.push(e);
    for (const r of list(e.attrs[4])) if (isRef(r) && !typeProducts.has(r.id)) associated.add(r.id);
  }
  const votes = new Map();   // name -> Map(key -> {colour, n})
  for (const rel of rels) {
    const names = materialNames(get, get(rel.attrs[5])).filter((n) => !result.has(n) || result.get(n).source !== 'material');
    if (!names.length) continue;
    const voters = [];
    for (const r of list(rel.attrs[4])) {
      if (!isRef(r)) continue;
      if (typeProducts.has(r.id)) { for (const pid of typeProducts.get(r.id)) if (!associated.has(pid)) voters.push(pid); }
      else voters.push(r.id);
    }
    for (const pid of voters) {
      const p = entities.get(pid);
      if (!p || !isProduct(p.type, schema)) continue;
      const colour = colourOfProduct(pid);
      if (!colour) continue;
      for (const name of names) {
        if (!votes.has(name)) votes.set(name, new Map());
        const v = votes.get(name);
        const k = key(colour);
        if (!v.has(k)) v.set(k, { colour, n: 0 });
        v.get(k).n += 1;
      }
    }
  }
  for (const [name, v] of votes) {
    if (result.has(name)) continue;
    let best = null;
    let total = 0;
    for (const entry of v.values()) { total += entry.n; if (!best || entry.n > best.n) best = entry; }
    const other = {};
    for (const entry of v.values()) if (entry !== best) other[entry.colour.colour_hex] = (other[entry.colour.colour_hex] ?? 0) + entry.n;
    result.set(name, { ...best.colour, source: 'products', products: total, other_colours: other });
  }
  return result;
}
