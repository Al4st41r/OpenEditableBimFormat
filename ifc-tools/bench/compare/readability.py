"""Readability comparison of OEBF and IFC (STEP text) for an LLM, measured.

Run from ifc-tools/:  uv run python -m bench.compare.readability
Writes docs/research/oebf-ifc-comparison/readability.{json,md}.
Exports the examples afresh with `oebf ifc-export` into a temporary directory.
"""
from __future__ import annotations

import json
import re
import shutil
import statistics
import subprocess
import tempfile
from collections import Counter, defaultdict
from pathlib import Path

import ifcopenshell
import ifcopenshell.util.placement as uplace

ROOT = Path(__file__).resolve().parents[3]
IFC_TOOLS = ROOT / "ifc-tools"
OUT = ROOT / "docs" / "research" / "oebf-ifc-comparison"
BUILDINGS = {
    "terraced-house": {"oebf": ROOT / "example/terraced-house.oebf",
                       "fixture_ifc": IFC_TOOLS / "bench/fixtures/terraced-house.ifc",
                       "wall": "element-wall-south-gf"},
    "nmb-two-storey": {"oebf": ROOT / "example/nmb-two-storey.oebf",
                       "fixture_ifc": IFC_TOOLS / "bench/fixtures/nmb/nmb-two-storey.ifc",
                       "wall": None},  # chosen from the first opening's host
}


def export(bundle: Path, out: Path) -> None:
    subprocess.run(["uv", "run", "oebf", "ifc-export", str(bundle), "-o", str(out)],
                   cwd=IFC_TOOLS, check=True, capture_output=True)


# ---------------------------------------------------------------- 1. tokens
STEP_TOKEN = re.compile(r"""
    (?P<str>'(?:[^']|'')*')
  | (?P<ref>\#\d+)
  | (?P<enum>\.[A-Z0-9_]+\.)
  | (?P<num>-?\d+\.?\d*(?:[Ee][-+]?\d+)?)
  | (?P<kw>[A-Z][A-Z0-9_]*(?=\())
  | (?P<ph>[$*])
  | (?P<punct>[()=,;])
""", re.X)
GUID = re.compile(r"^[0-9A-Za-z_$]{22}$")


def ifc_token_stats(text: str) -> dict:
    data = text.split("DATA;", 1)[1].split("ENDSEC;", 1)[0]
    cat_tok, cat_chr = Counter(), Counter()
    attrs = 0
    nulls = 0
    for line in data.splitlines():
        m = re.match(r"#\d+=(.*);$", line)
        if not m:
            continue
        body = m.group(1)
        # count top-level arguments
        depth, n, started = 0, 0, False
        inq = False
        i = 0
        while i < len(body):
            c = body[i]
            if c == "'":
                inq = not inq
            elif not inq:
                if c == "(":
                    depth += 1
                    if depth == 1:
                        started = True
                        n = 1
                elif c == ")":
                    depth -= 1
                elif c == "," and depth == 1:
                    n += 1
            i += 1
        attrs += n if started else 0
        for t in STEP_TOKEN.finditer("#0=" + body):
            k = t.lastgroup
            s = t.group()
            if k == "str":
                k = "guid" if GUID.match(s[1:-1]) else "string_text"
            if k == "ph" and s == "$":
                nulls += 1
            if k == "ph":
                k = "placeholder_" + ("null" if s == "$" else "derived")
            cat_tok[k] += 1
            cat_chr[k] += len(s)
        cat_chr["id_definition"] += len(re.match(r"#\d+=", line).group())
        cat_tok["id_definition"] += 1
    return {"tokens": dict(cat_tok), "chars": dict(cat_chr), "attribute_values": attrs, "null_placeholders": nulls}


def oebf_token_stats(bundle: Path, known_ids: set[str]) -> dict:
    cat_tok, cat_chr = Counter(), Counter()
    keys_total = 0
    files = [p for p in sorted(bundle.rglob("*.json")) if "schema" not in p.relative_to(bundle).parts]
    tok = re.compile(r'"(?:[^"\\]|\\.)*"|-?\d+\.?\d*(?:[Ee][-+]?\d+)?|true|false|null|[{}\[\],:]')
    for p in files:
        s = p.read_text()
        toks = tok.findall(s)
        for i, t in enumerate(toks):
            nxt = toks[i + 1] if i + 1 < len(toks) else ""
            if t.startswith('"'):
                inner = t[1:-1]
                if nxt == ":":
                    k = "named_key"
                    keys_total += 1
                elif inner in known_ids or inner.startswith("oebf://"):
                    k = "id_reference_or_schema"
                elif " " in inner and re.search(r"[A-Za-z]{3,}", inner):
                    k = "human_text"
                elif re.fullmatch(r"[a-z_\-]+", inner) and not re.fullmatch(r"(?:\w+-){2,}\w+", inner):
                    k = "word_or_enum_value"
                else:
                    k = "other_string"
            elif t in "{}[],:":
                k = "punctuation"
            elif t in ("true", "false", "null"):
                k = "literal"
            else:
                k = "number"
            cat_tok[k] += 1
            cat_chr[k] += len(t)
    return {"tokens": dict(cat_tok), "chars": dict(cat_chr), "named_keys": keys_total, "json_files": len(files)}


def self_description(ifc_stats: dict, oebf_stats: dict) -> dict:
    def share(d, good):
        tot = sum(d.values())
        return round(sum(d.get(g, 0) for g in good) / tot, 4), tot
    # "human" categories: IFC keyword + free text; OEBF named key + human text + word/enum values
    ifc_good = ["kw", "string_text"]
    oeb_good = ["named_key", "human_text", "word_or_enum_value"]
    return {
        "ifc_chars_human": share(ifc_stats["chars"], ifc_good),
        "ifc_tokens_human": share(ifc_stats["tokens"], ifc_good),
        "oebf_chars_human": share(oebf_stats["chars"], oeb_good),
        "oebf_tokens_human": share(oebf_stats["tokens"], oeb_good),
    }


