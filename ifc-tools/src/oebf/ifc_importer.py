import json
import math
import re
import uuid
from pathlib import Path
from datetime import date

import ifcopenshell
import ifcopenshell.geom
import ifcopenshell.util.element as ifc_element
import ifcopenshell.util.placement
import numpy as np

from . import importer_info
from . import archicad_import as archicad
from . import ifc_reconstruct as rebuild
from . import ifc_shapes as shapes
from . import wall_top
from .roof_read import (is_tilted, panel_on_slab, read_roof, read_roof_parts, read_square_roof, rings_overlap,
                        runs_vertically)
from .spaces import in_triangles, point_in_polygon, seed_in_triangles, seed_inside
from .ifc_import_report import ImportReport
from .georeference import read_georeference
from . import ifc_classifications as classif
from . import ifc_attributes
from . import ifc_mapping


IFC_TO_OEBF = {
    "IfcWall": "IfcWall",
    "IfcWallStandardCase": "IfcWall",
    "IfcSlab": "IfcSlab",
    "IfcBeam": "IfcBeam",
    "IfcColumn": "IfcColumn",
    "IfcRoof": "IfcRoof",
    "IfcCovering": "IfcSlab",   # a flat covering is a Slab (a MEMBRANE one a membrane slab); others an IfcCovering element
}


@shapes.keep_shapes()   # each body is built once (#378)
def import_ifc(ifc_path: Path, out_dir: Path, mapping: dict | None = None) -> ImportReport:
    """Import an IFC file into the bundle at `out_dir`. `mapping` is the ifc/mapping.json document whose property
    keys are reused (#353); by default the one already in `out_dir`."""
    model = ifcopenshell.open(str(ifc_path))
    out_dir.mkdir(parents=True, exist_ok=True)

    for sub in ["paths", "profiles", "elements", "materials", "junctions", "arrays", "symbols", "groups", "objects", "openings", "spaces", "schema", "ifc"]:
        (out_dir / sub).mkdir(exist_ok=True)
    _copy_schemas(out_dir)

    projects = model.by_type("IfcProject")
    project = projects[0] if projects else None
    project_name = project.Name if project and project.Name else ifc_path.stem

    source_file = _Source(Path(ifc_path).name)
    source_file.application = archicad.authoring_application(model)
    from_archicad = archicad.is_archicad(model)
    bundle = _bundle_props(project)
    on_disk, broken_mapping = ifc_mapping.read_document(out_dir / "ifc" / "mapping.json")
    if broken_mapping:
        print("  Warning: ifc/mapping.json is not a readable JSON object; it is left as it is")
    existing_mapping = mapping if mapping is not None else on_disk
    file_mapping = ifc_mapping.sanitise(bundle.get("Mapping"))
    details, grids, levels = _restore_bundle_extensions(bundle, out_dir)
    storeys = Storeys(model, levels)
    group_id = storeys.default

    elements, slabs = [], []
    groups = {}     # group id -> ids of the entities it holds
    imported = {}   # element id -> entity, for restoring junctions
    placeholder_used = False
    # profiles and property mappings rebuilt from IFC made by other tools
    rebuilt = Rebuilt(ifc_mapping.PropertyKeys(existing_mapping, file_mapping))
    cut_boxes = {}        # element id -> world points of the solids a boolean cut out of it
    slab_cuts = {}        # slab id -> plan rings (world metres) of the upright solids a boolean cut out of it (#258)
    slab_parts = {}       # slab id -> the ids of all the slabs its product was read as, that one first (#395)
    report = ImportReport(str(source_file), model.schema)
    source_file.report = report
    used_element_ids = {lv["id"] for lv in storeys.levels} | set(storeys.nodes) | {DEFAULT_GROUP}
    # free-standing objects an OEBF export recorded (#349): their products are claimed before any other path reads them,
    # and their ids and symbol ids are reserved before anything else is given one
    records = [r for r in _recorded_objects(model, bundle) if r[0] not in used_element_ids]
    used_element_ids |= {r[0] for r in records}
    claimed = {e.id() for r in records for _, e in r[3]}
    recorded_symbols = {r[2]["id"] for r in records}
    proxies = ([(p, archicad.proxy_type(p)) for p in _by_number(model, "IfcBuildingElementProxy")] if from_archicad else [])
    proxies = [(p, t) for p, t in proxies if t]
    groups_of_work = [(ifc_type, oebf_type, _by_number(model, ifc_type)) for ifc_type, oebf_type in IFC_TO_OEBF.items()]
    groups_of_work += [("IfcBuildingElementProxy", oebf_type, [p for p, t in proxies if t == oebf_type])
                       for oebf_type in dict.fromkeys(t for _, t in proxies)]
    done = {e.id() for _, _, entities in groups_of_work for e in entities}
    # every other element with a body of its own: footings, stairs, railings, members, plates, furniture... (#298)
    groups_of_work += [(None, None, [e for e in _other_elements(model, done | claimed, report)])]
    seen = set(claimed)
    for node_id, node in storeys.containers().items():   # sites, buildings and facilities are kept (#326)
        report.imported(node["entity"], "spatial", node_id)
    assemblies = []   # (whole, group id): aggregates with no body of their own, written as groups below (#324)
    free_objects, free_symbols, free_hosts = [], {}, {}   # free-standing objects (#316), their symbols, IFC id -> object id
    # a restored symbol's id is taken, so that no generated symbol overwrites it (#349)
    free_symbols.update({("recorded", sid): sid for sid in recorded_symbols})
    mesh_objects = set()   # the ids of the free-standing objects whose body was kept as a mesh (#328)

    def keep_free(entity, object_id, mesh):
        free_objects.append(object_id)
        free_hosts[entity.id()] = object_id
        if mesh:
            mesh_objects.add(object_id)
        groups.setdefault(storeys.of(entity), []).append(object_id)
        report.imported(entity, "object", object_id, mesh=mesh)

    for ifc_type, group_type, entities in groups_of_work:
        for entity in entities:
            if entity.id() in seen:   # by_type("IfcWall") also returns each IfcWallStandardCase
                continue
            seen.add(entity.id())
            oebf_type = group_type or _OEBF_TYPE.get(entity.is_a(), entity.is_a())
            element_id = _fresh(_oebf_id(entity) or _slugify(entity.GlobalId or str(uuid.uuid4())), used_element_ids)
            restored = _restore_entity(bundle, element_id, out_dir, _provenance(entity, source_file),
                                       _cls(entity).get("classifications"), ifc_attributes.attributes(entity),
                                       remap=lambda props: rebuilt.restored_properties(entity, props, file_mapping))
            # a mesh object an OEBF export wrote (#328): a faceted body under an OEBF id comes back as a mesh object
            oebf_mesh = not restored and _oebf_id(entity) is not None and _faceted(entity)
            got = None
            if restored:
                kind, parent = restored
                _warn_if_moved(entity, element_id, out_dir, kind)
            elif not _has_body(entity) and _is_assembly(entity):
                assemblies.append((entity, element_id))   # a roof made of slabs, say (#324)
                continue
            elif ifc_type is not None and not _has_body(entity) and _parts(entity):
                report.folded(entity, f"its {len(_parts(entity))} parts")
                continue
            elif ((ifc_type is None and _is_free_standing(entity)) or oebf_mesh) and _array_instance(entity) > 1:
                report.skipped(entity, f"instance {_array_instance(entity)} of an arrayed object an OEBF export wrote; "
                                       "the first instance is re-imported")
                continue
            elif oebf_mesh and _write_mesh_object(entity, element_id, _element_type(entity, oebf_type), storeys.of(entity),
                                                  out_dir, rebuilt, free_symbols, source_file, _mesh_body(entity)):
                keep_free(entity, element_id, True)
                continue
            elif ifc_type is None and _is_free_standing(entity) and (got := _import_free_object(
                    entity, element_id, storeys.of(entity), out_dir, rebuilt, free_symbols, source_file)):
                keep_free(entity, element_id, got[1])
                continue
            elif ifc_type is None and _oebf_id(entity):
                report.skipped(entity, "an OEBF export wrote it as an object; only doors and windows in openings and "
                                       "free-standing stairs, ramps, railings and furniture are re-imported")
                continue
            elif _as_slab(entity, oebf_type) and _process_slab(entity, element_id, storeys.of(entity), out_dir, rebuilt,
                                                               source_file, slab_cuts, slab_parts, used_element_ids):
                kind, parent = "slab", storeys.of(entity)
            elif _as_slab(entity, oebf_type) and _faceted_slab(entity, element_id, storeys.of(entity), out_dir, rebuilt,
                                                               source_file):
                kind, parent = "slab", storeys.of(entity)   # a flat faceted slab (#328)
            else:
                elem_type, parent = _element_type(entity, oebf_type), storeys.of(entity)
                # any other faceted slab (sloping, irregular) is kept as a mesh; another body is swept as an element
                got = (_as_slab(entity, oebf_type) and (_faceted_mesh(entity) or _tilted_mesh(entity))) or _process_element(
                    entity, element_id, elem_type, parent, out_dir, rebuilt, cut_boxes, source_file)
                if isinstance(got, _MeshBody):
                    # a faceted body that no swept element reads exactly: a free-standing mesh object (#328)
                    if _write_mesh_object(entity, element_id, elem_type, parent, out_dir, rebuilt, free_symbols,
                                          source_file, got):
                        keep_free(entity, element_id, True)
                        continue
                    # no mesh could be made of it: the old approximation
                    got = _process_element(entity, element_id, elem_type, parent, out_dir, rebuilt, cut_boxes,
                                           source_file, mesh_ok=False)
                if got and _as_slab(entity, oebf_type):
                    _warn_not_level(entity)
                if not got:
                    report.skipped(entity, "its shape could not be read")
                    continue
                kind = "element"
            written = slab_parts.get(element_id, [element_id])
            (slabs if kind == "slab" else elements).extend(written)
            groups.setdefault(parent, []).extend(written)
            imported[element_id] = entity
            report.imported(entity, kind, element_id)

    if from_archicad:
        done = sum(1 for p, _ in proxies if p in imported.values())
        print(f"  Archicad IFC detected ({source_file.application or 'application not named'}): {done} proxies imported by classification")

    # after the elements, so that they keep their place in their storey's children (#349)
    written_symbols = set()
    for object_id, record, symbol, instances in records:
        lead = instances[0][1]
        if symbol["id"] not in written_symbols:
            written_symbols.add(symbol["id"])
            _write_recorded_symbol(symbol, out_dir)
        _restore_free_object(object_id, record, instances, storeys.of(lead), out_dir, rebuilt, file_mapping, source_file)
        free_objects.append(object_id)
        free_hosts[lead.id()] = object_id
        groups.setdefault(storeys.of(lead), []).append(object_id)
        report.imported(lead, "object", object_id, mesh=symbol.get("geometry_definition") == "mesh")
        for n, instance in instances[1:]:
            report.folded(instance, f"object {object_id} (instance {n} of its array)")

    junctions = _restore_junctions(imported, out_dir)
    openings, objects = _import_openings(model, imported, out_dir, groups, group_id, rebuilt, cut_boxes, source_file,
                                         bundle, slab_cuts, used_ids=set(free_objects), free_hosts=free_hosts,
                                         mesh_ids=mesh_objects, storeys=storeys,
                                         file_mapping=file_mapping, claimed=claimed,
                                         recorded_ids={r[0] for r in records}, recorded_symbols=recorded_symbols,
                                         slab_parts=slab_parts)
    objects = free_objects + objects

    part_ids = {entity.id(): eid for eid, entity in imported.items()}
    part_ids.update(free_hosts)
    assembly_groups = _write_assemblies(assemblies, part_ids, storeys, out_dir, rebuilt, source_file, report, slab_parts)

    spaces = _import_spaces(model, storeys, out_dir, used_element_ids, groups, source_file)
    # after every product is imported, so any member (a space, an opening, an assembly) can be a child (#325)
    ifc_groups = _write_ifc_groups(model, report, used_element_ids, out_dir, rebuilt, source_file, slab_parts)

    _write_manifest(out_dir, project_name)
    georef = read_georeference(model)
    report.georeference = georef is not None
    _write_model(out_dir, elements, junctions, details, grids, storeys.levels, slabs=slabs, groups=groups, openings=openings,
                 objects=objects, spaces=spaces, georeference=georef, spatial=storeys, source_file=source_file,
                 project_name=project.Name if project is not None and project.Name else None,
                 storey_classifications=storeys.classifications, assembly_groups=assembly_groups,
                 ifc_groups=ifc_groups)
    _write_profiles(bundle, out_dir)
    placeholder_used = rebuilt.placeholder_used
    _write_materials(out_dir, model, bundle, placeholder_used or rebuilt.placeholder_material_used, report,
                     extra=rebuilt.colour_materials.values())
    if placeholder_used:
        _write_placeholder_profile(out_dir)
    rebuilt.write(out_dir)
    if not broken_mapping:
        ifc_mapping.write_document(out_dir, existing_mapping, file_mapping, rebuilt.keys.mapping)
    for entity in imported.values():
        # the parts of an imported element (a wall written as parts, #202) are in it
        for rel in getattr(entity, "IsDecomposedBy", None) or ():
            for part in rel.RelatedObjects or ():
                report.folded(part, f"{entity.is_a()} {_oebf_id(entity) or entity.GlobalId}")
    report.finish(model)
    return report


# The OEBF ifc_type an element of another class is imported with
_OEBF_TYPE = {"IfcWallStandardCase": "IfcWall", "IfcWallElementedCase": "IfcWall", "IfcSlabStandardCase": "IfcSlab",
              "IfcSlabElementedCase": "IfcSlab", "IfcBeamStandardCase": "IfcBeam", "IfcColumnStandardCase": "IfcColumn",
              "IfcMemberStandardCase": "IfcMember", "IfcPlateStandardCase": "IfcPlate"}

# Element classes handled elsewhere: doors and windows with the openings they fill, openings with their hosts
_HANDLED_LATER = ("IfcDoor", "IfcWindow", "IfcOpeningElement")


def _by_number(model, ifc_class) -> list:
    """The products of a class in STEP number order, as the browser importer reads them (#346). by_type groups those of
    a supertype by their own class. The first product read gets a property key or a profile id that several share."""
    return sorted(model.by_type(ifc_class), key=lambda e: e.id())


def _other_elements(model, done, report):
    """The elements of the classes IFC_TO_OEBF does not list that can be imported as an element of their own: not a
    door, window or opening (handled with the openings), nor a class skipped by design (reinforcement, a virtual
    element), nor a spatial aggregate with no body of its own (folded into its parts, which are imported themselves;
    one of elements is an assembly, kept for import_ifc to write as a group, #324), nor a
    part of an element that has a body (folded into it). One with no body at all is skipped."""
    from .ifc_import_report import skip_reason
    out = []
    for entity in _by_number(model, "IfcElement"):
        if entity.id() in done or any(entity.is_a(c) for c in _HANDLED_LATER) or entity.is_a("IfcFeatureElementSubtraction"):
            continue
        reason = skip_reason(entity)
        if reason:
            report.skipped(entity, reason)
            continue
        whole = _whole(entity)
        if whole is not None and _has_body(whole):
            report.folded(entity, f"{whole.is_a()} {whole.Name or whole.GlobalId}")
            continue
        if not _has_body(entity):
            parts = _parts(entity)
            if _is_assembly(entity):
                out.append(entity)   # written as a group by import_ifc (#324)
            elif parts:
                report.folded(entity, f"its {len(parts)} part{'s' if len(parts) != 1 else ''}")
            else:
                report.skipped(entity, "it has no body shape")
            continue
        out.append(entity)
    return out


# Products that stand free of any wall (#316): imported as free-standing Objects with a box Symbol of their size
_FREE_STANDING = ("IfcStair", "IfcStairFlight", "IfcRamp", "IfcRampFlight", "IfcRailing", "IfcFurnishingElement")


def _is_free_standing(entity) -> bool:
    return any(entity.is_a(c) for c in _FREE_STANDING)


def _array_instance(entity) -> int:
    """The instance number an OEBF export gave one of an arrayed object's IFC products (OEBF_Element.Instance), else 1."""
    value = (_psets(entity).get("OEBF_Element") or {}).get("Instance")
    return value if isinstance(value, int) and not isinstance(value, bool) else 1


# ── free-standing objects recorded in OEBF_Bundle (#349) ──────────────────────

def _is_number(value, limit=1e9) -> bool:
    """A finite JSON number of a believable size (the file is untrusted; bool is not a number)."""
    return isinstance(value, (int, float)) and not isinstance(value, bool) and -limit <= value <= limit


def _is_id(value) -> bool:
    return isinstance(value, str) and len(value) <= 200 and _SLUG.fullmatch(value) is not None


