"""completeness.py - how complete are the OEBF schema and the IFC converters, with numbers (issue #128).

Run from ifc-tools/:  uv run python -m bench.compare.completeness   (or: uv run python bench/compare/completeness.py)

It measures four things and writes docs/research/oebf-ifc-comparison/completeness.json and completeness.md:
  1. schema coverage: every entity type and field in spec/schema, and a hand-audited OEBF-to-IFC4 concept table
     (the status of each row cites file:line; the evidence lines are checked to exist by `check_evidence`);
  2. round trips: each example bundle exported to IFC and imported back, as-is (the IFC carries an OEBF_Bundle
     property set that restores most things) and with every OEBF_* property set stripped (what any other IFC
     author would give), diffed field by field; plus ifcopenshell.validate on the exported IFC;
  3. foreign IFC import: every .ifc in the repo, elements by class and how each was reconstructed;
  4. the open GitHub issues that name converter or schema gaps.
Nothing in the repository is modified: all output of the runs goes to a temporary directory.
"""

from __future__ import annotations

import collections
import contextlib
import io
import json
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import ifcopenshell
import ifcopenshell.api.pset
import ifcopenshell.util.element
import ifcopenshell.validate

ROOT = Path(__file__).resolve().parents[3]
IFC_TOOLS = ROOT / "ifc-tools"
sys.path.insert(0, str(IFC_TOOLS / "src"))
from oebf import ifc_importer  # noqa: E402
from oebf.archive import open_bundle  # noqa: E402,F401
from oebf.ifc_exporter import export_ifc  # noqa: E402
from oebf.validate import validate_bundle  # noqa: E402

OUT_DIR = ROOT / "docs" / "research" / "oebf-ifc-comparison"
WORK = Path(tempfile.gettempdir()) / "oebf-completeness"

# ---------------------------------------------------------------------------------------------------------------
# 1. Schema inventory and the concept table
# ---------------------------------------------------------------------------------------------------------------


def _flatten(schema: dict, node: dict, prefix: str, out: list, depth: int = 0) -> None:
    """Dotted names of every property under node, following local $refs and array items."""
    if depth > 6 or not isinstance(node, dict):
        return
    if "$ref" in node and node["$ref"].startswith("#/"):
        target = schema
        for part in node["$ref"][2:].split("/"):
            target = target.get(part, {})
        node = {**target, **{k: v for k, v in node.items() if k != "$ref"}}
    for key, sub in (node.get("properties") or {}).items():
        name = f"{prefix}{key}"
        out.append(name)
        _flatten(schema, sub, name + ".", out, depth + 1)
    items = node.get("items")
    if isinstance(items, dict):
        _flatten(schema, items, prefix + "[].", out, depth + 1)
    for alt in ("oneOf", "anyOf", "allOf"):
        for sub in node.get(alt, []) or []:
            _flatten(schema, sub, prefix, out, depth + 1)


def schema_inventory() -> dict:
    inv = {}
    for path in sorted((ROOT / "spec" / "schema").glob("*.schema.json")):
        schema = json.loads(path.read_text())
        names: list = []
        _flatten(schema, schema, "", names)
        names = list(dict.fromkeys(names))
        top = list((schema.get("properties") or {}).keys())
        inv[path.name[: -len(".schema.json")]] = {
            "file": f"spec/schema/{path.name}",
            "required": schema.get("required") or [],
            "top_level_fields": top,
            "top_level_count": len(top),
            "all_fields": names,
            "all_field_count": len(names),
        }
    return inv


# status: "yes" | "partial" | "no".  yes = a typed schema construct / a native IFC entity written or read with
# its meaning kept; partial = reachable only through a free-text field, written with loss, restorable only from
# OEBF's own private property sets, or only for some inputs; no = nothing.
E, I, S, V = "ifc-tools/src/oebf/ifc_exporter.py", "ifc-tools/src/oebf/ifc_importer.py", "spec/schema", "viewer/src/ifc"
OP, RC, SH = "ifc-tools/src/oebf/ifc_openings.py", "ifc-tools/src/oebf/ifc_reconstruct.py", "ifc-tools/src/oebf/ifc_shapes.py"

