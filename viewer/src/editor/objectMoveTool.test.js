// objectMoveTool.test.js — dragging and turning a free-standing object (#350)
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';
import { ObjectMoveTool, handlePosition, movedPosition, turnedAngle, previewTransform, normaliseDegrees } from './objectMoveTool.js';

const at = (deg, r = 2) => ({ x: 1 + r * Math.cos((deg * Math.PI) / 180), y: 1 + r * Math.sin((deg * Math.PI) / 180) });
const pivot = { x: 1, y: 1 };

describe('maths', () => {
  test('a move keeps the grab offset and the height', () => {
    expect(movedPosition({ x: 5, y: 6 }, { x: -0.5, y: 0.25 }, 3)).toEqual({ x: 4.5, y: 6.25, z: 3 });
  });

  test('a turn adds the swept angle, across the ±180° seam, in whole degrees or steps', () => {
    expect(turnedAngle(pivot, at(0), at(90), 0)).toBe(90);
    expect(turnedAngle(pivot, at(170), at(-170), 10)).toBe(30);
    expect(turnedAngle(pivot, at(-170), at(170), 10)).toBe(350);
    expect(turnedAngle(pivot, at(0), at(10.4), 0)).toBe(10);
    expect(turnedAngle(pivot, at(0), at(38), 10, 15)).toBe(45);
    expect(turnedAngle(pivot, at(0), at(-0.2), 0)).toBe(0);
    expect(normaliseDegrees(-90)).toBe(270);
  });

  test('the handle stands past the end of the turned width', () => {
    const h = handlePosition({ x: 1, y: 2, z: 3 }, 90, 1.2);
    expect(h.x).toBeCloseTo(1);
    expect(h.y).toBeCloseTo(3);
    expect(h.z).toBe(3);
  });

  test('the preview transform takes the drawn object to its new place, turned about its position', () => {
    const from = { position: { x: 2, y: 3 }, rotation_deg: 0 };
    const apply = (t, p) => new THREE.Vector3(p.x, p.y, 0).applyAxisAngle(new THREE.Vector3(0, 0, 1), t.angle).add(new THREE.Vector3(t.x, t.y, 0));
    const turn = previewTransform(from, { position: from.position, rotation_deg: 90 });
    expect(apply(turn, from.position).x).toBeCloseTo(2);
    expect(apply(turn, from.position).y).toBeCloseTo(3);
    expect(apply(turn, { x: 3, y: 3 }).y).toBeCloseTo(4);
    expect(previewTransform(from, { position: { x: 5, y: 1 }, rotation_deg: 0 })).toEqual({ x: 3, y: -2, angle: 0 });
  });
});

describe('dragging', () => {
  let canvas, tool, group, onCommit, pickTop, seen;
  // plan view over 20 m by 20 m on a 200 px canvas: 10 px to the metre, the origin in the middle
  const screen = (x, y) => ({ clientX: 100 + x * 10, clientY: 100 - y * 10 });
  const fire = (target, type, props = {}) => {
    const e = Object.assign(new Event(type, { cancelable: true }), { button: 0, pointerId: 1, ...props });
    target.dispatchEvent(e);
    return e;
  };
  const drag = (from, to, extra) => {
    fire(canvas, 'pointerdown', screen(...from));
    fire(window, 'pointermove', { ...screen(...to), ...extra });
    fire(window, 'pointerup', screen(...to));
  };

  beforeEach(() => {
    vi.stubGlobal('window', new EventTarget());
    canvas = Object.assign(new EventTarget(), { style: {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 200 }) });
    const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 100);
    camera.position.set(0, 0, 50);
    onCommit = vi.fn();
    pickTop = vi.fn(() => 'object-a');
    tool = new ObjectMoveTool({ overlayGroup: new THREE.Group(), canvas, getCamera: () => camera, isEnabled: () => true, pickTop, requestRender: () => {}, onCommit });
    seen = [];
    for (const type of ['pointerdown', 'click']) canvas.addEventListener(type, () => seen.push(type));
    group = new THREE.Group();
    tool.attach('object-a', { position: { x: 1, y: 1, z: 0 } }, group, { width: 1.2 });
  });
  afterEach(() => { tool.dispose(); vi.unstubAllGlobals(); });

  test('a drag moves the object and swallows the following click once', () => {
    drag([0.7, 1], [3.7, 3]);
    expect(seen).toEqual([]);   // the press does not reach the orbit controls
    expect(onCommit).toHaveBeenCalledWith('object-a', { position: { x: expect.closeTo(4), y: expect.closeTo(3), z: 0 }, rotation_deg: 0 });
    expect(group.position.x).toBeCloseTo(3);
    fire(canvas, 'click');
    fire(canvas, 'click');
    expect(seen).toEqual(['click']);
  });

  test('a small movement is a click: nothing is written', () => {
    drag([0.7, 1], [0.9, 1]);
    fire(canvas, 'click');
    expect(onCommit).not.toHaveBeenCalled();
    expect(seen).toEqual(['click']);
  });

  test('the handle turns the object, even where the body is not under the pointer', () => {
    pickTop.mockReturnValue(null);
    expect(tool.handleWorldPosition()).toEqual({ x: 2, y: 1, z: 0 });
    drag([2, 1], [1, 3]);
    expect(onCommit).toHaveBeenCalledWith('object-a', { position: { x: 1, y: 1, z: 0 }, rotation_deg: 90 });
    expect(group.rotation.z).toBeCloseTo(Math.PI / 2);
  });

  test('something else in front: the press is left alone', () => {
    pickTop.mockReturnValue(null);
    drag([0, 0], [3, 3]);
    expect(seen).toEqual(['pointerdown']);
    expect(onCommit).not.toHaveBeenCalled();
  });

  test('Escape, pointercancel and detach put the object back and write nothing', () => {
    for (const stop of [() => fire(window, 'keydown', { key: 'Escape' }), () => fire(window, 'pointercancel'), () => tool.detach()]) {
      tool.attach('object-a', { position: { x: 1, y: 1, z: 0 } }, group, { width: 1.2 });
      fire(canvas, 'pointerdown', screen(0.7, 1));
      fire(window, 'pointermove', screen(5, 5));
      stop();
      fire(window, 'pointerup', screen(5, 5));
      expect(group.position.x).toBeCloseTo(0);
      expect(group.position.y).toBeCloseTo(0);
    }
    expect(onCommit).not.toHaveBeenCalled();
  });

  test('a failed write puts the drawing back and allows another drag', async () => {
    onCommit.mockRejectedValueOnce(new Error('disk full'));
    drag([0.7, 1], [3.7, 1]);
    await new Promise((r) => setTimeout(r, 0));
    expect(group.position.x).toBeCloseTo(0);
    drag([0.7, 1], [1.7, 1]);
    expect(onCommit).toHaveBeenCalledTimes(2);
  });

  test('no second drag until the written object is attached again', () => {
    drag([0.7, 1], [3.7, 1]);
    drag([0.7, 1], [1.7, 1]);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  test('dispose removes the canvas listeners', () => {
    const removed = vi.spyOn(canvas, 'removeEventListener');
    tool.dispose();
    expect(removed.mock.calls.map((c) => c[0]).sort()).toEqual(['click', 'pointerdown', 'pointermove']);
  });
});