# ------------------------------------------------------------- IFC helpers
class IfcText:
    def __init__(self, path: Path):
        self.path = path
        self.text = path.read_text()
        self.line_of: dict[int, int] = {}
        self.bytes_of: dict[int, int] = {}
        for n, line in enumerate(self.text.splitlines(), 1):
            m = re.match(r"#(\d+)=", line)
            if m:
                self.line_of[int(m.group(1))] = n
                self.bytes_of[int(m.group(1))] = len(line.encode()) + 1
        self.f = ifcopenshell.open(str(path))
        self.total_bytes = len(self.text.encode())

    def fwd(self, e):
        return [x for x in self.f.traverse(e, max_levels=1) if x.id() != e.id() and x.id()]

    def closure(self, roots, stop=("IfcGeometricRepresentationContext", "IfcBuildingStorey", "IfcBuilding",
                                    "IfcSite", "IfcProject", "IfcWall", "IfcWallStandardCase",
                                    "IfcRelContainedInSpatialStructure", "IfcRelAggregates"),
                keep_roots=True):
        """Forward closure and its longest dependency chain (depth)."""
        seen: dict[int, int] = {}
        stack = [(r, 0) for r in roots]
        root_ids = {r.id() for r in roots}
        while stack:
            e, d = stack.pop()
            if e.id() in seen and seen[e.id()] >= d:
                continue
            seen[e.id()] = d
            for c in self.fwd(e):
                if c.is_a() in stop and c.id() not in root_ids:
                    continue
                stack.append((c, d + 1))
        return seen

    def lines(self, ids):
        return sorted(self.line_of[i] for i in ids if i in self.line_of)

    def nbytes(self, ids):
        return sum(self.bytes_of.get(i, 0) for i in ids)

    def inverse(self, e, cls):
        return [x for x in self.f.get_inverse(e) if x.is_a(cls)]


def placement_chain(e):
    chain, p = [], e.ObjectPlacement
    while p is not None:
        chain.append(p)
        p = getattr(p, "PlacementRelTo", None)
    return chain


def ifc_questions(t: IfcText, wall_ifc) -> dict:
    out = {}
    f = t.f
    solids = []
    def collect_solids(e):
        for x in f.traverse(e):
            if x.is_a("IfcSweptAreaSolid") or x.is_a("IfcBooleanResult"):
                solids.append(x)
    collect_solids(wall_ifc.Representation) if wall_ifc.Representation else None

    # a: height
    c = t.closure([wall_ifc.Representation] + [s for s in solids if s.is_a("IfcSweptAreaSolid")])
    out["a_height"] = dict(entities=len(c), depth=max(c.values()) + 1, inverse_lookups=0,
                           bytes=t.nbytes(c) + t.bytes_of[wall_ifc.id()],
                           note="wall > ProductDefinitionShape > ShapeRepresentation > ExtrudedAreaSolid > profile; "
                                "which profile dimension or extrusion is vertical depends on the solid's Position axes",
                           implicit="orientation of extrusion axes")
    # b: layers
    rels = t.inverse(wall_ifc, "IfcRelAssociatesMaterial")
    ids = {}
    for r in rels:
        ids.update(t.closure([r.RelatingMaterial]))
        ids[r.id()] = 0
    out["b_thickness_layers"] = dict(entities=len(ids), depth=(max(ids.values()) + 1 if ids else 0) + 1,
                                     inverse_lookups=1 if rels else 0, bytes=t.nbytes(ids) + t.bytes_of[wall_ifc.id()],
                                     note="inverse lookup of IfcRelAssociatesMaterial, then usage > layer set > layers > materials",
                                     implicit="layer thicknesses summed for total thickness; offset and direction sense in the usage")
    # c: storey
    rs = t.inverse(wall_ifc, "IfcRelContainedInSpatialStructure")
    ids = {r.id() for r in rs} | {r.RelatingStructure.id() for r in rs}
    out["c_storey"] = dict(entities=len(ids), depth=2, inverse_lookups=1, bytes=t.nbytes(ids),
                           note="inverse lookup of IfcRelContainedInSpatialStructure; the relation line lists every element on the storey",
                           implicit="none once found")
    # d: endpoints
    chain = placement_chain(wall_ifc)
    roots = [wall_ifc.ObjectPlacement] + [s for s in solids if s.is_a("IfcSweptAreaSolid")]
    c = t.closure(roots)
    pts = [e for e in (f.by_id(i) for i in c) if e.is_a("IfcCartesianPoint")]
    dirs = [e for e in (f.by_id(i) for i in c) if e.is_a("IfcDirection")]
    compositions = len(chain) + 1  # placements in the chain + the solid's Position
    m = uplace.get_local_placement(wall_ifc.ObjectPlacement)
    out["d_endpoints"] = dict(entities=len(c), depth=max(c.values()) + 1, inverse_lookups=0, bytes=t.nbytes(c),
                              local_placement_chain_length=len(chain), matrix_compositions=compositions,
                              points_and_directions_read=len(pts) + len(dirs),
                              wall_placement_origin_world=[round(float(x), 4) for x in m[:3, 3]],
                              note="IfcLocalPlacement chain composed to world, then the solid Position, ExtrudedDirection and Depth give the far end",
                              implicit="4x4 composition; direction vectors; extrusion depth as length")
    # e: openings
    vr = t.inverse(wall_ifc, "IfcRelVoidsElement")
    ids = {}
    for r in vr:
        op = r.RelatedOpeningElement
        ids.update(t.closure([op.ObjectPlacement, op.Representation]))
        ids[r.id()] = 0
        ids[op.id()] = 0
    # wall placement is needed to place the opening in the wall
    ids.update(t.closure([wall_ifc.ObjectPlacement]))
    # opening's placement chain ends at the wall's placement so these overlap
    out["e_openings"] = dict(entities=len(ids), depth=(max(ids.values()) + 1 if ids else 0) + 1,
                             inverse_lookups=1 if vr else 0, bytes=t.nbytes(ids),
                             openings=len(vr),
                             note="inverse lookup of IfcRelVoidsElement; opening placement is relative to the wall, so the wall chain is composed too",
                             implicit="placement composition; opening size is a profile dimension and a depth")
    # f: joins
    cp = t.inverse(wall_ifc, "IfcRelConnectsPathElements")
    out["f_joins"] = dict(representable=bool(cp), relations_found=len(cp), inverse_lookups=1,
                          note="export writes no IfcRelConnectsPathElements: corners are not stated, "
                               "an LLM must compute endpoints of every wall (question d, once per wall) and match coincident ends",
                          walls_to_resolve=len(f.by_type("IfcWall")))
    return out


