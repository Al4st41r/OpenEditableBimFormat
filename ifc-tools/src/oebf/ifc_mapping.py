"""ifc_mapping.py — read a bundle's ifc/mapping.json and apply it on export (design section 2.9), and keep its
property keys stable on import (#353).

The mapping is optional. Without it every export function here returns its input unchanged, so a bundle that has no
mapping exports as it always did.
"""

import itertools
import json
import math
import re
from pathlib import Path

import ifcopenshell.util.element as ifc_element

from . import ifc_attributes
from . import ifc_reconstruct as rebuild

EMPTY = {"classes": {}, "property_sets": {}, "materials": {}}
SCHEMA = "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/ifc-mapping.schema.json"
DESCRIPTION = "Property sets read from the imported IFC, so they are written back to the same sets on export"
_QUANTITIES = ("length", "area", "volume", "count", "weight", "time")
_UNITS = ("m", "m2", "m3", "kg", "s")


def read_document(path: Path):
    """(document, broken). A missing file is (None, False); one that is not a readable JSON object (None, True)."""
    try:
        doc = json.loads(Path(path).read_text())
    except FileNotFoundError:
        return None, False
    except (OSError, ValueError, RecursionError):
        return None, True
    return (doc, False) if isinstance(doc, dict) else (None, True)


def has_entries(doc) -> bool:
    return isinstance(doc, dict) and any(doc.get(key) for key in EMPTY)


def _section(doc, key) -> dict:
    value = (doc or {}).get(key)
    return value if isinstance(value, dict) else {}


def sanitise(doc) -> dict | None:
    """A mapping document from an untrusted source, with only what ifc-mapping.schema.json allows; None when it is
    not an object. Never raises on wrong types."""
    if not isinstance(doc, dict):
        return None
    sets = {}
    for key, entry in _section(doc, "property_sets").items():
        if (key in ifc_attributes.KEYS or not isinstance(entry, dict)
                or not isinstance(entry.get("pset"), str) or not isinstance(entry.get("name"), str)):
            continue
        clean = {"pset": entry["pset"], "name": entry["name"]}
        allowed = {"quantity": _QUANTITIES, "unit": _UNITS}
        if any(field in entry and entry[field] not in values for field, values in allowed.items()):
            continue
        clean.update({field: entry[field] for field in allowed if field in entry})
        sets[key] = clean
    out = {
        "classes": {k: v for k, v in _section(doc, "classes").items()
                    if isinstance(v, str) and re.fullmatch(r"Ifc[A-Za-z0-9]+", v)},
        "property_sets": sets,
        "materials": {k: v for k, v in _section(doc, "materials").items() if isinstance(v, str) and v},
    }
    if isinstance(doc.get("description"), str):
        out["description"] = doc["description"]
    return out


def write_document(out_dir: Path, existing: dict | None, incoming: dict | None, property_sets: dict) -> None:
    """Write ifc/mapping.json after an import: everything in the `existing` document, plus the new `property_sets`
    and the classes and materials of the imported file's mapping (`incoming`). Existing entries win."""
    out_dir = Path(out_dir)
    library = read_document(out_dir / "materials" / "library.json")[0] or {}
    material_ids = {m["id"] for m in library.get("materials", []) if isinstance(m.get("id"), str)}
    added = {
        "classes": _section(incoming, "classes"),
        "property_sets": property_sets,
        "materials": {k: v for k, v in _section(incoming, "materials").items() if k in material_ids},
    }
    doc = {"$schema": SCHEMA, "type": "IfcMapping"}
    if existing is None:
        doc["description"] = (incoming or {}).get("description", DESCRIPTION)
    doc.update(existing or {})
    for key, values in added.items():
        doc[key] = {**values, **_section(existing, key)}
    if has_entries(doc):
        (out_dir / "ifc").mkdir(exist_ok=True)
        (out_dir / "ifc" / "mapping.json").write_text(json.dumps(doc, indent=2))


# ── property keys on import (#353) ───────────────────────────────────────────

