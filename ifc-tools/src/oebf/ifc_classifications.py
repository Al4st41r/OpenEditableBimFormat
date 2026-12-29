"""IFC classification references kept as `classifications` lists (#322, #354).

Rules: docs/plans/2026-12-19-ifc-classifications.md, amended by docs/plans/2026-12-29-ifc-classifications-354.md. An
item is {system, system_source, system_edition, system_edition_date, system_uri, identification, name, uri}, each a
non-empty string and at least one present; the system_ fields only with system."""
from contextlib import contextmanager
from contextvars import ContextVar

import ifcopenshell
import ifcopenshell.util.element as ifc_element

_SYSTEM_FIELDS = ("system", "system_source", "system_edition", "system_edition_date", "system_uri")
_FIELDS = _SYSTEM_FIELDS + ("identification", "name", "uri")


def _text(value):
    return value if isinstance(value, str) and value != "" else None


def _attr(entity, index):
    try:
        return entity[index]
    except Exception:
        return None


def _date(value):
    """EditionDate: the IFC4 string as it stands, an IFC2X3 IfcCalendarDate as YYYY-MM-DD."""
    if isinstance(value, ifcopenshell.entity_instance) and value.is_a("IfcCalendarDate"):
        day, month, year = (_attr(value, i) for i in range(3))
        return f"{year:04d}-{month:02d}-{day:02d}" if day and month and year else None
    return _text(value)


def _system_fields(classification) -> dict:
    """The system_ fields of an item from its IfcClassification; {} when it has no name."""
    name = _text(_attr(classification, 3))
    if not name:
        return {}
    return {"system": name, "system_source": _text(_attr(classification, 0)),
            "system_edition": _text(_attr(classification, 1)), "system_edition_date": _date(_attr(classification, 2)),
            "system_uri": _text(_attr(classification, 5))}   # IFC2X3 has no attribute 5


def _system(source) -> dict:
    """The system of the IfcClassification reached through the parent references (at most 10 hops)."""
    hops = 0
    while source is not None and hops <= 10:
        if source.is_a("IfcClassification"):
            return _system_fields(source)
        source = _attr(source, 3) if source.is_a("IfcClassificationReference") else None
        hops += 1
    return {}


def _item(relating) -> dict | None:
    if relating is None:
        return None
    if relating.is_a("IfcClassificationReference"):
        item = {**_system(_attr(relating, 3)), "identification": _text(_attr(relating, 1)),
                "name": _text(_attr(relating, 2)), "uri": _text(_attr(relating, 0))}
    elif relating.is_a("IfcClassification"):
        item = {**_system_fields(relating), "uri": _text(_attr(relating, 5))}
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


def _by_type(model, class_name) -> list:
    try:
        return model.by_type(class_name)
    except Exception:   # the schema has no such class
        return []


def material_classifications(model) -> dict:
    """{IfcMaterial STEP id: items} from the three relationships that classify a material, merged in ascending STEP
    id of the relationship (#354)."""
    found = []   # (relationship id, materials, relating classifications)
    for rel in _by_type(model, "IfcExternalReferenceRelationship"):
        relating = _attr(rel, 2)
        if relating is not None and relating.is_a("IfcClassificationReference"):
            found.append((rel.id(), _attr(rel, 3) or (), [relating]))
    for rel in _by_type(model, "IfcMaterialClassificationRelationship"):
        found.append((rel.id(), [_attr(rel, 1)], _attr(rel, 0) or ()))
    for rel in _by_type(model, "IfcRelAssociatesClassification"):
        found.append((rel.id(), _attr(rel, 4) or (), [_attr(rel, 5)]))
    out = {}
    for _, materials, relatings in sorted(found, key=lambda f: f[0]):
        materials = [m for m in materials if m is not None and m.is_a("IfcMaterial")]
        if not materials:
            continue
        items = [i for i in (_item(r) for r in relatings) if i]
        for material in materials:
            out[material.id()] = _dedupe(out.get(material.id(), []) + items)
    return {mid: items for mid, items in out.items() if items}