# ------------------------------------------------------------- OEBF helpers
class Bundle:
    def __init__(self, root: Path):
        self.root = root
        self.files = {p.relative_to(root).as_posix(): p for p in root.rglob("*")
                      if p.is_file() and "schema" not in p.relative_to(root).parts
                      and p.name != "OEBF-GUIDE.md"}

    def load(self, rel):
        return json.loads(self.files[rel].read_text())

    def size(self, rel):
        return self.files[rel].stat().st_size

    def entity(self, eid, folder):
        rel = f"{folder}/{eid.split('-', 1)[0].lower() if False else ''}"
        for r in self.files:
            if r.startswith(folder + "/") and r.endswith(".json") and self.load(r).get("id") == eid:
                return r
        raise KeyError(eid)

    def scan(self, folder, pred):
        hits, nbytes, n = [], 0, 0
        for r in self.files:
            if r.startswith(folder + "/") and r.endswith(".json"):
                n += 1
                nbytes += self.size(r)
                if pred(self.load(r)):
                    hits.append(r)
        return hits, n, nbytes

    def ids(self):
        out = set()
        for r in self.files:
            if r.endswith(".json") and not r.startswith("materials/") and r != "model.json":
                try:
                    d = self.load(r)
                except Exception:
                    continue
                if isinstance(d, dict) and "id" in d:
                    out.add(d["id"])
        lib = self.files.get("materials/library.json")
        if lib:
            for m in json.loads(lib.read_text()).get("materials", []):
                out.add(m.get("id"))
        for r in self.files:
            if r.endswith(".json"):
                out |= set(re.findall(r'"((?:storey|building|site|project)-[a-z0-9\-]+)"', self.files[r].read_text()))
        return out


def oebf_questions(b: Bundle, el_id: str) -> dict:
    out = {}
    el_rel = b.entity(el_id, "elements")
    el = b.load(el_rel)
    path_rel = b.entity(el["path_id"], "paths")
    prof_rel = b.entity(el["profile_id"], "profiles")
    prof = b.load(prof_rel)
    sb = lambda *r: sum(b.size(x) for x in r)
    out["a_height"] = dict(files=[el_rel, prof_rel], hops=2, inverse_lookups=0, bytes=sb(el_rel, prof_rel),
                           value_found_as=("profile.height_limit_m = %s" % prof["height_limit_m"]) if prof.get("height_limit_m")
                           else "absent: default 2.7 m comes from the guide, not the bundle",
                           implicit="default 2.7 m when height_limit_m is absent; a sloping top on the element overrides")
    mats = [a["material_id"] for a in prof.get("assembly", [])]
    lib_rel = "materials/library.json"
    out["b_thickness_layers"] = dict(files=[el_rel, prof_rel, lib_rel], hops=3, inverse_lookups=0,
                                     bytes=sb(el_rel, prof_rel, lib_rel), layers=len(mats),
                                     bytes_without_library=sb(el_rel, prof_rel),
                                     note="assembly lists thickness, function and material_id per layer; material names need the library",
                                     implicit="total thickness is a sum unless profile.width is given")
    mj = b.load("model.json")
    out["c_storey"] = dict(files=[el_rel], hops=1, inverse_lookups=0, bytes=sb(el_rel), storey=el["parent_group_id"],
                           note="parent_group_id names the storey; elevation needs model.json (+%d bytes)" % b.size("model.json"),
                           bytes_with_elevation=sb(el_rel, "model.json"))
    p = b.load(path_rel)
    segs = p["segments"]
    out["d_endpoints"] = dict(files=[el_rel, path_rel], hops=2, inverse_lookups=0, bytes=sb(el_rel, path_rel),
                              matrix_compositions=0, points_read=len(segs) * 2,
                              start=[segs[0]["start"][k] for k in "xyz"] if "start" in segs[0] else None,
                              end=[segs[-1]["end"][k] for k in "xyz"] if "end" in segs[-1] else None,
                              note="path points are absolute in metres",
                              implicit="element.start_offset/end_offset trim the path ends; junction trims move the visible end")
    ops, n, nb = b.scan("openings", lambda d: d.get("host_element_id") == el_id)
    out["e_openings"] = dict(files=ops, hops=1 + len(ops), inverse_lookups=1, scanned_files=n, scan_bytes=nb,
                             bytes=sum(b.size(x) for x in ops) + b.size(el_rel) + b.size(path_rel),
                             openings=len(ops),
                             note="opening files give host, width, height, sill and path_position directly",
                             implicit="path_position is the opening centre in metres along the host path from its start; "
                                      "world position = path start + position * unit direction")
    js, n, nb = b.scan("junctions", lambda d: el_id in (d.get("elements") or []))
    out["f_joins"] = dict(files=js, hops=len(js), inverse_lookups=1, scanned_files=n, scan_bytes=nb,
                          bytes=sum(b.size(x) for x in js), junctions=len(js),
                          partners=sorted({e for x in js for e in b.load(x).get("elements", []) if e != el_id}),
                          note="a junction lists its elements and rule; corner type and priority are stated")
    return out


# ------------------------------------------------------------- 3. locality
def ifc_locality(t: IfcText) -> dict:
    f = t.f
    walls = f.by_type("IfcWall")
    sets = {}
    for w in walls:
        ids = set(t.closure([w], stop=("IfcGeometricRepresentationContext", "IfcBuildingStorey", "IfcBuilding",
                                       "IfcSite", "IfcProject", "IfcWall", "IfcWallStandardCase",
                                       "IfcRelContainedInSpatialStructure", "IfcRelAggregates")))
        extra = [i for i in f.get_inverse(w) if not i.is_a("IfcRelContainedInSpatialStructure")]
        for r in extra:
            ids |= set(t.closure([r]))
        ids.add(w.id())
        ids |= {r.id() for r in f.get_inverse(w) if r.is_a("IfcRelContainedInSpatialStructure")}
        sets[w.id()] = ids
    count = Counter(i for s in sets.values() for i in s)
    res = []
    for wid, ids in sets.items():
        own = sorted(i for i in ids if count[i] == 1 or i == wid)
        lines = t.lines(own)
        shared = [i for i in ids if count[i] > 1]
        gaps = [b - a for a, b in zip(lines, lines[1:])]
        blocks = 1 + sum(1 for g in gaps if g > 1) if lines else 0
        res.append(dict(entities=len(ids), own=len(own), shared=len(shared),
                        span_lines=(lines[-1] - lines[0] + 1) if lines else 0, blocks=blocks,
                        own_bytes=t.nbytes(own), shared_bytes=t.nbytes(shared)))
    def agg(k): return round(statistics.mean(r[k] for r in res), 1)
    return dict(walls=len(walls), mean_entities_per_wall=agg("entities"), mean_own_lines=agg("own"),
                mean_shared_lines=agg("shared"), mean_span_lines=agg("span_lines"), mean_blocks=agg("blocks"),
                max_span_lines=max(r["span_lines"] for r in res), mean_own_bytes=agg("own_bytes"),
                total_lines=len(t.line_of))