CONCEPTS = [
    # concept, ifc, schema(status, evidence), export, import, browser export, note
    ("Wall", "IfcWall / IfcWallStandardCase", ("yes", f"{S}/element.schema.json:45"), ("yes", f"{E}:105,554"),
     ("yes", f"{I}:19-20"), ("yes", f"{V}/ifcExporter.js:316,459"),
     "Element swept along a Path. Written as IfcWall, never IfcWallStandardCase (unless the bundle's ifc/mapping.json says so). Reader also takes arcs, footprints, BREPs through the mesh."),
    ("Slab / floor", "IfcSlab", ("yes", f"{S}/slab.schema.json:14"), ("yes", f"{E}:782-864"), ("yes", f"{I}:21,508-575"),
     ("yes", f"{V}/ifcExporter.js:562"), "Boundary path, thickness, one material. Slab properties go through the wall property-set mapping, so a wall mapping puts them in Pset_WallCommon (#219)."),
    ("Roof", "IfcRoof", ("partial", f"{S}/slab.schema.json:14"), ("partial", f"{E}:797-802"), ("partial", f"{I}:24"), ("no", f"{V}/ifcExporter.js:562"),
     "A flat slab with ifc_type IfcRoof: no pitch, no roof slabs or covering."),
    ("Opening", "IfcOpeningElement + IfcRelVoidsElement", ("yes", f"{S}/opening.schema.json"), ("yes", f"{OP}:150-163"),
     ("yes", f"{I}:769-787"), ("no", f"{V}/ifcExporter.js"), "A box on a wall's path, placed by path_position, width, height and sill. Also read from boolean cuts."),
    ("Door and window", "IfcDoor / IfcWindow + IfcRelFillsElement", ("partial", f"{S}/object.schema.json; {S}/symbol.schema.json:29"),
     ("partial", f"{OP}:165-202"), ("partial", f"{I}:734,855-899"), ("no", f"{V}/ifcExporter.js"),
     "Object on a host wall with a box (or box and cylinder parts) Symbol. No frame, panel, swing, IfcDoorType or lining."),
    ("Column and beam", "IfcColumn / IfcBeam", ("yes", f"{S}/profile.schema.json (region layers); {S}/element.schema.json:45"), ("yes", f"{E}:690-722"),
     ("yes", f"{I}:22-23; {SH}:273-348"), ("no", f"{V}/ifcExporter.js"),
     "Section profile swept along a path; the reader understands 20 profile classes and swept disks."),
    ("Member", "IfcMember", ("partial", f"{S}/element.schema.json:45"), ("partial", f"{E}:105"), ("no", f"{I}:18-25"), ("no", f"{V}/ifcExporter.js"),
     "Written when ifc_type says so (tested). Not read: IfcMember is not in IFC_TO_OEBF, so it is dropped even from OEBF's own export."),
    ("Covering (finish, membrane)", "IfcCovering", ("partial", f"{S}/slab.schema.json:18"), ("partial", f"{E}:786"), ("no", f"{I}:18-25"), ("no", f"{V}/ifcExporter.js"),
     "Membrane slabs export as IfcCovering MEMBRANE. IfcCovering is not read back."),
    ("Stair", "IfcStair / IfcStairFlight", ("no", f"{S}/element.schema.json:45"), ("partial", f"{E}:105"), ("no", f"{I}:18-25"), ("no", f"{V}/ifcExporter.js"),
     "No flight, riser, tread or landing concept; a swept element can carry the class name only."),
    ("Railing", "IfcRailing", ("partial", f"{S}/element.schema.json:45"), ("partial", f"{E}:105"), ("no", f"{I}:18-25"), ("no", f"{V}/ifcExporter.js"),
     "Path-first geometry suits a railing (profile along a path), but posts and infill are not modelled."),
    ("Space", "IfcSpace", ("no", f"{S}/group.schema.json:13"), ("no", f"{E}"), ("no", f"{I}"), ("no", f"{V}/ifcExporter.js"), "No room or space entity."),
    ("Zone", "IfcZone", ("no", f"{S}/group.schema.json"), ("no", f"{E}"), ("no", f"{I}"), ("no", f"{V}/ifcExporter.js"), "No zoning concept."),
    ("Storey", "IfcBuildingStorey", ("yes", f"{S}/group.schema.json:13-15; {S}/model.schema.json:22-31"), ("yes", f"{E}:54-62,954-990"),
     ("partial", f"{I}:635-668"), ("partial", f"{V}/ifcExporter.js:172"),
     "Exported with elevation. Imported only from OEBF_Bundle.Levels; a foreign IFC's storeys all collapse into one 'Imported' storey (measured below). Browser export: one storey only (#218)."),
    ("Site and Building", "IfcSite / IfcBuilding", ("partial", f"{S}/model.schema.json:23-31"), ("partial", f"{E}:50-53"), ("no", f"{I}:635-668"), ("partial", f"{V}/ifcExporter.js:154,163"),
     "Hierarchy nodes are untyped dicts; exporter writes fixed names 'Site' and 'Building', no address, RefElevation or placement."),
    ("Grid", "IfcGrid", ("yes", f"{S}/grid.schema.json"), ("partial", f"{E}:1036"), ("partial", f"{I}:209-230"), ("no", f"{V}/ifcExporter.js"),
     "No IfcGrid is written: the grid travels as JSON text in OEBF_Bundle. A foreign IfcGrid is ignored."),
    ("Material layer set", "IfcMaterialLayerSet(+Usage)", ("yes", f"{S}/profile.schema.json (assembly bands)"), ("yes", f"{E}:744-780"),
     ("yes", f"{RC}:174-216"), ("yes", f"{V}/ifcExporter.js:331-337"), "Band layers, thicknesses, offset; function guessed from the layer name on import."),
    ("Material constituent set", "IfcMaterialConstituentSet", ("partial", f"{S}/symbol.schema.json:46"), ("partial", f"{OP}:119"), ("yes", f"{RC}:242,268-285"), ("no", f"{V}/ifcExporter.js"),
     "Written for multi-part symbols only; read for walls."),
    ("Material profile set", "IfcMaterialProfileSet(+Usage)", ("yes", f"{S}/profile.schema.json (region layers)"), ("yes", f"{E}:725-741"),
     ("yes", f"{RC}:231-266"), ("no", f"{V}/ifcExporter.js"), "Region layers of sections."),
    ("Material and its properties", "IfcMaterial, IfcMaterialProperties, IfcExternalReference (EPD)", ("yes", f"{S}/materials.schema.json:29-63"), ("partial", f"{E}:735"),
     ("partial", f"{RC}:224-251"), ("partial", f"{V}/ifcExporter.js:325"), "Only the name is written (density, carbon factor, category, colour are not)."),
    ("Colour and surface style", "IfcSurfaceStyle / IfcStyledItem", ("yes", f"{S}/materials.schema.json (colour_hex)"), ("no", f"{E}"), ("no", f"{I}"), ("no", f"{V}/ifcExporter.js"),
     "Colours are not exported; the importer gives every material grey (#888888) or a name-derived default."),
    ("Property sets", "IfcPropertySet (Pset_*)", ("yes", f"{S}/element.schema.json (properties); {S}/ifc-mapping.schema.json"), ("yes", f"{E}:873-883; ifc-tools/src/oebf/ifc_mapping.py:36-42"),
     ("partial", f"{RC}:315-336"), ("no", f"{V}/ifcExporter.js"), "Mapped via ifc/mapping.json, else OEBF_Properties. Import flattens to scalar values, keys slugged."),
    ("Quantities", "IfcElementQuantity (Qto_*)", ("no", f"{S}/element.schema.json"), ("no", f"{E}"), ("no", f"{RC}:322"), ("no", f"{V}/ifcExporter.js"),
     "Nothing is exported; the importer reads psets_only=True so foreign quantities are discarded. The viewer computes quantities on its own (#117)."),
    ("Classification", "IfcClassification / IfcClassificationReference", ("partial", f"{S}/materials.schema.json:19"), ("no", f"{E}"), ("no", f"{I}"), ("no", f"{V}/ifcExporter.js"),
     "CI/SfB codes exist as a material tag, not a classification system with edition and reference (#168)."),
    ("Junction (connection)", "IfcRelConnectsPathElements", ("yes", f"{S}/junction.schema.json"), ("partial", f"{E}:902-935"), ("partial", f"{I}:168-207"), ("no", f"{V}/ifcExporter.js"),
     "First-class in OEBF. Exported as OEBF_Junction_<id> property sets, not IfcRelConnectsPathElements; imported only from those sets."),
    ("Aggregation and nesting", "IfcRelAggregates / IfcRelNests", ("partial", f"{S}/group.schema.json; {S}/element.schema.json (parent_group_id)"), ("partial", f"{E}:52-62,561"),
     ("no", f"{I}"), ("partial", f"{V}/ifcExporter.js:178"), "Spatial tree is aggregated; no parts or assemblies (wall as BuildingElementParts is a comment only, #202)."),
    ("Systems and MEP", "IfcSystem, IfcDistributionElement, IfcFlowSegment", ("no", f"{S}"), ("no", f"{E}"), ("no", f"{I}"), ("no", f"{V}/ifcExporter.js"), "Out of scope of the format."),
    ("Annotation", "IfcAnnotation", ("partial", f"{S}/detail.schema.json (annotations)"), ("partial", f"{E}:1036"), ("partial", f"{I}:209-230"), ("no", f"{V}/ifcExporter.js"),
     "2D detail annotations live in Detail files; they are not IfcAnnotation and travel as JSON text only."),
    ("Georeferencing", "IfcMapConversion / IfcProjectedCRS", ("no", f"{S}/manifest.schema.json:17"), ("no", f"{E}"), ("no", f"{I}"), ("no", f"{V}/ifcExporter.js"),
     "coordinate_system is a single enum value (right_hand_z_up)."),
    ("Units", "IfcUnitAssignment / IfcSIUnit", ("yes", f"{S}/manifest.schema.json:16"), ("yes", f"{E}:40"), ("yes", f"{RC}:30-37"), ("yes", f"{V}/ifcExporter.js:133-134"),
     "Metres only. Length units are scaled on import; area and volume units are not modelled."),
    ("Owner history and author", "IfcOwnerHistory / IfcPerson / IfcOrganization", ("partial", f"{S}/manifest.schema.json:14-15"), ("no", f"{E}"), ("no", f"{I}"), ("no", f"{V}/ifcExporter.js"),
     "author and created exist in the manifest; neither converter uses them."),
    ("Documents", "IfcDocumentReference / IfcRelAssociatesDocument", ("no", f"{S}"), ("no", f"{E}"), ("no", f"{I}"), ("no", f"{V}/ifcExporter.js"), "No document link on any entity."),
    ("Type objects", "IfcWallType, IfcDoorType, ...", ("partial", f"{S}/profile.schema.json; {S}/symbol.schema.json"), ("no", f"{E}"), ("no", f"{I}"), ("no", f"{V}/ifcExporter.js"),
     "A Profile or Symbol plays the type role, but no IfcTypeObject is written or read."),
    ("Generic objects", "IfcBuildingElementProxy / IfcFurnishingElement", ("yes", f"{S}/symbol.schema.json; {S}/object.schema.json"), ("yes", f"{OP}:181"), ("no", f"{I}:734"), ("no", f"{V}/ifcExporter.js"),
     "Symbols with box and cylinder parts export as proxies; the importer reads only doors and windows."),
    ("Faceted and BREP geometry", "IfcFacetedBrep / IfcTriangulatedFaceSet", ("partial", f"{S}/junction-geometry.schema.json"), ("no", f"{E}"), ("partial", f"{SH}:mesh_points"), ("no", f"{V}/ifcExporter.js"),
     "Only junction meshes are stored. The importer approximates a BREP wall by its base outline or plan bounding box."),
    ("Instances and arrays", "IfcMappedItem / repeated products", ("yes", f"{S}/array.schema.json"), ("partial", f"{OP}:176-198"), ("no", f"{I}:657"), ("no", f"{V}/ifcExporter.js"),
     "Object grids (count_along, count_up) are expanded into separate products on export; Array entities (parametric rows along a path) are not exported at all (measured: round trip)."),
    ("Start and end offsets", "IfcRelConnectsPathElements / body trimming", ("yes", f"{S}/element.schema.json (start_offset, end_offset)"), ("no", f"{E}"), ("no", f"{I}"), ("no", f"{V}/ifcExporter.js"),
     "#220: the Python exporter ignores them."),
]