def union(mine, theirs) -> list:
    """`mine`, then the items of `theirs` it does not hold (a merge of two bundles)."""
    return _dedupe(list(mine or []) + list(theirs or []))


# ----- export -----

def _key(item) -> tuple:
    return tuple(item.get(f) for f in _FIELDS)


def clean_items(value) -> list:
    """The valid items of a bundle's `classifications` value: objects with at least one non-empty string field;
    system_ fields without system are dropped."""
    out = []
    for item in value if isinstance(value, list) else []:
        if isinstance(item, dict):
            fields = _FIELDS if _text(item.get("system")) else _FIELDS[len(_SYSTEM_FIELDS):]
            item = {f: item[f] for f in fields if _text(item.get(f))}
            if item:
                out.append(item)
    return out


_WRITTEN = ContextVar("oebf_written_materials", default=None)   # {material id: [IfcMaterial]} of the running export


@contextmanager
def recording_materials():
    """Record the IfcMaterials written inside (`note_material`); also used as a decorator. Dropped on leaving."""
    token = _WRITTEN.set({})
    try:
        yield
    finally:
        _WRITTEN.reset(token)


def note_material(material_id, entity):
    """Record the IfcMaterial written for a library material. Returns the entity."""
    written = _WRITTEN.get()
    if written is not None:
        written.setdefault(material_id, []).append(entity)
    return entity


def written_materials() -> dict:
    return _WRITTEN.get() or {}


def _merged_order(lists) -> list:
    """The items of all the lists, each once, keeping every list's own order where the lists agree: an importer reads
    a material's items in the order of their relationships (#354)."""
    out, rest = [], [list(items) for items in lists if items]
    while rest:
        first = next((r[0] for r in rest if all(r[0] not in o[1:] for o in rest)), rest[0][0])
        out.append(first)
        rest = [r for r in ([i for i in items if i != first] for items in rest) if r]
    return out


def write_classifications(ifc, carriers, materials=()) -> None:
    """Write the classifications of `carriers`, a list of (IFC object, items) in the order written, and of
    `materials`, a list of (IfcMaterials, items). One IfcClassification per distinct set of system fields, one
    IfcClassificationReference per distinct item, then one IfcRelAssociatesClassification per item for the objects
    and one IfcExternalReferenceRelationship per item for the materials (`_merged_order`). Nothing is written when there is no
    item."""
    import ifcopenshell.guid
    systems, refs, carried, classified = {}, {}, {}, {}

    def reference(item):
        key = _key(item)
        if key not in refs:
            system = _key(item)[:len(_SYSTEM_FIELDS)]
            if system[0] and system not in systems:
                name, source, edition, date, uri = system
                classification = ifc.create_entity("IfcClassification", Source=source, Edition=edition,
                                                   EditionDate=date, Name=name)
                classification[5] = uri   # IFC4 Location, IFC4.3 Specification
                systems[system] = classification
            refs[key] = ifc.create_entity(
                "IfcClassificationReference", Location=item.get("uri"), Identification=item.get("identification"),
                Name=item.get("name"), ReferencedSource=systems.get(system))
        return key

    for entity, items in carriers:
        for item in clean_items(items):
            found = carried.setdefault(reference(item), [])
            if entity not in found:
                found.append(entity)
    lists = []   # each material's items, in its order
    for entities, items in materials:
        lists.append(_dedupe(clean_items(items)))
        for item in lists[-1]:
            found = classified.setdefault(_key(item), [])
            found.extend(e for e in entities if e not in found)
    material_order = [reference(item) for item in _merged_order(lists)]
    for key, entities in carried.items():
        ifc.create_entity("IfcRelAssociatesClassification", GlobalId=ifcopenshell.guid.new(),
                          RelatedObjects=entities, RelatingClassification=refs[key])
    for key in material_order:
        ifc.create_entity("IfcExternalReferenceRelationship", RelatingReference=refs[key],
                          RelatedResourceObjects=classified[key])
