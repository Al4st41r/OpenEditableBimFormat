"""Merge a freshly imported bundle into an existing one (#327), so several IFC files (architecture, structure,
services) give one bundle and nothing is overwritten silently.

`merge_bundle(src, dest)` copies the bundle `src` (made by `import_ifc`, usually in a temporary directory) into the
bundle `dest` and returns a merge report. Ids come from slugified GlobalIds, so the same IFC product in two files has
the same id and file name. The rules:

- A product, space, opening or group whose `provenance.global_id` is already in `dest` keeps the first copy: the one
  from `src` is dropped and reported as a duplicate, and references to it in `src` point to the kept id. A group
  (assembly, IFC group, spatial container) keeps the first doc but takes the children of the dropped one that are in
  the merged bundle: a roof with two slabs in one file and eight beams in another holds all ten. A product read as
  several slabs (#395) has several entities of one GlobalId: each matches the one of its own id, else of its place.
- A path, profile or symbol referenced only by dropped entities is dropped with them, not copied as an orphan.
- A new opening, door or window on a dropped wall takes the kept wall's path, its distance (and height) measured again
  along that path (#388, `path_remeasure`), with a warning when it cannot be or lies beyond the end of the wall.
- Hierarchy nodes: a storey matches by GlobalId, else by name and elevation (1 mm); a site, building or facility by
  GlobalId, else by IFC class and name. A matched node takes the `dest` id.
- Any other id that is already in `dest` with different content (a profile, a path, an unmatched storey) takes a fresh
  id `<id>-2`, `-3`, ... (a profile's SVG and `svg_file` follow), and every reference in `src` is rewritten (exact
  string values, at any depth). The same id with identical content is shared.
- model.json: lists are unioned (dest first), the hierarchy is merged by node id; dest's georeference is kept, and a
  different one in `src` is reported under `georeference_differs`. A `dest` with no georeference and no elements,
  slabs, objects, openings or spaces takes that of `src`.
- Before all of the above, a `src` whose map conversion differs is moved into dest's frame (a copy of it is; `src`
  itself is not changed), so storeys and everything else are matched where they really are (#360, `bundle_move`).
- materials/library.json and ifc/mapping.json are
  merged by key (dest wins); dest's manifest is kept, its description naming the source files.
- A node, the project or a material already in `dest` keeps its classifications and takes the new ones (#354).

Each entity keeps its own `provenance.file`, so the merged bundle still says which file each came from.
"""

import json
import shutil
import tempfile
from pathlib import Path

from . import ifc_classifications as classif
from .bundle_move import move_bundle, relation
from .ifc_mapping import read_document
from .path_remeasure import remeasure

# Folders that hold single files merged by key, not entities
_NOT_ENTITIES = {"schema", "ifc", "materials"}
ELEVATION_TOLERANCE_M = 0.001
# A bundle with none of these has nothing placed yet, so it can take a file's georeference
_PLACED = {"elements", "slabs", "objects", "openings", "spaces"}


def _read(path: Path):
    return json.loads(path.read_text())


def _write(path: Path, doc) -> None:
    path.write_text(json.dumps(doc, indent=2))


def _entities(bundle: Path) -> dict:
    """(folder, id) -> doc for every entity file of a bundle; the id is the file name."""
    out = {}
    for folder in sorted(p for p in bundle.iterdir() if p.is_dir() and p.name not in _NOT_ENTITIES):
        for f in sorted(folder.glob("*.json"), key=lambda f: f.stem):   # "a" before "a-part-2", as file names are not
            out[(folder.name, f.stem)] = _read(f)
    return out


def _gid(doc):
    g = (doc.get("provenance") or {}).get("global_id") if isinstance(doc, dict) else None
    return g if isinstance(g, str) and g else None


def _file_of(doc):
    return (doc.get("provenance") or {}).get("file") if isinstance(doc, dict) else None


def _nodes(root) -> list:
    """Every node of a model.json hierarchy below the root, depth first."""
    out = []

    def walk(node):
        for child in node.get("children", []) or ():
            if isinstance(child, dict):
                out.append(child)
                walk(child)

    if isinstance(root, dict):
        walk(root)
    return out