def _usable_object(record, object_id, symbols) -> bool:
    """Whether a recorded Object can be restored (#349): the record and its symbol name plain ids (they name the files
    written), and its position, turn and array are finite numbers within the schema's limits."""
    if not (isinstance(record, dict) and _is_id(object_id) and record.get("id") == object_id):
        return False
    position, symbol_id = record.get("position"), record.get("symbol_id")
    if not (isinstance(position, dict) and set(position) == {"x", "y", "z"} and all(map(_is_number, position.values()))):
        return False
    if not (_is_id(symbol_id) and isinstance(symbols.get(symbol_id), dict) and symbols[symbol_id].get("id") == symbol_id):
        return False
    if "rotation_deg" in record and not _is_number(record["rotation_deg"]):
        return False
    if "array" not in record:
        return True
    grid = record["array"]
    if not isinstance(grid, dict):
        return False
    counts = (grid.get("count_along", 1), grid.get("count_up", 1))
    spacings = (grid.get("spacing_along_m", 0), grid.get("spacing_up_m", 0))
    return (all(isinstance(c, int) and not isinstance(c, bool) and 1 <= c <= 500 for c in counts)
            and all(_is_number(s) and s >= 0 for s in spacings))


def _recorded_objects(model, bundle: dict) -> list:
    """[(object id, record, symbol, [(instance, product)])] for the objects of OEBF_Bundle that have products in the
    file (#349), whatever their class. Instances are in ascending order, so the first is the lead; a second product of
    one (id, instance) is a copy made in another tool and is not claimed. Objects in their leads' STEP order."""
    objects, symbols = bundle.get("Objects"), bundle.get("Symbols")
    if not isinstance(objects, dict) or not isinstance(symbols, dict):
        return []
    found = {}
    for entity in _by_number(model, "IfcElement"):
        if entity.is_a("IfcFeatureElementSubtraction"):
            continue
        object_id = _oebf_id(entity)
        if object_id in objects and _usable_object(objects[object_id], object_id, symbols):
            found.setdefault(object_id, {}).setdefault(max(_array_instance(entity), 1), entity)
    out = [(oid, objects[oid], symbols[objects[oid]["symbol_id"]], sorted(by_n.items(), key=lambda i: i[0]))
           for oid, by_n in found.items()]
    return sorted(out, key=lambda r: r[3][0][1].id())


def _array_offset(record, instance, turn_deg):
    """Where the exporter puts instance n of an array from the first: n = j * count_along + i + 1, i along the turned
    width and j up."""
    grid = record.get("array") or {}
    j, i = divmod(instance - 1, grid.get("count_along", 1))
    along = i * grid.get("spacing_along_m", 0)
    r = math.radians(turn_deg)
    return np.array([math.cos(r) * along, math.sin(r) * along, j * grid.get("spacing_up_m", 0)], dtype=float)


def _origin(entity):
    """The world origin of the product's ObjectPlacement in metres, or None."""
    if getattr(entity, "ObjectPlacement", None) is None:
        return None
    try:
        m = ifcopenshell.util.placement.get_local_placement(entity.ObjectPlacement)
        return np.array([float(m[k][3]) for k in range(3)]) * rebuild.unit_scale(entity)
    except Exception:
        return None


def _write_recorded_symbol(symbol, out_dir) -> None:
    mesh = symbol.get("mesh")
    compact = isinstance(mesh, dict) and isinstance(mesh.get("vertices"), list) and isinstance(mesh.get("triangles"), list)
    (out_dir / "symbols" / f"{symbol['id']}.json").write_text(
        _symbol_text(symbol) + "\n" if compact else json.dumps(symbol, indent=2))


def _restore_free_object(object_id, record, instances, group_id, out_dir, rebuilt, file_mapping, source_file) -> None:
    """Write the Object an OEBF export recorded (#349). Its recorded position and turn are kept while the lead product
    stands there; else they are read from the IFC, so that a move made in another tool is not lost. The array is
    always the record's."""
    lead_n, lead = instances[0]
    position, turn = record["position"], record.get("rotation_deg", 0.0)
    moved = False
    origin = _origin(lead)
    if origin is not None:
        ifc_turn = _plan_turn(lead)
        expected = np.array([position["x"], position["y"], position["z"]]) + _array_offset(record, lead_n, turn)
        if np.linalg.norm(origin - expected) > 1e-3 or abs((ifc_turn - turn + 180) % 360 - 180) > 0.01:
            moved, turn = True, ifc_turn
            at = origin - _array_offset(record, lead_n, turn)
            position = {k: round(float(v), 4) + 0.0 for k, v in zip("xyz", at)}
            print(f"  Warning: {object_id} was moved or turned in the other tool; its position in the IFC was taken")
    grid = record.get("array") or {}
    astray = len(instances) != grid.get("count_along", 1) * grid.get("count_up", 1)
    for n, entity in instances[1:]:
        at = _origin(entity)
        if origin is not None and at is not None:
            expected = origin + _array_offset(record, n, turn) - _array_offset(record, lead_n, turn)
            astray = astray or np.linalg.norm(at - expected) > 1e-3
    if astray:
        print(f"  Warning: {object_id}: its instances in the file differ from its array (missing, added or moved); "
              "the array in the OEBF record was kept")
    doc = {**record, "position": position, "parent_group_id": group_id}
    if moved and ("rotation_deg" in record or turn != 0):
        doc["rotation_deg"] = turn
    if source_file:
        doc["provenance"] = _provenance(lead, source_file)
    doc = _replace_classifications(doc, _cls(lead).get("classifications"))
    if isinstance(doc.get("properties"), dict):
        doc["properties"] = rebuilt.restored_properties(lead, doc["properties"], file_mapping)
    attributes = ifc_attributes.attributes(lead)
    if attributes:
        properties = doc.get("properties") if isinstance(doc.get("properties"), dict) else {}
        doc["properties"] = {**properties, **attributes}
    (out_dir / "objects" / f"{object_id}.json").write_text(json.dumps(doc, indent=2))


def _plan_turn(entity) -> float:
    """Degrees anticlockwise from +X of the product's ObjectPlacement X axis seen from above; 0 when it has none or
    its X axis is upright."""
    try:
        m = ifcopenshell.util.placement.get_local_placement(entity.ObjectPlacement)
        x, y = float(m[0][0]), float(m[1][0])
        if math.hypot(x, y) < 1e-6:
            return 0.0
        turn = math.degrees(math.atan2(y, x))
        turn = round(turn, 4) + 0.0
        return 0.0 if abs(turn) < 1e-4 else turn
    except Exception:
        return 0.0


def free_box(points, turn_deg):
    """(position {x, y, z}, width, depth, height) of the box that holds world `points` in a plan frame turned by
    `turn_deg`: width along the turned X, depth along the turned Y; position the centre of its bottom face."""
    r = math.radians(turn_deg)
    c, s = math.cos(r), math.sin(r)
    pts = np.asarray(points, dtype=float)
    u = pts[:, 0] * c + pts[:, 1] * s
    v = -pts[:, 0] * s + pts[:, 1] * c
    uc, vc = (u.min() + u.max()) / 2, (v.min() + v.max()) / 2
    position = {"x": round(float(uc * c - vc * s), 4), "y": round(float(uc * s + vc * c), 4),
                "z": round(float(pts[:, 2].min()), 4)}
    return position, float(u.max() - u.min()), float(v.max() - v.min()), float(pts[:, 2].max() - pts[:, 2].min())


def _class_kind(ifc_class: str) -> str:
    """'IfcStairFlight' -> 'stair-flight'."""
    return re.sub(r"(?<!^)(?=[A-Z])", "-", ifc_class[3:] if ifc_class.startswith("Ifc") else ifc_class).lower()


def _import_free_object(entity, object_id, group_id, out_dir, rebuilt, symbols, source_file=None):
    """A stair, ramp, railing or piece of furniture as a free-standing Object (#316) with a Symbol of its own: a box of
    its size, the box read from its body in the product's own plan frame, when the body is exactly that box; else its
    body kept as a mesh (#328). Returns (object id, kept as a mesh), or None when its body gives no box (it is then
    imported as an element)."""
    points = shapes.mesh_points(entity)   # the whole body: a stair flight or a table is often several solids
    if points is None:
        points = rebuild.solid_points(entity)
    if points is None or len(points) < 2:
        return None
    turn = _plan_turn(entity)
    position, width, depth, height = free_box(points, turn)
    if min(width, depth, height) < 1e-3:
        return None
    tri = shapes.mesh_triangles(entity)
    if tri is not None and len(tri[1]) <= shapes.MESH_MAX_TRIANGLES:
        r = math.radians(turn)
        if not shapes.is_box(tri[0], (math.cos(r), math.sin(r))):
            if _write_mesh_object(entity, object_id, entity.is_a(), group_id, out_dir, rebuilt, symbols, source_file,
                                  _MeshBody(*tri), entity.Name or entity.is_a()):
                return object_id, True
    ifc_class = entity.is_a()
    predefined = getattr(entity, "PredefinedType", None)
    predefined = predefined if predefined and predefined not in ("NOTDEFINED", "USERDEFINED") else None
    w, d, h = (int(round(v * 1000)) for v in (width, depth, height))
    key = (ifc_class, predefined, w, d, h)
    if key not in symbols:
        kind = _class_kind(ifc_class)
        symbol_id = f"symbol-imported-{kind}-{w}x{d}x{h}"
        taken = set(symbols.values())
        if symbol_id in taken and predefined:
            symbol_id += f"-{_slugify(predefined)}"
        symbol_id = _fresh(symbol_id, taken)
        symbols[key] = symbol_id
        sym = {
            "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/symbol.schema.json", "id": symbol_id, "type": "Symbol",
            "description": f"Imported {kind.replace('-', ' ')}, {w} x {d} x {h} mm",
            "ifc_type": ifc_class,
            "parameters": {"width_m": round(width, 4), "depth_m": round(depth, 4), "height_m": round(height, 4)},
            "geometry_definition": "box",
        }
        if predefined:
            sym["ifc_predefined_type"] = predefined
        (out_dir / "symbols").mkdir(exist_ok=True)
        (out_dir / "symbols" / f"{symbol_id}.json").write_text(json.dumps(sym, indent=2))
    doc = {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/object.schema.json", "id": object_id, "type": "Object",
        "description": entity.Name or ifc_class, "ifc_type": ifc_class,
        "symbol_id": symbols[key], "position": position, "rotation_deg": turn,
        "parameter_overrides": {},
        "parent_group_id": group_id,
        "properties": {"imported_from_ifc": True, **(rebuilt.properties(entity) if rebuilt else {})},
        **_cls(entity),
        **({"provenance": _provenance(entity, source_file)} if source_file else {}),
    }
    (out_dir / "objects" / f"{object_id}.json").write_text(json.dumps(doc, indent=2))
    return object_id, False


# ── bodies kept as meshes (#328) ─────────────────────────────────────────────

class _MeshBody:
    """A body to keep as a mesh (#328): its world vertices (n x 3) and triangles (m x 3), from the geometry engine."""

    def __init__(self, verts, faces, why=None):
        self.verts, self.faces, self.why = verts, faces, why


def _is_sweep(item) -> bool:
    return _is_a(item, "IfcSweptAreaSolid") or _is_a(item, "IfcSweptDiskSolid")


def _body_solids(entity) -> list:
    return [i for i, _, _ in rebuild.body_items(entity) if not i.is_a("IfcCurve")]


def _faceted(entity) -> bool:
    """Whether every body item is a face set or a faceted BREP, as the OEBF exporters write a mesh symbol (#328)."""
    items = _body_solids(entity)
    return bool(items) and all(_is_a(i, "IfcTessellatedFaceSet") or _is_a(i, "IfcFacetedBrep") for i in items)


def _mesh_body(entity):
    tri = shapes.mesh_triangles(entity)
    return _MeshBody(*tri) if tri is not None else None


def _faceted_mesh(entity):
    """The body as a mesh when it is faceted (as the browser importer's meshBody reads it) and of no more than
    MESH_MAX_TRIANGLES; else None."""
    if not _faceted(entity):
        return None
    body = _mesh_body(entity)
    return body if body is not None and len(body.faces) <= shapes.MESH_MAX_TRIANGLES else None


def _exact_box(verts, box) -> bool:
    """Whether the vertices are exactly the box box_axis read round them: an upright prism whose plan points are the
    four corners of that rectangle (as the browser importer's isExactBox)."""
    if not shapes.upright_prism(verts):
        return False
    return shapes.is_box(verts, np.subtract(box["end"][:2], box["start"][:2]))


def _local_mesh(verts, faces, turn_deg):
    """The mesh in the frame of a free-standing object turned by `turn_deg` (#328): (position {x, y, z}, vertices,
    triangles, (width, depth, height)). The position is the centre of the bottom face of the box round the mesh in the
    turned frame; the vertices are relative to it, rounded to 0.1 mm, duplicates welded; triangles that lose a corner
    to the welding or have no area are dropped. None when no triangle is left."""
    r = math.radians(turn_deg)
    c, s = math.cos(r), math.sin(r)
    pts = np.asarray(verts, dtype=float)
    u = pts[:, 0] * c + pts[:, 1] * s
    v = -pts[:, 0] * s + pts[:, 1] * c
    uc, vc, z0 = (u.min() + u.max()) / 2, (v.min() + v.max()) / 2, float(pts[:, 2].min())
    # relative to the unrounded centre, so identical bodies placed apart give identical vertices
    local = np.round(np.column_stack([u - uc, v - vc, pts[:, 2] - z0]), 4) + 0.0
    index, vertices, remap = {}, [], []
    for row in local.tolist():
        key = tuple(row)
        if key not in index:
            index[key] = len(vertices)
            vertices.append(list(key))
        remap.append(index[key])
    remap = np.asarray(remap)
    tris = remap[np.asarray(faces, dtype=int)]
    distinct = (tris[:, 0] != tris[:, 1]) & (tris[:, 1] != tris[:, 2]) & (tris[:, 0] != tris[:, 2])
    tris = tris[distinct]
    if len(tris):
        vs = np.asarray(vertices)
        area = np.linalg.norm(np.cross(vs[tris[:, 1]] - vs[tris[:, 0]], vs[tris[:, 2]] - vs[tris[:, 0]]), axis=1)
        tris = tris[area > 1e-10]
    if not len(tris):
        return None
    used = np.unique(tris)   # drop vertices only dropped triangles used
    if len(used) < len(vertices):
        renumber = {int(old): n for n, old in enumerate(used)}
        vertices = [vertices[int(i)] for i in used]
        tris = np.vectorize(renumber.get)(tris)
    vs = np.asarray(vertices)
    size = tuple(round(float(vs[:, k].max() - vs[:, k].min()), 4) for k in range(3))
    position = {"x": round(float(uc * c - vc * s), 4) + 0.0, "y": round(float(uc * s + vc * c), 4) + 0.0,
                "z": round(z0, 4) + 0.0}
    return position, vertices, tris.tolist(), size


def _mesh_material(entity, rebuilt) -> str:
    """The material a mesh is drawn in (#328): the product's (as a slab's), else a material of the colour its body is
    drawn in (mat-colour-rrggbb), else the placeholder."""
    lp = rebuild.layer_profile(entity)
    name = max(lp["layers"], key=lambda l: l["thickness"])["material_name"] if lp else rebuild.primary_material(entity)
    if name and rebuild.slugify(name):
        return rebuild.material_id(name)
    from .ifc_colours import product_colour
    colour = product_colour(entity)
    if colour:
        hex_, opacity = colour
        mid = f"mat-colour-{hex_[1:]}" + (f"-{int(round(opacity * 100))}" if opacity is not None else "")
        rebuilt.colour_materials.setdefault(mid, {
            "id": mid, "type": "Material", "name": f"Colour {hex_}" + (f" at {opacity:g} opacity" if opacity is not None else ""),
            "category": "imported", "colour_hex": hex_, **({"opacity": opacity} if opacity is not None else {}),
            "ifc_material_name": f"Colour {hex_}", "properties": {}, "interactions": {},
        })
        return mid
    rebuilt.placeholder_material_used = True
    return PLACEHOLDER_MATERIAL


def _symbol_text(doc) -> str:
    """A symbol's JSON with the mesh written compactly: one vertex or triangle per line (#328)."""
    mesh = doc.get("mesh")
    if not mesh:
        return json.dumps(doc, indent=2)
    rows = lambda items: ",\n".join("      " + json.dumps(i) for i in items)
    body = ('{\n    "vertices": [\n' + rows(mesh["vertices"]) + '\n    ],\n    "triangles": [\n' + rows(mesh["triangles"])
            + "\n    ]" + (',\n    "material_id": ' + json.dumps(mesh["material_id"]) if mesh.get("material_id") else "")
            + "\n  }")
    return json.dumps({**doc, "mesh": "\u0000mesh"}, indent=2).replace('"\\u0000mesh"', body)