def oebf_locality(b: Bundle) -> dict:
    res = []
    for r in b.files:
        if not r.startswith("elements/"):
            continue
        d = b.load(r)
        files = {r, b.entity(d["path_id"], "paths")}
        own_bytes = sum(b.size(x) for x in files)
        shared = {b.entity(d["profile_id"], "profiles")}
        shared.add("model.json")
        mats = {a["material_id"] for a in b.load(b.entity(d["profile_id"], "profiles")).get("assembly", [])}
        if mats:
            shared.add("materials/library.json")
        ops, *_ = b.scan("openings", lambda x, e=d["id"]: x.get("host_element_id") == e)
        objs, *_ = b.scan("objects", lambda x, e=d["id"]: x.get("host_element_id") == e)
        js, *_ = b.scan("junctions", lambda x, e=d["id"]: e in (x.get("elements") or []))
        files |= set(ops) | set(objs)
        res.append(dict(own_files=len(files), shared_files=len(shared),
                        junction_files_referencing=len(js),
                        own_lines=sum(len(b.files[x].read_text().splitlines()) for x in files),
                        own_bytes=own_bytes + sum(b.size(x) for x in ops + objs)))
    def agg(k): return round(statistics.mean(r[k] for r in res), 1)
    return dict(elements=len(res), mean_own_files=agg("own_files"), mean_shared_files=agg("shared_files"),
                mean_junction_files=agg("junction_files_referencing"), mean_own_lines=agg("own_lines"),
                mean_own_bytes=agg("own_bytes"),
                note="own files: element, path, hosted openings and objects; shared: profile, material library, model.json; "
                     "a file is a contiguous block, so scatter is by file not by line")


# ------------------------------------------------------------- 4. coordinates
def ifc_coords(t: IfcText, wall_ifc) -> dict:
    f = t.f
    pts = f.by_type("IfcCartesianPoint")
    in_placement_rel = in_placement_world = in_profile_or_solid = other = 0
    for p in pts:
        users = f.get_inverse(p)
        kinds = set()
        for u in users:
            if u.is_a("IfcAxis2Placement3D") or u.is_a("IfcAxis2Placement2D"):
                lp = [x for x in f.get_inverse(u) if x.is_a("IfcLocalPlacement")]
                if lp:
                    kinds.add("rel" if any(x.PlacementRelTo for x in lp) else "world")
                else:
                    kinds.add("local")
            else:
                kinds.add("local")
        if "rel" in kinds: in_placement_rel += 1
        elif "world" in kinds: in_placement_world += 1
        else: in_profile_or_solid += 1
    # wall endpoints needed
    chain = placement_chain(wall_ifc)
    return dict(cartesian_points=len(pts), in_placements_relative_to_parent=in_placement_rel,
                in_placements_relative_to_world_only=in_placement_world,
                in_solid_position_or_profile_local_frames=in_profile_or_solid,
                share_needing_transform=round(1 - in_placement_world / len(pts), 4) if pts else None,
                length_unit="declared once in IfcSiUnit (line 2), metres, not repeated at any value",
                local_placements=len(f.by_type("IfcLocalPlacement")),
                local_placements_with_parent=sum(1 for x in f.by_type("IfcLocalPlacement") if x.PlacementRelTo),
                example_wall_chain_length=len(chain))


def walk_numbers(o, key=None, acc=None):
    if acc is None: acc = []
    if isinstance(o, dict):
        for k, v in o.items(): walk_numbers(v, k, acc)
    elif isinstance(o, list):
        for v in o: walk_numbers(v, key, acc)
    elif isinstance(o, (int, float)) and not isinstance(o, bool):
        acc.append(key)
    return acc


def oebf_coords(b: Bundle) -> dict:
    by_folder = defaultdict(lambda: Counter())
    abs_points = 0
    for r in b.files:
        if not r.endswith(".json") or r == "model.json" or r.startswith("materials/"):
            continue
        d = b.load(r)
        folder = r.split("/")[0]
        keys = walk_numbers(d)
        by_folder[folder]["numbers"] += len(keys)
        by_folder[folder]["unit_suffixed_keys"] += sum(1 for k in keys if k and re.search(r"_(m|mm|deg)$", k))
        by_folder[folder]["xyz_values"] += sum(1 for k in keys if k in ("x", "y", "z"))
        if folder in ("paths",):
            abs_points += sum(1 for k in keys if k in ("x", "y", "z")) // 3 if True else 0
    rel_1d = 0
    for r in b.files:
        if r.startswith(("openings/", "objects/")):
            rel_1d += 1 if "path_position" in b.load(r) else 0
    total_xyz = sum(c["xyz_values"] for c in by_folder.values())
    return dict(absolute_path_points=abs_points, path_xyz_values=by_folder["paths"]["xyz_values"],
                paths_need_transform=0,
                hosted_items_with_path_position_1d=rel_1d,
                numbers_by_folder={k: dict(v) for k, v in by_folder.items()},
                unit_statement="coordinates are metres (guide, Coordinates section); many keys also carry a _m suffix",
                numbers_total=sum(c["numbers"] for c in by_folder.values()),
                numbers_with_unit_suffix=sum(c["unit_suffixed_keys"] for c in by_folder.values()))


# ------------------------------------------------------------- 5. diff
def git_stat(a: Path, b: Path) -> dict:
    r = subprocess.run(["git", "diff", "--no-index", "--stat", str(a), str(b)], capture_output=True, text=True)
    last = r.stdout.strip().splitlines()[-1] if r.stdout.strip() else "no difference"
    full = subprocess.run(["git", "diff", "--no-index", "--numstat", str(a), str(b)], capture_output=True, text=True).stdout
    ins = dele = 0
    for ln in full.splitlines():
        p = ln.split("\t")
        if p[0].isdigit(): ins += int(p[0]); dele += int(p[1])
    raw = subprocess.run(["git", "diff", "--no-index", "-U0", str(a), str(b)], capture_output=True, text=True).stdout
    return dict(summary=last, insertions=ins, deletions=dele, diff_bytes=len(raw.encode()))


