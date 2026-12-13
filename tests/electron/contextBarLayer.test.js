'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createWindowLayer } = require('../../src/electron/contextBar/windowLayer');

const frame = { windowId: '11:22', rect: { x: 0, y: 0, width: 800, height: 600 } };
const area = { x: 100, y: 500, width: 350, height: 24 };
const target = { left: 0, top: 0, right: 800, bottom: 600 };
function fixture() {
  const s = {
    order: [33, 22, 55], hidden: new Set(), calls: [], cover: target,
    previous(h) { return this.order[this.order.indexOf(h) - 1] || 0; },
    foreground: () => 33, visible(h) { return !this.hidden.has(h); },
    pid: h => h === 22 ? 11 : process.pid,
    topmost: () => false, bounds: h => h === 22 ? target : s.cover,
    local: win => win.id,
    insert(h, prev) {
      this.calls.push([h, prev]);
      this.order.splice(this.order.indexOf(h), 1);
      this.order.splice(this.order.indexOf(prev) + 1, 0, h);
      return true;
    }
  };
  const win = { id: 55, moveAbove: () => { throw Error('no effect'); } };
  return { s, win, layer: createWindowLayer(s) };
}

test('a background strip stays below the cover, while no-op and failed moves require proof', () => {
  const { s, win, layer } = fixture();
  assert.ok(layer.place(win, frame));
  assert.deepEqual(s.calls, [[55, 33]]);
  assert.ok(layer.place(win, frame));
  assert.equal(s.calls.length, 1);
  s.order = [55, 33, 22];
  win.moveAbove = () => {};
  s.insert = () => true;
  assert.equal(layer.place(win, frame), false);
  s.topmost = h => h === 55;
  assert.equal(layer.place(win, frame), false);
});

test('skip long hidden chains but refuse an unknown or unbounded layer', () => {
  const { s, win, layer } = fixture();
  const hidden = Array.from({ length: 144 }, (_, i) => 1000 + i);
  s.hidden = new Set(hidden);
  s.order = [33, 55, ...hidden, 22];
  assert.ok(layer.place(win, frame));
  assert.equal(s.calls.length, 0);
  s.previous = () => 1001;
  assert.equal(layer.place(win, frame), false);
  s.visible = () => { throw Error('unavailable'); };
  assert.equal(layer.place(win, frame), false);
});

test('check geometry and process, suppress hover on even partial overlap, ignore both owned surfaces', () => {
  const { s, layer } = fixture();
  s.order = [33, 66, 55, 22];
  assert.ok(!layer.clear(frame, area, [55, 66], false));
  s.cover = { ...target, right: 200 };
  assert.ok(layer.clear(frame, area, [55, 66], false));
  assert.ok(!layer.clear(frame, area, [55, 66], true));
  s.hidden.add(33);
  assert.ok(layer.clear(frame, area, [55, 66], true));
  assert.ok(!layer.clear({ ...frame, windowId: '12:22' }, area, [], true));
  assert.ok(!layer.clear({ ...frame, rect: { ...frame.rect, x: 1 } }, area, [], true));
  assert.ok(!layer.clear({ ...frame, windowId: '11:999999999999999999' }, area, [], true));
});

test('two windows can jointly cover the entire painted area', () => {
  const { s, layer } = fixture();
  s.order = [33, 44, 22];
  s.bounds = h => h === 33 ? { ...target, right: 200 } : h === 44 ? { ...target, left: 200 } : target;
  assert.equal(layer.clear(frame, area, [], false), false);
  assert.equal(layer.clear(frame, area, [44], false), true);
});

test('a recording overlay with a hole over the strip and card does not block either surface', () => {
  const { s, layer } = fixture();
  const popup = { x: 100, y: 100, width: 344, height: 376 };
  s.intersects = (h, left, top, right, bottom) => h !== 33 || (right > 750 && top < 60);
  assert.ok(layer.clear(frame, area, [], true));
  assert.ok(layer.clear(frame, area, [], false));
  assert.ok(layer.clear(frame, popup, [], true));
  // A real widget on that same overlay must still block a card at its edge.
  assert.equal(layer.clear(frame, { x: 407, y: 59, width: 344, height: 376 }, [], true), false);
  s.order = [33, 44, 22];
  assert.equal(layer.clear(frame, area, [], true), false);
  assert.equal(layer.clear(frame, area, [], false), false);
});