def _mesh_symbol(symbols, out_dir, ifc_type, predefined, vertices, triangles, material, size) -> str:
    """The id of a mesh symbol of these vertices, triangles and material (#328); identical meshes share one."""
    key = ("mesh", ifc_type, predefined, material, tuple(map(tuple, vertices)), tuple(map(tuple, triangles)))
    if key in symbols:
        return symbols[key]
    kind = _class_kind(ifc_type)
    symbol_id = _fresh(f"symbol-mesh-{kind}", set(symbols.values()))
    symbols[key] = symbol_id
    w, d, h = size
    sym = {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/symbol.schema.json", "id": symbol_id, "type": "Symbol",
        "description": f"Imported {kind.replace('-', ' ')} mesh, {len(triangles)} triangles, "
                       f"{int(round(w * 1000))} x {int(round(d * 1000))} x {int(round(h * 1000))} mm",
        "ifc_type": ifc_type,
        "parameters": {"width_m": w, "depth_m": d, "height_m": h},
        "geometry_definition": "mesh",
        "mesh": {"vertices": vertices, "triangles": triangles, "material_id": material},
    }
    if predefined:
        sym["ifc_predefined_type"] = predefined
    (out_dir / "symbols").mkdir(exist_ok=True)
    (out_dir / "symbols" / f"{symbol_id}.json").write_text(_symbol_text(sym) + "\n")
    return symbol_id


def _write_mesh_object(entity, object_id, ifc_type, group_id, out_dir, rebuilt, symbols, source_file, body,
                       description=None):
    """The product as a free-standing Object whose Symbol is its body kept as a mesh (#328), placed and turned as the
    product is. Returns the object id, or None when the body gives no mesh (none, or more than MESH_MAX_TRIANGLES)."""
    if body is None or len(body.faces) > shapes.MESH_MAX_TRIANGLES:
        return None
    turn = _plan_turn(entity)
    got = _local_mesh(body.verts, body.faces, turn)
    if got is None:
        return None
    position, vertices, triangles, size = got
    material = _mesh_material(entity, rebuilt)
    symbol_id = _mesh_symbol(symbols, out_dir, ifc_type, _predefined_type(entity), vertices, triangles, material, size)
    doc = {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/object.schema.json", "id": object_id, "type": "Object",
        "description": description or archicad.description(entity), "ifc_type": ifc_type,
        "symbol_id": symbol_id, "position": position, "rotation_deg": turn,
        "parameter_overrides": {},
        "parent_group_id": group_id,
        "properties": {"imported_from_ifc": True, **(rebuilt.properties(entity) if rebuilt else {})},
        **_cls(entity),
        **({"provenance": _provenance(entity, source_file)} if source_file else {}),
    }
    (out_dir / "objects").mkdir(exist_ok=True)
    (out_dir / "objects" / f"{object_id}.json").write_text(json.dumps(doc, indent=2))
    items = _body_solids(entity)
    why = body.why or f"its body ({items[0].is_a() if items else 'unknown'}) is not a sweep"
    print(f"  Warning: {_label(entity)}: {why}; it was kept as a mesh")
    return object_id


def _faceted_slab(entity, slab_id, group_id, out_dir, rebuilt, source_file=None) -> bool:
    """A slab or covering whose body is not a sweep but a flat upright prism with one outline at its base (#328): a
    Slab with that outline, the elevation of its top face and its depth. False for any other body."""
    items = _body_solids(entity)
    if not items or any(_is_sweep(i) for i in items):
        return False
    tri = shapes.mesh_triangles(entity)
    if tri is None or len(tri[1]) > shapes.MESH_MAX_TRIANGLES:
        return False
    levels = shapes.upright_prism(tri[0])
    loop = shapes.base_loop(*tri, tol=shapes.MESH_TOL) if levels else None
    ring = _clean_ring(_drop_collinear(loop)) if loop else None   # before the rounding, which bends a straight run
    if not ring:
        return False
    z0, z1 = levels
    _write_slab(entity, slab_id, group_id, out_dir, rebuilt, source_file, ring, z1 - z0, z1)
    return True


def _drop_collinear(ring):
    """The ring without corners that lie on the line between their neighbours; None when fewer than three are left."""
    if not ring:
        return None
    out = list(ring)
    changed = True
    while changed and len(out) > 3:
        changed = False
        for i in range(len(out)):
            a, b, c = out[i - 1], out[i], out[(i + 1) % len(out)]
            if abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) < 1e-8:
                out.pop(i)
                changed = True
                break
    return out if len(out) >= 3 else None


def _parts(entity) -> list:
    return [p for rel in getattr(entity, "IsDecomposedBy", None) or () for p in rel.RelatedObjects or ()]


def _is_assembly(entity) -> bool:
    """An IfcElement that is the whole of an IfcRelAggregates with at least one IfcElement part (#324); the caller
    checks it has no body of its own."""
    return entity.is_a("IfcElement") and any(p.is_a("IfcElement") for p in _parts(entity))


def _ordered_parts(entity) -> list:
    """The parts in the order of the IfcRelAggregates RelatedObjects; several relations in ascending STEP id."""
    rels = sorted((r for r in getattr(entity, "IsDecomposedBy", None) or () if r.is_a("IfcRelAggregates")),
                  key=lambda r: r.id())
    return [p for rel in rels for p in rel.RelatedObjects or ()]


def _predefined_type(entity):
    """PredefinedType (IFC2X3 IfcRoof: ShapeType) unless unset, NOTDEFINED or USERDEFINED."""
    for name in ("PredefinedType", "ShapeType"):
        value = getattr(entity, name, None) if _has_attr(entity, name) else None
        if isinstance(value, str) and value not in ("NOTDEFINED", "USERDEFINED"):
            return value
    return None


def _has_attr(entity, name) -> bool:
    try:
        return any(a.name() == name for a in entity.wrapped_data.declaration().as_entity().all_attributes())
    except Exception:
        return False


def _write_assemblies(assemblies, part_ids, storeys, out_dir, rebuilt, source_file, report, slab_parts=None) -> list:
    """One Group file per assembly (#324). `part_ids` maps IFC entity ids to the ids of imported elements, slabs and
    objects; `slab_parts` the id of a product read as several slabs to all of theirs (#395). Returns the group ids,
    parents before nested groups."""
    by_entity = {whole.id(): gid for whole, gid in assemblies}
    depth = {}

    def depth_of(whole):
        if whole.id() not in depth:
            depth[whole.id()] = 0
            depth[whole.id()] = 1 + max([depth_of(w) for w in (_whole(whole),) if w is not None and w.id() in by_entity],
                                        default=-1)
        return depth[whole.id()]

    ordered = sorted(assemblies, key=lambda a: depth_of(a[0]))   # stable: file order within a level
    (out_dir / "groups").mkdir(exist_ok=True)
    ids = []
    for whole, gid in ordered:
        children = []
        for part in _ordered_parts(whole):
            child = by_entity.get(part.id()) or part_ids.get(part.id())
            if child and child not in children:
                children.extend((slab_parts or {}).get(child, [child]))
        doc = {"$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json", "id": gid, "type": "Group",
               "description": whole.Name or whole.is_a(), "ifc_type": whole.is_a()}
        if whole.Name:
            doc["name"] = whole.Name
        predefined = _predefined_type(whole)
        if predefined:
            doc["ifc_predefined_type"] = predefined
        doc.update({
            "parent_group_id": storeys.of(whole),
            "children": children,
            "properties": {"imported_from_ifc": True, **rebuilt.properties(whole)},
            **_cls(whole),
            "provenance": _provenance(whole, source_file),
        })
        (out_dir / "groups" / f"{gid}.json").write_text(json.dumps(doc, indent=2))
        report.imported(whole, "group", gid)
        ids.append(gid)
    return ids


# IfcGroup subclasses that describe analysis or asset data, not the building: not imported (#325)
_NOT_GROUPS = ("IfcStructuralLoadGroup", "IfcStructuralResultGroup", "IfcStructuralAnalysisModel", "IfcAsset",
               "IfcInventory")


def _is_a(entity, cls) -> bool:
    try:
        return entity.is_a(cls)
    except Exception:   # a class the file's schema does not have
        return False


def _write_ifc_groups(model, report, used, out_dir, rebuilt, source_file, slab_parts=None) -> list:
    """One Group file per IfcGroup, IfcSystem, IfcZone... (#325): ifc_type, name, predefined type, the imported
    members as children (in the order of the IfcRelAssignsToGroup RelatedObjects, several relations in ascending STEP
    id), properties, classifications and provenance, and no parent_group_id (a system may span storeys). A member
    that was not imported is not a child; a group with no imported member is still written. `used` holds the ids
    taken so far; the ids of openings and other products the report lists are added to it. `slab_parts` as in
    _write_assemblies. Returns the group ids in file order."""
    entities = sorted((g for g in model.by_type("IfcGroup") if not any(_is_a(g, c) for c in _NOT_GROUPS)),
                      key=lambda g: g.id())
    if not entities:
        return []
    used.update(report.imported_ids())
    ids = {}
    for entity in entities:
        ids[entity.id()] = _fresh(_oebf_id(entity) or _slugify(entity.GlobalId or str(uuid.uuid4())), used)
    rels = {}
    for rel in sorted(model.by_type("IfcRelAssignsToGroup"), key=lambda r: r.id()):
        if rel.RelatingGroup is not None:
            rels.setdefault(rel.RelatingGroup.id(), []).append(rel)
    (out_dir / "groups").mkdir(exist_ok=True)
    out = []
    for entity in entities:
        gid = ids[entity.id()]
        members = list(dict.fromkeys(o for rel in rels.get(entity.id(), []) for o in rel.RelatedObjects or ()))
        children, kept = [], 0
        for member in members:
            child = ids.get(member.id()) or report.imported_id(member)
            if child and child != gid and child not in children:
                children.extend((slab_parts or {}).get(child, [child]))
                kept += 1
        doc = {"$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json", "id": gid, "type": "Group",
               "description": entity.Name or entity.is_a(), "ifc_type": entity.is_a()}
        if entity.Name:
            doc["name"] = entity.Name
        predefined = _predefined_type(entity)
        if predefined:
            doc["ifc_predefined_type"] = predefined
        properties = {"imported_from_ifc": True, **rebuilt.properties(entity)}
        long_name = ifc_attributes.long_name(entity)
        if long_name:
            properties[ifc_attributes.LONG_NAME] = long_name
        doc.update({"children": children, "properties": properties, **_cls(entity),
                    "provenance": _provenance(entity, source_file)})
        (out_dir / "groups" / f"{gid}.json").write_text(json.dumps(doc, indent=2))
        report.imported(entity, "group", gid, members=(len(members), kept))
        out.append(gid)
    return out


def _whole(entity):
    """The element this one is aggregated into, or None."""
    for rel in getattr(entity, "Decomposes", None) or ():
        if rel.is_a("IfcRelAggregates") and rel.RelatingObject.is_a("IfcElement"):
            return rel.RelatingObject
    return None


def _has_body(entity) -> bool:
    return any(not item.is_a("IfcCurve") for item, _, _ in rebuild.body_items(entity))


def _as_slab(entity, oebf_type) -> bool:
    """Read as a Slab (a closed outline extruded) first: slabs, roofs with a body of their own (#371, as the browser
    importer), and coverings (#298)."""
    return oebf_type in ("IfcSlab", "IfcRoof") or entity.is_a("IfcCovering")


def _element_type(entity, oebf_type) -> str:
    """The ifc_type of an element read by sweeping: a covering that is not a flat outline stays an IfcCovering."""
    return "IfcCovering" if entity.is_a("IfcCovering") else oebf_type


_SLUG = re.compile(r"^[a-z0-9][a-z0-9-]*$")


_GLOBAL_ID = re.compile(r"^[0-9A-Za-z_$]{22}$")


class _Source(str):
    """The source file name, carrying the authoring application the file names (#132) to every _provenance call, and
    the import report (#298) to every place that imports or skips a product."""
    application = None
    report = None


def _skip(source_file, entity, reason, detail=None) -> None:
    """A product that is not imported: into the import report (#298), which prints the warning, else printed."""
    report = getattr(source_file, "report", None)
    if report is not None:
        report.skipped(entity, reason, detail)
    else:
        print(f"  Warning: skipped {_label(entity)}: {reason}" + (f" ({detail})" if detail else ""))


def _record(source_file, entity, kind, oebf_id) -> None:
    report = getattr(source_file, "report", None)
    if report is not None:
        report.imported(entity, kind, oebf_id)


def _provenance(entity, source_file) -> dict:
    """Where an imported entity came from (#287). `entity` is None for an opening made from a boolean cut."""
    doc = {"format": "ifc", "file": str(source_file)}
    if getattr(source_file, "application", None):
        doc["application"] = source_file.application
    if entity is not None:
        gid = getattr(entity, "GlobalId", None)
        if isinstance(gid, str) and _GLOBAL_ID.match(gid):
            doc["global_id"] = gid
        doc["ifc_class"] = entity.is_a()
    return doc


def _cls(entity) -> dict:
    """`{"classifications": [...]}` for an IFC object, or {} when it has none (#322)."""
    items = classif.classifications(entity) if entity is not None else []
    return {"classifications": items} if items else {}


def _cls_own(entity) -> dict:
    """As `_cls`, without a type object's: for the project and the spatial nodes (#354)."""
    items = classif.classifications(entity, with_type=False) if entity is not None else []
    return {"classifications": items} if items else {}


def _psets(entity) -> dict:
    try:
        return ifc_element.get_psets(entity) or {}
    except Exception:
        return {}


def _oebf_id(entity):
    """The id an OEBF export recorded on this element, when it is a valid id."""
    value = (_psets(entity).get("OEBF_Element") or {}).get("OebfId")
    return value if isinstance(value, str) and _SLUG.match(value) else None


DEFAULT_GROUP = "storey-imported"   # the storey of elements that are in no IfcBuildingStorey

# The spatial classes kept as hierarchy nodes (#326): node type and id prefix. A storey is a Storey node as well (#299).
NODE_PREFIX = {"Storey": "storey-", "Building": "building-", "Site": "site-", "Facility": "facility-",
               "FacilityPart": "facility-part-"}
CONTAINER_TYPES = ("Site", "Building", "Facility", "FacilityPart")


def spatial_kind(entity):
    """(node type, ifc_type) of a spatial element kept as a hierarchy node, else None. An IfcBuilding whose ObjectType
    names a facility class (an OEBF IFC4 export) is read back as that class."""
    if _is_a(entity, "IfcBuildingStorey"):
        return "Storey", entity.is_a()
    if _is_a(entity, "IfcBuilding"):
        object_type = getattr(entity, "ObjectType", None)
        kind = ifc_attributes.facility_kind(object_type)
        return (kind, object_type) if kind else ("Building", entity.is_a())
    if _is_a(entity, "IfcSite"):
        return "Site", entity.is_a()
    if _is_a(entity, "IfcFacilityPart"):
        return "FacilityPart", entity.is_a()
    if _is_a(entity, "IfcFacility"):
        return "Facility", entity.is_a()
    return None


def _spatial_name(entity, ifc_type) -> str:
    return entity.Name or getattr(entity, "LongName", None) or (ifc_type[3:] if ifc_type.startswith("Ifc") else ifc_type)