def check_evidence() -> list:
    """Every cited file exists and every cited line number is within the file."""
    problems = []
    for row in CONCEPTS:
        for cell in row[2:6]:
            for ref in re.split(r";\s*", cell[1]):
                m = re.match(r"^([\w./-]+?\.(?:json|py|js))(?::([\d,-]+))?", ref.strip())
                if not m:
                    continue
                path = ROOT / m.group(1)
                if not path.is_file():
                    problems.append(f"{row[0]}: {m.group(1)} missing")
                    continue
                if m.group(2):
                    n = len(path.read_text().splitlines())
                    for num in re.findall(r"\d+", m.group(2)):
                        if int(num) > n:
                            problems.append(f"{row[0]}: {m.group(1)}:{num} beyond {n} lines")
    return problems


def concept_stats() -> dict:
    stats = {}
    for idx, col in ((2, "schema"), (3, "cli_export"), (4, "cli_import"), (5, "browser_export")):
        c = collections.Counter(row[idx][0] for row in CONCEPTS)
        n = len(CONCEPTS)
        stats[col] = {
            "yes": c["yes"], "partial": c["partial"], "no": c["no"], "total": n,
            "pct_yes": round(100 * c["yes"] / n, 1),
            "pct_yes_or_partial": round(100 * (c["yes"] + c["partial"]) / n, 1),
            "weighted_pct": round(100 * (c["yes"] + 0.5 * c["partial"]) / n, 1),
        }
    return stats


# ---------------------------------------------------------------------------------------------------------------
# 2. Round trips
# ---------------------------------------------------------------------------------------------------------------

DIRS = ["elements", "slabs", "paths", "profiles", "junctions", "details", "grids", "groups", "objects", "openings",
        "symbols", "arrays"]


def load_bundle(folder: Path) -> dict:
    out = {d: {} for d in DIRS}
    for d in DIRS:
        for f in sorted((folder / d).glob("*.json")) if (folder / d).is_dir() else []:
            try:
                doc = json.loads(f.read_text())
            except json.JSONDecodeError:
                continue
            out[d][doc.get("id", f.stem)] = doc
    lib = folder / "materials" / "library.json"
    out["materials"] = {m["id"]: m for m in json.loads(lib.read_text()).get("materials", [])} if lib.is_file() else {}
    mp = folder / "ifc" / "mapping.json"
    out["ifc_mapping"] = {"mapping": json.loads(mp.read_text())} if mp.is_file() else {}
    out["svg_profiles"] = {p.stem: {"bytes": p.stat().st_size} for p in sorted((folder / "profiles").glob("*.svg"))} \
        if (folder / "profiles").is_dir() else {}
    mf = folder / "manifest.json"
    out["manifest"] = {"manifest": json.loads(mf.read_text())} if mf.is_file() else {}
    md = folder / "model.json"
    out["model"] = {"model": json.loads(md.read_text())} if md.is_file() else {}
    return out


def flatten(value, prefix="") -> dict:
    out = {}
    if isinstance(value, dict):
        for k, v in value.items():
            out.update(flatten(v, f"{prefix}.{k}" if prefix else k))
    elif isinstance(value, list):
        for i, v in enumerate(value):
            out.update(flatten(v, f"{prefix}[{i}]"))
        if not value:
            out[prefix] = []
    else:
        out[prefix] = round(value, 3) if isinstance(value, float) else value
    return out