test('inconclusive window region data keeps the conservative rectangular fallback', () => {
  const { s, layer } = fixture();
  s.intersects = () => undefined;
  assert.equal(layer.clear(frame, area, [], true), false);
  s.intersects = () => { throw Error('window disappeared'); };
  assert.equal(layer.clear(frame, area, [], true), false);
});

test('Windows region checks use the window origin, not the DWM frame or the primary monitor', {
  skip: process.platform !== 'win32'
}, t => {
  // Use real GDI regions with synthetic windows. No desktop handles are used.
  const koffi = require('koffi');
  const gdi = koffi.load('gdi32.dll');
  const setRect = gdi.func('int __stdcall SetRectRgn(uintptr_t h, int l, int t, int r, int b)');
  const create = gdi.func('uintptr_t __stdcall CreateRectRgn(int a, int b, int c, int d)');
  const combine = gdi.func('int __stdcall CombineRgn(uintptr_t dest, uintptr_t a, uintptr_t b, int mode)');
  const release = gdi.func('int __stdcall DeleteObject(uintptr_t region)');
  let kind = 2, edge = 110, rectAvailable = true;
  function write(out, values) {
    values.forEach((v, i) => out.writeInt32LE(v, i * 4));
    return 1;
  }
  const api = {
    GetWindow: h => h === 22 ? 33 : 0,
    GetWindowThreadProcessId: (h, id) => { id[0] = 11; return 1; },
    GetWindowLongW: () => 0, IsWindowVisible: () => 1, IsIconic: () => 0,
    DwmGetWindowAttribute: (h, key, out) => {
      write(out, key === 14 ? [0] : [-800, 0, 0, 600]);
      return 0;
    },
    GetWindowRect: (h, out) => rectAvailable ? write(out, [-810, -8, 10, 608]) : 0,
    GetWindowRgn: (h, region) => {
      if (!kind) return 0;
      if (kind === 3) {
        const hole = create(10, 10, 810, 606);
        try {
          assert.ok(setRect(region, 0, 0, 820, 616));
          return combine(region, region, hole, 4); // RGN_DIFF
        } finally {
          release(hole);
        }
      }
      assert.ok(setRect(region, 0, 507, edge, 509));
      return kind;
    }
  };
  const fake = { func: signature => api[signature.match(/(\w+)\(/)[1]] };
  t.mock.method(koffi, 'load', name => name === 'gdi32.dll' ? gdi : fake);
  const layer = createWindowLayer();
  const shifted = { ...frame, rect: { ...frame.rect, x: -800 } };
  const probe = { ...area, x: -700 };
  assert.equal(layer.clear(shifted, probe, [], true), true);
  edge = 111; // Just one pixel into the strip.
  assert.equal(layer.clear(shifted, probe, [], true), false);
  kind = 3; // A border around the entire capture window.
  assert.equal(layer.clear(shifted, probe, [], true), true);
  assert.equal(layer.clear(shifted, { ...probe, y: 1 }, [], true), false);
  kind = 1; // NULLREGION
  assert.equal(layer.clear(shifted, probe, [], true), true);
  kind = 0; // No region or an error.
  assert.equal(layer.clear(shifted, probe, [], true), false);
  rectAvailable = false;
  kind = 2;
  edge = 110;
  assert.equal(layer.clear(shifted, probe, [], true), false);
});

test('a hover panel is below other programs and immediately above the strip', () => {
  const { s, win, layer } = fixture();
  s.order = [33, 55, 22, 66];
  const card = { id: 66, moveAbove: win.moveAbove };
  assert.ok(layer.place(card, frame, win));
  assert.deepEqual(s.order, [33, 66, 55, 22]);
  s.order = [55, 33, 22, 66];
  assert.ok(!layer.place(card, frame, win));
});