class Storeys:
    """The spatial structure of the file (#299, #326): one storey group per IfcBuildingStorey, with its name and
    elevation, and one hierarchy node per IfcSite, IfcBuilding, IfcFacility and IfcFacilityPart.

    `levels` are the storeys an OEBF export recorded in OEBF_Bundle; an IFC storey with the same name and elevation is
    that level again, so a round trip keeps its ids. `of(entity)` is the id of the nearest kept node above the entity
    (through IfcRelContainedInSpatialStructure, a space or other spatial element, or the whole it is a part of): a
    storey group, or a container node (site, building, facility); an entity under no node is in `default`: the first
    recorded level, else DEFAULT_GROUP. `storey_of(entity)` is the same for a space, which must be on a storey."""

    def __init__(self, model, levels=()):
        self.levels = [{"id": lv["id"], "name": lv.get("name") or lv["id"], "elevation": float(lv["elevation"])}
                       for lv in levels if isinstance(lv, dict) and isinstance(lv.get("id"), str) and _SLUG.match(lv["id"])
                       and isinstance(lv.get("elevation"), (int, float))]
        self.default = self.levels[0]["id"] if self.levels else DEFAULT_GROUP
        self._group = {}   # IFC spatial entity id -> node id (storey or container)
        self.classifications = {}   # group id -> the storey's classification items (#322)
        self.nodes = {}    # node id -> {type, id, name, ifc_type, global_id, entity, parent (node id or None)}
        self.project = None
        used, matched = {lv["id"] for lv in self.levels} | {DEFAULT_GROUP}, set()
        for storey in model.by_type("IfcBuildingStorey"):
            name = storey.Name or getattr(storey, "LongName", None) or "Storey"
            z = _storey_elevation(storey)
            level = next((lv for lv in self.levels if lv["id"] not in matched and lv["name"] == name
                          and abs(lv["elevation"] - z) < 1e-3), None)
            if level is None:
                level = {"id": _fresh(f"storey-{_slugify(name) or 'unnamed'}", used), "name": name, "elevation": z}
                self.levels.append(level)
            matched.add(level["id"])
            self._group[storey.id()] = level["id"]
            self.nodes[level["id"]] = {"type": "Storey", "id": level["id"], "name": name, "ifc_type": storey.is_a(),
                                       "global_id": storey.GlobalId, "entity": storey}
            items = classif.storey_classifications(storey)
            if items:
                self.classifications[level["id"]] = items
        # file order: a walk down IfcRelAggregates from the project, relations by ascending STEP id
        projects = model.by_type("IfcProject")
        self.project = projects[0] if projects else None
        self._order = {}
        for project in projects:
            self._visit(project)
        kept = {}
        for cls in ("IfcSite", "IfcBuilding", "IfcFacility", "IfcFacilityPart"):
            try:
                found = model.by_type(cls)
            except Exception:   # a class the file's schema does not have
                found = []
            for entity in found:
                kept.setdefault(entity.id(), entity)
        for entity in sorted(kept.values(), key=self._rank):
            node_type, ifc_type = spatial_kind(entity)
            name = _spatial_name(entity, ifc_type)
            node_id = _fresh(f"{NODE_PREFIX[node_type]}{_slugify(name) or 'unnamed'}", used)
            self._group[entity.id()] = node_id
            self.nodes[node_id] = {"type": node_type, "id": node_id, "name": name, "ifc_type": ifc_type,
                                   "global_id": entity.GlobalId, "entity": entity}
        for node in self.nodes.values():
            node["parent"] = self._parent(node["entity"])

    def _visit(self, entity):
        if entity.id() in self._order:
            return
        self._order[entity.id()] = len(self._order)
        rels = sorted((r for r in getattr(entity, "IsDecomposedBy", None) or () if r.is_a("IfcRelAggregates")),
                      key=lambda r: r.id())
        for rel in rels:
            for child in rel.RelatedObjects or ():
                self._visit(child)

    def _rank(self, entity):
        return (self._order.get(entity.id(), len(self._order)), entity.id())

    def _parent(self, entity):
        """The node id of the nearest kept spatial element the entity is aggregated into, else None (the project)."""
        node, seen = ifc_element.get_aggregate(entity), {entity.id()}
        while node is not None and node.id() not in seen:
            seen.add(node.id())
            if node.id() in self._group:
                return self._group[node.id()]
            node = ifc_element.get_aggregate(node) or _container(node)
        return None

    def of(self, entity, fallback=None) -> str:
        """The node the entity is in: its nearest storey or container, else `fallback`, else the default storey."""
        node, seen = entity, set()
        while node is not None and node.id() not in seen:
            seen.add(node.id())
            if node.id() in self._group:
                return self._group[node.id()]
            node = _container(node) or ifc_element.get_aggregate(node)
        return fallback or self.default

    def storey_of(self, entity) -> str:
        """The storey a space is on: its nearest node when that is a storey, else `default` (#326)."""
        found = self.of(entity)
        return found if found not in self.containers() else self.default

    def containers(self) -> dict:
        """{node id: node} for the sites, buildings and facilities, in file order."""
        return {nid: n for nid, n in self.nodes.items() if n["type"] in CONTAINER_TYPES}

    def hierarchy(self, project_name, levels, groups) -> dict:
        """The model.json hierarchy (#326): the kept nodes nested as in the file, node children first (in file
        order), then the ids of the products each holds. `levels` are the storeys to write (with the default storey
        when anything fell to it), `groups` maps node ids to the products they hold. A storey with no IFC storey
        behind it (the default storey, a recorded level) hangs from the project root after the nodes."""
        level_ids = {lv["id"] for lv in levels}
        nodes = {nid: n for nid, n in self.nodes.items() if n["type"] != "Storey" or nid in level_ids}
        out = {}
        for nid, n in nodes.items():
            doc = {"type": n["type"], "id": nid, "name": n["name"], "description": n["name"], "ifc_type": n["ifc_type"]}
            if isinstance(n.get("global_id"), str) and n["global_id"]:
                doc["global_id"] = n["global_id"]
            if n["type"] == "Storey":
                doc["elevation"] = next(lv["elevation"] for lv in levels if lv["id"] == nid)
            else:
                doc.update(_cls_own(n["entity"]))   # a storey's are on its group (#354)
            doc["children"] = []
            out[nid] = doc
        root = {"type": "Project", "id": "project-root", "description": project_name or "Imported",
                **_cls_own(self.project), "children": []}
        for nid in sorted(nodes, key=lambda i: self._rank(nodes[i]["entity"])):
            parent = nodes[nid].get("parent")
            (out[parent]["children"] if parent in out else root["children"]).append(out[nid])
        for lv in levels:
            if lv["id"] not in out:
                out[lv["id"]] = {"type": "Storey", "id": lv["id"], "name": lv.get("name", lv["id"]),
                                 "description": lv.get("name", lv["id"]), "elevation": lv["elevation"], "children": []}
                root["children"].append(out[lv["id"]])
        for nid, doc in out.items():
            doc["children"].extend(groups.get(nid, []))
        return root


def _container(entity):
    try:
        return ifc_element.get_container(entity)
    except Exception:
        return None


def _placement_z(entity) -> float:
    """Metres: the world height of the entity's placement, else 0."""
    if getattr(entity, "ObjectPlacement", None) is not None:
        try:
            return round(float(ifcopenshell.util.placement.get_local_placement(entity.ObjectPlacement)[2][3])
                         * rebuild.unit_scale(entity), 6)
        except Exception:
            pass
    return 0.0


def _storey_elevation(storey) -> float:
    """Metres: the world height of the storey's placement (which places what it holds), else its Elevation, else 0."""
    scale = rebuild.unit_scale(storey)
    if storey.ObjectPlacement is not None:
        try:
            return round(float(ifcopenshell.util.placement.get_local_placement(storey.ObjectPlacement)[2][3]) * scale, 6)
        except Exception:
            pass
    return round(float(storey.Elevation) * scale, 6) if storey.Elevation is not None else 0.0
SCHEMA_DIR = Path(__file__).resolve().parents[3] / "spec" / "schema"


def _copy_schemas(out_dir: Path) -> None:
    """Give the bundle the schema set it is checked against, plus the index file the manifest names."""
    files = sorted(SCHEMA_DIR.glob("*.schema.json")) if SCHEMA_DIR.is_dir() else []
    if not files:
        print(f"  Warning: schemas not found at {SCHEMA_DIR}; the bundle cannot be validated")
        return
    for f in files:
        (out_dir / "schema" / f.name).write_text(f.read_text())
    (out_dir / "schema" / "oebf-schema.json").write_text(json.dumps({
        "$schema": "http://json-schema.org/draft-07/schema#",
        "$id": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1",
        "$comment": "SPDX-License-Identifier: Apache-2.0",
        "title": "OEBF Schema Bundle v0.1",
        "description": "Combined OEBF schema bundle. Entity files reference individual sub-schemas by $id (e.g. https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/element.schema.json). Validators should load the individual schema files from this bundle's schema/ directory.",
        "definitions": {
            "schemaVersion": "0.1.0",
            "entityTypes": sorted(f.name[: -len(".schema.json")] for f in files),
            "uriPattern": "https://al4st41r.github.io/OpenEditableBimFormat/schema/{version}/{type}.schema.json",
            "localResolution": "schema/{type}.schema.json",
        },
    }, indent=2))


_BUNDLE_TYPES = {"Details": dict, "Grids": list, "Levels": list, "Elements": dict, "Slabs": dict, "Openings": dict,
                 "Objects": dict, "Symbols": dict, "Paths": dict, "Profiles": dict, "Materials": list, "Mapping": dict}


def _bundle_props(project) -> dict:
    """The OEBF_Bundle property set decoded: each key holds JSON text. A key is left out when absent, unreadable or not
    of its JSON type; so are entries that are not objects (in an array: objects with a string id), except those of
    Mapping, which ifc_mapping.sanitise checks. Each is warned about."""
    props = _psets(project).get("OEBF_Bundle", {}) if project else {}
    out = {}
    for key, kind in _BUNDLE_TYPES.items():
        if not props.get(key):
            continue
        try:
            value = json.loads(props[key])
        except (ValueError, TypeError, RecursionError):
            print(f"  Warning: OEBF_Bundle.{key} is not valid JSON; ignored")
            continue
        if not isinstance(value, kind):
            print(f"  Warning: OEBF_Bundle.{key} is not a JSON {'object' if kind is dict else 'array'}; ignored")
            continue
        if key != "Mapping":
            count = len(value)
            if kind is dict:
                value = {k: v for k, v in value.items() if isinstance(v, dict)}
            else:
                value = [v for v in value if isinstance(v, dict) and isinstance(v.get("id"), str)]
            if n := count - len(value):
                print(f"  Warning: OEBF_Bundle.{key}: {n} {'entry' if n == 1 else 'entries'} of the wrong type ignored")
        out[key] = value
    return out


def _restore_entity(bundle: dict, entity_id: str, out_dir: Path, provenance=None, classifications=None, attributes=None,
                    remap=None):
    """Write the element or slab (and its path) an OEBF export recorded. Returns (kind, parent group) or None.
    The IFC attributes (#323) in the IFC replace those of the record, as classifications do. `remap` gives the
    record's properties the keys this bundle's mapping uses (#353)."""
    for key, folder, kind, path_key in (("Elements", "elements", "element", "path_id"), ("Slabs", "slabs", "slab", "boundary_path_id")):
        doc = (bundle.get(key) or {}).get(entity_id)
        if not isinstance(doc, dict):
            continue
        ref = doc.get(path_key)
        path = (bundle.get("Paths") or {}).get(ref) if isinstance(ref, str) else None
        if not isinstance(path, dict):
            return None
        # The id names the file written below, so it must be a plain slug and the one the element refers to.
        if not _SLUG.match(str(path.get("id", ""))) or path["id"] != doc.get(path_key):
            return None
        (out_dir / folder).mkdir(exist_ok=True)
        if provenance:
            doc = {**doc, "provenance": provenance}   # the record may come from an earlier import
        doc = _replace_classifications(doc, classifications)
        if remap and isinstance(doc.get("properties"), dict):
            doc = {**doc, "properties": remap(doc["properties"])}
        if attributes:
            properties = doc.get("properties") if isinstance(doc.get("properties"), dict) else {}
            doc = {**doc, "properties": {**properties, **attributes}}
        (out_dir / folder / f"{entity_id}.json").write_text(json.dumps(doc, indent=2))
        (out_dir / "paths" / f"{path['id']}.json").write_text(json.dumps(path, indent=2))
        parent = doc.get("parent_group_id")
        return kind, parent if isinstance(parent, str) and parent else DEFAULT_GROUP
    return None


def _replace_classifications(doc: dict, classifications) -> dict:
    """The IFC's classifications replace those of a restored record (#322); none in the IFC leaves the record's."""
    if classifications:
        return {**doc, "classifications": classifications}
    return doc


def _write_profiles(bundle: dict, out_dir: Path) -> None:
    for profile_id, doc in (bundle.get("Profiles") or {}).items():
        if not isinstance(doc, dict) or not isinstance(doc.get("json"), dict) or not _SLUG.match(str(profile_id)):
            continue
        (out_dir / "profiles" / f"{profile_id}.json").write_text(json.dumps(doc["json"], indent=2))
        if isinstance(doc.get("svg"), str) and doc["svg"]:
            (out_dir / "profiles" / f"{profile_id}.svg").write_text(doc["svg"])


def _csv(value) -> list:
    return [v for v in str(value or "").split(",") if v]


def _restore_junctions(imported: dict, out_dir: Path) -> list:
    """Rebuild junction files from the OEBF_Junction_<id> property sets on the imported elements."""
    found = {}
    for entity in imported.values():
        for name, props in _psets(entity).items():
            if name.startswith("OEBF_Junction_") and props.get("JunctionId") and props["JunctionId"] not in found:
                found[props["JunctionId"]] = props

    written = []
    for junction_id, p in sorted(found.items()):
        elements = [e for e in _csv(p.get("Elements")) if e in imported]
        if len(elements) < 2 or not _SLUG.match(junction_id):
            print(f"  Warning: junction {junction_id} needs two imported elements; skipped")
            continue
        junction = {
            "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/junction.schema.json",
            "id": junction_id,
            "type": "Junction",
            "description": f"Imported junction {junction_id}",
            "elements": elements,
            "rule": p.get("Rule") or "butt",
            "priority": [e for e in _csv(p.get("Priority")) if e in imported],
        }
        if p.get("DetailId"):
            junction["detail_id"] = p["DetailId"]
        if all(p.get(k) for k in ("GridId", "AxisA", "AxisB", "LevelId")):
            junction["location"] = {
                "grid_id": p["GridId"], "axes": [p["AxisA"], p["AxisB"]],
                "level_id": p["LevelId"], "level_offset_m": float(p.get("LevelOffsetM", 0.0)),
            }
        overrides = {k[len("Override_"):]: float(v) for k, v in p.items() if k.startswith("Override_")}
        if overrides:
            junction["detail_overrides"] = overrides
        if p.get("Mirrored") is True:
            junction["detail_mirrored"] = True
        (out_dir / "junctions").mkdir(exist_ok=True)
        (out_dir / "junctions" / f"{junction_id}.json").write_text(json.dumps(junction, indent=2))
        written.append(junction_id)
    return written


def _restore_bundle_extensions(bundle: dict, out_dir: Path):
    """Details, grids and levels from the project's OEBF_Bundle property set (empty when it has none)."""
    details, grids, levels = bundle.get("Details", {}), bundle.get("Grids", []), bundle.get("Levels", [])
    written = {"details": [], "grids": []}
    for sub, docs in (("details", details.values()), ("grids", grids)):
        for doc in docs:
            if isinstance(doc, dict) and isinstance(doc.get("id"), str) and _SLUG.match(doc["id"]):
                (out_dir / sub).mkdir(exist_ok=True)
                (out_dir / sub / f"{doc['id']}.json").write_text(json.dumps(doc, indent=2))
                written[sub].append(doc["id"])
    return written["details"], written["grids"], levels



