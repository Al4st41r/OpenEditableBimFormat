"""Material colours from the surface styles of an IFC file.

The browser importer (viewer/src/ifc/ifcColours.js) applies the same rule; fixtures/ifc/colours.json and
tests/fixtures/buildingsmart/colours.json are the shared expectations.

1. A material's own style: the first surface colour in its IfcMaterialDefinitionRepresentation (source "material").
2. Else the colour most products that use the material are drawn in (source "products"). A product without a material
   association of its own uses its type's. A tie goes to the colour seen first, in file order.
3. Else the material has no colour and the caller keeps its grey.
"""

from collections import Counter

MAX_DEPTH = 8


def _surface_colour(styled_item):
    """The first surface colour of an IfcStyledItem as (colour_hex, opacity or None), or None."""
    for style in styled_item.Styles or ():
        if style.is_a("IfcPresentationStyleAssignment"):
            candidates = style.Styles or ()
        else:
            candidates = (style,)
        for surface in candidates:
            if not surface.is_a("IfcSurfaceStyle"):
                continue
            shading = next((s for s in surface.Styles or () if s.is_a("IfcSurfaceStyleShading")), None)
            if shading is None:
                continue
            rgb = shading.SurfaceColour
            if rgb is None or not rgb.is_a("IfcColourRgb"):
                continue
            hex_ = "#" + "".join(f"{int(min(max(float(c), 0.0), 1.0) * 255 + 0.5):02x}" for c in (rgb.Red, rgb.Green, rgb.Blue))
            transparency = shading[1] if len(shading) > 1 else None
            opacity = None
            if isinstance(transparency, (int, float)) and not isinstance(transparency, bool) and transparency > 0:
                opacity = round(1 - transparency, 3)
            return hex_, opacity
    return None


def _item_colour(model, item, depth=0):
    if item is None or depth > MAX_DEPTH:
        return None
    for styled in sorted((e for e in model.get_inverse(item) if e.is_a("IfcStyledItem")), key=lambda e: e.id()):
        found = _surface_colour(styled)
        if found:
            return found
    if item.is_a("IfcMappedItem"):
        source = item.MappingSource
        return _items_colour(model, source.MappedRepresentation.Items if source and source.MappedRepresentation else (), depth + 1)
    if item.is_a("IfcBooleanResult"):   # includes IfcBooleanClippingResult
        return _item_colour(model, item.FirstOperand, depth + 1)
    return None


def _items_colour(model, items, depth=0):
    for item in items or ():
        found = _item_colour(model, item, depth)
        if found:
            return found
    return None


def _product_colour(model, product, type_of):
    shape = getattr(product, "Representation", None)
    reps = list(shape.Representations or ()) if shape is not None else []
    body = [r for r in reps if r.RepresentationIdentifier == "Body"] or reps
    for rep in body:
        found = _items_colour(model, rep.Items)
        if found:
            return found
    typ = type_of.get(product.id())
    if typ is not None:
        for rmap in getattr(typ, "RepresentationMaps", None) or ():
            rep = rmap.MappedRepresentation
            found = _items_colour(model, rep.Items if rep is not None else ())
            if found:
                return found
    return None


def product_colour(product):
    """(colour_hex, opacity or None) the product's body (else its type's) is drawn in, or None (#328: the colour of a
    body kept as a mesh when the product names no material)."""
    try:
        import ifcopenshell.util.element
        typ = ifcopenshell.util.element.get_type(product)
    except Exception:
        typ = None
    return _product_colour(product.file, product, {product.id(): typ} if typ is not None else {})


def _names(material):
    """The names of the materials an IfcRelAssociatesMaterial's RelatingMaterial names, in order."""
    if material is None:
        return []
    if material.is_a("IfcMaterial"):
        return [material.Name]
    if material.is_a("IfcMaterialLayerSetUsage"):
        return _names(material.ForLayerSet)
    if material.is_a("IfcMaterialLayerSet"):
        return [n for layer in material.MaterialLayers or () for n in _names(layer.Material)]
    if material.is_a("IfcMaterialLayer"):
        return _names(material.Material)
    if material.is_a("IfcMaterialProfileSetUsage"):   # and ...Connected
        return _names(material.ForProfileSet)
    if material.is_a("IfcMaterialProfileSet"):
        return [n for p in material.MaterialProfiles or () for n in _names(p.Material)]
    if material.is_a("IfcMaterialProfile"):
        return _names(material.Material)
    if material.is_a("IfcMaterialConstituentSet"):
        return [n for c in material.MaterialConstituents or () for n in _names(c.Material)]
    if material.is_a("IfcMaterialConstituent"):
        return _names(material.Material)
    if material.is_a("IfcMaterialList"):
        return [n for m in material.Materials or () for n in _names(m)]
    return []


def _entry(colour):
    out = {"colour_hex": colour[0]}
    if colour[1] is not None:
        out["opacity"] = colour[1]
    return out


def material_colours(model) -> dict:
    """{material name: {colour_hex, opacity?, source, products, other_colours}} for each material that got a colour."""
    result = {}
    # 1. the material's own style
    for mdr in sorted(model.by_type("IfcMaterialDefinitionRepresentation"), key=lambda e: e.id()):
        material = mdr.RepresentedMaterial
        name = material.Name if material is not None else None
        if not name or name in result:
            continue
        for rep in mdr.Representations or ():
            found = _items_colour_styled(rep)
            if found:
                result[name] = {**_entry(found), "source": "material", "products": 0, "other_colours": {}}
                break
    # 2. the products' styles, by vote
    type_of, typed = {}, {}
    for rel in sorted(model.by_type("IfcRelDefinesByType"), key=lambda e: e.id()):
        for obj in rel.RelatedObjects or ():
            type_of.setdefault(obj.id(), rel.RelatingType)
            typed.setdefault(rel.RelatingType.id(), []).append(obj)
    rels = sorted(model.by_type("IfcRelAssociatesMaterial"), key=lambda e: e.id())
    own = {obj.id() for rel in rels for obj in rel.RelatedObjects or () if obj.is_a("IfcProduct")}
    colours, seen = {}, {}   # product id -> colour or None; (product id, name) voted already
    votes = {}
    def vote(product, names):
        pid = product.id()
        if pid not in colours:
            colours[pid] = _product_colour(model, product, type_of)
        if colours[pid] is None:
            return
        for name in names:
            if not name or name in result or (pid, name) in seen:
                continue
            seen[(pid, name)] = True
            votes.setdefault(name, Counter())[colours[pid]] += 1
    for rel in rels:
        names = list(dict.fromkeys(n for n in _names(rel.RelatingMaterial) if n))
        for obj in rel.RelatedObjects or ():
            if obj.is_a("IfcProduct"):
                vote(obj, names)
            elif obj.is_a("IfcTypeProduct"):
                for product in typed.get(obj.id(), ()):
                    if product.is_a("IfcProduct") and product.id() not in own:
                        vote(product, names)
    for name, counter in votes.items():
        best = max(counter.items(), key=lambda kv: kv[1])[0]   # max keeps the first of equals: the colour seen first
        result[name] = {**_entry(best), "source": "products", "products": sum(counter.values()),
                        "other_colours": _others(counter, best)}
    return result


def _others(counter, best):
    out = {}
    for key, n in counter.items():
        if key != best:
            out[key[0]] = out.get(key[0], 0) + n
    return out


def _items_colour_styled(rep):
    """The first surface colour among the IfcStyledItems in the Items of an IfcStyledRepresentation."""
    for item in rep.Items or ():
        if item.is_a("IfcStyledItem"):
            found = _surface_colour(item)
            if found:
                return found
    return None
