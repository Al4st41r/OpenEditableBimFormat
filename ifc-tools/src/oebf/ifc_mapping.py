"""ifc_mapping.py — read a bundle's ifc/mapping.json and apply it on export (design section 2.9).

The mapping is optional. Without it every function here returns its input unchanged, so a bundle that has no
mapping exports as it always did.
"""

import json
import re
from pathlib import Path

EMPTY = {"classes": {}, "property_sets": {}, "materials": {}}

_GLOBAL_ID = re.compile(r"^[0-9A-Za-z_$]{22}$")


def provenance_global_id(entity: dict | None, used_global_ids: set | None) -> str | None:
    """The GlobalId an exported product should carry from `entity`'s provenance (#295), or None for a fresh one.

    A bundle entity imported from IFC records the product's GlobalId in provenance.global_id (#287); writing it back
    keeps the entity recognisable when the IFC comes back. A copy of the entity (in the editor or by an agent) carries
    the same provenance, so `used_global_ids` -- the ids already written by this export -- guards against writing it
    twice: only the first product to claim it gets it. An id that is not 22 characters is never written."""
    global_id = ((entity or {}).get("provenance") or {}).get("global_id")
    if not isinstance(global_id, str) or not _GLOBAL_ID.match(global_id):
        return None
    if used_global_ids is not None:
        if global_id in used_global_ids:
            return None
        used_global_ids.add(global_id)
    return global_id


def load_mapping(oebf_dir: Path) -> dict:
    """The bundle's mapping, or an empty one when there is none (or it cannot be read)."""
    path = Path(oebf_dir) / "ifc" / "mapping.json"
    try:
        raw = json.loads(path.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return dict(EMPTY)
    return {key: dict(raw.get(key) or {}) for key in EMPTY}


def ifc_class(mapping: dict, ifc_type: str) -> str:
    return mapping["classes"].get(ifc_type, ifc_type)


def material_name(mapping: dict, material_id: str, library_name: str | None) -> str:
    """The IFC material name: the mapping's, else the library's, else the id."""
    return mapping["materials"].get(material_id) or library_name or material_id


def split_properties(mapping: dict, properties: dict):
    """Split element properties into ({pset: {name: value}} for the mapped ones, {key: value} for the rest)."""
    mapped: dict[str, dict] = {}
    rest = {}
    for key, value in (properties or {}).items():
        target = mapping["property_sets"].get(key)
        if target:
            mapped.setdefault(target["pset"], {})[target["name"]] = value
        else:
            rest[key] = value
    return mapped, rest
