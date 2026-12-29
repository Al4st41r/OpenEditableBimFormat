import click
from pathlib import Path


@click.group()
@click.version_option(package_name="oebf-ifc-tools", prog_name="oebf")
def cli():
    """OEBF bundle tools: IFC import and export, and bundle validation."""
    pass


@cli.command()
@click.argument("ifc_files", nargs=-1, required=True, type=click.Path(exists=True))
@click.option("--output", "-o", help="Output .oebf bundle directory (several files: the first is imported into it, "
                                     "the rest merged in)")
@click.option("--into", "into", type=click.Path(),
              help="Merge every file into this existing bundle instead of writing a new one")
@click.option("--json", "as_json", is_flag=True,
              help="Print the import report (what each IFC product became) as JSON; warnings go to stderr")
def ifc_import(ifc_files, output, into, as_json):
    """Import one or more IFC files into an OEBF bundle, and report what each IFC class became.

    With several files (or --into), each further file is merged in: a product whose GlobalId is already in the bundle
    keeps its first copy and is reported as a duplicate; any other id that is taken with different content gets a
    fresh id (#327)."""
    import contextlib
    import json
    import sys
    import tempfile
    from .ifc_importer import import_ifc
    from .ifc_merge import merge_bundle
    from .ifc_mapping import read_document
    if bool(output) == bool(into):
        raise click.UsageError("give either --output/-o (a new bundle) or --into (an existing bundle), not both")
    if into and not (Path(into) / "model.json").is_file():
        raise click.UsageError(f"--into {into}: not an OEBF bundle (no model.json)")
    if output and len(ifc_files) == 1:
        ifc_file = ifc_files[0]
        with contextlib.redirect_stdout(sys.stderr) if as_json else contextlib.nullcontext():
            report = import_ifc(Path(ifc_file), Path(output))
        if as_json:
            click.echo(json.dumps({"output": output, **report.to_dict()}, indent=2, ensure_ascii=False))
            return
        click.echo(report.table())
        click.echo(f"Imported {ifc_file} → {output}")
        return

    target = Path(output or into)
    reports, merge = [], {"duplicates": [], "renamed": [], "georeference_differs": []}
    for i, ifc_file in enumerate(ifc_files):
        with contextlib.redirect_stdout(sys.stderr) if as_json else contextlib.nullcontext():
            if output and i == 0:
                report = import_ifc(Path(ifc_file), target)
                line = f"Imported {ifc_file} → {target}"
            else:
                with tempfile.TemporaryDirectory(prefix="oebf-import-") as tmp:
                    # the target's property keys are reused, so both agree before the merge (#353)
                    report = import_ifc(Path(ifc_file), Path(tmp) / "import.oebf",
                                        mapping=read_document(target / "ifc" / "mapping.json")[0])
                    result = merge_bundle(Path(tmp) / "import.oebf", target)
                for key in merge:
                    merge[key] += result[key]
                line = (f"Merged {ifc_file} → {target}: {len(result['duplicates'])} duplicate(s) kept first, "
                        f"{len(result['renamed'])} id(s) renamed")
        reports.append(report)
        if not as_json:
            click.echo(f"== {ifc_file}")
            click.echo(report.table())
            click.echo(line)
            click.echo()
    if as_json:
        click.echo(json.dumps({"output": str(target), "imports": [r.to_dict() for r in reports], "merge": merge},
                              indent=2, ensure_ascii=False))
        return
    click.echo(_merge_summary(merge))


def _merge_summary(merge) -> str:
    out = [f"{len(merge['duplicates'])} duplicate product(s) kept from the first file:"]
    out += [f"  {d['id']} ({d['ifc_class']}, GlobalId {d['global_id']}): kept from {d['kept_from']}, "
            f"dropped from {d['dropped_from']}" for d in merge["duplicates"]]
    out.append(f"{len(merge['renamed'])} id(s) renamed (already taken with different content):")
    out += [f"  {r['kind']}/{r['from']} → {r['to']} (from {r['file']})" for r in merge["renamed"]]
    out += [_georeference_line(g) for g in merge["georeference_differs"]]
    return "\n".join(out)


