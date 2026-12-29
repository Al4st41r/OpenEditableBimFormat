// A bundle made from an IFC file with the viewer's own importer, held in memory, for the second-bundle tests (#352).
import { readFileSync } from 'node:fs';
import { zipSync, strToU8 } from 'fflate';
import { importIfcText } from '../../src/ifc/ifcImporter.js';
import { MemoryAdapter } from '../../src/editor/storageAdapter.js';

const FIXTURES = new URL('../../../ifc-tools/tests/fixtures/', import.meta.url);
export const BUILDING_IFC = 'buildingsmart/ifc4-Building-Architecture.ifc';
export const ELECTRICAL_IFC = 'buildingsmart-infra/ifc4-Infra-Electrical.ifc';

/** Import `ifc` (a path under ifc-tools/tests/fixtures) into a bundle: a Map of path -> text, named `name`. */
export async function importBundle(ifc, name) {
  const files = new Map([['model.json', '{}']]);
  const adapter = new MemoryAdapter(files, name);
  const r = await importIfcText(readFileSync(new URL(ifc, FIXTURES), 'utf8'), adapter, { sourceFile: ifc.split('/').pop() });
  // what the editor adds after an import
  const model = await adapter.readJson('model.json');
  await adapter.writeJson('model.json', {
    ...model, elements: r.elementIds, slabs: r.slabIds, openings: r.openingIds, objects: r.objectIds, spaces: r.spaceIds,
    ...(r.georeference ? { georeference: r.georeference } : {}),
  });
  await adapter.writeJson('manifest.json', { format: 'oebf', project_name: name });
  await adapter.writeJson('materials/library.json', { materials: r.materials });
  return files;
}

/** The files as a .zip the viewer's "Open archive" reads. */
export const zipBundle = (files) => Buffer.from(zipSync(Object.fromEntries([...files].map(([p, t]) => [p, strToU8(t)]))));