def _strings(obj, into: set) -> set:
    if isinstance(obj, str):
        into.add(obj)
    elif isinstance(obj, dict):
        for v in obj.values():
            _strings(v, into)
    elif isinstance(obj, list):
        for v in obj:
            _strings(v, into)
    return into


def _rewrite(obj, mapping: dict):
    """A copy of `obj` with every string value that is a key of `mapping` replaced (dict keys are left alone)."""
    if isinstance(obj, str):
        return mapping.get(obj, obj)
    if isinstance(obj, dict):
        return {k: _rewrite(v, mapping) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_rewrite(v, mapping) for v in obj]
    return obj


def _companions(bundle: Path, folder: str, stem: str, doc) -> list:
    """Files that go with an entity file: its `svg_file` and any other file of the same name in the folder."""
    out = []
    svg = doc.get("svg_file") if isinstance(doc, dict) else None
    if isinstance(svg, str) and (bundle / svg).is_file():
        out.append(svg)
    for f in sorted((bundle / folder).glob(f"{stem}.*")):
        rel = f"{folder}/{f.name}"
        if f.suffix != ".json" and rel not in out:
            out.append(rel)
    return out


def _renamed_path(rel: str, old: str, new: str) -> str:
    p = Path(rel)
    return str(p.with_name(new + p.suffix)) if p.stem == old else rel


def _match_node(node, candidates):
    """The dest node a src hierarchy node is the same as, else None."""
    gid = node.get("global_id")
    if gid:
        for c in candidates:
            if c.get("global_id") == gid:
                return c
    if node.get("type") == "Storey":
        for c in candidates:
            if c.get("type") == "Storey" and c.get("name") == node.get("name") \
                    and isinstance(c.get("elevation"), (int, float)) and isinstance(node.get("elevation"), (int, float)) \
                    and abs(c["elevation"] - node["elevation"]) <= ELEVATION_TOLERANCE_M:
                return c
        return None
    for c in candidates:
        if c.get("type") == node.get("type") and c.get("ifc_type") == node.get("ifc_type") \
                and c.get("name") == node.get("name"):
            return c
    return None


def _fresh(stem: str, taken: set) -> str:
    n = 2
    while f"{stem}-{n}" in taken:
        n += 1
    return f"{stem}-{n}"


def _same_product(key, same: list, nth: int, dfiles: dict):
    """The dest entity that the `nth` src entity of a GlobalId stands for, `same` being dest's of that GlobalId: a
    product read as several slabs has more than one (#395). An export gives the later ones a GlobalId of their own."""
    if key in same or (nth and key in dfiles):
        return key
    return same[nth] if nth < len(same) else same[0]


def _rehost(sfiles: dict, dfiles: dict, dropped: set, mapping: dict) -> tuple:
    """The openings and hosted objects of `src` that are kept while their wall is dropped for one in dest, measured
    again along the kept wall's path (#388). Returns ({key: doc with no path_id}, {key: the kept path id}): the path id
    is held out so that it neither keeps the later path from being an orphan nor is rewritten with the src ids."""
    docs, path_ids, warned = {}, {}, set()
    for key in sorted(sfiles, key=lambda k: (k[0] != "openings", k)):   # openings first: their doors need not warn again
        doc = sfiles[key]
        if key in dropped or key[0] not in ("openings", "objects"):
            continue
        host = doc.get("host_element_id")
        if not isinstance(host, str) or ("elements", host) not in dropped:
            continue
        wall = dfiles.get(("elements", mapping.get(host, host)))
        path_id = doc.get("path_id")
        if wall is None or not isinstance(path_id, str) or path_id != sfiles[("elements", host)].get("path_id") \
                or not isinstance(wall.get("path_id"), str):
            continue
        path_ids[key] = wall["path_id"]
        found = remeasure(key[0], doc, sfiles.get(("paths", path_id)), dfiles.get(("paths", wall["path_id"])))
        new, beyond = found if found else (doc, False)
        docs[key] = {**new, "path_id": None}
        if (found is None or beyond) and doc.get("opening_id") not in warned:
            warned.add(key[1])
            where = f"{key[1]} on wall {mapping.get(host, host)}"
            print(f"  Warning: {where} lies beyond the end of the wall kept from the first file" if found else
                  f"  Warning: {where} cannot be measured along the path of the wall kept from the first file; "
                  f"its distance along the later file's wall is left as it is")
    return docs, path_ids