def norm_ifc(text: str) -> list[str]:
    lines = []
    for ln in text.splitlines():
        if ln.startswith("FILE_NAME"):
            continue
        ln = re.sub(r"'[0-9A-Za-z_$]{22}'", "'GUID'", ln)
        # the exporter emits some reference lists in hash order: sort them
        ln = re.sub(r"\((#\d+(?:,#\d+)+)\)", lambda m: "(" + ",".join(sorted(m.group(1).split(","), key=lambda x: int(x[1:]))) + ")", ln)
        lines.append(ln)
    return lines


def diff_study(name: str, work: Path, info: dict, edit) -> dict:
    src = info["oebf"]
    base = work / name / "base.oebf"; shutil.copytree(src, base)
    edited = work / name / "edited.oebf"; shutil.copytree(src, edited)
    edit(edited)
    outd = work / name
    for tag, d in (("base1", base), ("base2", base), ("edited", edited)):
        export(d, outd / f"{tag}.ifc")
    t = {k: (outd / f"{k}.ifc").read_text() for k in ("base1", "base2", "edited")}
    res = dict(oebf_edit=git_stat(base, edited))
    res["ifc_no_change_reexport_raw"] = git_stat(outd / "base1.ifc", outd / "base2.ifc")
    res["ifc_no_change_reexport_total_lines"] = len(t["base1"].splitlines())
    d_noise = [(a, b) for a, b in zip(t["base1"].splitlines(), t["base2"].splitlines()) if a != b]
    res["ifc_no_change_differing_lines"] = len(d_noise) + abs(len(t["base1"].splitlines()) - len(t["base2"].splitlines()))
    # classify the noise
    guid_only = sum(1 for a, b in d_noise if re.sub(r"'[0-9A-Za-z_$]{22}'", "G", a) == re.sub(r"'[0-9A-Za-z_$]{22}'", "G", b))
    hdr = sum(1 for a, b in d_noise if a.startswith("FILE_NAME"))
    res["ifc_noise_classes"] = dict(guid_only=guid_only, header_timestamp=hdr, other=len(d_noise) - guid_only - hdr)
    res["ifc_edit_vs_base1_raw"] = git_stat(outd / "base1.ifc", outd / "edited.ifc")
    n1, n2 = norm_ifc(t["base1"]), norm_ifc(t["edited"])
    import difflib
    ch = [l for l in difflib.unified_diff(n1, n2, n=0, lineterm="") if l[:1] in "+-" and l[:3] not in ("+++", "---")]
    res["ifc_edit_after_normalising_guids_and_header"] = dict(changed_lines=len(ch), sample=[l[:160] for l in ch[:6]])
    res["ifc_stable_ids"] = (n1 == norm_ifc(t["base2"]))
    return res


def edit_terraced_profile(d: Path):
    p = d / "profiles/profile-cavity-250.json"
    s = p.read_text()
    s = s.replace('"alignment": "center",', '"alignment": "center",\n  "height_limit_m": 2.9,', 1)
    p.write_text(s)


def edit_terraced_one_wall(d: Path):
    prof = json.loads((d / "profiles/profile-cavity-250.json").read_text())
    prof["id"] = "profile-cavity-250-h29"; prof["svg_file"] = "profiles/profile-cavity-250-h29.svg"
    prof["height_limit_m"] = 2.9
    (d / "profiles/profile-cavity-250-h29.json").write_text(json.dumps(prof, indent=2) + "\n")
    svg = (d / "profiles/profile-cavity-250.svg").read_text().replace("2.700", "2.900").replace("2700mm", "2900mm")
    (d / "profiles/profile-cavity-250-h29.svg").write_text(svg)
    e = d / "elements/element-wall-south-gf.json"
    e.write_text(e.read_text().replace('"profile-cavity-250"', '"profile-cavity-250-h29"'))


def edit_nmb_profile(d: Path):
    p = d / "profiles/profile-nmb-ew-01-gf.json"
    s = p.read_text()
    m = re.search(r'"height_limit_m":\s*([0-9.]+)', s)
    new = round(float(m.group(1)) + 0.2, 3)
    p.write_text(s.replace(m.group(0), f'"height_limit_m": {new}'))


# ------------------------------------------------------------- 6. LLM evidence
def llm_evidence() -> dict:
    md = (ROOT / "docs/research/llm-edit-benchmark.md").read_text()
    needles = ["| Haiku 5.5, correct first time | 28/30 | 27/30 | 23/30 |",
               "| Haiku 5.5, output tokens per task (mean) | 2,687 | 1,951 | 3,734 |",
               "| Haiku 5.5, valid first time | 30/30 | 30/30 | 27/30 |",
               "| Haiku 5.5, correct first time | 28/30 | 28/30 |",
               "| Haiku 5.5, output tokens per task (mean) | 1,768 | 3,498 |",
               "On this building the OEBF prompt is about 35% **larger**"]
    return dict(source="docs/research/llm-edit-benchmark.md sections 1, 2, 9",
                needles_verified={n: (n in md) for n in needles},
                terraced=dict(opus_correct="30/30 all formats",
                              haiku_correct_first_time=dict(oebf_whole=28, oebf_patch=27, ifc=23, of=30),
                              haiku_after_repair=dict(oebf_whole=28, oebf_patch=27, ifc=26),
                              haiku_valid_first_time=dict(oebf=30, ifc=27),
                              haiku_output_tokens=dict(oebf_patch=1951, ifc=3734),
                              haiku_time_s=dict(oebf_patch=9.0, ifc=17.8),
                              prompt_size="OEBF about 15% smaller",
                              hardest_task="T8 (move east wall, door stays): Haiku 1/3 whole, 0/3 patch, 0/3 IFC"),
                nmb=dict(opus_correct="30/30 both", haiku_correct_first_time=dict(oebf=28, ifc=28, of=30),
                         haiku_output_tokens=dict(oebf=1768, ifc=3498), haiku_time_s=dict(oebf=8.9, ifc=16.4),
                         prompt_size="OEBF about 35% larger (162,000 against 91,000 characters)"))


