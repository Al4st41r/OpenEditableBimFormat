// A second IFC file with another map conversion is moved into the first one's frame; the bundle keeps the first
// georeference and the import report names the move (#360).
import { test, expect } from '@playwright/test';

/** One wall from the file's origin along its x axis, with a map conversion of these eastings and heights. */
function ifc(gid, eastings, height) {
  const lines = [
    `#1=IFCPROJECT('2JgJoeURz0pxG8eSFLPu_C',$,'P',$,$,$,$,(#5),#3);`,
    `#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`,
    `#3=IFCUNITASSIGNMENT((#2));`,
    `#4=IFCAXIS2PLACEMENT3D(#6,$,$);`, `#6=IFCCARTESIANPOINT((0.,0.,0.));`,
    `#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);`,
    `#7=IFCPROJECTEDCRS('EPSG:27700',$,$,$,$,$,#2);`,
    `#8=IFCMAPCONVERSION(#5,#7,${eastings}.,200000.,${height},1.,0.,1.);`,
    `#10=IFCLOCALPLACEMENT($,#4);`,
    `#11=IFCRECTANGLEPROFILEDEF(.AREA.,$,#12,4.,0.3);`, `#12=IFCAXIS2PLACEMENT2D(#13,$);`, `#13=IFCCARTESIANPOINT((2.,0.));`,
    `#14=IFCDIRECTION((0.,0.,1.));`,
    `#15=IFCEXTRUDEDAREASOLID(#11,#4,#14,2.7);`,
    `#16=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#15));`,
    `#17=IFCPRODUCTDEFINITIONSHAPE($,$,(#16));`,
    `#20=IFCWALL('${gid}',$,'Wall ${gid[0]}',$,$,#10,#17,$,$);`,
  ];
  return `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`;
}

test('a second georeferenced IFC file is moved into the first one\'s frame (#360)', async ({ page }) => {
  test.setTimeout(180_000);   // two imports, slow under load on the Pi
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('editor.html');
  await page.locator('#welcome-new').click();
  await page.getByRole('button', { name: 'Create' }).click();
  await page.waitForFunction(() => window.__editor?.adapter() && !document.getElementById('save-btn').disabled, null, { timeout: 60_000 });

  const report = page.locator('dialog.import-report-dialog');
  const importFile = async (name, text, check) => {
    await page.locator('input[type="file"][accept=".ifc"]').setInputFiles({ name, mimeType: 'application/x-step', buffer: Buffer.from(text) });
    await expect(report).toBeVisible({ timeout: 90_000 });
    await check();
    await report.getByRole('button', { name: 'Close' }).click();
    await expect(report).toHaveCount(0);
    // the import has a wall, so the junction survey opens after the report
    await expect(page.locator('#junction-survey')).toBeVisible({ timeout: 90_000 });
    await page.locator('#js-close').click();
    await expect(page.locator('#junction-survey')).toHaveCount(0);
  };
  const json = (path) => page.evaluate((p) => window.__editor.adapter().readJson(p), path);

  await importFile('a.ifc', ifc('1aaaaaaaaaaaaaaaaaaaaa', 400000, '10.'), () => expect(report).not.toContainText('georeference'));
  await importFile('b.ifc', ifc('2bbbbbbbbbbbbbbbbbbbbb', 400025, '12.'), () => expect(report).toContainText(
    "b.ifc: its georeference differs from the bundle's, so it was moved into the bundle's coordinates: shifted x 25 m, y 0 m, z 2 m, turned 0 degrees anticlockwise"));

  const path = await json('paths/path-imp-2bbbbbbbbbbbbbbbbbbbbb.json');
  expect(path.segments[0].start).toEqual({ x: 25, y: 0, z: 2 });
  expect(path.segments.at(-1).end).toEqual({ x: 29, y: 0, z: 2 });
  expect((await json('paths/path-imp-1aaaaaaaaaaaaaaaaaaaaa.json')).segments[0].start).toEqual({ x: 0, y: 0, z: 0 });
  expect((await json('model.json')).georeference.map_conversion).toMatchObject({ eastings: 400000, orthogonal_height: 10 });

  expect(errors).toEqual([]);
});