def _georeference_line(g) -> str:
    """One line for a merged file whose georeference differs from the bundle's (#360)."""
    head = f"{g['file']} has a different georeference"
    if g["moved"]:
        m = g["move"]
        scale = "" if m["scale"] == 1 else f", scale {m['scale']} (positions scaled, sizes kept)"
        return (f"  {head}; it was moved into the bundle's: shift x {m['dx_m']} m, y {m['dy_m']} m, z {m['dz_m']} m, "
                f"turn {m['turn_deg']} degrees{scale}")
    if g["reason"]:
        return f"  Warning: {head} and was not moved: {g['reason']}"
    return f"  {head} that places it the same, so it was not moved; the bundle's is kept"


@cli.command()
@click.argument("oebf_dir", type=click.Path(exists=True))
@click.option("--output", "-o", required=True, help="Output IFC file path")
@click.option("--parts-per-piece", is_flag=True,
              help="Write a wall of several pieces as an IfcWall with one IfcBuildingElementPart per piece")
@click.option("--target", type=click.Choice(["generic", "archicad"]), default="generic", show_default=True,
              help="archicad adds presentation layers and an ARCHICAD classification for Archicad's IFC import")
def ifc_export(oebf_dir, output, parts_per_piece, target):
    """Export an OEBF bundle to IFC."""
    from .ifc_exporter import export_ifc
    export_ifc(Path(oebf_dir), Path(output), parts_per_piece=parts_per_piece, target=target)
    click.echo(f"Exported {oebf_dir} → {output}")


JSON_HELP = "Print one JSON document: bundle, ok, errors, warnings and problems (code, path, pointer, message, hint, severity)"


def _report(oebf_dir, as_json, rules):
    import json
    from .archive import open_bundle, ArchiveError
    from .validate import validate_bundle, Problem, has_errors
    from .rules import check_bundle
    try:
        with open_bundle(Path(oebf_dir)) as folder:
            problems = check_bundle(folder) if rules else validate_bundle(folder)
    except ArchiveError as exc:
        if not as_json:
            click.echo(f"Cannot read {oebf_dir}: {exc}")
            raise SystemExit(1)
        problems = [Problem("archive-invalid", "", str(exc))]
    errors = sum(p.severity == "error" for p in problems)
    warnings = len(problems) - errors
    if as_json:
        click.echo(json.dumps({"bundle": oebf_dir, "ok": errors == 0, "errors": errors, "warnings": warnings,
                               "problems": [p.to_dict() for p in problems]}, indent=2))
    elif not problems:
        click.echo(f"No problems found in {oebf_dir}")
        return
    else:
        for p in problems:
            click.echo(str(p) + (" [warning]" if p.severity == "warning" else ""))
        counts = ", ".join(f"{n} {word}{'' if n == 1 else 's'}" for n, word in ((errors, "error"), (warnings, "warning")) if n)
        click.echo(f"{len(problems)} problem(s) in {oebf_dir} ({counts})")
    if has_errors(problems):
        raise SystemExit(1)


@cli.command()
@click.argument("oebf_dir", type=click.Path(exists=True))
@click.option("--json", "as_json", is_flag=True, help=JSON_HELP)
@click.option("--rules", is_flag=True, help="Also run the design-rule checks (the same as oebf check)")
def validate(oebf_dir, as_json, rules):
    """Check a bundle (a folder, or a .oebfz / .oebf.zip archive) against its schemas and cross-references (exit code 1 if any problem is an error; warnings alone exit 0)."""
    _report(oebf_dir, as_json, rules)


@cli.command()
@click.argument("oebf_dir", type=click.Path(exists=True))
@click.option("--json", "as_json", is_flag=True, help=JSON_HELP)
def check(oebf_dir, as_json):
    """Validate a bundle, then check it against design rules: openings that do not fit their wall or slab, details that do not fit their junction, membranes that stop at a junction, overlapping detail regions (exit code 1 if any problem is an error)."""
    _report(oebf_dir, as_json, True)