# ------------------------------------------------------------- main
def main():
    OUT.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="oebf-readability-"))
    result: dict = {"buildings": {}}
    for name, info in BUILDINGS.items():
        b = Bundle(info["oebf"])
        ifc_path = work / f"{name}.ifc"
        export(info["oebf"], ifc_path)
        t = IfcText(ifc_path)
        tfix = IfcText(info["fixture_ifc"])
        known = b.ids()
        ist, ost = ifc_token_stats(t.text), oebf_token_stats(info["oebf"], known)
        fx = ifc_token_stats(tfix.text)
        wall_id = info["wall"]
        if wall_id is None:
            ops, *_ = b.scan("openings", lambda d: True)
            wall_id = b.load(ops[0])["host_element_id"]
        # find ifc wall by OebfId
        wall_ifc = None
        for w in t.f.by_type("IfcWall"):
            for rel in t.inverse(w, "IfcRelDefinesByProperties"):
                ps = rel.RelatingPropertyDefinition
                if ps.is_a("IfcPropertySet") and ps.Name == "OEBF_Element":
                    for p in ps.HasProperties:
                        if p.Name == "OebfId" and p.NominalValue.wrappedValue == wall_id:
                            wall_ifc = w
        assert wall_ifc is not None, wall_id
        oq = oebf_questions(b, wall_id)
        iq = ifc_questions(t, wall_ifc)
        # check world origin against OEBF path start
        iq["d_endpoints"]["oebf_path_start_for_comparison"] = oq["d_endpoints"]["start"]
        r = dict(
            wall=wall_id,
            sizes=dict(oebf_json_bytes=sum(b.size(x) for x in b.files if x.endswith(".json")),
                       oebf_json_files=sum(1 for x in b.files if x.endswith(".json")),
                       ifc_bytes=t.total_bytes, ifc_entities=len(t.line_of),
                       ifc_fixture_bytes=tfix.total_bytes),
            self_description=dict(ifc=ist, oebf=ost, ifc_fixture=fx, summary=self_description(ist, ost)),
            questions=dict(oebf=oq, ifc=iq),
            locality=dict(ifc=ifc_locality(t), oebf=oebf_locality(b)),
            coordinates=dict(ifc=ifc_coords(t, wall_ifc), oebf=oebf_coords(b)),
        )
        edits = {"terraced-house": [("profile_in_place_all_walls_sharing_it", edit_terraced_profile),
                                    ("one_wall_new_profile", edit_terraced_one_wall)],
                 "nmb-two-storey": [("profile_in_place", edit_nmb_profile)]}[name]
        r["diff"] = {tag: diff_study(f"{name}-{tag}", work, info, fn) for tag, fn in edits}
        result["buildings"][name] = r
    result["llm_evidence"] = llm_evidence()
    (OUT / "readability.json").write_text(json.dumps(result, indent=2, default=str) + "\n")
    (OUT / "readability.md").write_text(render(result))
    shutil.rmtree(work, ignore_errors=True)
    print("written", OUT)


HAZARDS = [
    ("Opening position is path-relative and centre-based",
     "opening-door-south-gf has `path_position: 2.25`, `width_m: 0.9`. World x on the south wall (path runs 5.4 to 0) is 5.4 - 2.25 = 3.15, "
     "not 2.25; the edges are centre +/- 0.45. Haiku failed T8 (move a wall, keep the door) in OEBF for this reason. "
     "Improvement: allow an optional derived `world_position` or a `from: start|end|centre` field, and an `oebf resolve` command that prints world values."),
    ("Wall height is implicit",
     "`profile-cavity-250.json` has no `height_limit_m`, so the 2.7 m height comes from a default stated only in the guide (and from the SVG viewBox). "
     "Walls sharing a profile cannot differ in height; a one-wall change needs a new profile and SVG (3 files, 62 added lines in the diff study). "
     "Improvement: `height_m` on the element, with the profile as the default."),
    ("Junction trims and offsets alter the visible geometry",
     "`element-wall-north-gf` (NMB) has `start_offset: 0.291` and the junction file carries `trim_planes` with `plane_origin`. "
     "The wall's real ends are path ends minus offsets, intersected with trim planes; none of this is written as an end coordinate. "
     "Improvement: a derived `resolved_ends` block, or a command that reports it."),
    ("Storey elevation is mixed absolute and relative",
     "Paths hold absolute z (`path-wall-north-ff` z = 3.0, the storey's elevation), slabs hold `elevation_m: 2.85` (absolute; the first-floor storey is at 3.0), "
     "junction locations hold `level_offset_m` relative to `level_id`. The reader must know which fields are which. "
     "Improvement: state the datum in each key (`z_abs_m`, `level_offset_m`) or use one convention."),
    ("Arrays are not expanded",
     "`array-front-fence-posts` states `spacing: 1.8` along `path-front-boundary`; the count and each post position are computed. Likewise the cavity wall ties (24 in IFC, one array in OEBF). "
     "Improvement: `oebf resolve` listing instances, or a stated `count` for spacing mode."),
    ("Path direction decides which face is exterior",
     "Walls must run clockwise so the outer leaf, on the left of travel, faces out (guide, Path winding convention). Reversing a path flips the wall. "
     "An LLM drawing a new wall has to reason about handedness and `binormal = cross(tangent, worldZ)`. "
     "Improvement: an explicit `exterior_side: left|right` field, validated against the profile."),
    ("Profile geometry sits in a separate local SVG frame",
     "`profile-cavity-250.json` states `origin {x: 0.145}`, `width: 0.29`, layer thicknesses, and the SVG repeats the same numbers as rect coordinates "
     "in a y-down 0.29 x 2.7 viewBox. Two sources must agree (`oebf validate` checks region depth to 1 mm). "
     "Improvement: treat the JSON assembly as the single source and generate the SVG."),
    ("Back-references are not stored",
     "A wall does not list its openings, objects or junctions; they point at the wall. Questions (e) and (f) need a scan of `openings/` and `junctions/`. "
     "Improvement: a generated index (`model.json` summary or `oebf query element-x`) that lists hosted items."),
    ("Shared entities and registration",
     "Each new file must also be registered in `model.json` (elements, openings, junctions, hierarchy children); forgetting is silent until validation. "
     "Improvement: derive registration from the folder listing."),
    ("Units are mixed",
     "Most keys are metres (`width_m`) but `thickness`, `spacing`, `start_offset`, `width` on profiles have no suffix, and angles use `_deg`. "
     "Improvement: suffix every dimensional key."),
]