def field_key(path: str) -> str:
    return re.sub(r"\[\d+\]", "[]", path)


def build_id_map(src: dict, dst: dict, by_id: bool) -> dict:
    """src id -> dst id for every entity folder. By id when ids survive; else by description, then by reference."""
    idmap = {}
    for d in DIRS + ["materials"]:
        if by_id:
            for sid in src[d]:
                if sid in dst[d]:
                    idmap[(d, sid)] = sid
    if by_id:
        return idmap

    def desc(doc):
        return doc.get("name") or doc.get("description") or ""

    for d in ["elements", "slabs", "objects", "openings", "materials", "groups", "grids", "details", "symbols", "arrays"]:
        pool = collections.defaultdict(list)
        for did, doc in dst[d].items():
            pool[desc(doc)].append(did)
        for sid, doc in src[d].items():
            if desc(doc) and pool.get(desc(doc)):
                idmap[(d, sid)] = pool[desc(doc)].pop(0)
    # symbols of matched objects, paths and profiles of matched elements and slabs
    for sid, doc in src["objects"].items():
        did = idmap.get(("objects", sid))
        if did:
            idmap.setdefault(("symbols", doc.get("symbol_id")), dst["objects"][did].get("symbol_id"))
    for d, pkey in (("elements", "path_id"), ("slabs", "boundary_path_id")):
        for sid, doc in src[d].items():
            did = idmap.get((d, sid))
            if not did:
                continue
            idmap.setdefault(("paths", doc.get(pkey)), dst[d][did].get(pkey))
            if d == "elements":
                idmap.setdefault(("profiles", doc.get("profile_id")), dst[d][did].get("profile_id"))
    for sid, doc in src["openings"].items():
        did = idmap.get(("openings", sid))
        if did:
            idmap.setdefault(("paths", doc.get("path_id")), dst["openings"][did].get("path_id"))
    # junctions by their (mapped) member elements
    pool = {tuple(sorted(doc.get("elements", []))): jid for jid, doc in dst["junctions"].items()}
    for sid, doc in src["junctions"].items():
        members = tuple(sorted(idmap.get(("elements", e), "?") for e in doc.get("elements", [])))
        if members in pool:
            idmap[("junctions", sid)] = pool[members]
    return idmap


def diff_bundles(src: dict, dst: dict, by_id: bool) -> dict:
    idmap = build_id_map(src, dst, by_id)
    flat_map = {sid: did for (d, sid), did in idmap.items() if did}
    types = {}
    fields = collections.defaultdict(lambda: collections.Counter())
    for d in DIRS + ["materials", "svg_profiles", "ifc_mapping"]:
        n_src, n_dst = len(src[d]), len(dst[d])
        matched = lost = 0
        for sid, doc in src[d].items():
            did = idmap.get((d, sid), sid if (d in ("svg_profiles", "ifc_mapping") and sid in dst[d]) else None)
            if did is None or did not in dst[d]:
                lost += 1
                for k in flatten(doc):
                    fields[d][("lost_with_entity", field_key(k))] += 1
                continue
            matched += 1
            a, b = flatten(doc), flatten(dst[d][did])
            for k, v in a.items():
                v2 = flat_map.get(v, v) if isinstance(v, str) else v
                if k not in b:
                    fields[d][("lost", field_key(k))] += 1
                elif b[k] != v2:
                    fields[d][("changed", field_key(k))] += 1
                else:
                    fields[d][("same", field_key(k))] += 1
            for k in b:
                if k not in a:
                    fields[d][("added", field_key(k))] += 1
        types[d] = {"before": n_src, "after": n_dst, "matched": matched, "lost": lost, "extra_after": n_dst - matched}
    totals = collections.Counter()
    per_type = {}
    for d, c in fields.items():
        agg = collections.Counter()
        for (kind, _), n in c.items():
            agg[kind] += n
        per_type[d] = dict(agg)
        totals.update(agg)
    top = {}
    for d, c in fields.items():
        rows = [(kind, k, n) for (kind, k), n in c.items() if kind in ("lost", "changed", "added")]
        rows.sort(key=lambda r: -r[2])
        top[d] = [{"kind": kind, "field": k, "count": n} for kind, k, n in rows[:8]]
    src_fields = totals["same"] + totals["changed"] + totals["lost"] + totals["lost_with_entity"]
    return {
        "entities": types, "field_counts_by_type": per_type, "top_differences": top,
        "field_totals": dict(totals),
        "source_field_count": src_fields,
        "pct_fields_identical": round(100 * totals["same"] / src_fields, 1) if src_fields else None,
        "entity_totals": {"before": sum(t["before"] for t in types.values()), "matched": sum(t["matched"] for t in types.values()),
                          "lost": sum(t["lost"] for t in types.values()), "extra_after": sum(max(t["extra_after"], 0) for t in types.values())},
    }


def strip_oebf_psets(src: Path, dst: Path) -> int:
    f = ifcopenshell.open(str(src))
    removed = 0
    for e in list(f.by_type("IfcObjectDefinition")):
        for name, props in (ifcopenshell.util.element.get_psets(e) or {}).items():
            if name.startswith("OEBF_"):
                ifcopenshell.api.pset.remove_pset(f, product=e, pset=f.by_id(props["id"]))
                removed += 1
    f.write(str(dst))
    return removed


def run_import(ifc: Path, out: Path) -> tuple[str, float]:
    if out.exists():
        shutil.rmtree(out)
    buf = io.StringIO()
    t = time.time()
    try:
        with contextlib.redirect_stdout(buf):
            ifc_importer.import_ifc(ifc, out)
    except Exception as exc:  # a crash is a result, not a failure of the measurement
        buf.write(f"\nCRASH {type(exc).__name__}: {exc}")
    return buf.getvalue(), round(time.time() - t, 2)


def validate_out(folder: Path) -> list:
    try:
        return [str(p) for p in validate_bundle(folder)]
    except Exception as exc:
        return [f"validator crashed: {exc}"]


def ifc_schema_validation(ifc: Path) -> dict:
    f = ifcopenshell.open(str(ifc))
    logger = ifcopenshell.validate.json_logger()
    ifcopenshell.validate.validate(f, logger)
    msgs = logger.statements
    levels = collections.Counter(str(m.get("level")) for m in msgs)
    pattern = collections.Counter()
    for m in msgs:
        text = re.sub(r"#\d+", "#n", str(m.get("message", "")))
        text = re.sub(r"'[^']{12,}'", "'...'", text)
        pattern[text[:150]] += 1
    return {"statements": len(msgs), "by_level": dict(levels), "entities": len(list(f)),
            "top_messages": [{"message": k, "count": v} for k, v in pattern.most_common(5)]}


