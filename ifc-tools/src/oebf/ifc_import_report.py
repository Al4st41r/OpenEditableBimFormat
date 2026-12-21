"""What each IFC product became on import (#298): imported as an OEBF entity, folded into another, or skipped with a
reason. Every IfcProduct in the file gets exactly one outcome, so the summary per class accounts for all of them.

Outcomes:
- imported: written as an OEBF element, slab, object, opening or space, or a site, building or facility kept as a
  hierarchy node (`as: "spatial"`, #326) (`as` names which).
- folded: not written itself, but held by what was: a storey, a stair whose flights were imported, a wall's parts.
- skipped: not imported; `reason` says why, and a warning is printed.

IFC groups and systems (IfcGroup, IfcZone, IfcDistributionSystem..., #325) are not products: each imported one is
listed under `groups` with a note of its members kept, has a row in the summary per class, and is counted apart from
the products (`totals.groups`), so the product counts do not change.
"""

from collections import Counter

from . import importer_info

# Warnings printed per (class, reason) before the rest are counted in one line: a structural model can hold
# thousands of reinforcing bars, all skipped for the same reason. The JSON report lists every product.
WARNINGS_PER_REASON = 10

# Classes that are never imported, with the reason. Checked with is_a(), so a subclass takes its parent's reason.
SKIPPED_CLASSES = (
    ("IfcSpatialZone", "OEBF has no zone entity yet (#300); spaces are imported (#302)"),
    ("IfcReinforcingElement", "reinforcement (bars, mesh, tendons) is not imported"),
    ("IfcVirtualElement", "a virtual element is a boundary with no material"),
    ("IfcPort", "a port is a connection point with no shape"),
    ("IfcAnnotation", "annotation is drawing content, not part of the model"),
    ("IfcGrid", "IFC grids are not read; an OEBF export's grids come back from its OEBF_Bundle record"),
    ("IfcStructuralItem", "structural analysis items are not imported"),
    ("IfcProjectionElement", "projections are not imported; only openings cut a host"),
)

# Spatial structure folded into the bundle's hierarchy rather than imported as entities of their own. Sites, buildings,
# facilities and facility parts are hierarchy nodes of their own (#326), reported as imported `as: "spatial"` by the
# importer, so they never reach this list.
FOLDED_CLASSES = (
    ("IfcBuildingStorey", "a storey group of its own (#299)"),
    ("IfcSpatialStructureElement", "the bundle's building"),
)


def skip_reason(entity):
    for cls, reason in SKIPPED_CLASSES:
        if _is_a(entity, cls):
            return reason
    return None


def folded_into(entity):
    for cls, into in FOLDED_CLASSES:
        if _is_a(entity, cls):
            return into
    return None


def _is_a(entity, cls) -> bool:
    try:
        return entity.is_a(cls)
    except Exception:   # a class name the file's schema does not have
        return False


