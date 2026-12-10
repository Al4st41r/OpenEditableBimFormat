/**
 * materialOpacityInput.js — The Opacity (%) field of a material in the model editor's properties panel (#269), as the
 * workspace's (detail-editor/panels.js materialOpacityRow). It edits the material in the library, so every use of it
 * changes, in every 3D view.
 */
import { opacityPercent, opacityProblem } from './materialForm.js';

/**
 * @param {string} id the material id
 * @param {object} material the material, from the bundle's library
 * @param {{ onChange(percent: string|number): void, onProblem(message: string): void }} handlers
 *   onChange gets the typed percentage, 100 for a blank; onProblem a message for the status line (the field is put back)
 * @param {Document} [doc]
 * @returns {HTMLInputElement}
 */
export function buildMaterialOpacityInput(id, material, { onChange, onProblem }, doc = document) {
  const shown = opacityPercent(material);
  const input = doc.createElement('input');
  input.type = 'number';
  input.min = '0';
  input.max = '100';
  input.step = '1';
  input.value = String(shown);
  input.className = 'material-opacity';
  input.dataset.materialId = id;
  input.title = `How solid ${material?.name ?? id} is drawn in 3D, wherever it is used: 100 is solid, 0 draws only its outline. Changes the material in the library.`;
  input.addEventListener('change', () => {
    const value = input.value;
    const problem = opacityProblem(value);
    if (problem) { onProblem(`Opacity: ${problem}`); input.value = String(shown); return; }
    onChange(value.trim() === '' ? 100 : value);
  });
  return input;
}