class Rebuilt:
    """What is rebuilt from IFC written by other tools: profiles from layer sets, and the property mapping."""

    def __init__(self, keys=None):
        self.placeholder_used = False
        self.placeholder_material_used = False
        self.colour_materials = {}   # material id -> Material of the colour a mesh body is drawn in (#328)
        self.profiles = {}        # profile id -> (json, svg)
        self._by_signature = {}   # build-up signature -> profile id
        self.keys = keys or ifc_mapping.PropertyKeys()   # the property mapping (#353)

    def properties(self, entity) -> dict:
        """The entity's property sets as OEBF properties. A property already mapped keeps its key, as in the browser
        importer (#346, #353); a key already mapped to another set gets its set in front."""
        out = self.keys.assign(*rebuild.properties(entity))
        # presentation layer and classification (#132): a property set value of the same name wins
        for key, value in archicad.extra_properties(entity).items():
            out.setdefault(key, value)
        # Description, ObjectType, Tag and type name (#323): they win over a property set key of the same name
        out.update(ifc_attributes.attributes(entity))
        return out

    def restored_properties(self, entity, properties: dict, file_mapping: dict | None) -> dict:
        """The properties of a record an OEBF export carried, keyed for this bundle (#353)."""
        targets = (file_mapping["property_sets"] if file_mapping is not None
                   else ifc_mapping.recover_targets(entity, properties))
        return self.keys.restore(properties, targets)

    def profile_for(self, entity, thickness=None, height=None, centred=False) -> str:
        """The id of a profile for this entity: its layer set, else one layer of its material, else the placeholder.
        A wall's height, when the IFC gives it, goes on the profile as height_limit_m (walls of other heights get
        profiles of their own). `centred`: the path is the middle of the wall, so the build-up is centred on it."""
        lp = rebuild.layer_profile(entity) or rebuild.constituent_profile(entity, thickness)
        if lp is not None and centred:
            lp = {**lp, "origin": None}
        if lp is None and thickness:
            name = rebuild.primary_material(entity)
            if name:
                kind = rebuild.material_kind(entity)
                if kind not in ("IfcMaterial", "IfcMaterialLayerSet"):
                    print(f"  Warning: {_label(entity)}: its {kind} gives no layer thicknesses; {name!r} was used for the whole thickness")
                lp = {"name": name, "layers": [{"name": name, "material_name": name, "thickness": round(float(thickness), 6)}], "origin": None}
        if lp is None and thickness and height:
            # no material: the placeholder material, but at the wall's own thickness and height
            self.placeholder_material_used = True
            lp = {"name": "unknown-material", "origin": None,
                  "layers": [{"name": "Imported", "material_name": "Imported", "thickness": round(float(thickness), 6)}]}
        if lp is None:
            self.placeholder_used = True
            return PLACEHOLDER_PROFILE
        height = round(float(height), 4) if height and height > 0 else None
        sig = rebuild.profile_signature(lp) + f"|o{rebuild.profile_origin_x(lp)}" + (f"|h{height}" if height else "")
        if sig not in self._by_signature:
            base = f"profile-imported-{rebuild.slugify(lp['name']) or rebuild.slugify(lp['layers'][0]['material_name']) or 'layers'}"
            pid, n = base, 1
            while pid in self.profiles:
                n += 1
                pid = f"{base}-{n}"
            self._by_signature[sig] = pid
            self.profiles[pid] = _profile_files(pid, lp, height)
        return self._by_signature[sig]

    def region_profile_for(self, entity, regions, note=None, sources=None) -> str:
        """The id of a profile whose regions are the entity's section. Each region takes the material of the profile
        set's entry for the IFC profile it came from (`sources`), else the entity's material."""
        name = rebuild.primary_material(entity)
        by_profile = rebuild.profile_set_materials(entity) if sources else {}
        named = [by_profile.get(src, (name, None)) for src in (sources or [None] * len(regions))]
        materials = [(rebuild.material_id(n) if n and rebuild.slugify(n) else PLACEHOLDER_MATERIAL, n or "Imported", label)
                     for n, label in named]
        if any(m == PLACEHOLDER_MATERIAL for m, _, _ in materials):
            self.placeholder_material_used = True
        sig = "region|" + "|".join(m for m, _, _ in materials) + "|" + ";".join(",".join(f"{x:.4f}:{y:.4f}" for x, y in r) for r in regions)
        if sig not in self._by_signature:
            label = rebuild.slugify(getattr(entity, "Name", None) or "") or rebuild.slugify(entity.is_a()[3:])
            base = f"profile-imported-section-{label}"[:60].rstrip("-")
            pid, n = base, 1
            while pid in self.profiles:
                n += 1
                pid = f"{base}-{n}"
            self._by_signature[sig] = pid
            self.profiles[pid] = _region_profile_files(pid, regions, materials, note)
        return self._by_signature[sig]

    def write(self, out_dir: Path) -> None:
        for pid, (doc, svg) in self.profiles.items():
            (out_dir / "profiles" / f"{pid}.json").write_text(json.dumps(doc, indent=2))
            (out_dir / "profiles" / f"{pid}.svg").write_text(svg)


_GREYS = ("#8a8a8a", "#b4b4b4", "#6e6e6e", "#c8c8c8")


def _profile_files(pid: str, lp: dict, height=None):
    """The profile JSON and a plain SVG for a rebuilt build-up; `height` (metres) is the wall's, when known."""
    width = round(sum(layer["thickness"] for layer in lp["layers"]), 6)
    assembly = [{
        "layer": i, "name": layer["name"], "material_id": rebuild.material_id(layer["material_name"]),
        "thickness": layer["thickness"], "function": rebuild.layer_function(f'{layer["name"]} {layer["material_name"]}'),
    } for i, layer in enumerate(lp["layers"], 1)]
    doc = {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/profile.schema.json", "id": pid, "type": "Profile",
        "description": f"Rebuilt from the IFC material layer set{' ' + repr(lp['name']) if lp['name'] else ''}",
        "svg_file": f"profiles/{pid}.svg", "width": width,
        "origin": {"x": rebuild.profile_origin_x(lp), "y": 0.0}, "alignment": "center", "assembly": assembly,
    }
    if height:
        doc["height_limit_m"] = height
    tall = height or 2.7
    rects, x = [], 0.0
    for i, layer in enumerate(lp["layers"]):
        rects.append(f'<rect x="{round(x, 6)}" y="0" width="{layer["thickness"]}" height="{tall}" fill="{_GREYS[i % len(_GREYS)]}" stroke="#333" stroke-width="0.003"/>')
        x += layer["thickness"]
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {tall}">\n  ' + "\n  ".join(rects) + "\n</svg>\n"
    return doc, svg


def _region_profile_files(pid, regions, materials, note):
    """A profile made of regions (the section of a beam or column), and an SVG of it. `materials` holds, for each
    region, (material id, material name, the name of its profile set entry or None)."""
    width, height, svg = _region_svg(regions)
    one = len(regions) == 1
    doc = {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/profile.schema.json", "id": pid, "type": "Profile",
        "description": "Rebuilt from the IFC section" + (f" ({note})" if note else ""),
        "svg_file": f"profiles/{pid}.svg", "width": width, "height": height,
        "origin": {"x": 0.0, "y": 0.0}, "alignment": "center",
        "assembly": [{
            "layer": i, "name": (label or mname) if one else f"{label or mname} {i}", "material_id": mid,
            "function": rebuild.layer_function(f"{label or ''} {mname}"), "type": "region", "vertices": [{"x": x, "y": y} for x, y in r],
        } for i, (r, (mid, mname, label)) in enumerate(zip(regions, materials), 1)],
    }
    return doc, svg


def _region_svg(regions):
    """(width, height, SVG) of a section of regions, each a list of (x, y) in profile space."""
    xs = [x for r in regions for x, _ in r]
    ys = [y for r in regions for _, y in r]
    x0, y1 = min(xs), max(ys)
    w, h = max(xs) - x0, y1 - min(ys)
    polys = "\n  ".join('<polygon points="' + " ".join(f"{round(x - x0, 6)},{round(y1 - y, 6)}" for x, y in r)
                        + '" fill="#8a8a8a" stroke="#333" stroke-width="0.003"/>' for r in regions)
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {round(w, 6)} {round(h, 6)}">\n  {polys}\n</svg>\n'
    return round(max(w, 1e-6), 6), round(h, 6), svg


def _label(entity) -> str:
    return f"{entity.is_a()} {getattr(entity, 'Name', None) or entity.GlobalId}"


def _warn_if_moved(entity, element_id, out_dir, kind):
    """The OEBF record wins over the IFC geometry. Say so when the other tool moved the element."""
    axis = rebuild.wall_axis(entity)
    if not axis:
        return
    folder, key = ("slabs", "boundary_path_id") if kind == "slab" else ("elements", "path_id")
    try:
        doc = json.loads((out_dir / folder / f"{element_id}.json").read_text())
        segs = json.loads((out_dir / "paths" / f"{doc[key]}.json").read_text())["segments"]
        a, b = segs[0]["start"], segs[-1]["end"]
        start, end = (axis["segments"][0][0], axis["segments"][-1][1]) if axis.get("segments") else (axis["start"], axis["end"])
        moved = kind == "element" and max(abs(start[0] - a["x"]), abs(start[1] - a["y"]),
                                          abs(end[0] - b["x"]), abs(end[1] - b["y"])) > 0.001
    except (FileNotFoundError, KeyError, IndexError, TypeError, AttributeError, json.JSONDecodeError):
        return
    if moved:
        print(f"  Warning: {element_id} was moved or reshaped in the other tool; its position in the OEBF record was kept")

def _pt(p) -> dict:
    return {"x": round(p[0], 4), "y": round(p[1], 4), "z": round(p[2], 4)}


def _line(a, b) -> dict:
    return {"type": "line", "start": a, "end": b}


def _element_shape(entity, mesh_ok=True, ifc_type=None):
    """How the element is swept, read from its IFC shape: {segments (world tuples), thickness, height} or, for a
    section, {segments, regions, sources, note}; {"mesh": _MeshBody} for a faceted body that no sweep reproduces
    exactly (#328, imported as a mesh object, as the browser importer's _elementShape). `mesh_ok` False keeps the old
    approximations for a faceted body.

    In order: a section that is not a rectangle (a beam or column) gives a path and regions; else the Axis
    representation (several legs or an arc), the rectangle the body is swept from, or a wall footprint (an L, several
    legs, a curve) gives the path. Any other body (a BREP, say) is read through the geometry engine: the outline of
    its base, when that is a wall's, gives a centreline; else its plan bounding box stands in. With none of these the
    path is a 1 m stub. `ifc_type` is that of the element to be written."""
    section = shapes.section_profile(entity)
    if section and section["regions"]:
        return {"segments": [_line(a, b) for a, b in section["segments"]], "regions": section["regions"],
                "sources": section.get("sources"), "note": section["note"]}
    axis = rebuild.wall_axis(entity)
    drawn = rebuild.axis_path(entity) or shapes.axis_curve(entity)
    footprint = None if axis else shapes.footprint_axis(entity)
    thickness = (axis or footprint or {}).get("thickness")
    height = (axis or footprint or {}).get("height")
    segments = drawn or ([_line(a, b) for a, b in axis.get("segments") or [(axis["start"], axis["end"])]] if axis else None) \
        or (footprint or {}).get("segments")
    # A path read from the middle of the body (not an Axis representation, nor the run of a section swept along the
    # wall) is the wall's centreline, so its build-up is centred on it whatever the layer set's offset says.
    centred = not drawn and (bool(axis and axis.get("upright")) or (not axis and segments is not None))
    items = rebuild.body_items(entity)
    solids = [i for i, _, _ in items if i.is_a("IfcExtrudedAreaSolid")]
    if items and (segments is None or (thickness is None and not solids)):
        # a faceted body (#328): the approximation is kept, with no warning, only when it is exact; otherwise the body
        # is kept as a mesh. Another body (or one of more than MESH_MAX_TRIANGLES) is approximated as before
        body = _faceted_mesh(entity) if segments is None and mesh_ok else None
        outline = shapes.mesh_axis(entity) if segments is None else None
        if outline:
            if body is not None and not shapes.upright_prism(body.verts):
                return {"mesh": body}
            segments = outline["segments"]
            centred = True
            thickness, height = outline["thickness"], outline["height"]
            if body is None:
                print(f"  Warning: {_label(entity)}: its body ({items[0][0].is_a()}) was read from the outline of its base")
        else:
            points = shapes.mesh_points(entity)
            box = shapes.box_axis(points) if points is not None else None
            if box:
                if segments is None:
                    if body is not None and not _exact_box(body.verts, box):
                        return {"mesh": body}
                    segments = [_line(box["start"], box["end"])]
                    centred = True
                    if body is None:
                        print(f"  Warning: {_label(entity)}: its body ({items[0][0].is_a()}) was read as its plan bounding box")
                thickness = thickness or box["thickness"]
                height = height or box["height"]
            elif body is not None:
                return {"mesh": body}
    if segments is None:
        if items:
            print(f"  Warning: {_label(entity)}: its shape could not be read; it was given a 1 m placeholder path")
        elif ifc_type in _SLAB_CLASSES:
            print(f"  Warning: {_label(entity)}: it has no body shape; it was given a 1 m placeholder path")
        stub = _extract_path_segment(entity)
        return {"segments": [_line(tuple(stub["start"].values()), tuple(stub["end"].values()))], "thickness": thickness, "stub": True}
    return {"segments": segments, "thickness": thickness, "height": height, "centred": centred}


def _format_segment(seg) -> dict:
    keys = ("start", "mid", "end") if seg["type"] == "arc" else ("start", "end")
    return {"type": seg["type"], **{k: _pt(seg[k]) for k in keys}}


def _process_element(entity, element_id, oebf_type, group_id, out_dir, rebuilt, cut_boxes=None, source_file=None,
                     mesh_ok=True):
    """Write path + element JSON for one IFC entity. Returns element_id on success; the body (a _MeshBody, nothing
    written) when it is faceted and no sweep reproduces it exactly (#328)."""
    try:
        path_id = f"path-{element_id}"
        shape = _element_shape(entity, mesh_ok, oebf_type)
        if "mesh" in shape:
            return shape["mesh"]
        segments, angled, height, tops = shape["segments"], {}, shape.get("height"), []
        if not shape.get("stub") and not shape.get("regions"):
            segments, angled, boxes, notes, height, tops = shapes.clip_path(entity, segments, height, shape.get("thickness"))
            for note in notes:
                print(f"  Warning: {_label(entity)}: {note}")
            if boxes and cut_boxes is not None:
                cut_boxes[element_id] = boxes
        path_data = {
            "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/path.schema.json",
            "id": path_id,
            "type": "Path",
            "description": f"Imported path for {entity.is_a()} {getattr(entity, 'Name', '') or ''}".strip(),
            # a wall whose axis comes back to where it began is a loop (#190)
            "closed": (len(segments) >= 2 and not shape.get("stub") and not shape.get("regions")
                       and math.dist(segments[0]["start"], segments[-1]["end"]) < 1e-4),
            "segments": [_format_segment(seg) for seg in segments],
            "tags": ["imported"],
        }
        (out_dir / "paths" / f"{path_id}.json").write_text(json.dumps(path_data, indent=2))

        if shape.get("regions"):
            profile_id = rebuilt.region_profile_for(entity, shape["regions"], shape.get("note"), shape.get("sources"))
        else:
            thickness = shape.get("thickness")
            # a slab with no readable shape keeps its material, on a placeholder thickness (#330)
            if shape.get("stub") and not thickness and oebf_type in _SLAB_CLASSES and rebuild.primary_material(entity):
                thickness = PLACEHOLDER_THICKNESS
            profile_id = rebuilt.profile_for(entity, thickness, height, shape.get("centred", False))
        elem_data = {
            "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/element.schema.json",
            "id": element_id,
            "type": "Element",
            "description": archicad.description(entity),
            "ifc_type": oebf_type,
            "path_id": path_id,
            "profile_id": profile_id,
            "sweep_mode": "perpendicular",
            "cap_start": "angled" if "start" in angled else "flat",
            "cap_end": "angled" if "end" in angled else "flat",
            "start_offset": 0.0,
            "end_offset": 0.0,
            "parent_group_id": group_id,
            "properties": {"imported_from_ifc": True, **rebuilt.properties(entity)},
            **_cls(entity),
            **({"provenance": _provenance(entity, source_file)} if source_file else {}),
        }
        for end in ("start", "end"):
            if end in angled:
                elem_data[f"cap_{end}_angle_deg"] = angled[end]
        if tops:   # sloping clips across the top (#187)
            first, last = tuple(segments[0]["start"]), tuple(segments[-1]["end"])
            elem_data["top"] = wall_top.to_json(tops, first, last, len(segments) == 1 and segments[0]["type"] == "line")
        (out_dir / "elements" / f"{element_id}.json").write_text(json.dumps(elem_data, indent=2))
        return element_id
    except Exception as exc:
        _skip(source_file, entity, "its shape could not be read", str(exc))
        return None


def _is_membrane_covering(entity) -> bool:
    """An IfcCovering of type MEMBRANE: how the exporters write a membrane slab (#127)."""
    return entity.is_a("IfcCovering") and getattr(entity, "PredefinedType", None) == "MEMBRANE"


def _process_slab(entity, slab_id, group_id, out_dir, rebuilt, source_file=None, slab_cuts=None, slab_parts=None,
                  used=None) -> bool:
    """A foreign IfcSlab with a polyline or rectangle-profile outline becomes a Slab with a closed boundary path, and
    tilted solids that a roof with edge slopes reproduces exactly become a Slab with `edge_slopes_deg` (#371). A body
    of level and tilted solids becomes a Slab per part (#395): `slab_parts[slab_id]` lists their ids, new ones added to
    `used`. The upright solids a boolean cuts out of its body go into `slab_cuts`, to become slab openings (#258)."""
    outline = _slab_outline(entity)
    read = [(*outline, None)] if outline else _roof_outlines(entity)
    if not read:
        return False
    used = {slab_id} if used is None else used
    ids = [slab_id] + [_fresh(f"{slab_id}-part-{n}", used) for n in range(2, len(read) + 1)]
    for part_id, (points, thickness, elevation, cuts, slopes) in zip(ids, read):
        if cuts and slab_cuts is not None:
            slab_cuts[part_id] = cuts
        _write_slab(entity, part_id, group_id, out_dir, rebuilt, source_file, points, thickness, elevation, slopes)
    if len(ids) > 1:
        if slab_parts is not None:
            slab_parts[slab_id] = ids
        print(f"  Warning: {_label(entity)}: its body has level and tilted parts; it was read as {len(ids)} slabs")
    lost = _cuts_not_upright(entity)
    if lost:
        print(f"  Warning: {_label(entity)}: {lost} cut{'s' if lost > 1 else ''} in its body "
              f"{'are' if lost > 1 else 'is'} not upright; left out of the slab")
    return True


