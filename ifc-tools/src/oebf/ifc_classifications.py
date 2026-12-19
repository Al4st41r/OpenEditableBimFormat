"""IFC classification references kept as `classifications` lists (#322).

Rules: docs/plans/2026-12-19-ifc-classifications.md. An item is {system, identification, name, uri}, each a non-empty
string and at least one present."""
import ifcopenshell.util.element as ifc_element

_FIELDS = ("system", "identification", "name", "uri")
_SITE_CLASSES = ("IfcSite",)
_BUILDING_CLASSES = ("IfcBuilding", "IfcFacility", "IfcFacilityPart")


def _text(value):
    return value if isinstance(value, str) and value != "" else None


def _attr(entity, index):
    try:
        return entity[index]
    except Exception:
        return None


def _system_name(source) -> str | None:
    """Name of the IfcClassification reached through the parent references (at most 10 hops)."""
    hops = 0
    while source is not None and hops <= 10:
        if source.is_a("IfcClassification"):
            return _text(_attr(source, 3))
        source = _attr(source, 3) if source.is_a("IfcClassificationReference") else None
        hops += 1
    return None


def _item(relating) -> dict | None:
    if relating is None:
        return None
    if relating.is_a("IfcClassificationReference"):
        item = {"system": _system_name(_attr(relating, 3)), "identification": _text(_attr(relating, 1)),
                "name": _text(_attr(relating, 2)), "uri": _text(_attr(relating, 0))}
    elif relating.is_a("IfcClassification"):
        item = {"system": _text(_attr(relating, 3)), "uri": _text(_attr(relating, 5))}
    else:
        return None
    item = {k: item[k] for k in _FIELDS if item.get(k)}
    return item or None


def _own(entity) -> list:
    rels = [r for r in (getattr(entity, "HasAssociations", None) or []) if r.is_a("IfcRelAssociatesClassification")]
    rels.sort(key=lambda r: r.id())
    return [i for i in (_item(r.RelatingClassification) for r in rels) if i]


def _dedupe(items) -> list:
    out = []
    for item in items:
        if item not in out:
            out.append(item)
    return out


def classifications(entity, with_type=True) -> list:
    """The entity's classification items, then its type object's, without repeats."""
    items = _own(entity)
    if with_type:
        try:
            type_object = ifc_element.get_type(entity)
        except Exception:
            type_object = None
        if type_object is not None:
            items += _own(type_object)
    return _dedupe(items)


def storey_classifications(storey) -> list:
    return classifications(storey, with_type=False)


def _joined(model, class_names) -> list:
    found = {}
    for name in class_names:
        try:
            found.update({e.id(): e for e in model.by_type(name)})
        except Exception:   # the schema has no such class
            continue
    return _dedupe(i for _, e in sorted(found.items()) for i in classifications(e, with_type=False))


def site_classifications(model) -> list:
    return _joined(model, _SITE_CLASSES)


def building_classifications(model) -> list:
    return _joined(model, _BUILDING_CLASSES)


# ----- export -----

def _key(item) -> tuple:
    return tuple(item.get(f) for f in _FIELDS)


def clean_items(value) -> list:
    """The valid items of a bundle's `classifications` value: objects with at least one non-empty string field."""
    out = []
    for item in value if isinstance(value, list) else []:
        if isinstance(item, dict):
            item = {f: item[f] for f in _FIELDS if _text(item.get(f))}
            if item:
                out.append(item)
    return out


def write_classifications(ifc, carriers) -> None:
    """Write IfcClassification, IfcClassificationReference and IfcRelAssociatesClassification for `carriers`, a list
    of (IFC object, items) in the order written. One system per distinct name, one reference and one relationship per
    distinct item, in order of first appearance. Nothing is written when no carrier has an item."""
    import ifcopenshell.guid
    systems, refs, carried = {}, {}, {}
    for entity, items in carriers:
        for item in clean_items(items):
            key = _key(item)
            if key not in refs:
                system = item.get("system")
                if system and system not in systems:
                    systems[system] = ifc.create_entity("IfcClassification", Name=system)
                refs[key] = ifc.create_entity(
                    "IfcClassificationReference", Location=item.get("uri"), Identification=item.get("identification"),
                    Name=item.get("name"), ReferencedSource=systems.get(system))
                carried[key] = []
            if entity not in carried[key]:
                carried[key].append(entity)
    for key, ref in refs.items():
        ifc.create_entity("IfcRelAssociatesClassification", GlobalId=ifcopenshell.guid.new(),
                          RelatedObjects=carried[key], RelatingClassification=ref)