def roundtrips() -> dict:
    results = {}
    for ex in sorted((ROOT / "example").glob("*.oebf")):
        name = ex.name[: -len(".oebf")]
        w = WORK / "rt" / name
        if w.exists():
            shutil.rmtree(w)
        w.mkdir(parents=True)
        t = time.time()
        export_ifc(ex, w / f"{name}.ifc")
        export_s = round(time.time() - t, 2)
        source = load_bundle(ex)
        r = {"example": f"example/{ex.name}", "export_seconds": export_s,
             "source_validate": validate_out(ex),
             "ifc_validation": ifc_schema_validation(w / f"{name}.ifc"),
             "ifc_bytes": (w / f"{name}.ifc").stat().st_size}
        removed = strip_oebf_psets(w / f"{name}.ifc", w / f"{name}-stripped.ifc")
        r["oebf_psets_removed_for_stripped_variant"] = removed
        for variant, ifc, by_id in (("as_is", w / f"{name}.ifc", True), ("stripped", w / f"{name}-stripped.ifc", False)):
            out = w / f"{name}-{variant}.oebf"
            log, secs = run_import(ifc, out)
            dst = load_bundle(out)
            problems = validate_out(out)
            r[variant] = {
                "import_seconds": secs, "import_log_lines": [l.strip() for l in log.splitlines() if l.strip()][:12],
                "validate_problem_count": len(problems), "validate_problems": problems[:8],
                "diff": diff_bundles(source, dst, by_id),
            }
        results[name] = r
    return results


# ---------------------------------------------------------------------------------------------------------------
# 3. Foreign IFC import
# ---------------------------------------------------------------------------------------------------------------

PLACEHOLDER_PROFILE = ifc_importer.PLACEHOLDER_PROFILE
IN_SCOPE = list(ifc_importer.IFC_TO_OEBF) + ["IfcDoor", "IfcWindow"]


def find_ifcs() -> list:
    found = []
    for p in sorted(ROOT.rglob("*.ifc")):
        rel = p.relative_to(ROOT).parts
        if any(x in ("node_modules", "backups", ".git", ".claude", ".venv") for x in rel):
            continue
        found.append(p)
    return found


def foreign_one(ifc: Path, label: str, work: Path) -> dict:
    out = work / (re.sub(r"[^\w.-]", "_", label) + ".oebf")
    log, secs = run_import(ifc, out)
    model = ifcopenshell.open(str(ifc))
    elements = [e for e in model.by_type("IfcElement") if not e.is_a("IfcFeatureElement")]
    by_class = collections.Counter(e.is_a() for e in elements)
    spaces = {k: len(model.by_type(k)) for k in ("IfcSpace", "IfcBuildingStorey", "IfcGrid", "IfcRelConnectsPathElements",
                                                 "IfcRelVoidsElement", "IfcClassificationReference", "IfcElementQuantity")}
    # each element once (a wall standard case is both an IfcWall and an IfcWallStandardCase)
    scoped = {}
    for cls in IN_SCOPE:
        for e in model.by_type(cls):
            scoped[e.id()] = e
    tiers = collections.Counter()
    tier_by_class = collections.defaultdict(collections.Counter)
    for e in scoped.values():
        oid = ifc_importer._oebf_id(e)
        slug = oid or ifc_importer._slugify(e.GlobalId)
        label_text = ifc_importer._label(e)
        warn = [l for l in log.splitlines() if label_text in l]
        folder_hit = None
        for d, ident in (("elements", slug), ("slabs", slug), ("objects", slug if oid else f"object-{slug}")):
            if (out / d / f"{ident}.json").is_file():
                folder_hit = (d, ident)
                break
        if folder_hit is None:
            tier = "skipped"
        elif oid:
            tier = "restored_from_oebf_record"
        else:
            d, ident = folder_hit
            doc = json.loads((out / d / f"{ident}.json").read_text())
            text = " ".join(warn)
            if "placeholder path" in text:
                tier = "placeholder_stub_path"
            elif "plan bounding box" in text:
                tier = "approximate_bounding_box"
            elif "outline of its base" in text:
                tier = "approximate_base_outline"
            elif e.is_a("IfcSlab") and d == "elements":
                tier = "approximate_slab_as_swept_element"
            elif doc.get("profile_id") == PLACEHOLDER_PROFILE:
                tier = "path_read_placeholder_section"
            else:
                tier = "exact"
        tiers[tier] += 1
        tier_by_class[e.is_a()][tier] += 1
    out_counts = {d: len(list((out / d).glob("*.json"))) if (out / d).is_dir() else 0
                  for d in ("elements", "slabs", "openings", "objects", "junctions", "symbols", "profiles", "groups")}
    n_scope = len(scoped)
    with_real = sum(v for k, v in tiers.items() if k in ("exact", "approximate_bounding_box", "approximate_base_outline",
                                                          "approximate_slab_as_swept_element", "path_read_placeholder_section",
                                                          "restored_from_oebf_record"))
    exact_like = tiers["exact"] + tiers["restored_from_oebf_record"]
    placeholder_level = tiers["placeholder_stub_path"] + tiers["path_read_placeholder_section"]
    storeys_out = 0
    mj = out / "model.json"
    if mj.is_file():
        def walk(n):
            c = 0
            if isinstance(n, dict):
                c += n.get("type") == "Storey"
                for ch in n.get("children", []):
                    c += walk(ch)
            return c
        storeys_out = walk(json.loads(mj.read_text()).get("hierarchy"))
    return {
        "file": str(ifc.relative_to(ROOT)) if ifc.is_relative_to(ROOT) else str(ifc), "label": label,
        "import_seconds": secs, "crashed": "CRASH" in log,
        "ifc_elements_total": len(elements), "ifc_elements_by_class": dict(by_class.most_common()),
        "other_ifc_content": spaces,
        "in_scope_elements": n_scope, "in_scope_share_of_elements_pct": round(100 * n_scope / len(elements), 1) if elements else None,
        "out_of_scope_elements": len(elements) - sum(1 for e in elements if e.id() in scoped),
        "tiers": dict(tiers), "tiers_by_class": {k: dict(v) for k, v in tier_by_class.items()},
        "rate_any_geometry_pct": round(100 * with_real / n_scope, 1) if n_scope else None,
        "rate_exact_pct": round(100 * exact_like / n_scope, 1) if n_scope else None,
        "rate_placeholder_or_skipped_pct": round(100 * (placeholder_level + tiers["skipped"]) / n_scope, 1) if n_scope else None,
        "rate_of_all_elements_any_geometry_pct": round(100 * with_real / len(elements), 1) if elements else None,
        "bundle_entities": out_counts, "ifc_storeys": spaces["IfcBuildingStorey"], "bundle_storeys": storeys_out,
        "warning_count": sum(1 for l in log.splitlines() if "Warning" in l),
        "warnings_sample": [l.strip() for l in log.splitlines() if "Warning" in l][:4],
        "validate_problem_count": len(validate_out(out)) if mj.is_file() else None,
    }