def _cuts_not_upright(entity) -> int:
    """How many solids the body's booleans cut with (or add) that give no slab opening (#395): one that cuts several
    items counts once."""
    scale, lost = rebuild.unit_scale(entity), set()
    for _, _, cutters in rebuild.body_items(entity):
        for operator, operand, m in cutters:
            if not _cut_ring(operator, operand, m, scale):
                lost.add(operand.id())
    return len(lost)


def _cut_ring(operator, operand, m, scale):
    """The plan ring (world metres) of an upright extruded solid that a boolean cuts out, else None."""
    if operator != "DIFFERENCE" or not operand.is_a("IfcExtrudedAreaSolid"):
        return None
    return _upright_ring(operand, m, scale)


def _extruded_solids(entity) -> list:
    """[{base, run, normal, polygonal}] of the body's extruded solids in world metres (#371), as the browser importer's
    extrudedSolids: `base` the drawn outline (None when it cannot be read here), `run` the whole extrusion, `normal`
    that of the profile's plane, `polygonal` False for an outline with arcs or with voids."""
    out = []
    try:
        scale = rebuild.unit_scale(entity)
        for item, m, _ in rebuild.body_items(entity):
            if not item.is_a("IfcExtrudedAreaSolid"):
                continue
            solid = m @ rebuild._axis2_matrix(item.Position, scale)
            profile = item.SweptArea
            local, polygonal, at = None, False, solid
            if profile.is_a("IfcArbitraryClosedProfileDef"):
                curve = profile.OuterCurve
                if curve.is_a("IfcPolyline"):
                    local, polygonal = [p.Coordinates for p in curve.Points], True
                elif curve.is_a("IfcIndexedPolyCurve"):
                    local = curve.Points.CoordList
                    segments = curve.Segments or []
                    polygonal = all(s.is_a("IfcLineIndex") for s in segments)
                    if segments and polygonal:
                        local = [local[i - 1] for s in segments for i in s.wrappedValue]
                polygonal = polygonal and not profile.is_a("IfcArbitraryProfileDefWithVoids")
            elif profile.is_a() == "IfcRectangleProfileDef":
                x, y = profile.XDim / 2, profile.YDim / 2
                local, polygonal = [(-x, -y), (x, -y), (x, y), (-x, y)], True
                at = solid @ rebuild._axis2_matrix(profile.Position, scale)
            base = None
            if local:
                base = [tuple(float(v) for v in (at @ np.array([p[0] * scale, p[1] * scale, 0.0, 1.0]))[:3])
                        for p in local]
                # the closing point, and one an indexed curve's segments share, are one point
                base = [p for i, p in enumerate(base) if math.dist(p, base[i - 1]) > 1e-9]
            d = [float(v) for v in item.ExtrudedDirection.DirectionRatios]
            run = solid[:3, :3] @ np.array(d) / (np.linalg.norm(d) or 1.0) * (float(item.Depth) * scale)
            out.append({"base": base, "run": [float(v) for v in run],
                        "normal": [float(v) for v in solid[:3, 2]], "polygonal": polygonal})
    except Exception:
        return []
    return out


def _roof_outlines(entity):
    """[(points, thickness, elevation, cuts, edge slopes)] of a body with tilted solids: the roof with edge slopes that
    reproduces them (#371), the slab like one panel extruded square to its plane, or the slabs of level and tilted
    parts, slopes None for a level one (#395). None when it is none of these."""
    solids = _extruded_solids(entity)
    items = rebuild.body_items(entity)
    if not solids or len(solids) != len(items) or not all(s["polygonal"] for s in solids):
        return None
    roof = read_roof(solids)
    if roof is not None:
        parts = [{**roof, "solids": range(len(solids))}]
    elif len(solids) == 1:
        roof = read_square_roof(solids[0])
        parts = [roof] if roof else None
        if roof:
            print(f"  Warning: {_label(entity)}: its edges are cut square to its slope; they were made upright, "
                  "its top face and volume kept")
    else:
        parts = read_roof_parts(solids)
    if not parts:
        return None
    out, scale = [], rebuild.unit_scale(entity)
    for part in parts:
        cuts = {}
        for i in part["solids"]:
            for operator, operand, m in items[i][2]:
                ring = _cut_ring(operator, operand, m, scale)
                # one cutter cuts every face: one opening each, in the parts it reaches (#395)
                if ring and (len(parts) == 1 or rings_overlap(part["outline"], ring)):
                    cuts.setdefault(tuple(ring), ring)
        out.append((part["outline"], part["thickness"], part["elevation"], list(cuts.values()), part["edge_slopes_deg"]))
    return out


def _tilted_mesh(entity):
    """The body as a mesh when it is tilted solids that are not a slab or a roof (#371): one extruded vertically, more
    than one, or a panel beside a level solid (#395). Any other single tilted solid is swept as before. Else None."""
    solids = _extruded_solids(entity)
    tilted = [s for s in solids if is_tilted(s["normal"])]
    if not tilted or (len(tilted) == 1 and not runs_vertically(tilted[0]["run"]) and not panel_on_slab(solids)):
        return None
    tri = shapes.mesh_triangles(entity)
    if tri is None or len(tri[1]) > shapes.MESH_MAX_TRIANGLES:
        return None
    return _MeshBody(*tri, why="its body is tilted solids that give no roof")


def _warn_not_level(entity) -> None:
    """A slab-type body that ends up as an element: what of it is left out (#338, #371)."""
    solids = _extruded_solids(entity)
    if len(solids) > 1:
        print(f"  Warning: {_label(entity)}: its body is {len(solids)} solids that are not level; "
              "only the first is imported")
    elif solids and is_tilted(solids[0]["normal"]) and runs_vertically(solids[0]["run"]):
        print(f"  Warning: {_label(entity)}: its body is not level; it was imported as a swept element")


def _write_slab(entity, slab_id, group_id, out_dir, rebuilt, source_file, points, thickness, elevation, slopes=None):
    """Write a Slab and its closed boundary Path: `points` is the plan outline, `elevation` that of the top face."""
    path_id = f"path-{slab_id}"
    path_data = {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/path.schema.json",
        "id": path_id,
        "type": "Path",
        "description": f"Imported boundary for IfcSlab {getattr(entity, 'Name', '') or ''}".strip(),
        "closed": True,
        "segments": [
            {"type": "line",
             "start": {"x": round(a[0], 4), "y": round(a[1], 4), "z": 0.0},
             "end": {"x": round(b[0], 4), "y": round(b[1], 4), "z": 0.0}}
            for a, b in zip(points, points[1:] + points[:1])
        ],
        "tags": ["imported"],
    }
    slab = {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/slab.schema.json",
        "id": slab_id,
        "type": "Slab",
        "description": archicad.description(entity, "IfcSlab"),
        "ifc_type": "IfcRoof" if entity.is_a("IfcRoof") else "IfcSlab",
        **({"function": "membrane"} if _is_membrane_covering(entity) else
           {"function": "finish"} if entity.is_a("IfcCovering") else {}),
        "boundary_path_id": path_id,
        "thickness_m": round(thickness, 4),
        **({"edge_slopes_deg": slopes} if slopes else {}),
        "material_id": _slab_material(entity, rebuilt),
        "elevation_m": round(elevation, 4),
        "parent_group_id": group_id,
        "properties": {"imported_from_ifc": True, **rebuilt.properties(entity)},
        **_cls(entity),
        **({"provenance": _provenance(entity, source_file)} if source_file else {}),
    }
    (out_dir / "slabs").mkdir(exist_ok=True)
    (out_dir / "paths" / f"{path_id}.json").write_text(json.dumps(path_data, indent=2))
    (out_dir / "slabs" / f"{slab_id}.json").write_text(json.dumps(slab, indent=2))


def _slab_material(entity, rebuilt) -> str:
    """A slab has one material: that of its thickest layer, else its single material, else the placeholder."""
    lp = rebuild.layer_profile(entity)
    name = max(lp["layers"], key=lambda l: l["thickness"])["material_name"] if lp else rebuild.primary_material(entity)
    if name and rebuild.slugify(name):
        return rebuild.material_id(name)
    rebuilt.placeholder_used = True
    return PLACEHOLDER_MATERIAL


def _slab_outline(entity):
    """(points, thickness, elevation, cuts) of a slab extruded from a closed polyline or a rectangle profile (#384), else
    None.

    The outline is that of the largest such upright extrusion, in world plan coordinates. The
    thickness and the elevation (of the top face) come from the union of all the body's extruded solids, so a slab
    written as one solid per band and per region piece (#221, by OEBF's exporters or another tool) keeps its whole
    depth, not the first band's (#251). A boolean difference is read through to its first operand; `cuts` are the plan
    rings (world metres) of the upright extruded solids it subtracts, which become slab openings (#258)."""
    try:
        # a tilted face extruded vertically is a roof pitch, never a level slab (#390), nor is a tilted panel (#395)
        solids = _extruded_solids(entity)
        if any(runs_vertically(s["run"]) and is_tilted(s["normal"]) for s in solids) or panel_on_slab(solids):
            return None
        scale = rebuild.unit_scale(entity)
        best, z_lo, z_hi = None, None, None
        items, cutters = [], []
        for rep in entity.Representation.Representations:
            for item in rep.Items:
                while item.is_a("IfcBooleanResult"):
                    if item.Operator == "DIFFERENCE" and item.SecondOperand.is_a("IfcExtrudedAreaSolid"):
                        cutters.append(item.SecondOperand)
                    item = item.FirstOperand
                items.append(item)
        for item in items:
            if not item.is_a("IfcExtrudedAreaSolid"):
                continue
            solid = _extrusion_extent(item, entity.is_a("IfcCovering"))
            if solid is None:
                continue
            ring, lo, hi, upright = solid
            z_lo = lo if z_lo is None else min(z_lo, lo)
            z_hi = hi if z_hi is None else max(z_hi, hi)
            if not upright or len(ring) < 3:
                continue
            area = abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:] + ring[:1]))) / 2
            if best is None or area > best[0]:
                best = (area, ring)
        if best is None:
            return None
        world = rebuild._matrix(entity.ObjectPlacement, scale)
        pts = [tuple(float(v) for v in (world @ np.array([x * scale, y * scale, 0.0, 1.0]))[:2]) for x, y in best[1]]
        # one cutter cuts every band: one opening
        cuts = list({tuple(ring): ring for ring in (_upright_ring(c, world, scale) for c in cutters) if ring}.values())
        return pts, (z_hi - z_lo) * scale, float(world[2][3]) + z_hi * scale, cuts
    except Exception:
        pass
    return None


def _extrusion_extent(item, covering=False):
    """(ring, z_min, z_max, upright) of an IfcExtrudedAreaSolid with a polyline outline or an IfcRectangleProfileDef
    (#384), in the product's frame and file units: the outline's points placed in plan, the solid's vertical extent,
    and whether it runs up or down (an outline in plan) rather than across (a section swept along a span). None for any
    other outline. For a `covering`, a rectangle extruded further than its shorter side is a wall lining stood on its
    footprint, not a plan outline: it is reported as not upright."""
    profile, lining = item.SweptArea, False
    if profile.is_a() == "IfcRectangleProfileDef":   # not the rounded or hollow subtypes
        x, y = float(profile.XDim) / 2, float(profile.YDim) / 2
        at = rebuild._axis2_matrix(profile.Position)
        local = [tuple(float(v) for v in (at @ np.array([a, b, 0.0, 1.0]))[:2])
                 for a, b in ((-x, -y), (x, -y), (x, y), (-x, y))]
        lining = covering and float(item.Depth) > 2 * min(x, y)
    else:
        curve = getattr(profile, "OuterCurve", None)
        if curve is None or not curve.is_a("IfcPolyline"):
            return None
        local = [(float(p.Coordinates[0]), float(p.Coordinates[1])) for p in curve.Points]
    if len(local) > 1 and local[0] == local[-1]:
        local = local[:-1]
    if not local:
        return None
    m = ifcopenshell.util.placement.get_axis2placement(item.Position) if item.Position else np.eye(4)
    d = [float(v) for v in item.ExtrudedDirection.DirectionRatios]
    n = math.sqrt(sum(v * v for v in d)) or 1.0
    run = [v / n * float(item.Depth) for v in d] + [0.0] * (3 - len(d))
    pts = [m @ np.array([x, y, 0.0, 1.0]) for x, y in local]
    ends = [m @ np.array([x + run[0], y + run[1], run[2], 1.0]) for x, y in local]
    zs = [float(p[2]) for p in pts + ends]
    world_run = m[:3, :3] @ np.array(run)
    upright = not lining and abs(world_run[0]) + abs(world_run[1]) < 1e-9 * max(1.0, float(item.Depth))
    return [(float(p[0]), float(p[1])) for p in pts], min(zs), max(zs), upright


def _extract_path_segment(entity):
    """Return a line segment dict for the entity's swept axis, or a 1 m placeholder."""
    try:
        rep = entity.Representation
        if rep:
            for item in rep.Representations:
                for shape_item in item.Items:
                    # IfcExtrudedAreaSolid gives us axis + direction
                    if shape_item.is_a("IfcExtrudedAreaSolid"):
                        pos = shape_item.Position
                        if pos and pos.Location:
                            loc = pos.Location.Coordinates
                            x, y = float(loc[0]), float(loc[1])
                            z = float(loc[2]) if len(loc) > 2 else 0.0
                            depth = float(shape_item.Depth)
                            # Extrusion direction in local coords; apply to start point
                            d = shape_item.ExtrudedDirection.DirectionRatios
                            dx, dy, dz = float(d[0]) * depth, float(d[1]) * depth, float(d[2]) * depth
                            if abs(dx) + abs(dy) < 1e-9:
                                continue   # an upright extrusion is a footprint stood up, not a wall's run: no axis to read
                            return {
                                "type": "line",
                                "start": {"x": round(x, 4), "y": round(y, 4), "z": round(z, 4)},
                                "end": {"x": round(x + dx, 4), "y": round(y + dy, 4), "z": round(z + dz, 4)},
                            }
    except Exception:
        pass

    # Fallback: 1 m stub along X at origin
    return {
        "type": "line",
        "start": {"x": 0.0, "y": 0.0, "z": 0.0},
        "end": {"x": 1.0, "y": 0.0, "z": 0.0},
    }


def _write_manifest(out_dir: Path, project_name: str) -> None:
    manifest = {
        "format": "oebf",
        "format_version": "0.1.0",
        "project_name": project_name,
        "description": "Imported from IFC",
        "created": str(date.today()),
        "importer": importer_info(),
        "units": "metres",
        "coordinate_system": "right_hand_z_up",
        "files": {
            "model": "model.json",
            "materials": "materials/library.json",
            "schema": "schema/oebf-schema.json",
        },
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2))


def _write_model(out_dir: Path, elements: list, junctions=(), details=(), grids=(), levels=(), slabs=(), groups=None, openings=(), objects=(), spaces=(), georeference=None,
                 storey_classifications=None, assembly_groups=(), ifc_groups=(), spatial=None,
                 source_file=None, project_name=None) -> None:
    groups = groups or {}
    containers = spatial.containers() if spatial is not None else {}
    levels = [lv for lv in levels if isinstance(lv, dict) and "id" in lv and isinstance(lv.get("elevation"), (int, float))]
    held = {gid for gid, ids in groups.items() if gid not in containers}
    if DEFAULT_GROUP in held or (not levels and not containers and (elements or slabs)):
        levels.append({"id": DEFAULT_GROUP, "name": "Imported", "elevation": 0.0})
    levels.sort(key=lambda lv: lv["elevation"])   # stable: storeys at one height keep the file's order
    # each storey is also a storey group, as the editor writes them, listed in order in model.json (#299)
    for lv in levels:
        if _SLUG.match(str(lv["id"])):
            group = {
                "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json", "id": lv["id"], "type": "Group",
                "description": lv.get("name", lv["id"]), "ifc_type": "IfcBuildingStorey",
                "name": lv.get("name", lv["id"]), "z_m": lv["elevation"],
            }
            if (storey_classifications or {}).get(lv["id"]):
                group["classifications"] = storey_classifications[lv["id"]]
            (out_dir / "groups" / f"{lv['id']}.json").write_text(json.dumps(group, indent=2))
    # a site, building or facility that holds products directly is a container group of its own (#326)
    container_groups = []
    for node_id, node in containers.items():
        if not groups.get(node_id):
            continue
        group = {"$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json", "id": node_id, "type": "Group", "description": node["name"],
                 "ifc_type": node["ifc_type"], "name": node["name"], "z_m": _placement_z(node["entity"]),
                 "provenance": _provenance(node["entity"], source_file or "")}
        (out_dir / "groups" / f"{node_id}.json").write_text(json.dumps(group, indent=2))
        container_groups.append(node_id)
    if spatial is not None:
        hierarchy = spatial.hierarchy(project_name, levels, groups)
    else:
        hierarchy = {"type": "Project", "id": "project-root", "description": project_name or "Imported", "children": [
            {"type": "Storey", "id": lv["id"], "name": lv.get("name", lv["id"]), "description": lv.get("name", lv["id"]),
             "elevation": lv["elevation"], "children": list(groups.get(lv["id"], []))} for lv in levels]}
    model_data = {
        "hierarchy": hierarchy,
        "storeys": [lv["id"] for lv in levels if _SLUG.match(str(lv["id"]))],
        "elements": elements,
        "slabs": list(slabs),
        "objects": list(objects),
        "arrays": [],
        "junctions": list(junctions),
    }
    if openings:
        model_data["openings"] = list(openings)
    if spaces:
        model_data["spaces"] = list(spaces)
    if details:
        model_data["details"] = list(details)
    if grids:
        model_data["grids"] = list(grids)
    if georeference is not None:
        model_data["georeference"] = georeference
    if container_groups or assembly_groups or ifc_groups:
        # spatial containers (#326), then assemblies (#324), then IFC groups (#325)
        model_data["groups"] = container_groups + list(assembly_groups) + list(ifc_groups)
    (out_dir / "model.json").write_text(json.dumps(model_data, indent=2))


