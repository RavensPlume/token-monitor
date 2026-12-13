'use strict';

const assert = require('node:assert/strict');
const koffi = require('koffi');
const user = koffi.load('user32.dll');
const dwm = koffi.load('dwmapi.dll');
const kernel = koffi.load('kernel32.dll');
koffi.struct('LayerLabIo', { reads: 'uint64_t', writes: 'uint64_t', other: 'uint64_t',
  readBytes: 'uint64_t', writtenBytes: 'uint64_t', otherBytes: 'uint64_t' });
const Counters = kernel.func('int __stdcall GetProcessIoCounters(intptr_t process, _Out_ LayerLabIo *io)');
function readBytes() {
  const io = {};
  assert.ok(Counters(-1, io));
  return Number(io.readBytes);
}
const GetWindow = user.func('uintptr_t __stdcall GetWindow(uintptr_t hwnd, uint32_t cmd)');
koffi.proto('int __stdcall LayerLabEnum(uintptr_t hwnd, intptr_t data)');
const EnumWindows = user.func('int __stdcall EnumWindows(LayerLabEnum *fn, intptr_t data)');
const GetLong = user.func('int32_t __stdcall GetWindowLongW(uintptr_t hwnd, int index)');
const GetPid = user.func('uint32_t __stdcall GetWindowThreadProcessId(uintptr_t hwnd, _Out_ uint32_t *pid)');
const GetForeground = user.func('uintptr_t __stdcall GetForegroundWindow()');
const Visible = user.func('int __stdcall IsWindowVisible(uintptr_t hwnd)');
const Iconic = user.func('int __stdcall IsIconic(uintptr_t hwnd)');
const GetAttribute = dwm.func('int __stdcall DwmGetWindowAttribute(uintptr_t hwnd, uint32_t key, _Out_ uint32_t *value, uint32_t length)');
const Position = user.func('int __stdcall SetWindowPos(uintptr_t hwnd, uintptr_t after, int x, int y, int w, int h, uint32_t flags)');
const Show = user.func('int __stdcall ShowWindow(uintptr_t hwnd, int cmd)');
koffi.struct('LayerLabRect', { left: 'int', top: 'int', right: 'int', bottom: 'int' });
const GetRect = user.func('int __stdcall GetWindowRect(uintptr_t hwnd, _Out_ LayerLabRect *rect)');

function pid(hwnd) {
  const value = [0];
  return GetPid(hwnd, value) ? value[0] : 0;
}
function local(win) {
  const id = Number(win.getNativeWindowHandle().readBigUInt64LE());
  assert.ok(id && pid(id) === process.pid, 'not a lab window');
  return id;
}
function visible(hwnd) {
  const flag = [0];
  return !!Visible(hwnd) && !Iconic(hwnd) && GetAttribute(hwnd, 14, flag, 4) === 0 && !flag[0];
}
function rect(hwnd) {
  const box = {};
  assert.ok(GetRect(hwnd, box));
  return box;
}
function previous(hwnd) { return Number(GetWindow(hwnd, 3)); }
const scans = { overflow: 0, unreadable: 0, longest: 0 };
function reference(target, allowHidden) {
  let h = previous(target);
  if (!allowHidden) return h;
  for (let i = 0; h && i < 512; i++) {
    if (i === 64) scans.overflow++;
    scans.longest = Math.max(scans.longest, i + 1);
    if (Visible(h) && !Iconic(h)) {
      const cloak = [0];
      if (GetAttribute(h, 14, cloak, 4) !== 0) { scans.unreadable++; return null; }
      if (!cloak[0]) return h;
    }
    h = previous(h);
  }
  return h ? null : 0;
}
function adjacent(overlay, target, allowHidden) {
  return reference(target, allowHidden) === overlay;
}
function enumerate(a, b) {
  let count = 0, first = -1, second = -1;
  EnumWindows(h => {
    if (Number(h) === a) first = count;
    if (Number(h) === b) second = count;
    count++;
    return first < 0 || second < 0 ? 1 : 0;
  }, 0);
  if (first < 0 || second < 0) throw Error('cannot establish relative order');
  return { above: first < second, distance: Math.abs(second - first) };
}
function above(a, b) {
  let h = b;
  for (let i = 0; h && i < 256; i++) {
    h = previous(h);
    if (h === a) return true;
  }
  return h ? enumerate(a, b).above : false;
}
function style(hwnd) {
  const flags = GetLong(hwnd, -20);
  return { topmost: !!(flags & 8), noActivate: !!(flags & 0x08000000), passThrough: !!(flags & 32) };
}
// Native mutations are restricted to the calling process's own window objects.
function placeAfter(win, after) {
  return !!Position(local(win), after, 0, 0, 0, 0, 0x0010 | 0x0001 | 0x0002 | 0x0200);
}
function showInactive(win, minimized) { Show(local(win), minimized ? 7 : 4); }
module.exports = { local, pid, visible, rect, previous, reference, adjacent, above, enumerate, scans, style, placeAfter, showInactive, readBytes,
  foreground: () => Number(GetForeground()) };