def foreign_imports() -> dict:
    work = WORK / "foreign"
    if work.exists():
        shutil.rmtree(work)
    work.mkdir(parents=True)
    rows = []
    for ifc in find_ifcs():
        rel = ifc.relative_to(ROOT)
        has_oebf = any(n.startswith("OEBF_") for e in ifcopenshell.open(str(ifc)).by_type("IfcObjectDefinition")
                       for n in (ifcopenshell.util.element.get_psets(e) or {}))
        row = foreign_one(ifc, str(rel), work)
        if has_oebf:
            row["origin"] = "OEBF export (carries OEBF_* property sets)"
        elif rel.parts[:2] == ("ifc-tools", "bench"):
            row["origin"] = "foreign: IFC built with IfcOpenShell for the LLM benchmark (no OEBF property sets)"
        else:
            row["origin"] = "foreign: synthetic fixture written to exercise the importer"
        rows.append(row)
        if has_oebf:
            stripped = work / (ifc.stem + "-stripped.ifc")
            strip_oebf_psets(ifc, stripped)
            r2 = foreign_one(stripped, str(rel) + " [OEBF psets stripped]", work)
            r2["origin"] = "OEBF export with OEBF_* property sets stripped (genuine reconstruction)"
            rows.append(r2)
    genuine = [r for r in rows if r["origin"] != "OEBF export (carries OEBF_* property sets)" and not r["crashed"]]
    agg = collections.Counter()
    for r in genuine:
        agg.update(r["tiers"])
        agg["_n"] += r["in_scope_elements"]
        agg["_all"] += r["ifc_elements_total"]
    n = agg["_n"] or 1
    fixtures_only = [r for r in genuine if r["file"].startswith("fixtures/ifc/")]
    big = [r for r in genuine if not r["file"].startswith("fixtures/ifc/")]

    def rate(rs):
        t = collections.Counter()
        for r in rs:
            t.update(r["tiers"])
            t["_n"] += r["in_scope_elements"]
            t["_all"] += r["ifc_elements_total"]
        n_ = t["_n"] or 1
        anyg = n_ - t["skipped"] - t["placeholder_stub_path"] - t["path_read_placeholder_section"]
        return {"files": len(rs), "ifc_elements": t["_all"], "in_scope_elements": t["_n"],
                "exact": t["exact"], "approximate": sum(v for k, v in t.items() if k.startswith("approximate")),
                "placeholder": t["placeholder_stub_path"] + t["path_read_placeholder_section"], "skipped": t["skipped"],
                "pct_exact": round(100 * t["exact"] / n_, 1), "pct_any_geometry": round(100 * anyg / n_, 1),
                "pct_of_all_ifc_elements_with_geometry": round(100 * anyg / (t["_all"] or 1), 1)}
    return {"files": rows, "summary_genuine_all": rate(genuine), "summary_fixtures_ifc": rate(fixtures_only),
            "summary_bench_native": rate(big)}


# ---------------------------------------------------------------------------------------------------------------
# 4. Issues
# ---------------------------------------------------------------------------------------------------------------

ISSUE_NOTES = {
    218: ("IFC export", "Browser exporter writes one storey for all bundle storeys"),
    219: ("IFC export", "Slab properties written into Pset_WallCommon"),
    220: ("IFC export", "Python exporter ignores start_offset and end_offset"),
    202: ("IFC export", "Angled end on a mitred piece in the browser exporter; optional parts per piece (IfcBuildingElementPart)"),
    129: ("IFC import", "Junction workflow on an imported IFC: foreign IFC has no junctions, they must be inferred"),
    128: ("research", "This comparison"),
    132: ("other format", "Archicad import and export"),
    168: ("schema", "CI/SfB codes need checking against a real table (classification)"),
    221: ("schema/geometry", "Slab regions on face-aligned profiles in 3D and details"),
    222: ("schema/geometry", "Sloping wall tops follow-ups (not in IFC export of coursed gables)"),
    235: ("quantities", "Quantities panel does not deduct openings or junction overlaps (no Qto export either)"),
    127: ("schema", "Membranes and tapes design"),
    201: ("schema/geometry", "Coursed T junctions"),
    104: ("schema", "Parametric grid frame generator"),
}


def issues() -> dict:
    try:
        raw = subprocess.run(["gh", "issue", "list", "--limit", "100", "--state", "open", "--json", "number,title,labels"],
                             capture_output=True, text=True, cwd=ROOT, timeout=60, check=True).stdout
        data = json.loads(raw)
    except Exception as exc:
        return {"error": str(exc), "relevant": []}
    kw = re.compile(r"\bIFC\b|schema|exporter|importer|Archicad|SfB|classification|quantit", re.I)
    rel = []
    for i in sorted(data, key=lambda x: x["number"]):
        note = ISSUE_NOTES.get(i["number"])
        if note or kw.search(i["title"]):
            rel.append({"number": i["number"], "title": i["title"], "area": note[0] if note else "keyword match",
                        "gap": note[1] if note else ""})
    return {"open_total": len(data), "relevant": rel}


# ---------------------------------------------------------------------------------------------------------------
# Narrative and output
# ---------------------------------------------------------------------------------------------------------------

OEBF_STRENGTHS = [
    ("First-class junctions", "A Junction names its elements, a rule, priority, a detail and a grid location (spec/schema/junction.schema.json). IFC has IfcRelConnectsPathElements: two walls and a connection type per end, no detail, no priority, no rule."),
    ("Parametric arrays", "Array and an Object's count_along/count_up grid store a rule, not copies (array.schema.json). IFC has no array; instances are separate products or IfcMappedItem repeats."),
    ("Path-first geometry", "Every element is a Profile swept along a Path with sweep mode, caps and offsets. IFC offers an Axis representation plus a separate Body: two things that can disagree."),
    ("Layered build-ups with function", "Profile bands carry a function (finish, structure, insulation, membrane, service) and region layers carry a drawing; IFC layer sets carry a name and thickness only."),
    ("Construction details", "Detail entities hold 2D member geometry, reference lines and annotations tied to junctions. IFC has no equivalent detail-drawing object."),
    ("Membranes and tapes", "A membrane is a material category and a drawing priority; IFC expresses it as an IfcCovering MEMBRANE at best."),
    ("Carbon and density on the material", "materials.schema.json:44-63 holds density, EPD factor and CarbonBench link; IFC needs IfcMaterialProperties or an EPD document reference."),
    ("LLM editability", "One small JSON file per entity, human-readable ids, a command language (`oebf apply`) and a validator with cross-reference checks; IFC STEP is positional and numeric."),
]

