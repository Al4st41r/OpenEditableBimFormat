"""IFC Description, ObjectType, Tag and type name kept as reserved properties (#323).

Rules: docs/plans/2026-12-19-ifc-attributes.md. The keys are not property sets: they never get an entry in
ifc/mapping.json, and the exporters write them back as attributes and type objects, not into property sets."""
import ifcopenshell.guid
import ifcopenshell.ifcopenshell_wrapper as wrapper
import ifcopenshell.util.element as ifc_element

DESCRIPTION, OBJECT_TYPE, TAG, TYPE_NAME = "ifc_description", "ifc_object_type", "ifc_tag", "ifc_type_name"
LONG_NAME = "ifc_long_name"   # the LongName of an IFC group or system (#325)
KEYS = (DESCRIPTION, OBJECT_TYPE, TAG, TYPE_NAME, LONG_NAME)


def _text(value):
    return value if isinstance(value, str) and value != "" else None


def _attr(entity, name):
    try:
        return getattr(entity, name, None)
    except Exception:
        return None


def type_name(entity) -> str | None:
    try:
        type_object = ifc_element.get_type(entity)
    except Exception:
        type_object = None
    return _text(_attr(type_object, "Name")) if type_object is not None else None


def long_name(entity) -> str | None:
    """LongName (IFC4 IfcZone, IfcDistributionSystem, IfcBuildingSystem, IfcBuiltSystem) when not empty (#325)."""
    return _text(_attr(entity, "LongName")) if has_attribute(entity, "LongName") else None


def attributes(entity, space=False) -> dict:
    """The reserved keys for an IFC object, each a non-empty string. A space gets no `ifc_description` (its
    Description is already its `description`, #302) and no `ifc_tag` (IfcSpace has no Tag)."""
    if entity is None:
        return {}
    out = {}
    if not space:
        out[DESCRIPTION] = _text(_attr(entity, "Description"))
    out[OBJECT_TYPE] = _text(_attr(entity, "ObjectType"))
    if not space and entity.is_a("IfcElement"):
        out[TAG] = _text(_attr(entity, "Tag"))
    out[TYPE_NAME] = type_name(entity)
    return {k: v for k, v in out.items() if v is not None}


# ----- export -----

def _declaration(schema, name):
    try:
        return wrapper.schema_by_name(schema).declaration_by_name(name)
    except Exception:
        return None


def enum_values(schema, ifc_class, attribute):
    """The values of the enumeration an attribute of an IFC class takes in `schema`, or None."""
    decl = _declaration(schema, ifc_class)
    decl = decl.as_entity() if decl is not None else None
    if decl is None:
        return None
    for a in decl.all_attributes():
        if a.name() == attribute:
            kind = a.type_of_attribute()
            while hasattr(kind, "declared_type") and not hasattr(kind, "enumeration_items"):
                kind = kind.declared_type()
            return list(kind.enumeration_items()) if hasattr(kind, "enumeration_items") else None
    return None


def product_class(schema, ifc_class) -> str | None:
    """The canonical name of `ifc_class` when it is a concrete subtype of IfcProduct in `schema`, else None."""
    decl = _declaration(schema, ifc_class) if isinstance(ifc_class, str) else None
    decl = decl.as_entity() if decl is not None else None
    if decl is None or decl.is_abstract() or not _is_subtype(decl, "IfcProduct"):
        return None
    return decl.name()


def has_attribute(entity, name) -> bool:
    try:
        return any(a.name() == name for a in entity.wrapped_data.declaration().as_entity().all_attributes())
    except Exception:
        return False


def type_class(schema: str, ifc_class: str) -> str | None:
    """The type class of an IFC product class: its own <Class>Type, else its nearest supertype's
    (IfcWallStandardCase -> IfcWallType). Abstract type classes do not count, so IFC4 IfcOpeningElement has none."""
    decl = _declaration(schema, ifc_class)
    decl = decl.as_entity() if decl is not None else None
    while decl is not None:
        found = _declaration(schema, f"{decl.name()}Type")
        found = found.as_entity() if found is not None else None
        if found is not None and not found.is_abstract() and _is_subtype(found, "IfcTypeObject"):
            return found.name()
        decl = decl.supertype()
    return None