PLACEHOLDER_PROFILE = "profile-imported-placeholder"
PLACEHOLDER_MATERIAL = "mat-imported"
PLACEHOLDER_THICKNESS = 0.2   # metres
_SLAB_CLASSES = ("IfcSlab", "IfcRoof", "IfcCovering")


def _write_placeholder_profile(out_dir: Path) -> None:
    """Imported elements reference a placeholder profile (the IFC profile is not reconstructed).

    Write it, so the bundle is complete and can be exported again."""
    profile = {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/profile.schema.json",
        "id": PLACEHOLDER_PROFILE,
        "type": "Profile",
        "description": "Placeholder for elements imported from IFC; replace with the real build-up",
        "svg_file": f"profiles/{PLACEHOLDER_PROFILE}.svg",
        "width": 0.2,
        "origin": {"x": 0.1, "y": 0.0},
        "alignment": "center",
        "assembly": [{"layer": 1, "name": "Imported", "material_id": PLACEHOLDER_MATERIAL, "thickness": 0.2, "function": "structure"}],
    }
    (out_dir / "profiles" / f"{PLACEHOLDER_PROFILE}.json").write_text(json.dumps(profile, indent=2))
    (out_dir / "profiles" / f"{PLACEHOLDER_PROFILE}.svg").write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0.2 2.7"><rect width="0.2" height="2.7" fill="#888888"/></svg>\n'
    )


def _write_materials(out_dir: Path, ifc_model, bundle=None, placeholder_used=True, report=None, extra=()) -> None:
    """The library an OEBF export recorded, else one built from the IFC's materials, with the `extra` materials (the
    colours mesh bodies are drawn in, #328) that it does not hold.

    IfcMaterials of one slug id are one material, holding the classifications of them all (#354); those of the IFC
    replace those of a recorded material, and none in the IFC leaves the record's.

    The colour of an IFC material comes from its surface styles (ifc_colours.py) and is listed in the import report;
    a material with none stays grey. The placeholder material is added only when an imported element or slab refers to it."""
    recorded = (bundle or {}).get("Materials")
    classified = classif.material_classifications(ifc_model)
    named = [(m.Name, classified.get(m.id(), [])) for m in _by_number(ifc_model, "IfcMaterial")]
    if isinstance(recorded, list) and recorded:
        materials = [m for m in recorded if isinstance(m, dict) and "id" in m]
        for i, m in enumerate(materials):
            name = m.get("ifc_material_name") or m.get("name")
            items = classif.union([], [item for n, found in named if n and
                                       (m["id"] == f"mat-{_slugify(n)}" or n == name) for item in found])
            if items:
                materials[i] = {**m, "classifications": items}
    else:
        materials = []
        seen: set[str] = set()
        by_id = {}   # material id -> classification items, IfcMaterials in ascending STEP id
        for name, found in named:
            if name and found:
                mid = f"mat-{_slugify(name)}"
                by_id[mid] = classif.union(by_id.get(mid), found)
        from .ifc_colours import material_colours
        colours = material_colours(ifc_model)
        used = {}
        for m in ifc_model.by_type("IfcMaterial"):
            mid = f"mat-{_slugify(m.Name)}"
            if mid in seen:
                continue
            seen.add(mid)
            found = colours.get(m.Name)
            if found:
                used[m.Name] = found
            materials.append({
                "id": mid,
                "type": "Material",
                "name": m.Name,
                "category": "imported",
                "colour_hex": found["colour_hex"] if found else "#888888",
                **({"opacity": found["opacity"]} if found and "opacity" in found else {}),
                "ifc_material_name": m.Name,
                "properties": {},
                "interactions": {},
                **({"classifications": by_id[mid]} if mid in by_id else {}),
            })
        if report is not None:
            report.material_colours([{"material": n, **used[n]} for n in sorted(used)])
    ids = {m["id"] for m in materials}
    materials += [m for m in extra if m["id"] not in ids]
    if placeholder_used and not any(m["id"] == PLACEHOLDER_MATERIAL for m in materials):
        materials.append({
            "id": PLACEHOLDER_MATERIAL, "type": "Material", "name": "Imported (placeholder)", "category": "imported",
            "colour_hex": "#888888", "ifc_material_name": "Imported", "properties": {}, "interactions": {},
        })
    (out_dir / "materials" / "library.json").write_text(json.dumps({"$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/materials.schema.json", "materials": materials}, indent=2))


def _slugify(text: str) -> str:
    text = text.lower().strip()
    text = re.sub(r"[^a-z0-9]+", "-", text)
    return text.strip("-")[:40]


# ── spaces (#302) ────────────────────────────────────────────────────────────

def _space_names(entity):
    """(name, number) of an IfcSpace. An OEBF export (OEBF_Element.OebfId set) writes the room name in Name and the
    number in LongName; other tools follow the IFC convention of the number in Name and the room name in LongName."""
    name, long_name = (entity.Name or "").strip(), (getattr(entity, "LongName", None) or "").strip()
    if _oebf_id(entity):
        return name or long_name or "Space", long_name or None
    if long_name:
        return long_name, (name if name and name != long_name else None)
    return name or "Space", None


def _space_seed(entity):
    """(seed, inside) for an IfcSpace (#339): a plan point in its footprint and a test of whether a point is in it;
    None when neither can be read. The footprint is, in order: the ring of its first upright extruded solid; the one
    outline of the body's base (a level floor under any top); else (a floor in pieces, a room round a courtyard) the
    plan projection of the body's sloping and level faces, seeded as its hull when that is inside, else on its widest
    chord. A body with no triangles keeps the hull."""
    ring = _first_upright_ring(entity)
    tri = None if ring else shapes.mesh_triangles(entity)
    if tri is not None and len(tri[1]) > shapes.MESH_MAX_TRIANGLES:
        tri = None
    if tri is not None:
        loop = shapes.base_loop(*tri, tol=shapes.MESH_TOL)
        ring = _clean_ring(_drop_collinear(loop)) if loop else None   # before the rounding, which bends a straight run
    if ring is None:
        hull = _opening_ring(entity)
        seed = seed_inside(hull) if hull else None
        if tri is not None:
            verts, faces = tri
            plan = [t for t in (tuple((float(verts[i, 0]), float(verts[i, 1])) for i in f) for f in faces)
                    if abs(_ring_area(list(t))) > 1e-6]
            inside = lambda p: in_triangles(p, plan)
            if seed is None or not inside(seed):
                seed = seed_in_triangles(plan)
            if seed is not None:
                return seed, inside
            return None
        ring = hull
    seed = seed_inside(ring) if ring else None
    return (seed, lambda p: point_in_polygon(p, ring)) if seed else None


def _placement_seed(entity):
    """The seed an OEBF export recorded as the placement of a space it wrote with no body (#358): the placement's
    world plan position in metres, when OEBF_Element.SeedAtPlacement is true; else None."""
    if (_psets(entity).get("OEBF_Element") or {}).get("SeedAtPlacement") is not True or entity.ObjectPlacement is None:
        return None
    try:
        m = ifcopenshell.util.placement.get_local_placement(entity.ObjectPlacement)
        scale = rebuild.unit_scale(entity)
        x, y = (round(float(m[i][3]) * scale, 6) + 0.0 for i in (0, 1))
    except Exception:
        return None
    return (x, y) if math.isfinite(x) and math.isfinite(y) else None


def _import_spaces(model, storeys, out_dir, used, groups, source_file) -> list:
    """Each IfcSpace as a Space (spaces/<id>.json): the room's name and number, the storey that aggregates (or
    contains) it, and a seed point inside its footprint. The boundary is not stored: readers derive it from the walls.
    A readable footprint always gives the seed; without one, a space an OEBF export marked SeedAtPlacement takes its
    placement as the seed (#358), and any other is skipped. Returns the space ids written."""
    out = []
    for entity in model.by_type("IfcSpace"):
        found = _space_seed(entity) if entity.Representation else None
        if found is not None:
            seed, inside = found
            sx, sy = round(seed[0], 4), round(seed[1], 4)
            if not inside((sx, sy)):   # rounding to 0.1 mm must not move it out
                sx, sy = seed
        elif (at := _placement_seed(entity)) is not None:
            sx, sy = at
        else:
            _skip(source_file, entity, "its footprint could not be read, so it has no seed point")
            continue
        name, number = _space_names(entity)
        space_id = _fresh(_oebf_id(entity) or f"space-{_slugify(name) or _slugify(entity.GlobalId or str(uuid.uuid4()))}", used)
        storey_id = storeys.storey_of(entity)   # a space in a site or building goes to the default storey (#326)
        groups.setdefault(storey_id, [])   # the storey is written even when it holds no element
        props = {k: v for k, v in ((_psets(entity).get("OEBF_Properties") or {}).items())
                 if k != "id" and isinstance(v, (str, int, float, bool))}
        if number is not None:
            props["number"] = number
        props.update(ifc_attributes.attributes(entity, space=True))   # ObjectType and type name (#323)
        doc = {"$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/space.schema.json", "id": space_id, "type": "Space", "name": name,
               "storey_id": storey_id, "seed": {"x": sx, "y": sy}}
        if entity.Description:
            doc["description"] = entity.Description
        if props:
            doc["properties"] = props
        doc.update(_cls(entity))
        doc["provenance"] = _provenance(entity, source_file)
        (out_dir / "spaces" / f"{space_id}.json").write_text(json.dumps(doc, indent=2))
        _record(source_file, entity, "space", space_id)
        out.append(space_id)
    return out


# ── openings, doors and windows (#125, #133) ─────────────────────────────────

_FILLERS = ("IfcDoor", "IfcWindow")
HOST_GAP = 0.05   # how far a door or window that is in no opening may stand off its wall's face, metres


def _points(entity):
    """World points of the entity's body: its extruded solid, else the mesh the geometry engine builds."""
    points = rebuild.solid_points(entity)
    return points if points is not None else shapes.mesh_points(entity)


def _read_wall(out_dir, wall_id):
    try:
        wall = json.loads((out_dir / "elements" / f"{wall_id}.json").read_text())
        path = json.loads((out_dir / "paths" / f"{wall['path_id']}.json").read_text())
        return wall, path
    except (FileNotFoundError, KeyError, json.JSONDecodeError):
        return None, None


def _unused_id(oebf_id, fallback, used, entity):
    """The recorded OEBF id, or the GlobalId-based one when an earlier entity of this import took it
    (an arrayed object exports several IFC instances under one OebfId). Adds the id returned to `used`."""
    if oebf_id and oebf_id in used:
        print(f"  Warning: {_label(entity)}: id {oebf_id} is already used in this import; using {fallback}")
    return _fresh(oebf_id if oebf_id and oebf_id not in used else fallback, used)


def _fresh(oebf_id, used):
    """`oebf_id`, or it with -2, -3... when this import has used it: ids made from GlobalIds are lower case, so two
    GlobalIds that differ only in case would otherwise write the same file. Adds the id returned to `used`."""
    chosen, n = oebf_id, 1
    while chosen in used:
        n += 1
        chosen = f"{oebf_id}-{n}"
    used.add(chosen)
    return chosen


def _write_opening(out_dir, opening_id, name, wall_id, wall, placed, ifc_type=None, provenance=None, classifications=None,
                   properties=None):
    doc = {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/opening.schema.json", "id": opening_id, "type": "Opening",
        "description": name or "Opening",
        "host_element_id": wall_id, "path_id": wall["path_id"],
        "path_position": round(placed["position"], 4), "width_m": round(placed["width"], 4),
        "height_m": round(placed["height"], 4), "sill_height_m": round(max(placed["sill"], 0.0), 4),
    }
    if ifc_type:
        doc["ifc_type"] = ifc_type
    if classifications:
        doc["classifications"] = classifications
    if properties:
        doc["properties"] = properties
    if provenance:
        doc["provenance"] = provenance
    (out_dir / "openings" / f"{opening_id}.json").write_text(json.dumps(doc, indent=2))


# ── slab openings (#258) ─────────────────────────────────────────────────────

def _read_slab(out_dir, slab_id):
    try:
        return json.loads((out_dir / "slabs" / f"{slab_id}.json").read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return None


def _ring_area(ring) -> float:
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:] + ring[:1])) / 2


def _clean_ring(points):
    """Plan points as a ring of at least three distinct corners with some area, rounded to 0.1 mm, else None."""
    ring = []
    for x, y in points:
        p = (round(float(x), 4), round(float(y), 4))
        if not ring or p != ring[-1]:
            ring.append(p)
    if len(ring) > 1 and ring[0] == ring[-1]:
        ring.pop()
    return ring if len(ring) >= 3 and abs(_ring_area(ring)) > 1e-8 else None


def _upright_ring(item, world, scale):
    """The plan outline (world metres) of an IfcExtrudedAreaSolid that runs straight up or down, else None. `world`
    maps the item's coordinates (times `scale`) to world metres. A polyline, indexed poly curve or composite outline
    is read as drawn (arcs as chords); any other profile as the convex hull of its section."""
    solid = world @ rebuild._axis2_matrix(item.Position, scale)
    d = solid[:3, :3] @ np.array([float(v) for v in item.ExtrudedDirection.DirectionRatios] + [0.0] * (3 - len(item.ExtrudedDirection.DirectionRatios)))
    if np.linalg.norm(d) < 1e-12 or math.hypot(d[0], d[1]) > 1e-6 * np.linalg.norm(d):
        return None
    profile = item.SweptArea
    curve = getattr(profile, "OuterCurve", None)
    segments = shapes.curve_segments(curve, scale) if curve is not None else None
    if segments:
        local = shapes._polygon(segments)
    else:
        got = shapes.profile_outlines(profile, scale)
        if got is None or not got[0]:
            return None
        local = shapes._hull([(round(x, 9), round(y, 9)) for poly in got[0] for x, y in poly])
    at = solid @ rebuild._axis2_matrix(getattr(profile, "Position", None), scale)
    return _clean_ring((at @ np.array([x, y, 0.0, 1.0]))[:2] for x, y in local)


def _first_upright_ring(entity):
    """The plan outline of the body's first upright extruded solid, else None."""
    try:
        scale = rebuild.unit_scale(entity)
        for item, m, _ in rebuild.body_items(entity):
            if item.is_a("IfcExtrudedAreaSolid"):
                ring = _upright_ring(item, m, scale)
                if ring:
                    return ring
    except Exception:
        pass
    return None


def _opening_ring(opening):
    """The plan outline (world metres) of an opening element cutting a slab: its first upright extruded solid, else
    the convex hull in plan of its body's points. None when neither can be read."""
    ring = _first_upright_ring(opening)
    if ring:
        return ring
    points = _points(opening)
    if points is None:
        return None
    return _clean_ring(shapes._hull([(round(float(p[0]), 6), round(float(p[1]), 6)) for p in points]))