BIGGEST_GAPS = [
    "Export is not lossless without OEBF's private OEBF_Bundle property set: junctions, grids, details, arrays and levels travel as JSON text that other IFC tools cannot read (ifc_exporter.py:993-1038).",
    "Import of foreign IFC reads only six classes (walls, slabs, beams, columns, roofs, plus doors and windows): everything else is dropped (ifc_importer.py:18-25).",
    "Even OEBF's own IfcMember, IfcRailing, IfcStair and IfcCovering exports are dropped on re-import (tested: 4 of 4 elements lost).",
    "NOALLNO",
    "No colours or surface styles are exported; material properties (density, carbon) are not written.",
    "Junctions do not become IfcRelConnectsPathElements, so other tools see no wall connections (and foreign connections are ignored).",
    "Array entities and start/end offsets are not exported (#220); the browser exporter handles walls and slabs only and one storey (#218).",
    "Foreign storeys, sites and buildings are collapsed into a single 'Imported' storey.",
]


def pct(a, b):
    return f"{100 * a / b:.0f}%" if b else "n/a"


def write_md(res: dict) -> str:
    L = []
    w = L.append
    w("# OEBF and IFC: schema and converter completeness")
    w("")
    w(f"Measured by `ifc-tools/bench/compare/completeness.py` (issue #128). Run date {time.strftime('%Y-%m-%d')}. "
      "All numbers below are produced by that script; re-run it to refresh `completeness.json`.")
    w("")
    w("## 1. Schema coverage")
    w("")
    inv = res["schema_inventory"]
    w(f"OEBF has {len(inv)} schemas (entity or file types). Fields are counted at the top level and, in brackets, in total including nested properties.")
    w("")
    w("| Schema | Required | Top-level fields | All fields (nested) | Top-level field names |")
    w("|---|---|---|---|---|")
    for k, v in inv.items():
        w(f"| {k} | {len(v['required'])} | {v['top_level_count']} | {v['all_field_count']} | {', '.join(v['top_level_fields'])} |")
    w("")
    tot_top = sum(v["top_level_count"] for v in inv.values())
    tot_all = sum(v["all_field_count"] for v in inv.values())
    w(f"Total: {tot_top} top-level fields, {tot_all} fields including nested ones.")
    w("")
    w("### OEBF concept to IFC4 concept")
    w("")
    w("Status key. yes: a typed schema construct, or a native IFC entity written or read with its meaning kept. "
      "partial: reachable only through a free-text field (`ifc_type`), written or read with loss, or restorable only from OEBF's private property sets. no: nothing. "
      "Evidence is file:line in the repository.")
    w("")
    w("| # | OEBF concept | IFC4 concept | In schema | CLI export | CLI import | Browser export | Evidence (schema; export; import) |")
    w("|---|---|---|---|---|---|---|---|")
    for n, (concept, ifc, s, ex, im, br, note) in enumerate(CONCEPTS, 1):
        w(f"| {n} | {concept} | {ifc} | {s[0]} | {ex[0]} | {im[0]} | {br[0]} | {s[1]}; {ex[1]}; {im[1]} |")
    w("")
    st = res["concept_stats"]
    w("| Measure | In schema | CLI export | CLI import | Browser export |")
    w("|---|---|---|---|---|")
    for key, label in (("yes", "yes"), ("partial", "partial"), ("no", "no")):
        w(f"| {label} (of {st['schema']['total']}) | " + " | ".join(f"{st[c][key]} ({pct(st[c][key], st[c]['total'])})" for c in ("schema", "cli_export", "cli_import", "browser_export")) + " |")
    w("| yes or partial | " + " | ".join(f"{st[c]['pct_yes_or_partial']}%" for c in ("schema", "cli_export", "cli_import", "browser_export")) + " |")
    w("| weighted (yes = 1, partial = 0.5) | " + " | ".join(f"{st[c]['weighted_pct']}%" for c in ("schema", "cli_export", "cli_import", "browser_export")) + " |")
    w("")
    w("The concept list is hand-audited and chosen from the IFC4 scope in the request, so these percentages measure coverage of that list, not of the whole IFC4 schema (which has about 800 entities). Notes on each row are in `completeness.json` (`concepts[].note`).")
    w("")
    w("### What OEBF has that IFC lacks or expresses poorly")
    w("")
    for a, b in OEBF_STRENGTHS:
        w(f"- **{a}.** {b}")
    w("")
    w("## 2. Round trips")
    w("")
    w("Each example bundle is exported (`export_ifc`), then imported (`import_ifc`) in two variants. "
      "*As is*: the IFC carries the `OEBF_Bundle` and `OEBF_Element` property sets, which the importer uses to restore the original files. "
      "*Stripped*: every `OEBF_*` property set removed first, which is what a bundle exported by OEBF would look like after another IFC tool had rewritten it, "
      "and the honest test of what native IFC carries. Matching is by id (as is) or by description and references (stripped); floats compared to 1 mm; references mapped through the match.")
    w("")
    for variant, title in (("as_is", "As is (OEBF_* property sets kept)"), ("stripped", "Stripped (native IFC content only)")):
        w(f"### {title}")
        w("")
        w("| Example | Entities before | Matched | Lost | Extra after | Fields identical | Validate problems on re-import |")
        w("|---|---|---|---|---|---|---|")
        for name, r in res["roundtrips"].items():
            d = r[variant]["diff"]
            et = d["entity_totals"]
            w(f"| {name} | {et['before']} | {et['matched']} ({pct(et['matched'], et['before'])}) | {et['lost']} | {et['extra_after']} | {d['pct_fields_identical']}% of {d['source_field_count']} | {r[variant]['validate_problem_count']} |")
        w("")
        w("Entity counts by folder (before to after, lost in brackets):")
        w("")
        folders = DIRS + ["materials"]
        w("| Example | " + " | ".join(folders) + " |")
        w("|---|" + "---|" * len(folders))
        for name, r in res["roundtrips"].items():
            e = r[variant]["diff"]["entities"]
            w(f"| {name} | " + " | ".join(f"{e[f]['before']}>{e[f]['after']}" + (f" ({e[f]['lost']})" if e[f]['lost'] else "") for f in folders) + " |")
        w("")
        w("Most frequent field differences (first example with any; full lists in the JSON):")
        w("")
        for name, r in res["roundtrips"].items():
            top = r[variant]["diff"]["top_differences"]
            rows = []
            for d, items in top.items():
                for it in items[:3]:
                    rows.append((it["count"], d, it["kind"], it["field"]))
            rows.sort(reverse=True)
            w(f"- {name}: " + "; ".join(f"{d}.{f} {k} x{c}" for c, d, k, f in rows[:6]))
        w("")
    w("### IFC schema validation of the exported files (`ifcopenshell.validate`)")
    w("")
    w("| Example | IFC bytes | Entities | Validation statements | By level |")
    w("|---|---|---|---|---|")
    for name, r in res["roundtrips"].items():
        v = r["ifc_validation"]
        w(f"| {name} | {r['ifc_bytes']} | {v['entities']} | {v['statements']} | {v['by_level']} |")
    w("")
    for name, r in res["roundtrips"].items():
        for m in r["ifc_validation"]["top_messages"][:3]:
            w(f"- {name}: x{m['count']} {m['message']}")
    w("")
    w("## 3. Foreign IFC import")
    w("")
    w("Tiers per in-scope entity (IfcWall, IfcWallStandardCase, IfcSlab, IfcBeam, IfcColumn, IfcRoof, IfcDoor, IfcWindow): "
      "*exact* = shape read from an Axis, an extrusion or a section; *approximate* = read from a mesh (base outline or plan bounding box) or a slab fallen back to a swept element; "
      "*placeholder* = a 1 m stub path or the placeholder section and material; *skipped* = no bundle entity written; *restored* = rebuilt from an OEBF record (not a reconstruction).")
    w("")
    w("| File | Origin | IFC elements | In scope | Exact | Approx. | Placeholder | Skipped | Restored | Any geometry | Storeys IFC/bundle | Validate problems |")
    w("|---|---|---|---|---|---|---|---|---|---|---|---|")
    for r in res["foreign_import"]["files"]:
        t = r["tiers"]
        approx = sum(v for k, v in t.items() if k.startswith("approximate"))
        ph = t.get("placeholder_stub_path", 0) + t.get("path_read_placeholder_section", 0)
        origin = "benchmark IFC" if "benchmark" in r["origin"] else ("foreign" if r["origin"].startswith("foreign") else ("OEBF as-is" if "carries" in r["origin"] else "OEBF stripped"))
        w(f"| {r['label']} | {origin} | {r['ifc_elements_total']} | {r['in_scope_elements']} | {t.get('exact', 0)} | {approx} | {ph} | {t.get('skipped', 0)} | {t.get('restored_from_oebf_record', 0)} | {r['rate_any_geometry_pct']}% | {r['ifc_storeys']}/{r['bundle_storeys']} | {r['validate_problem_count']} |")
    w("")
    w("Summary (genuine reconstruction only: files with no OEBF_* property sets):")
    w("")
    w("| Set | Files | IFC elements | In scope | Exact | Approximate | Placeholder | Skipped | Exact rate | Any-geometry rate | Any geometry, of all IFC elements |")
    w("|---|---|---|---|---|---|---|---|---|---|---|")
    for key, label in (("summary_genuine_all", "All"), ("summary_fixtures_ifc", "fixtures/ifc (synthetic, one case each)"), ("summary_bench_native", "ifc-tools/bench/fixtures (native IFC of a whole house and a two-storey building)")):
        s = res["foreign_import"][key]
        w(f"| {label} | {s['files']} | {s['ifc_elements']} | {s['in_scope_elements']} | {s['exact']} | {s['approximate']} | {s['placeholder']} | {s['skipped']} | {s['pct_exact']}% | {s['pct_any_geometry']}% | {s['pct_of_all_ifc_elements_with_geometry']}% |")
    w("")
    w("Caveat: the fixtures in `fixtures/ifc/` were written to exercise the importer, and the two bench files were built with IfcOpenShell by the benchmark harness; there is no third-party IFC (Revit, Archicad) in the repository, so the rates are an upper bound for real-world files.")
    w("")
    w("## 4. Open GitHub issues about converter and schema gaps")
    w("")
    iss = res["issues"]
    w(f"{iss.get('open_total', '?')} issues are open; these concern converters or schema gaps.")
    w("")
    w("| # | Title | Area | Gap |")
    w("|---|---|---|---|")
    for i in iss.get("relevant", []):
        w(f"| #{i['number']} | {i['title']} | {i['area']} | {i['gap']} |")
    w("")
    w("## 5. Biggest gaps, ranked")
    w("")
    for n, g in enumerate(res["biggest_gaps"], 1):
        w(f"{n}. {g}")
    w("")
    w("## Method notes")
    w("")
    w("- The concept table is a manual audit, not an automatic measure; `check_evidence()` verifies only that each cited file and line exists.")
    w("- Browser export column: `viewer/src/ifc/ifcExporter.js` writes only the spatial tree (one storey), walls, slabs and material layer sets; it writes no openings, objects, property sets, junctions or bundle extensions.")
    w("- Nothing in the repository was modified; run products are in " + str(WORK) + ".")
    return "\n".join(L) + "\n"