@cli.command()
@click.argument("archive", type=click.Path(exists=True, dir_okay=False))
@click.argument("dest", required=False, type=click.Path())
def unpack(archive, dest):
    """Unpack a .oebfz (or older .oebf.zip) archive into a bundle folder. DEST defaults to NAME.oebf beside the archive."""
    from .archive import unpack as do_unpack, archive_name, ArchiveError
    dest = Path(dest) if dest else Path(archive).resolve().parent / f"{archive_name(archive)}.oebf"
    try:
        do_unpack(Path(archive), dest)
    except ArchiveError as exc:
        click.echo(f"Not unpacked: {exc}")
        raise SystemExit(1)
    click.echo(f"Unpacked {archive} → {dest}")


@cli.command()
@click.argument("oebf_dir", type=click.Path(exists=True, file_okay=False))
@click.argument("archive", required=False, type=click.Path(dir_okay=False))
def pack(oebf_dir, archive):
    """Pack a bundle folder into a .oebfz archive. ARCHIVE defaults to NAME.oebfz beside the folder."""
    from .archive import pack as do_pack, ArchiveError
    folder = Path(oebf_dir).resolve()
    out = Path(archive) if archive else folder.parent / (folder.name.removesuffix(".oebf") + ".oebfz")
    try:
        do_pack(folder, out)
    except ArchiveError as exc:
        click.echo(f"Not packed: {exc}")
        raise SystemExit(1)
    click.echo(f"Packed {oebf_dir} → {out}")


@cli.command()
@click.argument("oebf_dir", type=click.Path(exists=True, file_okay=False))
@click.argument("commands_file", type=click.Path(exists=True, dir_okay=False))
@click.option("--dry-run", is_flag=True, help="Check the commands and report, without writing anything")
def apply(oebf_dir, commands_file, dry_run):
    """Run a file of commands (see spec/commands.json) on a bundle. Nothing is written if it would leave a new problem."""
    import json
    from .commands import apply_commands, CommandError
    try:
        result = apply_commands(Path(oebf_dir), json.loads(Path(commands_file).read_text()), dry_run=dry_run)
    except (CommandError, json.JSONDecodeError) as exc:
        click.echo(f"Not applied: {exc}")
        raise SystemExit(1)
    for line in result.applied:
        click.echo(line)
    if result.problems:
        for p in result.problems:
            click.echo(str(p))
        click.echo(f"Not applied: the commands would leave {len(result.problems)} new problem(s) in {oebf_dir}")
        raise SystemExit(1)
    if result.files:
        click.echo("Would write:" if dry_run else "Wrote:")
        for status, rel in result.files:
            click.echo(f"  {status:<8} {rel}")
    click.echo("Checked, nothing written (dry run)" if dry_run else f"Applied {len(result.applied)} command(s) to {oebf_dir}")


@cli.command()
@click.argument("bundle_dir", type=click.Path(exists=True, file_okay=False))
def mcp(bundle_dir):
    """Serve a bundle folder to an MCP client over stdio (needs Node and viewer/node_modules).

    Meant to be started by an MCP client, not by hand, eg
    claude mcp add oebf -- uv run --project /path/ifc-tools oebf mcp /path/bundle.oebf

    Nothing but the protocol is written to stdout.
    """
    import shutil
    import subprocess
    import sys
    root = Path(__file__).resolve().parents[3]
    script = root / "viewer" / "scripts" / "mcp" / "oebf-mcp.mjs"
    node = shutil.which("node")
    if not node:
        click.echo("oebf mcp: node is not on PATH; install Node.js 20 or later", err=True)
        raise SystemExit(1)
    if not script.is_file():
        click.echo(f"oebf mcp: server script not found: {script}", err=True)
        raise SystemExit(1)
    if not (root / "viewer" / "node_modules").is_dir():
        click.echo(f"oebf mcp: dependencies missing; run 'npm install' in {root / 'viewer'}", err=True)
        raise SystemExit(1)
    sys.stdout.flush()
    import os
    # the query tool calls back into this Python, so it needs no uv on PATH
    env = {**os.environ, "OEBF_PYTHON": sys.executable}
    raise SystemExit(subprocess.run([node, str(script), str(Path(bundle_dir).resolve())], env=env).returncode)



