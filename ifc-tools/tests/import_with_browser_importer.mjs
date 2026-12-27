// Import an IFC file into a bundle directory with the viewer's own importer (viewer/src/ifc/ifcImporter.js), for
// test_import_parity_339.py to compare with the Python one. Usage: node import_with_browser_importer.mjs <in.ifc> <out dir>
// The directory starts with an empty model.json, as the editor's; result.json holds what importIfcText returned.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const { importIfcText } = await import(pathToFileURL(join(here, '../../viewer/src/ifc/ifcImporter.js')).href);
const [ifc, out] = process.argv.slice(2);
const write = (path, text) => {
  mkdirSync(dirname(join(out, path)), { recursive: true });
  writeFileSync(join(out, path), text);
};
const adapter = {
  async readJson(path) { return JSON.parse(readFileSync(join(out, path), 'utf8')); },
  async writeJson(path, data) { write(path, JSON.stringify(data)); },
  async writeRaw(path, text) { write(path, text); },
};
write('model.json', '{}');
write('result.json', JSON.stringify(await importIfcText(readFileSync(ifc, 'utf8'), adapter, { sourceFile: 'in.ifc' })));