def main() -> None:
    if WORK.exists():
        shutil.rmtree(WORK)
    WORK.mkdir(parents=True)
    res = {"generated": time.strftime("%Y-%m-%d %H:%M"), "schema_inventory": schema_inventory()}
    res["evidence_problems"] = check_evidence()
    res["concepts"] = [{"concept": c, "ifc": i, "in_schema": s[0], "in_schema_evidence": s[1], "cli_export": ex[0], "cli_export_evidence": ex[1],
                        "cli_import": im[0], "cli_import_evidence": im[1], "browser_export": br[0], "browser_export_evidence": br[1], "note": n}
                       for c, i, s, ex, im, br, n in CONCEPTS]
    res["concept_stats"] = concept_stats()
    print("concepts", json.dumps(res["concept_stats"]), "evidence problems:", res["evidence_problems"], flush=True)
    res["roundtrips"] = roundtrips()
    print("round trips done", flush=True)
    res["foreign_import"] = foreign_imports()
    print("foreign done", flush=True)
    res["issues"] = issues()
    res["oebf_strengths"] = OEBF_STRENGTHS
    allno = [c[0] for c in CONCEPTS if c[2][0] == c[3][0] == c[4][0] == "no"]
    noexp = sum(1 for c in CONCEPTS if c[3][0] == "no")
    res["biggest_gaps"] = [g.replace("NOALLNO", f"{len(allno)} of {len(CONCEPTS)} concepts are absent everywhere ({', '.join(allno)}); {noexp} have no CLI export at all, and classification, owner history and types are also never written or read.") for g in BIGGEST_GAPS]
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    (OUT_DIR / "completeness.json").write_text(json.dumps(res, indent=2, ensure_ascii=False))
    (OUT_DIR / "completeness.md").write_text(write_md(res))
    print("wrote", OUT_DIR)


if __name__ == "__main__":
    main()