def _write_slab_opening(out_dir, opening_id, name, slab_id, ring, ifc_type=None, provenance=None, classifications=None,
                        properties=None):
    """A slab opening and its closed boundary path (`ring` in world plan metres, anticlockwise)."""
    if _ring_area(ring) < 0:
        ring = ring[::-1]
    path_id = f"path-{opening_id}"[:128]
    path = {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/path.schema.json", "id": path_id, "type": "Path",
        "description": f"Imported outline of {name or opening_id}", "closed": True,
        "segments": [{"type": "line", "start": {"x": a[0], "y": a[1], "z": 0.0}, "end": {"x": b[0], "y": b[1], "z": 0.0}}
                     for a, b in zip(ring, ring[1:] + ring[:1])],
        "tags": ["imported", "opening"],
    }
    doc = {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/opening.schema.json", "id": opening_id, "type": "Opening",
        "description": name or "Opening", "host_element_id": slab_id, "boundary_path_id": path_id,
    }
    if ifc_type:
        doc["ifc_type"] = ifc_type
    if classifications:
        doc["classifications"] = classifications
    if properties:
        doc["properties"] = properties
    if provenance:
        doc["provenance"] = provenance
    (out_dir / "paths" / f"{path_id}.json").write_text(json.dumps(path, indent=2))
    (out_dir / "openings" / f"{opening_id}.json").write_text(json.dumps(doc, indent=2))


def _restore_slab_opening(bundle, opening_id, slab_id, out_dir, provenance=None, classifications=None,
                          opening=None, rebuilt=None, file_mapping=None) -> bool:
    """Write the slab opening (and its boundary path) an OEBF export recorded in OEBF_Bundle, when it is there for
    this slab. False when it is not, so the opening is read from its shape instead. The record's properties take the
    keys this bundle's mapping uses, and the IFC attributes of `opening` replace theirs (#355), as _restore_entity."""
    doc = ((bundle or {}).get("Openings") or {}).get(opening_id)
    if not isinstance(doc, dict) or doc.get("id") != opening_id or doc.get("host_element_id") != slab_id:
        return False
    ref = doc.get("boundary_path_id")
    path = ((bundle or {}).get("Paths") or {}).get(ref) if isinstance(ref, str) else None
    if not isinstance(path, dict) or not _SLUG.match(str(path.get("id", ""))) or path["id"] != doc.get("boundary_path_id"):
        return False
    if provenance:
        doc = {**doc, "provenance": provenance}
    doc = _replace_classifications(doc, classifications)
    props = doc.get("properties") if isinstance(doc.get("properties"), dict) else None
    if rebuilt is not None and props is not None:
        props = rebuilt.restored_properties(opening, props, file_mapping)
    attributes = ifc_attributes.attributes(opening) if opening is not None else {}
    if attributes:
        props = {**(props or {}), **attributes}
    doc = {k: v for k, v in doc.items() if k != "properties"} | ({"properties": props} if props else {})
    (out_dir / "paths" / f"{path['id']}.json").write_text(json.dumps(path, indent=2))
    (out_dir / "openings" / f"{opening_id}.json").write_text(json.dumps(doc, indent=2))
    return True


def _import_slab_void(rel, slab_id, out_dir, used_ids, bundle, source_file, rebuilt=None, file_mapping=None,
                      parts=None) -> list:
    """An IfcRelVoidsElement whose host was imported as a Slab: the opening ids, none with a warning. Of a host read as
    several slabs (`parts`, #395) it cuts each it overlaps in plan, else the first; the report names one opening."""
    opening = rel.RelatedOpeningElement
    opening_id = _unused_id(_oebf_id(opening), f"opening-{_slugify(opening.GlobalId or str(uuid.uuid4()))}", used_ids, opening)
    provenance = _provenance(opening, source_file) if source_file else None
    fillers = [f.RelatedBuildingElement for f in (getattr(opening, "HasFillings", None) or [])]
    for filler in fillers:
        _skip(source_file, filler, "it fills an opening in a slab; doors and windows in slabs are not imported yet", f"slab {slab_id}")
    if _restore_slab_opening(bundle, opening_id, slab_id, out_dir, provenance,
                              _cls(opening).get("classifications"), opening, rebuilt, file_mapping):
        _record(source_file, opening, "opening", opening_id)
        return [opening_id]
    ring = _opening_ring(opening)
    if ring is None:
        _skip(source_file, opening, "its plan outline in the slab cannot be read", f"slab {slab_id}")
        return []
    hosts = [p for p in parts or () if rings_overlap(_slab_ring(out_dir, p), ring)] or [slab_id]
    ids = [opening_id] + [_fresh(f"{opening_id}-part-{n}", used_ids) for n in range(2, len(hosts) + 1)]
    for own_id, host in zip(ids, hosts):
        _write_slab_opening(out_dir, own_id, opening.Name, host, ring, fillers[0].is_a() if fillers else None, provenance,
                            _cls(opening).get("classifications"), rebuilt.properties(opening) if rebuilt else None)
    _record(source_file, opening, "opening", opening_id)
    return ids


def _slab_ring(out_dir, slab_id) -> list:
    """The plan outline of a slab this import wrote."""
    path = json.loads((out_dir / "paths" / f"{_read_slab(out_dir, slab_id)['boundary_path_id']}.json").read_text())
    return [(s["start"]["x"], s["start"]["y"]) for s in path["segments"]]


def _import_openings(model, imported, out_dir, groups, group_id, rebuilt=None, cut_boxes=None, source_file=None,
                     bundle=None, slab_cuts=None, used_ids=None, free_hosts=None, mesh_ids=None, storeys=None,
                     file_mapping=None, claimed=(), recorded_ids=(), recorded_symbols=(), slab_parts=None):
    """Openings cut in imported walls and slabs become Opening entities; the doors and windows that fill wall openings
    become Objects.

    An opening is read from an IfcRelVoidsElement or from a solid a boolean cut out of the host's body: a box on a wall,
    an upright outline through a slab (#258). A slab opening an OEBF export recorded in OEBF_Bundle is restored as
    written. A door or window that is in no opening is hung on the wall it stands in, without an opening; one that
    stands in no imported wall has no host and is skipped with a warning. An opening in a free-standing object
    (`free_hosts`, IFC entity id -> object id, #316) is folded into it; `mesh_ids` are those of the objects kept as a
    mesh (#328). The products in `claimed` are those of recorded objects, already imported (#349): `recorded_ids` are
    those objects and `recorded_symbols` their symbol ids, which no door or window symbol takes. A door or window is on its own storey in the file (`storeys`), else on its wall's (#346). `slab_parts` gives the slabs of a
    product read as several (#395). Returns (opening ids, object ids)."""
    def parent_of(filler, wall):
        on_wall = wall.get("parent_group_id", group_id)
        return storeys.of(filler, on_wall) if storeys is not None else on_wall

    host_id = {e.id(): eid for eid, e in imported.items()}
    openings, objects, symbols, placed_fillers = [], [], {}, set(claimed)
    used_ids = set(used_ids or ())   # ids taken already (free-standing objects, #316)
    for rel in _by_number(model, "IfcRelVoidsElement"):
        free_id = (free_hosts or {}).get(rel.RelatingBuildingElement.id())
        if free_id is not None:   # a recess or sink hole in furniture (#316): the object is a box, so it holds the void
            if getattr(source_file, "report", None) is not None:
                shape = ("its recorded symbol" if free_id in recorded_ids
                         else "a mesh" if free_id in (mesh_ids or ()) else "a box")
                source_file.report.folded(rel.RelatedOpeningElement, f"free-standing object {free_id} ({shape}; the void is not cut)")
            continue
        wall_id = host_id.get(rel.RelatingBuildingElement.id())
        if wall_id is None:   # a host folded into its parts (a roof made of one slab, #298) lends the cut to its part
            in_parts = {host_id[p.id()] for p in _parts(rel.RelatingBuildingElement) if p.id() in host_id}
            wall_id = in_parts.pop() if len(in_parts) == 1 else None
        if wall_id is None:
            _skip(source_file, rel.RelatedOpeningElement, "the element it cuts was not imported", _label(rel.RelatingBuildingElement))
            continue
        if _read_slab(out_dir, wall_id) is not None:
            opening_ids = _import_slab_void(rel, wall_id, out_dir, used_ids, bundle, source_file, rebuilt, file_mapping,
                                            (slab_parts or {}).get(wall_id))
            if opening_ids:
                openings.extend(opening_ids)
                placed_fillers.update(f.RelatedBuildingElement.id() for f in (getattr(rel.RelatedOpeningElement, "HasFillings", None) or []))
            continue
        opening = rel.RelatedOpeningElement
        wall, path = _read_wall(out_dir, wall_id)
        if wall is None:
            _skip(source_file, opening, "the element it cuts could not be read back", wall_id)
            continue
        points = _points(opening)
        placed = rebuild.place_on_path(points, path["segments"]) if points is not None else None
        if not placed or placed["width"] < 1e-3 or placed["height"] < 1e-3:
            _skip(source_file, opening, "its shape is not a box the importer can place")
            continue
        fillers = [f.RelatedBuildingElement for f in (getattr(opening, "HasFillings", None) or []) if f.RelatedBuildingElement.is_a() in _FILLERS
                   and f.RelatedBuildingElement.id() not in claimed]
        opening_id = _unused_id(_oebf_id(opening), f"opening-{_slugify(opening.GlobalId or str(uuid.uuid4()))}", used_ids, opening)
        _write_opening(out_dir, opening_id, opening.Name, wall_id, wall, placed, fillers[0].is_a() if fillers else None,
                       _provenance(opening, source_file) if source_file else None, _cls(opening).get("classifications"),
                       rebuilt.properties(opening) if rebuilt else None)
        openings.append(opening_id)
        _record(source_file, opening, "opening", opening_id)
        for filler in fillers:
            parent = parent_of(filler, wall)
            object_id = _import_filler(filler, opening_id, placed, wall_id, wall, path, symbols, out_dir, parent, source_file, used_ids, rebuilt,
                                       recorded_symbols)
            if object_id:
                _record(source_file, filler, "object", object_id)
                placed_fillers.add(filler.id())
                objects.append(object_id)
                groups.setdefault(parent, []).append(object_id)

    for wall_id, boxes in sorted((cut_boxes or {}).items()):
        wall, path = _read_wall(out_dir, wall_id)
        if wall is None:
            continue
        for n, points in enumerate(boxes, 1):
            placed = rebuild.place_on_path(points, path["segments"])
            if not placed or placed["width"] < 1e-3 or placed["height"] < 1e-3 or placed["gap"] > 1e-3:
                print(f"  Warning: skipped a cut in {wall_id}: it is not a box on the wall the importer can place")
                continue
            opening_id = f"opening-{wall_id}-cut-{n}"[:120]
            _write_opening(out_dir, opening_id, f"Cut {n} in {wall.get('description', wall_id)}", wall_id, wall, placed,
                           provenance=_provenance(None, source_file) if source_file else None)
            openings.append(opening_id)

    for slab_id, rings in sorted((slab_cuts or {}).items()):
        for n, ring in enumerate(rings, 1):
            opening_id = f"opening-{slab_id}-cut-{n}"[:120]
            used_ids.add(opening_id)
            _write_slab_opening(out_dir, opening_id, f"Cut {n} in slab {slab_id}", slab_id, ring,
                                provenance=_provenance(None, source_file) if source_file else None)
            openings.append(opening_id)

    walls = {eid: _read_wall(out_dir, eid) for eid, e in imported.items() if e.is_a("IfcWall")}
    for filler in [f for kind in _FILLERS for f in _by_number(model, kind) if f.id() not in placed_fillers]:
        points = _points(filler)
        host = _host_wall(points, walls, rebuilt, out_dir) if points is not None else None
        if host is None:
            _skip(source_file, filler, "it is in no opening and stands in no imported wall, so it has no host")
            continue
        wall_id, placed = host
        wall, path = walls[wall_id]
        parent = parent_of(filler, wall)
        object_id = _import_filler(filler, None, placed, wall_id, wall, path, symbols, out_dir, parent, source_file, used_ids, rebuilt,
                                   recorded_symbols)
        if object_id:
            _record(source_file, filler, "object", object_id)
            objects.append(object_id)
            groups.setdefault(parent, []).append(object_id)
    return openings, objects


def _wall_size(wall, rebuilt, out_dir):
    """(thickness, height) of an imported wall from its profile; the height is infinite when the profile has none."""
    pid = wall.get("profile_id")
    doc = rebuilt.profiles.get(pid, (None,))[0] if rebuilt else None
    if doc is None:
        try:
            doc = json.loads((out_dir / "profiles" / f"{pid}.json").read_text())
        except (FileNotFoundError, json.JSONDecodeError):
            doc = {}
    return float(doc.get("width") or 0.2), float(doc.get("height_limit_m") or math.inf)


def _host_wall(points, walls, rebuilt, out_dir):
    """(wall id, placement) of the wall a box of world points stands in: on its path's run and no further from its
    centreline than half its thickness plus HOST_GAP. Of the walls standing over one another on several storeys, the
    one the middle of the box is level with (#346), then the nearest in plan; None when there is none."""
    best, best_rank = None, None
    for wall_id, (wall, path) in walls.items():
        if wall is None:
            continue
        placed = rebuild.place_on_path(points, path["segments"])
        if not placed or placed["width"] < 1e-3 or placed["height"] < 1e-3 or placed["gap"] > HOST_GAP:
            continue
        thickness, height = _wall_size(wall, rebuilt, out_dir)
        if placed["offset"] > thickness / 2 + HOST_GAP:
            continue
        middle = placed["sill"] + placed["height"] / 2
        rank = (round(max(0.0, -middle, middle - height), 3), round(placed["offset"], 4))
        if best is None or rank < best_rank:
            best, best_rank = (wall_id, placed), rank
    return best


def _import_filler(filler, opening_id, opening_box, wall_id, wall, path, symbols, out_dir, parent, source_file=None, used_ids=None, rebuilt=None,
                   recorded_symbols=()):
    """A door or window as an Object on its wall, with a box Symbol of its own size. Returns the object id.
    Without an opening, `opening_box` is where the filler itself stands, and its height above the path is kept."""
    scale = rebuild.unit_scale(filler)
    points = _points(filler)
    own = rebuild.place_on_path(points, path["segments"]) if points is not None else None
    width = (own or {}).get("width") or float(getattr(filler, "OverallWidth", None) or 0) * scale or opening_box["width"]
    height = (own or {}).get("height") or float(getattr(filler, "OverallHeight", None) or 0) * scale or opening_box["height"]
    depth = (own or {}).get("depth") or 0.1
    ifc_class = filler.is_a()
    predefined = getattr(filler, "PredefinedType", None)
    predefined = predefined if predefined and predefined != "NOTDEFINED" else None
    key = (ifc_class, predefined, round(width, 3), round(depth, 3), round(height, 3))
    if key not in symbols:
        kind = "door" if ifc_class == "IfcDoor" else "window"
        symbol_id = f"symbol-imported-{kind}-{int(round(width * 1000))}x{int(round(height * 1000))}"
        if symbol_id in {v for v in symbols.values()}:
            symbol_id += f"-{int(round(depth * 1000))}"
        if symbol_id in recorded_symbols:   # a restored symbol is not overwritten (#349)
            symbol_id = _fresh(symbol_id, set(recorded_symbols) | set(symbols.values()))
        symbols[key] = symbol_id
        sym = {
            "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/symbol.schema.json", "id": symbol_id, "type": "Symbol",
            "description": f"Imported {kind}, {int(round(width * 1000))} x {int(round(height * 1000))} mm",
            "ifc_type": ifc_class, "parameters": {"width_m": round(width, 4), "depth_m": round(depth, 4), "height_m": round(height, 4)},
            "geometry_definition": "box",
        }
        if predefined:
            sym["ifc_predefined_type"] = predefined
        (out_dir / "symbols").mkdir(exist_ok=True)
        (out_dir / "symbols" / f"{symbol_id}.json").write_text(json.dumps(sym, indent=2))
    object_id = _unused_id(_oebf_id(filler), f"object-{_slugify(filler.GlobalId or str(uuid.uuid4()))}", used_ids if used_ids is not None else set(), filler)
    doc = {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/object.schema.json", "id": object_id, "type": "Object",
        "description": filler.Name or ifc_class, "ifc_type": ifc_class,
        "symbol_id": symbols[key], "host_element_id": wall_id, "path_id": wall["path_id"],
        "path_position": round(opening_box["position"] + opening_box["width"] / 2, 4),
        "parameter_overrides": {},
        "parent_group_id": parent,
        "properties": {"imported_from_ifc": True, **(rebuilt.properties(filler) if rebuilt else {})},
        **_cls(filler),
        **({"provenance": _provenance(filler, source_file)} if source_file else {}),
    }
    if opening_id:
        doc["opening_id"] = opening_id
    else:
        doc["base_height_m"] = round(max(opening_box["sill"], 0.0), 4)
    (out_dir / "objects" / f"{object_id}.json").write_text(json.dumps(doc, indent=2))
    return object_id