class ImportReport:
    def __init__(self, source: str, schema: str | None = None):
        self.source = source
        self.schema = schema
        self._outcomes = {}   # entity id -> dict
        self._groups = {}     # entity id -> dict, for IFC groups and systems, which are not products (#325)
        self._warned = Counter()
        self.georeference = False   # the file held georeferencing, written to model.json
        self.colours = []   # per material that got a colour from a surface style (ifc_colours.py)

    def _set(self, entity, outcome: dict) -> None:
        key = entity.id()
        previous = self._outcomes.get(key)
        # An import wins over anything recorded before it (a product folded or skipped by one pass and placed by a
        # later one); otherwise the first outcome stands.
        if previous is None or (outcome["outcome"] == "imported" and previous["outcome"] != "imported"):
            self._outcomes[key] = {
                "ifc_class": entity.is_a(),
                "global_id": getattr(entity, "GlobalId", None),
                "name": getattr(entity, "Name", None),
                **outcome,
            }

    def material_colours(self, entries: list) -> None:
        """Record the materials that got a colour: [{material, colour_hex, opacity?, source, products, other_colours}],
        sorted by material name."""
        self.colours = sorted(entries, key=lambda e: e["material"])

    def colour_warnings(self) -> list:
        """One line per material whose products disagreed on its colour."""
        out = []
        for e in self.colours:
            if e["other_colours"]:
                also = ", ".join(f"{h} ({n})" for h, n in e["other_colours"].items())
                out.append(f"Material {e['material']}: kept {e['colour_hex']} ({e['products']} products); also {also}")
        return out

    def has(self, entity) -> bool:
        return entity.id() in self._outcomes

    def imported(self, entity, kind: str, oebf_id: str, members=None, mesh: bool = False) -> None:
        """`kind` is element, slab, object, opening, space, group or spatial (a hierarchy node, #326). `members` is
        (found, kept) for an IFC group or system (#325), which is listed apart from the products. `mesh` marks a
        product whose body was kept as a mesh (#328), counted in totals.meshes."""
        if _is_a(entity, "IfcGroup"):
            found, kept = members or (0, 0)
            self._groups[entity.id()] = {
                "ifc_class": entity.is_a(), "global_id": getattr(entity, "GlobalId", None),
                "name": getattr(entity, "Name", None), "outcome": "imported", "as": kind, "id": oebf_id,
                "members": [found, kept], "note": f"{kept} of {found} member{'s' if found != 1 else ''} kept",
            }
            return
        self._set(entity, {"outcome": "imported", "as": kind, "id": oebf_id, **({"mesh": True} if mesh else {})})

    def imported_id(self, entity):
        """The OEBF id a product or group was imported as, else None."""
        o = self._outcomes.get(entity.id()) or self._groups.get(entity.id())
        return o["id"] if o is not None and o["outcome"] == "imported" else None

    def imported_ids(self) -> set:
        """The OEBF ids of every product imported so far."""
        return {o["id"] for o in self._outcomes.values() if o["outcome"] == "imported"}

    def folded(self, entity, into: str) -> None:
        self._set(entity, {"outcome": "folded", "into": into})

    def skipped(self, entity, reason: str, detail: str | None = None) -> None:
        """Record a product that is not imported, and print a warning for it. The summary groups products by
        `reason`, so it names no product; `detail` (the host, say) goes with this product only."""
        if self.has(entity):
            return
        self._set(entity, {"outcome": "skipped", "reason": reason, **({"detail": detail} if detail else {})})
        key = (entity.is_a(), reason)
        self._warned[key] += 1
        if self._warned[key] <= WARNINGS_PER_REASON:
            label = f"{entity.is_a()} {getattr(entity, 'Name', None) or getattr(entity, 'GlobalId', None) or '#' + str(entity.id())}"
            print(f"  Warning: skipped {label}: {reason}" + (f" ({detail})" if detail else ""))

    def finish(self, model) -> None:
        """Give every IfcProduct not yet accounted for an outcome: folded for the spatial structure, skipped (with the
        reason its class has, or 'not imported') for the rest. Prints the count of warnings held back."""
        for product in model.by_type("IfcProduct"):
            if self.has(product):
                continue
            reason = skip_reason(product)   # before folded_into, so a skipped class is never folded as spatial structure
            into = None if reason else folded_into(product)
            if into:
                self.folded(product, into)
            else:
                self.skipped(product, reason or "the importer does not read this class")
        for (cls, reason), n in sorted(self._warned.items()):
            if n > WARNINGS_PER_REASON:
                print(f"  Warning: skipped {n - WARNINGS_PER_REASON} more {cls}: {reason}")

    def classes(self) -> list:
        """One row per IFC class, sorted by class: found, imported (count per OEBF kind), folded, skipped (count per
        reason)."""
        rows = {}
        for o in [*self._outcomes.values(), *self._groups.values()]:
            row = rows.setdefault(o["ifc_class"], {"ifc_class": o["ifc_class"], "found": 0, "imported": {},
                                                   "folded": 0, "folded_into": {}, "skipped": 0, "reasons": {}})
            row["found"] += 1
            if o["outcome"] == "imported":
                row["imported"][o["as"]] = row["imported"].get(o["as"], 0) + 1
            elif o["outcome"] == "folded":
                row["folded"] += 1
                row["folded_into"][o["into"]] = row["folded_into"].get(o["into"], 0) + 1
            else:
                row["skipped"] += 1
                row["reasons"][o["reason"]] = row["reasons"].get(o["reason"], 0) + 1
        return [rows[k] for k in sorted(rows)]

    def to_dict(self) -> dict:
        products = sorted(self._outcomes.values(), key=lambda o: (o["ifc_class"], o.get("global_id") or ""))
        totals = Counter(o["outcome"] for o in products)
        groups = sorted(self._groups.values(), key=lambda o: (o["ifc_class"], o.get("global_id") or ""))
        return {
            "source": self.source,
            "schema": self.schema,
            "importer": importer_info(),
            "totals": {"found": len(products), "imported": totals["imported"], "folded": totals["folded"],
                       "skipped": totals["skipped"], "groups": len(groups),
                       "meshes": sum(1 for o in products if o.get("mesh"))},
            "classes": self.classes(),
            "georeference": self.georeference,
            "material_colours": self.colours,
            "products": products,
            "groups": groups,
        }

    def table(self) -> str:
        """The summary per IFC class as a plain-text table."""
        head = ("IFC class", "Found", "Imported as", "Folded", "Skipped", "Why skipped")
        lines = []
        for r in self.classes():
            imported = ", ".join(f"{n} {kind}" for kind, n in sorted(r["imported"].items()))
            reasons = "; ".join(reason for reason in r["reasons"])
            lines.append((r["ifc_class"], str(r["found"]), imported, str(r["folded"] or ""), str(r["skipped"] or ""), reasons))
        widths = [max(len(x[i]) for x in [head, *lines]) for i in range(5)]
        fmt = lambda row: "  ".join(c.ljust(w) if i in (0, 2) else c.rjust(w) for i, (c, w) in enumerate(zip(row, widths))) \
            + ("  " + row[5] if row[5] else "")
        d = self.to_dict()["totals"]
        out = [fmt(head), fmt(tuple("-" * w for w in widths) + ("",)).rstrip(), *(fmt(x) for x in lines),
               f"{d['found']} products: {d['imported']} imported, {d['folded']} folded in, {d['skipped']} skipped"
               + (f"; {d['groups']} group{'s' if d['groups'] != 1 else ''} imported" if d["groups"] else "")]
        out += [f"  Warning: {w}" for w in self.colour_warnings()]
        return "\n".join(line.rstrip() for line in out)