def _source(target: dict):
    return target["pset"], target["name"]


def _is_common(pset: str) -> bool:
    return pset.startswith("Pset_") and pset.endswith("Common")


def _same_target(a: dict, b: dict) -> bool:
    """The same property in IFC. Export moves a property between the Pset_*Common sets to suit the class (#219),
    so one name in two common sets is the same property."""
    return a["name"] == b["name"] and (a["pset"] == b["pset"] or (_is_common(a["pset"]) and _is_common(b["pset"])))


class _Index:
    """(pset, name) -> key, and name -> key for the common sets; the first key wins."""

    def __init__(self, property_sets: dict):
        self.exact, self.common = {}, {}
        for key, target in property_sets.items():
            self.add(key, target)
            if _is_common(target["pset"]):
                self.common.setdefault(target["name"], key)

    def add(self, key, target):
        self.exact.setdefault(_source(target), key)

    def find(self, target):
        return self.exact.get(_source(target)) or (self.common.get(target["name"]) if _is_common(target["pset"]) else None)


class PropertyKeys:
    """The property keys of one import: the bundle's mapping (`existing`), then the imported file's (`incoming`),
    then the entries registered for what neither names."""

    def __init__(self, existing: dict | None = None, incoming: dict | None = None):
        bundle = (sanitise(existing) or EMPTY)["property_sets"]
        self.mapping = {**(incoming or EMPTY)["property_sets"], **bundle}   # key -> {pset, name}
        self.bundle = _Index(bundle)
        self.bundle_keys = set(bundle)
        self.index = _Index({**bundle, **self.mapping})   # the bundle's keys come first, so they win

    def _free_key(self, key, target, taken) -> str:
        """`key`, or else with the set in front (and then a number), so that nothing is overwritten."""
        prefixed = f"{rebuild._key(target['pset'])}_{key}"
        candidates = itertools.chain((key, prefixed), (f"{prefixed}_{n}" for n in itertools.count(2)))
        return next(c for c in candidates if c not in taken and c not in ifc_attributes.KEYS
                    and _source(self.mapping.get(c, target)) == _source(target))

    def _register(self, key, target):
        self.mapping.setdefault(key, target)
        self.index.add(key, target)

    def assign(self, values: dict, found: dict) -> dict:
        """Key the properties rebuilt from one entity (ifc_reconstruct.properties). A property the mapping names
        takes its key; the OEBF_Properties keys (those not in `found`) and the reserved keys stay as they are."""
        taken = set(values) - set(found)
        keys = {}
        exact = lambda t: self.index.exact.get(_source(t))
        common = lambda t: self.index.common.get(t["name"]) if _is_common(t["pset"]) else None
        for lookup in (exact, common):   # every exact match before any match by name
            for key, target in found.items():
                known = lookup(target)
                if key not in keys and known and known not in taken and known not in ifc_attributes.KEYS:
                    keys[key] = known
                    taken.add(known)
        out = {}
        for key, value in values.items():
            target = found.get(key)
            if key in keys:
                key = keys[key]
            elif target is not None and key not in ifc_attributes.KEYS:
                key = self._free_key(key, target, taken)
                self._register(key, target)
                taken.add(key)
            out[key] = value
        return out

    def restore(self, properties: dict, targets: dict) -> dict:
        """The properties of an element restored from an OEBF record, where `targets` says where the file sent each
        key: renamed where the bundle's mapping uses another key, and registered."""
        taken = set(properties)
        out = {}
        for key, value in properties.items():
            target = targets.get(key)
            if target is None:
                out[key] = value
                continue
            new = key
            if key in self.mapping and not _same_target(self.mapping[key], target):
                new = self.index.find(target)
                if new is None or new in taken or not _same_target(self.mapping[new], target):
                    new = self._free_key(key, target, taken)
            elif key not in self.bundle_keys:
                known = self.bundle.find(target)
                if known and known not in taken:
                    new = known
            taken.add(new)
            self._register(new, target)
            if _is_common(target["pset"]):   # for a door, say, that export moved the same key to
                self.index.common.setdefault(target["name"], new)
            out[new] = value
        return out


