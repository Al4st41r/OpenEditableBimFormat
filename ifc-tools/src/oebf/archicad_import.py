"""Reading IFC that Archicad (and other tools) write: the authoring application, presentation layers,
classifications, and the Archicad-specific habits of exporting Morphs and objects as proxies (#132)."""

import ifcopenshell.util.element as ifc_element

# ARCHICAD classification item -> OEBF IFC type, for the proxies Archicad writes for Morphs and objects
PROXY_TYPES = {
    "wall": "IfcWall", "slab": "IfcSlab", "beam": "IfcBeam", "column": "IfcColumn", "roof": "IfcRoof",
}

ARCHICAD_PSET = "ArchiCADProperties"


def _applications(model):
    try:
        return list(model.by_type("IfcApplication"))
    except Exception:
        return []


def _is_archicad_application(app) -> bool:
    texts = [getattr(app, "ApplicationFullName", None), getattr(app, "ApplicationIdentifier", None)]
    if any(isinstance(t, str) and "archicad" in t.lower() for t in texts):
        return True
    developer = getattr(app, "ApplicationDeveloper", None)
    name = getattr(developer, "Name", None) or getattr(developer, "Id", None) or ""
    return "graphisoft" in str(name).lower()


def authoring_application(model) -> str | None:
    """The application that wrote the file, as 'ApplicationFullName' (with the version when the name lacks it),
    from its IfcApplication; None when the file names none. An Archicad entry wins over any other."""
    apps = _applications(model)
    app = next((a for a in apps if _is_archicad_application(a)), None) or next(
        (a for a in apps if getattr(a, "ApplicationFullName", None)), None)
    if app is None:
        return None
    name = (app.ApplicationFullName or "").strip()
    version = (getattr(app, "Version", None) or "").strip()
    if name and version and version not in name:
        name = f"{name} {version}"
    return name or None


def is_archicad(model) -> bool:
    """True when the file's IfcApplication names Archicad or Graphisoft, or it holds an ArchiCADProperties set."""
    if any(_is_archicad_application(a) for a in _applications(model)):
        return True
    try:
        return any(p.Name == ARCHICAD_PSET for p in model.by_type("IfcPropertySet"))
    except Exception:
        return False


def presentation_layer(entity) -> str | None:
    """The name of the presentation layer the product, one of its representations or one of their items is on."""
    candidates = [entity]
    rep = getattr(entity, "Representation", None)
    for r in (getattr(rep, "Representations", None) or []):
        candidates.append(r)
        candidates.extend(getattr(r, "Items", None) or [])
    for c in candidates:
        for attr in ("LayerAssignments", "LayerAssignment"):
            assigned = getattr(c, attr, None) if c.is_a("IfcRepresentation") or c.is_a("IfcRepresentationItem") else None
            if assigned is None:
                continue
            for layer in (assigned if isinstance(assigned, (tuple, list)) else [assigned]):
                if getattr(layer, "Name", None):
                    return layer.Name
    return None


def classification(entity) -> dict | None:
    """{item, system} of the first IfcRelAssociatesClassification of the entity: the reference's Identification
    (IFC2X3: ItemReference), else its Name, and the name of the IfcClassification it comes from."""
    for rel in getattr(entity, "HasAssociations", None) or []:
        if not rel.is_a("IfcRelAssociatesClassification"):
            continue
        ref = rel.RelatingClassification
        item = getattr(ref, "Identification", None) or getattr(ref, "ItemReference", None) or getattr(ref, "Name", None)
        source, hops = ref, 0
        while source is not None and not source.is_a("IfcClassification") and hops < 10:
            source, hops = getattr(source, "ReferencedSource", None), hops + 1
        system = getattr(source, "Name", None) if source is not None and source.is_a("IfcClassification") else None
        if not item and not system:
            continue
        return {"item": item, "system": system}
    return None


def extra_properties(entity) -> dict:
    """The properties from presentation layers and classifications: `layer`, `classification`,
    `classification_system` and, for an ARCHICAD classification, `archicad_classification`. They are not property
    sets, so they stay out of the exporters' property set mapping."""
    out = {}
    layer = presentation_layer(entity)
    if layer:
        out["layer"] = layer
    found = classification(entity)
    if found:
        if found["item"]:
            out["classification"] = found["item"]
        if found["system"]:
            out["classification_system"] = found["system"]
        if found["item"] and found["system"] and "archicad" in found["system"].lower():
            out["archicad_classification"] = found["item"]
    return out


def archicad_element_id(entity) -> str | None:
    """The 'Element ID' of the ArchiCADProperties set (older Archicad), when it has one."""
    try:
        value = (ifc_element.get_psets(entity, psets_only=True) or {}).get(ARCHICAD_PSET, {}).get("Element ID")
    except Exception:
        return None
    return str(value) if value not in (None, "") else None


def description(entity, fallback=None) -> str:
    """IfcRoot.Name, else the Archicad Element ID, else the fallback (the IFC class)."""
    return getattr(entity, "Name", None) or archicad_element_id(entity) or fallback or entity.is_a()


def proxy_type(entity) -> str | None:
    """The OEBF IFC type an Archicad proxy is imported as, from its ARCHICAD classification; None if it has none."""
    if not entity.is_a("IfcBuildingElementProxy"):
        return None
    found = classification(entity)
    if not found or not found["item"]:
        return None
    if found["system"] and "archicad" not in found["system"].lower():
        return None
    return PROXY_TYPES.get(str(found["item"]).strip().lower())
