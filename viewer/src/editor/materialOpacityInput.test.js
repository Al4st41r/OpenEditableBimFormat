import { describe, test, expect, vi } from 'vitest';
import { buildMaterialOpacityInput } from './materialOpacityInput.js';

// Minimal DOM stand-in: the suite runs in the node environment.
function fakeDoc() {
  return {
    createElement: () => {
      const listeners = {};
      return {
        dataset: {}, value: '',
        addEventListener(type, fn) { listeners[type] = fn; },
        fire(type) { listeners[type]?.(); },
      };
    },
  };
}

const build = (material, handlers = {}) => buildMaterialOpacityInput('mat-glass', material,
  { onChange: vi.fn(), onProblem: vi.fn(), ...handlers }, fakeDoc());

describe('buildMaterialOpacityInput (#269)', () => {
  test('shows the opacity as a percentage, 100 when the material has none', () => {
    expect(build({ id: 'mat-glass', opacity: 0.3 }).value).toBe('30');
    expect(build({ id: 'mat-brick' }).value).toBe('100');
  });

  test('is a 0 to 100 number field with the workspace class and a title naming the material', () => {
    const input = build({ id: 'mat-glass', name: 'Glass' });
    expect(input).toMatchObject({ type: 'number', min: '0', max: '100', step: '1', className: 'material-opacity' });
    expect(input.dataset.materialId).toBe('mat-glass');
    expect(input.title).toContain('How solid Glass is drawn in 3D');
  });

  test('a valid value is passed on; a blank is 100', () => {
    const onChange = vi.fn();
    const input = build({ id: 'mat-glass' }, { onChange });
    input.value = '40'; input.fire('change');
    input.value = '  '; input.fire('change');
    expect(onChange.mock.calls).toEqual([['40'], [100]]);
  });

  test('a value out of range is reported and the field put back', () => {
    const onChange = vi.fn(); const onProblem = vi.fn();
    const input = build({ id: 'mat-glass', opacity: 0.5 }, { onChange, onProblem });
    input.value = '150'; input.fire('change');
    expect(onChange).not.toHaveBeenCalled();
    expect(onProblem).toHaveBeenCalledWith('Opacity: Use a number from 0 to 100.');
    expect(input.value).toBe('50');
  });
});
