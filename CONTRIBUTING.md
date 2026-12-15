# Contributing to OEBF

Thank you for your interest in contributing to the Open Editable BIM Format.

## Ways to Contribute

- **Report bugs or edge cases** using the [issue tracker](https://github.com/Al4st41r/OpenEditableBimFormat/issues), especially IFC round-trip issues, geometry glitches or validation gaps.
- **Discuss format design** in [GitHub Discussions](https://github.com/Al4st41r/OpenEditableBimFormat/discussions).
- **Pick up an open issue.** Issues marked `good first issue` are self-contained starting points. Comment on the issue before you start (see below).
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

## Before You Start: Comment on the Issue

Many open issues are already scheduled for work, often within a day or two of being filed. To avoid two people fixing the same thing:

- Comment on the issue to say you would like to work on it, and wait for a maintainer to reply before you start.
- If the issue has no reply within a week, ask again in the same thread.
- For a change with no issue, open one first and describe the problem before you propose a fix.
- Issues labelled `decision-needed` need a decision from the maintainer. Join the discussion on the issue rather than opening a pull request.

A pull request for an issue that nobody has agreed to hand over may be closed without review, especially if the issue has been fixed on `main` in the meantime.

## AI-Assisted Contributions

You may use AI coding tools. You remain responsible for the result:

- Read and understand every line you submit, and be ready to answer questions about it.
- Run the tests and checks yourself, and say in the pull request which ones you ran and what they showed.
- Write the pull request description yourself. Explain what the change does and why; do not submit an unfilled template or a list of changed files.

Pull requests that appear to be generated and submitted without human review, eg several pull requests opened within minutes across unclaimed issues, will be closed.

## Pull Requests

- Link the issue you were agreed to work on (`Fixes #123`).
- Keep pull requests focused on one issue or topic.
- Add or update tests alongside behaviour changes.
- Run the checks in "Generated Files and Consistency Checks" and list the ones you ran in the description.
- Commit a rebuilt `.oebfz` archive only when your change edits that example bundle. Archives cannot be reviewed as a diff, so say in the description how you built them.
- Do not change files under `.github/` unless the issue asks for it.
- Use UK English in documentation and user-facing copy.

## Licence

OEBF uses two licences according to the part of the repository:

- Code (`viewer/`, `ifc-tools/`, `live-server/`, `desktop/`, `scripts/`), JSON schemas and vocabularies (`spec/schema/`, `spec/commands.json`, `spec/validation-codes.json`) and example bundles (`example/`): Apache-2.0 (`LICENSE`).
- Specification text (`spec/OEBF-GUIDE-template.md` and the files generated from it) and documentation (`docs/`, `README.md`, `CONTRIBUTING.md`): CC BY 4.0 (`LICENSE-docs`).

By submitting a contribution, you agree that it is licensed under the licence of the part of the repository you modify.