def _same_value(a, b) -> bool:
    """Whether the set value `b` is the record value `a`. A number written to a text property (AcousticRating is an
    IfcLabel) comes back as its text."""
    if isinstance(a, (int, float)) and not isinstance(a, bool) and isinstance(b, str):
        return b == str(a) or (float(a).is_integer() and b == str(int(a)))
    if isinstance(a, bool) or isinstance(b, bool):
        return a is b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return math.isclose(a, b, rel_tol=1e-9)
    return type(a) is type(b) and a == b


def recover_targets(entity, properties: dict) -> dict:
    """{key: {pset, name[, quantity, unit]}} for a restored record's properties, read back from the entity's own
    sets, for a file exported before OEBF_Bundle carried the mapping: by derived key and equal value, then by a
    value that only one property and one set entry share."""
    try:
        psets = ifc_element.get_psets(entity, psets_only=True) or {}
    except Exception:
        return {}
    own = psets.get("OEBF_Properties") or {}
    entries = [({"pset": pset, "name": name}, value) for pset, props in psets.items() if not pset.startswith("OEBF_")
               for name, value in props.items() if name != "id" and isinstance(value, (bool, int, float, str))]
    entries += [(target, value) for value, target in rebuild.quantities(entity).values()]
    left = {k: v for k, v in properties.items() if k not in own and k not in ifc_attributes.KEYS}
    targets, used = {}, set()
    for key, value in left.items():
        equal = [i for i, (_, v) in enumerate(entries) if _same_value(value, v)]
        prefixed, bare = [], []
        for i in equal:
            target = entries[i][0]
            stem = [rebuild._key(target["pset"]), rebuild._key(target["name"])]
            if "quantity" in target:
                stem.append(target.get("unit"))
                if key == "_".join(p for p in stem if p):
                    prefixed.append(i)
            elif key == "_".join(stem):
                prefixed.append(i)
            elif key == stem[1]:
                bare.append(i)
        hits = prefixed or bare
        if len(hits) == 1:
            targets[key] = entries[hits[0]][0]
            used.add(hits[0])
    left = {k: v for k, v in left.items() if k not in targets}
    for key, value in left.items():
        hits = [i for i, (_, v) in enumerate(entries) if i not in used and _same_value(value, v)]
        if len(hits) == 1 and sum(_same_value(v, entries[hits[0]][1]) for v in left.values()) == 1:
            targets[key] = entries[hits[0]][0]
    return targets


def load_mapping(oebf_dir: Path) -> dict:
    """The bundle's mapping, or an empty one when there is none (or it cannot be read)."""
    doc = read_document(Path(oebf_dir) / "ifc" / "mapping.json")[0]
    return {key: dict(_section(doc, key)) for key in EMPTY}


def ifc_class(mapping: dict, ifc_type: str) -> str:
    return mapping["classes"].get(ifc_type, ifc_type)


def material_name(mapping: dict, material_id: str, library: dict | str | None) -> str:
    """The IFC material name: the mapping's, else the library entry's ifc_material_name, else its name, else the id
    (#315). `library` is the material's library entry (a plain name is taken as its name)."""
    if isinstance(library, dict):
        library = library.get("ifc_material_name") or library.get("name")
    return mapping["materials"].get(material_id) or library or material_id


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


def split_quantities(mapping: dict, properties: dict):
    """Pull the source quantities out of element properties: ({pset: {name: (quantity, value)}}, the rest).
    A mapped key whose entry has `quantity` is one; a non-numeric value is dropped."""
    quants: dict[str, dict] = {}
    rest = {}
    for key, value in (properties or {}).items():
        target = mapping["property_sets"].get(key)
        if target and target.get("quantity"):
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                quants.setdefault(target["pset"], {})[target["name"]] = (target["quantity"], value)
        else:
            rest[key] = value
    return quants, rest