def merge_bundle(src: Path, dest: Path) -> dict:
    """Merge the bundle `src` into the bundle `dest` (both directories). Returns
    {source, duplicates: [...], renamed: [...], georeference_differs: [...]}."""
    src, dest = Path(src), Path(dest)
    sgeo, dmodel = _read(src / "model.json").get("georeference"), _read(dest / "model.json")
    dgeo = dmodel.get("georeference")
    if sgeo is None or sgeo == dgeo or (dgeo is None and not any(f in _PLACED for f, _ in _entities(dest))):
        return _merge(src, dest, None)
    found = relation(dgeo, sgeo)
    differs = {"georeference": sgeo, "moved": found.moved, "reason": found.reason, "move": found.move}
    if not found.moved:
        return _merge(src, dest, differs)
    with tempfile.TemporaryDirectory(prefix="oebf-move-") as tmp:
        moved = shutil.copytree(src, Path(tmp) / src.name)
        for warning in move_bundle(moved, found.exact):
            print(f"  Warning: {warning}")
        return _merge(moved, dest, differs)


def _merge(src: Path, dest: Path, differs: dict | None) -> dict:
    """merge_bundle for a `src` already in dest's frame; `differs` is the report of its other georeference."""
    smodel, dmodel = _read(src / "model.json"), _read(dest / "model.json")
    sfiles, dfiles = _entities(src), _entities(dest)
    snodes, dnodes = _nodes(smodel.get("hierarchy")), _nodes(dmodel.get("hierarchy"))
    source = next((f for f in map(_file_of, sfiles.values()) if f), src.name)

    droot, sroot = dmodel.get("hierarchy"), smodel.get("hierarchy")
    taken = {stem for _, stem in dfiles} | {n["id"] for n in dnodes if isinstance(n.get("id"), str)}
    if isinstance(droot, dict):
        taken.add(droot.get("id"))
    src_ids = {stem for _, stem in sfiles} | {n["id"] for n in snodes if isinstance(n.get("id"), str)}

    mapping = {}        # src id -> id in the merged bundle
    node_mapped = set()  # src ids of hierarchy nodes matched to a dest node
    dropped = set()     # src (folder, id) not copied
    group_merges = []   # (dest key, src children) for a dropped group whose children are unioned
    duplicates, renamed = [], []

    # 1. hierarchy nodes
    if isinstance(droot, dict) and isinstance(sroot, dict) and sroot.get("id") != droot.get("id"):
        mapping[sroot["id"]] = droot["id"]
    for node in snodes:
        match = _match_node(node, dnodes)
        if match is not None:
            mapping[node["id"]] = match["id"]
            node_mapped.add(node["id"])

    # 2. entities by GlobalId: keep the first
    gids, met = {}, {}   # GlobalId -> its dest keys; how many of its src entities are matched so far
    for key, doc in dfiles.items():
        g = _gid(doc)
        if g:
            gids.setdefault(g, []).append(key)
    for key, doc in sfiles.items():
        g = _gid(doc)
        dkey = _same_product(key, gids[g], met.get(g, 0), dfiles) if g in gids else None
        if dkey is None and key[1] in node_mapped and (key[0], mapping[key[1]]) in dfiles:
            dkey = (key[0], mapping[key[1]])   # the group of a matched storey, which has no GlobalId of its own
        if dkey is None:
            continue
        dropped.add(key)
        mapping[key[1]] = dkey[1]
        ddoc = dfiles[dkey]
        if isinstance(ddoc.get("children"), list) and isinstance(doc.get("children"), list):
            group_merges.append((dkey, doc["children"]))
        met[g] = met.get(g, 0) + 1
        if g and met[g] == 1:   # one entry per product
            duplicates.append({"global_id": g, "id": dkey[1], "ifc_class": (doc.get("provenance") or {}).get("ifc_class")
                               or doc.get("ifc_type"), "kept_from": _file_of(ddoc), "dropped_from": _file_of(doc)})

    # openings, doors and windows on a dropped wall go onto the kept wall's path (#388), before the later path is
    # looked at as an orphan
    rehosted, path_ids = _rehost(sfiles, dfiles, dropped, mapping)

    def incoming(key):
        """A kept src entity as it goes into the merged bundle."""
        doc = _rewrite(rehosted.get(key, sfiles[key]), mapping)
        if key in path_ids:
            doc["path_id"] = path_ids[key]
        return doc

    # 3. files referenced only by dropped entities go with them
    while True:
        kept = [k for k in sfiles if k not in dropped]
        refs_kept = _strings(smodel, set())
        for k in kept:
            _strings({f: v for f, v in rehosted.get(k, sfiles[k]).items() if f != "id"}, refs_kept)
        refs_dropped = set()
        for k in dropped:
            _strings(sfiles[k], refs_dropped)
        orphans = [k for k in kept if k[1] not in refs_kept and k[1] in refs_dropped and k[1] not in node_mapped]
        if not orphans:
            break
        dropped.update(orphans)

    # 4. id collisions: share identical content, rename the rest (repeated, as a rename can change other docs)
    kept = [k for k in sfiles if k not in dropped]
    unmatched_nodes = [n["id"] for n in snodes if isinstance(n.get("id"), str) and n["id"] not in node_mapped]
    shared = set()
    allocated = set()

    def rename(stem, kind):
        new = _fresh(stem, taken | src_ids | allocated)
        allocated.add(new)
        mapping[stem] = new
        renamed.append({"kind": kind, "from": stem, "to": new, "file": source})

    for nid in unmatched_nodes:
        if nid in taken:
            rename(nid, "hierarchy")
    while True:
        changed = False
        shared = set()
        for key in kept:
            folder, stem = key
            if stem in node_mapped or mapping.get(stem, stem) != stem:
                continue   # matched to a dest node (its group is written under the dest id), or already renamed
            if stem not in taken:
                continue
            same = key in dfiles and incoming(key) == dfiles[key] and all(
                (dest / rel).is_file() and (dest / rel).read_bytes() == (src / rel).read_bytes()
                for rel in _companions(src, folder, stem, sfiles[key]))
            if same:
                shared.add(key)
            else:
                rename(stem, folder)
                changed = True
        if not changed:
            break

    # 5. write the kept files under their merged ids
    for key in kept:
        if key in shared:
            continue
        folder, stem = key
        new = mapping.get(stem, stem)
        doc = incoming(key)
        (dest / folder).mkdir(exist_ok=True)
        for rel in _companions(src, folder, stem, sfiles[key]):
            target = _renamed_path(rel, stem, new)
            if isinstance(doc.get("svg_file"), str) and doc["svg_file"] == rel:
                doc["svg_file"] = target
            (dest / target).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src / rel, dest / target)
        _write(dest / folder / f"{new}.json", doc)

    # 6. a group kept from dest takes the children of the dropped one that are in the merged bundle
    present = {stem for _, stem in _entities(dest)}
    for dkey, children in group_merges:
        path = dest / dkey[0] / f"{dkey[1]}.json"
        doc = _read(path)
        add = [c for c in dict.fromkeys(mapping.get(c, c) for c in children if isinstance(c, str))
               if c in present and c not in doc["children"]]
        if add:
            doc["children"] = doc["children"] + add
            _write(path, doc)

    # 7. model.json
    if differs is None and "georeference" not in dmodel and "georeference" in smodel:
        dmodel["georeference"] = smodel["georeference"]
    _merge_model(dmodel, smodel, mapping, {k[1] for k in dropped})
    _write(dest / "model.json", dmodel)

    # 8. single files merged by key
    _merge_library(src, dest)
    _merge_mapping(src, dest)
    _update_manifest(dest, source)

    return {"source": source, "duplicates": duplicates, "renamed": renamed,
            "georeference_differs": [{"file": source, **differs}] if differs else []}