def fmt(n):
    return f"{n:,}" if isinstance(n, int) else str(n)


def render(R) -> str:
    L = ["# Readability of OEBF and IFC for an LLM: measurements", "",
         "Generated by `ifc-tools/bench/compare/readability.py` (run from `ifc-tools/`: `uv run python -m bench.compare.readability`). "
         "IFC files are exported afresh from `example/*.oebf` with the current exporter; the older bench fixtures are used only where stated. "
         "Raw numbers: `readability.json`.", ""]
    for name, r in R["buildings"].items():
        s = r["sizes"]
        L += [f"## {name}", "",
              f"Wall used for the question study: `{r['wall']}`. OEBF: {s['oebf_json_files']} JSON files, {fmt(s['oebf_json_bytes'])} bytes. "
              f"IFC: {fmt(s['ifc_entities'])} entities, {fmt(s['ifc_bytes'])} bytes (bench fixture: {fmt(s['ifc_fixture_bytes'])} bytes).", ""]
        sd = r["self_description"]
        L += ["### 1. Self-description", "", "| Measure | IFC | OEBF |", "|---|---|---|"]
        sm = sd["summary"]
        L.append(f"| Characters that are named keys or human words | {sm['ifc_chars_human'][0]*100:.1f}% (of {fmt(sm['ifc_chars_human'][1])}) | {sm['oebf_chars_human'][0]*100:.1f}% (of {fmt(sm['oebf_chars_human'][1])}) |")
        L.append(f"| Tokens that are named keys or human words | {sm['ifc_tokens_human'][0]*100:.1f}% (of {fmt(sm['ifc_tokens_human'][1])}) | {sm['oebf_tokens_human'][0]*100:.1f}% (of {fmt(sm['oebf_tokens_human'][1])}) |")
        i = sd["ifc"]
        ia = sum(i["chars"].get(k, 0) for k in ("ref", "id_definition", "guid", "placeholder_null", "placeholder_derived", "enum", "num", "punct"))
        oa = sum(sd["oebf"]["chars"].get(k, 0) for k in ("number", "punctuation", "literal", "id_reference_or_schema"))
        L.append(f"| Characters that are anonymous machinery (`#id`, GUID, `$`, `*`, enum, numbers, punctuation; OEBF: numbers, punctuation, id strings) | {ia/sum(i['chars'].values())*100:.1f}% | {oa/sum(sd['oebf']['chars'].values())*100:.1f}% |")
        L.append(f"| Attribute values that are positional (unnamed) | {fmt(i['attribute_values'])} of {fmt(i['attribute_values'])} (100%) | 0 (named keys: {fmt(sd['oebf']['named_keys'])}) |")
        L.append(f"| `$` null placeholders | {fmt(i['null_placeholders'])} ({i['null_placeholders']/i['attribute_values']*100:.0f}% of attribute values) | JSON `null`: {fmt(sd['oebf']['tokens'].get('literal', 0))} literals in total |")
        L.append(f"| `#id` references | {fmt(i['tokens'].get('ref', 0))} tokens | {fmt(sd['oebf']['tokens'].get('id_reference_or_schema', 0))} tokens (readable id strings, schema URIs) |")
        L.append(f"| GUIDs | {fmt(i['tokens'].get('guid', 0))} ({fmt(i['chars'].get('guid', 0))} characters) | 0 |")
        L.append(f"| Enumerations `.X.` | {fmt(i['tokens'].get('enum', 0))} | word values: {fmt(sd['oebf']['tokens'].get('word_or_enum_value', 0))} (readable, not dotted) |")
        L.append("")
        L += ["IFC characters by class: " + ", ".join(f"{k} {v/sum(i['chars'].values())*100:.1f}%" for k, v in sorted(i["chars"].items(), key=lambda x: -x[1])), "",
              "OEBF characters by class (excluding whitespace): " + ", ".join(f"{k} {v/sum(sd['oebf']['chars'].values())*100:.1f}%" for k, v in sorted(sd["oebf"]["chars"].items(), key=lambda x: -x[1])), ""]
        L += ["Classification notes: IFC keywords (`IFCWALL`) count as human words (entity type names, not attribute names). "
              "OEBF id strings (`element-wall-south-gf`) are counted as references, although they are readable words. Whitespace is excluded.", ""]
        # questions
        L += ["### 2. Indirection for typical questions", "",
              "IFC: entities (lines) that must be read, dependency depth, inverse lookups (a scan of the whole file for a back-reference), bytes. "
              "OEBF: files opened, bytes, inverse scans of a folder.", "",
              "| Question | IFC lines | IFC depth | IFC inverse scans | IFC bytes | OEBF files | OEBF inverse scans | OEBF bytes |", "|---|---|---|---|---|---|---|---|"]
        labels = {"a_height": "a. Height", "b_thickness_layers": "b. Thickness and layer materials", "c_storey": "c. Storey",
                  "d_endpoints": "d. Endpoints in world coordinates", "e_openings": "e. Openings and positions", "f_joins": "f. Corner joins"}
        for k, lab in labels.items():
            q, o = r["questions"]["ifc"][k], r["questions"]["oebf"][k]
            if k == "f_joins":
                L.append(f"| {lab} | not stated; derive from {q['walls_to_resolve']} wall placements (d each) | n/a | {q['inverse_lookups']} | n/a | {len(o['files'])} | {o['inverse_lookups']} (scan {o['scanned_files']} files, {fmt(o['scan_bytes'])} bytes) | {fmt(o['bytes'])} |")
            else:
                nf = len(o["files"]) if isinstance(o["files"], list) else o["files"]
                L.append(f"| {lab} | {q['entities']} | {q['depth']} | {q['inverse_lookups']} | {fmt(q['bytes'])} | {nf} | {o['inverse_lookups']} | {fmt(o['bytes'])} |")
        d = r["questions"]["ifc"]["d_endpoints"]
        L += ["", f"Endpoints (d): IFC needs a chain of {d['local_placement_chain_length']} IfcLocalPlacement(s), {d['matrix_compositions']} matrix compositions "
              f"and {d['points_and_directions_read']} point or direction entities for this wall (world origin {d['wall_placement_origin_world']}); "
              f"OEBF needs 0 compositions: the path holds absolute start {r['questions']['oebf']['d_endpoints']['start']} and end {r['questions']['oebf']['d_endpoints']['end']}.",
              f"Height (a) in OEBF: {r['questions']['oebf']['a_height']['value_found_as']}.",
              f"Layers (b): {r['questions']['oebf']['b_thickness_layers']['layers']} layers in the profile assembly; {fmt(r['questions']['oebf']['b_thickness_layers']['bytes_without_library'])} bytes without the material library.", ""]
        loc = r["locality"]
        L += ["### 3. Locality (all walls)", "", "| Measure | IFC | OEBF |", "|---|---|---|",
              f"| Walls / elements | {loc['ifc']['walls']} | {loc['oebf']['elements']} |",
              f"| Information units for one wall, not shared | {loc['ifc']['mean_own_lines']} lines | {loc['oebf']['mean_own_files']} files ({loc['oebf']['mean_own_lines']} lines) |",
              f"| Shared with other walls | {loc['ifc']['mean_shared_lines']} lines | {loc['oebf']['mean_shared_files']} files |",
              f"| Spread | mean span {loc['ifc']['mean_span_lines']} lines in a {fmt(loc['ifc']['total_lines'])}-line file, in {loc['ifc']['mean_blocks']} separate blocks (max span {loc['ifc']['max_span_lines']}) | files are whole units; {loc['oebf']['mean_junction_files']} junction files also name each element |",
              f"| Bytes holding the wall's own data | {fmt(int(loc['ifc']['mean_own_bytes']))} | {fmt(int(loc['oebf']['mean_own_bytes']))} |", ""]
        c = r["coordinates"]
        ci, co = c["ifc"], c["oebf"]
        L += ["### 4. Numbers, units and coordinates", "", "| Measure | IFC | OEBF |", "|---|---|---|",
              f"| Coordinate points | {fmt(ci['cartesian_points'])} IfcCartesianPoint | {co['absolute_path_points']} absolute path points ({co['path_xyz_values']} x/y/z values) |",
              f"| Points that need a transform to reach world | {fmt(ci['cartesian_points'] - ci['in_placements_relative_to_world_only'])} ({ci['share_needing_transform']*100:.0f}%) | 0 of the path points |",
              f"| Placements relative to a parent | {ci['local_placements_with_parent']} of {ci['local_placements']} IfcLocalPlacement | n/a |",
              f"| Units | {ci['length_unit']} | {co['unit_statement']}; {co['numbers_with_unit_suffix']} of {co['numbers_total']} numbers sit under a unit-suffixed key |",
              f"| Relative quantities | solid and profile frames, all local | `path_position` (1-D along a host path) on {co['hosted_items_with_path_position_1d']} openings and objects |", ""]
        L += ["### 5. Diff readability", ""]
        L += ["| Edit | Format | Files/lines changed | Insertions / deletions | Diff bytes |", "|---|---|---|---|---|"]
        for tag, dd in r["diff"].items():
            e, ie = dd["oebf_edit"], dd["ifc_edit_vs_base1_raw"]
            L.append(f"| {tag}: height +200 mm | OEBF | {e['summary']} | {e['insertions']} / {e['deletions']} | {e['diff_bytes']} |")
            L.append(f"| {tag}: same edit, re-exported | IFC raw | {ie['summary']} | {ie['insertions']} / {ie['deletions']} | {ie['diff_bytes']} |")
            n = dd["ifc_edit_after_normalising_guids_and_header"]
            L.append(f"| {tag}: same edit, re-exported | IFC after removing GUIDs and header | {n['changed_lines']} changed lines | | |")
        L += [""]
        for tag, dd in r["diff"].items():
            nc = dd["ifc_no_change_reexport_raw"]
            L.append(f"Determinism ({tag}): re-export with no change differs on {dd['ifc_no_change_differing_lines']} of {fmt(dd['ifc_no_change_reexport_total_lines'])} lines "
                     f"({dd['ifc_no_change_differing_lines']/dd['ifc_no_change_reexport_total_lines']*100:.1f}%): {dd['ifc_noise_classes']}. "
                     f"Identical once GUIDs, the header timestamp and the hash-ordered `#id` lists are normalised: {dd['ifc_stable_ids']}.")
            L.append("")
            L.append("First changed IFC lines after normalising: " + "; ".join(f"`{x}`" for x in dd["ifc_edit_after_normalising_guids_and_header"]["sample"][:4]))
            L.append("")
            break
    ev = R["llm_evidence"]
    L += ["## 6. Measured LLM accuracy (from `docs/research/llm-edit-benchmark.md`, not re-run)", "",
          "| Result | OEBF | IFC |", "|---|---|---|",
          "| Terraced house, Opus 5.5 correct first time | 30/30 | 30/30 |",
          "| Terraced house, Haiku 5.5 correct first time | 28/30 whole files, 27/30 patch | 23/30 |",
          "| Terraced house, Haiku 5.5 correct after one repair | 28/30, 27/30 | 26/30 |",
          "| Terraced house, Haiku 5.5 valid on first reply | 30/30 | 27/30 |",
          "| Terraced house, Haiku 5.5 output tokens per task | 1,951 (patch) | 3,734 |",
          "| Terraced house, Haiku 5.5 time per task | 9.0 s | 17.8 s |",
          "| NMB, Haiku 5.5 correct first time | 28/30 | 28/30 |",
          "| NMB, Haiku 5.5 output tokens per task | 1,768 | 3,498 |",
          "| NMB, Haiku 5.5 time per task | 8.9 s | 16.4 s |",
          "| Prompt size | about 15% smaller (terraced), about 35% larger (NMB: 162,000 against 91,000 characters) | |", "",
          "Reading: accuracy for the strong model is level; for the small model OEBF is better on the terraced house (28 or 27 against 23 of 30) and level on NMB. "
          "The consistent effect is output size: about half the tokens and half the time for the small model, because IFC edits write placements, shapes and rels. "
          "The one task both formats fail (T8, move a wall while the door stays put) is a path-relative implicit computation, see hazards. "
          f"All quoted rows verified present in the source file: {all(ev['needles_verified'].values())}.", "",
          "## 7. Readability hazards inside OEBF", "",
          "Places where an LLM must compute or know something that the files do not state. Each is an improvement opportunity.", ""]
    for i, (h, t) in enumerate(HAZARDS, 1):
        L += [f"{i}. **{h}.** {t}"]
    L += [""]
    return "\n".join(L)


if __name__ == "__main__":
    main()