@cli.command()
@click.argument("bundle_dir", type=click.Path(exists=True, file_okay=False))
@click.option("--json", "as_json", is_flag=True, help="Print the survey as one JSON document")
@click.option("--write", is_flag=True, help="Write the junctions found where walls meet to junctions/ and list them in model.json")
@click.option("--assign", "assigns", multiple=True, metavar="KEY=DETAIL_ID",
              help="Give every junction of the type KEY this detail (repeatable; the key is split from the detail id at the last '=')")
@click.option("--overwrite", is_flag=True, help="With --assign, replace a detail that a junction already has")
def junctions(bundle_dir, as_json, write, assigns, overwrite):
    """Survey the distinct junctions of a bundle, find the walls that meet without a junction, and assign a detail to every junction of a type."""
    import json
    from .junction_survey import (assign_detail, detect_junctions, load_bundle_inputs, survey_junctions, type_label)

    root = Path(bundle_dir)
    elements, profiles, existing = load_bundle_inputs(root)
    found = detect_junctions(elements, profiles, existing)
    entities = existing + [f["entity"] for f in found]
    groups = survey_junctions(entities, elements, profiles)
    model_path = root / "model.json"
    model = json.loads(model_path.read_text(encoding="utf-8"))

    parsed = []
    for item in assigns:
        key, sep, detail_id = item.rpartition("=")
        if not sep or not key or not detail_id:
            raise click.UsageError(f"--assign needs KEY=DETAIL_ID, got {item!r}")
        group = next((g for g in groups if g["key"] == key), None)
        if group is None:
            raise click.ClickException(f"no junction type matches the key {key!r}")
        if detail_id not in model.get("details", []):
            raise click.ClickException(f"detail {detail_id!r} is not listed in model.json details")
        parsed.append((group, detail_id))

    on_disk = {j["id"]: j for j in existing}
    if write and found:
        (root / "junctions").mkdir(exist_ok=True)
        for f in found:
            on_disk[f["id"]] = f["entity"]
        model.setdefault("junctions", []).extend(f["id"] for f in found)
    changed = {}
    for group, detail_id in parsed:
        for c in assign_detail(list(on_disk.values()), group, detail_id, overwrite):
            on_disk[c["id"]] = c
            changed[c["id"]] = c
    to_write = {f["id"]: on_disk[f["id"]] for f in found} if write else {}
    to_write.update(changed)
    for jid, ent in to_write.items():
        (root / "junctions" / f"{jid}.json").write_text(json.dumps(ent, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    if write and found:
        model_path.write_text(json.dumps(model, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    if parsed:
        groups = survey_junctions(list(on_disk.values()) + ([] if write else [f["entity"] for f in found]), elements, profiles)

    if as_json:
        click.echo(json.dumps({"existing": len(existing), "found": found,
                               "groups": groups}, indent=2, ensure_ascii=False))
        return
    click.echo(f"{len(existing)} junctions in the bundle, {len(found)} more found where walls meet, {len(groups)} distinct types")
    for g in groups:
        click.echo(f"{len(g['junction_ids']):4d}  {g['with_detail']:4d} with detail  {type_label(g)}  [{g['key']}]")
    if write:
        click.echo(f"Wrote {len(found)} junction(s)")
    if parsed:
        click.echo(f"Assigned details to {len(changed)} junction(s)")


def _format_cell(v):
    if v is None:
        return "NULL"
    if isinstance(v, float):
        return format(v, ".10g")
    return str(v)


@cli.command()
@click.argument("bundle", type=click.Path())
@click.argument("sql", required=False)
@click.option("--json", "as_json", is_flag=True,
              help='Print one JSON document: {"columns", "rows", "row_count", "notes"}, or {"error"} with exit code 1')
@click.option("--schema", is_flag=True, help="List the tables, what they hold and their columns, instead of running SQL")
@click.option("--limit", type=click.IntRange(min=0), default=1000, show_default=True,
              help="Return no more than this many rows (a note gives the full count)")
def query(bundle, sql, as_json, schema, limit):
    """Run one read-only SQL statement on a bundle (a folder or a .oebfz archive) loaded into SQLite.

    One table per entity type (elements, slabs, openings, objects, paths, profiles, materials, storeys, spaces,
    quantities, ...), with derived lengths, areas, volumes, mass and carbon. Volumes, mass and carbon are a gross
    take-off: walls are not trimmed at their junctions. The net_* columns and the net_quantities table are net, equal
    to the viewer's Quantities panel (they need Node and viewer/node_modules). See --schema for the tables and columns, eg

    oebf query my-model.oebf "SELECT round(sum(length_m), 2) FROM elements WHERE ifc_type = 'IfcWall'"
    """
    import json
    from .query import run_query, describe, QueryError

    def fail(message):
        if as_json:
            click.echo(json.dumps({"error": message}, ensure_ascii=False))
        else:
            click.echo(f"oebf query: {message}", err=True)
        raise SystemExit(1)

    if not schema and not sql:
        if as_json:
            fail("no SQL statement given (or use --schema)")
        raise click.UsageError("give an SQL statement, or --schema to list the tables")
    try:
        result = describe(bundle) if schema else run_query(bundle, sql, limit=limit)
    except QueryError as exc:
        fail(str(exc))
    except Exception as exc:   # any other failure still gives the one JSON document the contract promises
        fail(f"{exc.__class__.__name__}: {exc}")
    if as_json:
        click.echo(json.dumps(result, ensure_ascii=False))
        return
    for note in result["notes"]:
        click.echo(f"note: {note}", err=True)
    if schema:
        for name, table in result["tables"].items():
            click.echo(f"{name}: {table['description']}")
            for col, typ in table["columns"]:
                click.echo(f"    {col} {typ}")
            click.echo()
        return
    cells = [result["columns"]] + [[_format_cell(v) for v in row] for row in result["rows"]]
    if result["columns"]:
        widths = [max(len(r[i]) for r in cells) for i in range(len(result["columns"]))]
        for k, row in enumerate(cells):
            click.echo("  ".join(c.ljust(w) for c, w in zip(row, widths)).rstrip())
            if k == 0:
                click.echo("  ".join("-" * w for w in widths))
    n = result["row_count"]
    click.echo(f"{n} row{'' if n == 1 else 's'}" if len(result["rows"]) == n
               else f"{len(result['rows'])} of {n} rows")


@cli.command()
@click.argument("a", type=click.Path())
@click.argument("b", type=click.Path())
@click.option("--json", "as_json", is_flag=True,
              help='Print one JSON document: {"a", "b", "identical", "summary", "entities"}, or {"error"} with exit code 2')
def diff(a, b, as_json):
    """Compare two bundles (folders or .oebfz archives): entities added, removed and changed, field by field.

    Changed paths, profiles and openings also get a plain sentence, eg "moved 0.6 m east". Exit code 0 when the
    bundles are identical, 1 when they differ, 2 when one cannot be read.

    oebf diff before.oebf after.oebf
    """
    import json
    from .diff import diff_bundles, format_diff_text

    try:
        result = diff_bundles(a, b)
    except Exception as exc:   # unreadable folder or archive, or a refused archive
        message = f"{exc.__class__.__name__}: {exc}" if not str(exc) else str(exc)
        if as_json:
            click.echo(json.dumps({"error": message}, ensure_ascii=False))
        else:
            click.echo(f"oebf diff: {message}", err=True)
        raise SystemExit(2)
    if as_json:
        click.echo(json.dumps({"a": a, "b": b, **result}, ensure_ascii=False))
    else:
        click.echo(format_diff_text(result), nl=False)
    raise SystemExit(0 if result["identical"] else 1)


if __name__ == "__main__":
    cli()
