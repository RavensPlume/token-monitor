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

test('a hover panel is below other programs and immediately above the strip', () => {
  const { s, win, layer } = fixture();
  s.order = [33, 55, 22, 66];
  const card = { id: 66, moveAbove: win.moveAbove };
  assert.ok(layer.place(card, frame, win));
  assert.deepEqual(s.order, [33, 66, 55, 22]);
  s.order = [55, 33, 22, 66];
  assert.ok(!layer.place(card, frame, win));
});