def _merge_model(dmodel: dict, smodel: dict, mapping: dict, dropped: set) -> None:
    for key, values in smodel.items():
        if key == "hierarchy" or not isinstance(values, list) or not all(isinstance(v, str) for v in values):
            continue
        merged = list(dmodel.get(key) or [])
        for v in values:
            m = mapping.get(v, v)
            if v not in dropped and m not in merged:
                merged.append(m)
        if merged or key in dmodel:
            dmodel[key] = merged

    droot, sroot = dmodel.get("hierarchy"), smodel.get("hierarchy")
    if isinstance(sroot, dict):
        if not isinstance(droot, dict):
            dmodel["hierarchy"] = _rewrite(sroot, mapping)
        else:
            index = {n["id"]: n for n in _nodes(droot) if isinstance(n.get("id"), str)}
            index[droot.get("id")] = droot
            present = _strings([c for n in [droot, *index.values()] for c in n.get("children", []) or ()
                                if isinstance(c, str)], set())
            _merge_node(droot, sroot, mapping, index, present)

    for part in ("site", "building"):
        extra = (smodel.get(part) or {}).get("classifications") or []
        if not extra:
            continue
        target = dmodel.setdefault(part, {})
        merged = list(target.get("classifications") or [])
        for c in extra:
            if c not in merged:
                merged.append(c)
        target["classifications"] = merged


