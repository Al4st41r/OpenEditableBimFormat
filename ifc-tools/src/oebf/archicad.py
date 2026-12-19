"""The Archicad export profile (#132): what Archicad's IFC import needs beyond the generic export.

Archicad reads an IFC file through a translator that maps each product to a layer (from an IfcPresentationLayerAssignment
on its shape) and to a classification item (from an IfcRelAssociatesClassification against the "ARCHICAD Classification"
system). Layers that do not exist are created on import. Layer sets are matched to composites by name, which the generic
export now writes (LayerSetName is the profile's description, else its id).

A bundle imported from Archicad can carry `properties.layer` and `properties.archicad_classification` on an element; they
win over the defaults here, so an Archicad -> OEBF -> Archicad round trip keeps each element on its own layer and item.
"""

import json
from pathlib import Path

import ifcopenshell
import ifcopenshell.guid
import ifcopenshell.util.element

# Default layer by IFC class, tested in order with is_a(), so a subtype takes its parent's layer.
DEFAULT_LAYERS = {
    "IfcWall": "OEBF - Walls",
    "IfcSlab": "OEBF - Slabs",
    "IfcBeam": "OEBF - Beams",
    "IfcColumn": "OEBF - Columns",
    "IfcRoof": "OEBF - Roofs",
    "IfcCovering": "OEBF - Membranes",
    "IfcDoor": "OEBF - Openings",
    "IfcWindow": "OEBF - Openings",
    "IfcOpeningElement": "OEBF - Openings",
}
FALLBACK_LAYER = "OEBF - Objects"

# Default ARCHICAD Classification item by IFC class. None means no classification (Archicad classifies voids itself).
DEFAULT_CLASSIFICATIONS = {
    "IfcWall": "Wall",
    "IfcSlab": "Slab",
    "IfcBeam": "Beam",
    "IfcColumn": "Column",
    "IfcRoof": "Roof",
    "IfcCovering": "Covering",
    "IfcDoor": "Door",
    "IfcWindow": "Window",
    "IfcOpeningElement": None,
}
FALLBACK_CLASSIFICATION = "Element"

CLASSIFICATION_NAME = "ARCHICAD Classification"
CLASSIFICATION_EDITION = "v 2.0"
CLASSIFICATION_SOURCE = "Graphisoft"

_PROPERTY_DIRS = ("elements", "slabs", "objects", "openings")


def _lookup(table, entity, fallback):
    for cls, value in table.items():
        if entity.is_a(cls):
            return value
    return fallback


def _properties(oebf_dir: Path, oebf_id):
    for folder in _PROPERTY_DIRS:
        path = oebf_dir / folder / f"{oebf_id}.json"
        if path.is_file():
            try:
                return json.loads(path.read_text()).get("properties") or {}
            except (ValueError, AttributeError):
                return {}
    return {}


def _has_archicad_classification(oebf_dir: Path, oebf_id) -> bool:
    """True when the entity's `classifications` holds an item of an ARCHICAD system: the generic export has written it (#322)."""
    for folder in _PROPERTY_DIRS:
        path = oebf_dir / folder / f"{oebf_id}.json"
        if path.is_file():
            try:
                items = json.loads(path.read_text()).get("classifications") or []
            except (ValueError, AttributeError):
                return False
            return any(isinstance(i, dict) and "archicad" in str(i.get("system") or "").lower() for i in items)
    return False


def _bodies(entity):
    shape = getattr(entity, "Representation", None)
    if shape is None:
        return []
    return [r for r in shape.Representations if r.RepresentationIdentifier == "Body"]


def _products(exported):
    """Each exported product with its OEBF id, plus the other instances of an arrayed object (found by their OebfId
    property set) and the parts of a wall written with parts_per_piece, which take their wall's id."""
    ifc_files = {e.file for e in exported.values()}
    seen, out = set(), []

    def add(entity, oebf_id):
        if entity.id() not in seen:
            seen.add(entity.id())
            out.append((entity, oebf_id))

    for oebf_id, entity in exported.items():
        add(entity, oebf_id)
    for ifc in ifc_files:
        for entity in ifc.by_type("IfcElement"):
            if entity.id() in seen:
                continue
            oebf_id = ifcopenshell.util.element.get_pset(entity, "OEBF_Element", "OebfId")
            if oebf_id:
                add(entity, oebf_id)
    for entity, oebf_id in list(out):
        for rel in getattr(entity, "IsDecomposedBy", None) or []:
            for part in rel.RelatedObjects:
                add(part, oebf_id)
    return out


def apply_export_profile(ifc, oebf_dir: Path, model_data: dict, exported: dict) -> None:
    """Add the presentation layers and the ARCHICAD classification to the products already written.

    `exported` maps OEBF id to IFC product. IFC4 assigns a layer to representations, not products, so each layer
    assignment lists the Body representations of its products."""
    oebf_dir = Path(oebf_dir)
    layers = {}          # layer name -> [IfcShapeRepresentation]
    items = {}           # classification item -> [product]
    for entity, oebf_id in _products(exported):
        props = _properties(oebf_dir, oebf_id)
        layer = props.get("layer") or _lookup(DEFAULT_LAYERS, entity, FALLBACK_LAYER)
        for rep in _bodies(entity):
            layers.setdefault(str(layer), []).append(rep)
        item = props.get("archicad_classification") or _lookup(DEFAULT_CLASSIFICATIONS, entity, FALLBACK_CLASSIFICATION)
        if item and not _has_archicad_classification(oebf_dir, oebf_id):
            items.setdefault(str(item), []).append(entity)

    for name, reps in layers.items():
        ifc.create_entity("IfcPresentationLayerAssignment", Name=name, AssignedItems=reps)

    if items:
        system = ifc.create_entity("IfcClassification", Source=CLASSIFICATION_SOURCE, Edition=CLASSIFICATION_EDITION,
                                   Name=CLASSIFICATION_NAME)
        for item, products in items.items():
            ref = ifc.create_entity("IfcClassificationReference", Identification=item, Name=item, ReferencedSource=system)
            ifc.create_entity("IfcRelAssociatesClassification", GlobalId=ifcopenshell.guid.new(),
                              RelatedObjects=products, RelatingClassification=ref)
