# Getting started

Open Editable BIM Format (OEBF) describes a building as a folder of small JSON and SVG files. Every solid is a profile (a cross-section) swept along a path, so a wall, a slab edge and a handrail are all the same kind of thing. Each entity has its own file, a descriptive name and a schema, which makes a model easy to read, diff and edit by hand or with a language model.

## Open an example in the browser

No installation is needed. These links open the built-in examples:

- [2-storey mass timber model in the 3D editor](https://architools.drawingtable.net/oebf/editor.html?demo=nmb-two-storey)
- [1-storey terraced house in the 3D editor](https://architools.drawingtable.net/oebf/editor.html?demo=terraced-house)
- [A construction detail in the workspace](https://architools.drawingtable.net/oebf/workspace.html?bundle=nmb-two-storey.oebf&detail=detail-nmb-ew-slab-edge-section)
- [Detail review mode](https://architools.drawingtable.net/oebf/workspace.html?bundle=nmb-two-storey.oebf&detail=detail-nmb-ew-slab-edge-section&mode=review)
- [A coursed brickwork corner detail](https://architools.drawingtable.net/oebf/workspace.html?bundle=terraced-house.oebf&detail=detail-corner-cavity-butt)
- [All applications](https://architools.drawingtable.net/oebf/)

The source of both examples is in the repository under [`example/`](https://github.com/Al4st41r/OpenEditableBimFormat/tree/main/example).

## Validate a bundle

`oebf validate` checks a `.oebf` folder or `.oebfz` archive against its schemas and the cross-references between entities. With [uv](https://docs.astral.sh/uv/) installed, run it straight from the repository:

```bash
uvx --from "git+https://github.com/Al4st41r/OpenEditableBimFormat#subdirectory=ifc-tools" oebf validate model.oebf
```

Add `--json` for machine-readable output with JSON pointers and hints. The packages are not yet published on npm or PyPI, so use the command above.

## Check files in your editor

Every entity file names its schema by URL in `$schema`, for example `https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/path.schema.json`. VS Code reads that URL, so no `json.schemas` mapping is needed. It downloads schemas only from trusted domains, and `github.io` is not trusted by default. Add this to VS Code `settings.json` to get completion and error underlining in a bundle:

```json
{
  "json.schemaDownload.trustedDomains": {
    "https://al4st41r.github.io/": true
  }
}
```

VS Code adds this entry to its default list of trusted domains; it does not replace the list.

Files without a `$schema` field, such as `manifest.json` and `model.json`, are not checked this way. To check them, add a `json.schemas` entry for each. The [schema catalogue](https://al4st41r.github.io/OpenEditableBimFormat/schema/catalog.json) lists the schemas with the `fileMatch` globs to use, in the SchemaStore catalogue format.

Older bundles name their schemas `oebf://schema/0.1/<name>`. They remain valid, and `oebf validate` and the web editor accept both forms, also mixed in one bundle. VS Code cannot fetch an `oebf://` address, so it does not check those files.

## Where next

- [Editing guide](../spec/OEBF-GUIDE-template.md): the rules for writing and changing a bundle, with worked examples.
- [Entity reference](https://al4st41r.github.io/OpenEditableBimFormat/entities.html): every entity and property, generated from the schemas.
- [Bundle and repository layout](bundle-layout.md): what each folder holds.
- [Roadmap](roadmap.md) and [project status](project-status.md).
- [All documentation](https://al4st41r.github.io/OpenEditableBimFormat/index.html#documentation).