def _merge_classifications(into: dict, other: dict) -> bool:
    """Add the classification items of `other` that `into` does not hold (#354). True when any were added."""
    mine = into.get("classifications") or []
    merged = classif.union(mine, other.get("classifications"))
    if len(merged) == len(mine):
        return False
    into["classifications"] = merged
    return True


def _merge_node(dnode: dict, snode: dict, mapping: dict, index: dict, present: set) -> None:
    _merge_classifications(dnode, snode)
    children = dnode.setdefault("children", [])
    for child in snode.get("children", []) or ():
        if isinstance(child, str):
            m = mapping.get(child, child)
            if m not in present:   # a product already in the tree stays where the first file put it
                children.append(m)
                present.add(m)
        elif isinstance(child, dict):
            m = mapping.get(child.get("id"), child.get("id"))
            target = index.get(m)
            if target is None:
                target = {k: v if k == "classifications" else _rewrite(v, mapping)
                          for k, v in child.items() if k != "children"}
                target["children"] = []
                children.append(target)
                index[m] = target
            _merge_node(target, child, mapping, index, present)


def _merge_library(src: Path, dest: Path) -> None:
    s, d = src / "materials" / "library.json", dest / "materials" / "library.json"
    if not s.is_file():
        return
    if not d.is_file():
        d.parent.mkdir(exist_ok=True)
        shutil.copyfile(s, d)
        return
    sdoc, ddoc = _read(s), _read(d)
    have = {m.get("id"): m for m in ddoc.get("materials", [])}
    extra = [m for m in sdoc.get("materials", []) if m.get("id") not in have]
    added = [_merge_classifications(have[m.get("id")], m) for m in sdoc.get("materials", []) if m.get("id") in have]
    if extra or any(added):
        ddoc["materials"] = ddoc.get("materials", []) + extra
        _write(d, ddoc)


def _merge_mapping(src: Path, dest: Path) -> None:
    s, d = src / "ifc" / "mapping.json", dest / "ifc" / "mapping.json"
    if not s.is_file():
        return
    if not d.is_file():
        d.parent.mkdir(exist_ok=True)
        shutil.copyfile(s, d)
        return
    sdoc, ddoc = _read(s), read_document(d)[0]
    if ddoc is None:
        print("  Warning: ifc/mapping.json is not a readable JSON object; it is left as it is")
        return
    for key, value in sdoc.items():
        if isinstance(value, dict) and isinstance(ddoc.get(key), dict):
            for k, v in value.items():
                ddoc[key].setdefault(k, v)
        else:
            ddoc.setdefault(key, value)
    _write(d, ddoc)


def _update_manifest(dest: Path, source: str) -> None:
    path = dest / "manifest.json"
    if not path.is_file():
        return
    doc = _read(path)
    description = doc.get("description") or ""
    if not description.startswith("Imported from IFC"):
        return
    files = [f.strip() for f in description.partition(":")[2].split(",") if f.strip()]
    if not files:
        first = next((f for f in map(_file_of, _entities(dest).values()) if f and f != source), None)
        files = [first] if first else []
    if source not in files:
        files.append(source)
    doc["description"] = "Imported from IFC: " + ", ".join(files)
    _write(path, doc)
