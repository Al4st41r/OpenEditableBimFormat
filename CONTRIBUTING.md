# Contributing to OEBF

Thank you for your interest in contributing to the Open Editable BIM Format.

## Ways to Contribute

- **Report bugs or edge cases** using the [issue tracker](https://github.com/Al4st41r/OpenEditableBimFormat/issues), especially IFC round-trip issues, geometry glitches or validation gaps.
- **Discuss format design** in [GitHub Discussions](https://github.com/Al4st41r/OpenEditableBimFormat/discussions).
- **Pick up an open issue** — issues marked `good first issue` are self-contained starting points.
- **Test with real models or AI agents** and share bundles, benchmark cases or workflow notes.

## Development Setup

### Browser Applications (`viewer/`)

Requires Node.js 20+.

```bash
cd viewer
npm install
npm run dev      # local development server
npm test         # Vitest unit test suite
```

### Python CLI (`ifc-tools/`)

Requires Python 3.12+ and [uv](https://docs.astral.sh/uv/).

```bash
cd ifc-tools
uv sync
uv run pytest
```

### End-to-End Tests (Playwright)

```bash
cd viewer
npx playwright install --with-deps chromium
npx playwright test
```

## Generated Files and Consistency Checks

CI checks that generated copies stay in sync with their sources of truth. Run the relevant script after editing any source file:

- **Schemas (`spec/schema/` or `spec/validation-codes.json`):** run `node scripts/sync-schemas.mjs` to update the example bundles and the Python package copy.
- **Material library (`docs/plans/materials-database.csv`):** run `node scripts/build-library.mjs` to rebuild `viewer/public/library/materials/library.json`.
- **Guide (`spec/OEBF-GUIDE-template.md`):** keep `example/terraced-house.oebf/OEBF-GUIDE.md` identical, then run `node scripts/build-skill.mjs` to regenerate `skills/oebf/`, `llms.txt` and `viewer/public/llms.txt`.
- **Example bundles (`example/*.oebf/`):** validate with `cd ifc-tools && uv run oebf validate ../example/<name>.oebf`, then re-pack the demo archive with `uv run oebf pack ../example/<name>.oebf ../viewer/public/<name>.oebfz`.

Before opening a pull request, verify all checks pass:

```bash
node scripts/sync-schemas.mjs --check
node scripts/build-library.mjs --check
node scripts/build-skill.mjs --check
cd viewer && npm test
cd ../ifc-tools && uv run pytest
```

## Pull Requests

- Keep pull requests focused on one issue or topic.
- Add or update tests alongside behaviour changes.
- Use UK English in documentation and user-facing copy.

## Licence

OEBF uses two licences according to the part of the repository:

- Code (`viewer/`, `ifc-tools/`, `live-server/`, `desktop/`, `scripts/`), JSON schemas and vocabularies (`spec/schema/`, `spec/commands.json`, `spec/validation-codes.json`) and example bundles (`example/`): Apache-2.0 (`LICENSE`).
- Specification text (`spec/OEBF-GUIDE-template.md` and the files generated from it) and documentation (`docs/`, `README.md`, `CONTRIBUTING.md`): CC BY 4.0 (`LICENSE-docs`).

By submitting a contribution, you agree that it is licensed under the licence of the part of the repository you modify.