def _is_subtype(decl, name) -> bool:
    while decl is not None:
        if decl.name() == name:
            return True
        decl = decl.supertype()
    return False


def _as_text(value) -> str:
    return value if isinstance(value, str) else str(value)


def apply(ifc, entity, properties: dict, pending: list, space=False) -> dict:
    """Take the reserved keys out of `properties`, set them on `entity` as attributes and add (entity, type class,
    name) to `pending` for write_types. Returns the remaining properties; `ifc_tag` stays when the class has no Tag
    and `ifc_type_name` when it has no type class, so nothing is lost. A space's `description` is written by the
    caller; its `ifc_description` wins here. `ifc_long_name` (#325) is written as LongName where the class has one
    and it is not a space (a space's LongName is its number)."""
    if not properties or not any(k in properties for k in KEYS):
        return properties
    rest = dict(properties)
    for key, attr in ((DESCRIPTION, "Description"), (OBJECT_TYPE, "ObjectType"), (TAG, "Tag"), (LONG_NAME, "LongName")):
        if key not in rest or (key == LONG_NAME and (space or entity.is_a("IfcSpace"))):
            continue
        if not has_attribute(entity, attr):
            continue   # IfcSpace has no Tag: the key stays in OEBF_Properties
        value = rest.pop(key)
        if value is not None and value != "":
            setattr(entity, attr, _as_text(value))
    if TYPE_NAME in rest:
        cls = type_class(ifc.schema, entity.is_a())
        if cls is not None:
            value = rest.pop(TYPE_NAME)
            if value is not None and value != "":
                pending.append((entity, cls, _as_text(value)))
    return rest


def _new_type(ifc, cls, name):
    """A type object of class `cls` named `name`, other attributes unset; a required enumeration (PredefinedType, and
    eg IfcDoorType OperationType) is NOTDEFINED so the file stays valid."""
    attrs = {"GlobalId": ifcopenshell.guid.new(), "Name": name}
    decl = _declaration(ifc.schema, cls).as_entity()
    for a in decl.all_attributes():
        kind = a.type_of_attribute()
        while hasattr(kind, "declared_type") and not hasattr(kind, "enumeration_items"):
            kind = kind.declared_type()
        if not a.optional() and hasattr(kind, "enumeration_items") and "NOTDEFINED" in kind.enumeration_items():
            attrs[a.name()] = "NOTDEFINED"
    return ifc.create_entity(cls, **attrs)


def write_types(ifc, pending: list) -> None:
    """One type object per distinct (type class, name), in order of first appearance, and one IfcRelDefinesByType
    each, RelatedObjects every product with that type in the order written. Nothing when `pending` is empty."""
    groups = {}
    for entity, cls, name in pending:
        products = groups.setdefault((cls, name), [])
        if entity not in products:
            products.append(entity)
    for (cls, name), products in groups.items():
        type_object = _new_type(ifc, cls, name)
        ifc.create_entity("IfcRelDefinesByType", GlobalId=ifcopenshell.guid.new(), RelatedObjects=products,
                          RelatingType=type_object)


def facility_kind(ifc_class):
    """'Facility' or 'FacilityPart' for the name of an IFC4X3 facility class other than IfcBuilding (IfcBridge,
    IfcRoadPart...), else None. An OEBF IFC4 export writes a facility as an IfcBuilding with this name in ObjectType."""
    if not isinstance(ifc_class, str) or not ifc_class.startswith("Ifc"):
        return None
    decl = _declaration("IFC4X3", ifc_class)
    try:
        decl = decl.as_entity() if decl is not None else None
    except Exception:
        decl = None
    if decl is None or _is_subtype(decl, "IfcBuilding"):
        return None
    if _is_subtype(decl, "IfcFacilityPart"):
        return "FacilityPart"
    if _is_subtype(decl, "IfcFacility"):
        return "Facility"
    return None
