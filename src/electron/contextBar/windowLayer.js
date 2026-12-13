// @ts-check
'use strict';

/** @typedef {Electron.BrowserWindow} Window */
/** @typedef {{windowId:string,rect:Electron.Rectangle}} Target */

// Keep native handles in main. No enumeration of window names or content.
function windows() {
  const koffi = require('koffi');
  const user = koffi.load('user32.dll');
  const dwm = koffi.load('dwmapi.dll');
  const gdi = koffi.load('gdi32.dll');
  const getRegion = user.func('int __stdcall GetWindowRgn(uintptr_t h, uintptr_t region)');
  const getRect = user.func('int __stdcall GetWindowRect(uintptr_t h, void *rect)');
  const createRegion = gdi.func('uintptr_t __stdcall CreateRectRgn(int left, int top, int right, int bottom)');
  const rectInRegion = gdi.func('int __stdcall RectInRegion(uintptr_t region, void *rect)');
  const deleteRegion = gdi.func('int __stdcall DeleteObject(uintptr_t region)');
  const previous = user.func('uintptr_t __stdcall GetWindow(uintptr_t h, uint32_t command)');
  const owner = user.func('uint32_t __stdcall GetWindowThreadProcessId(uintptr_t h, _Out_ uint32_t *pid)');
  const visible = user.func('int __stdcall IsWindowVisible(uintptr_t h)');
  const iconic = user.func('int __stdcall IsIconic(uintptr_t h)');
  const style = user.func('int32_t __stdcall GetWindowLongW(uintptr_t h, int index)');
  const move = user.func('int __stdcall SetWindowPos(uintptr_t h, uintptr_t after, int x, int y, int w, int hgt, uint32_t flags)');
  const attribute = dwm.func('int __stdcall DwmGetWindowAttribute(uintptr_t h, uint32_t key, void *out, uint32_t size)');
  const buffer = Buffer.alloc(16);
  return {
    /** @param {Window} win */
    local: win => Number(win.getNativeWindowHandle().readBigUInt64LE()),
    /** @param {number} h */
    previous: h => Number(previous(h, 3)),
    /** @param {number} h */
    topmost: h => (style(h, -20) & 8) !== 0,
    /** @param {number} h */
    pid(h) {
      const value = [0];
      return owner(h, value) ? value[0] : 0;
    },
    /** @param {number} h */
    visible(h) {
      if (!visible(h) || iconic(h)) return false;
      if (attribute(h, 14, buffer, 4) !== 0) throw Error('Unknown visibility');
      return !buffer.readUInt32LE(0);
    },
    /** @param {number} h */
    bounds(h) {
      if (attribute(h, 9, buffer, 16) !== 0) throw Error('Unknown frame');
      return { left: buffer.readInt32LE(0), top: buffer.readInt32LE(4),
        right: buffer.readInt32LE(8), bottom: buffer.readInt32LE(12) };
    },
    // A capture overlay may span the screen but draw only a border or a
    // widget. Window regions use the window origin, including resize borders,
    // not the DWM visible frame. No region or a failed query keeps the box.
    /** @param {number} h @param {number} left @param {number} top @param {number} right @param {number} bottom */
    intersects(h, left, top, right, bottom) {
      const region = createRegion(0, 0, 0, 0);
      if (!region) return true;
      try {
        const kind = getRegion(h, region);
        if (kind === 1) return false; // NULLREGION
        if ((kind !== 2 && kind !== 3) || !getRect(h, buffer)) return true;
        const x = buffer.readInt32LE(0), y = buffer.readInt32LE(4);
        if (left < x || top < y || right > buffer.readInt32LE(8) || bottom > buffer.readInt32LE(12)) return true;
        buffer.writeInt32LE(left - x, 0);
        buffer.writeInt32LE(top - y, 4);
        buffer.writeInt32LE(right - x, 8);
        buffer.writeInt32LE(bottom - y, 12);
        return rectInRegion(region, buffer) !== 0;
      } finally {
        deleteRegion(region);
      }
    },
    /** @param {number} h @param {number} after */
    insert: (h, after) => !!move(h, after, 0, 0, 0, 0, 0x10 | 0x01 | 0x02 | 0x0200) // no activate/move/size/owner change
  };
}

/** @param {ReturnType<typeof windows>} [os] */
function createWindowLayer(os = windows()) {
  /** @param {Target} frame */
  function target({ windowId, rect }) {
    const [pid, h] = windowId.split(':').map(Number);
    if (!Number.isSafeInteger(h) || !h || !pid || os.pid(h) !== pid || !os.visible(h) || os.topmost(h)) return 0;
    const b = os.bounds(h);
    return b.left === rect.x && b.top === rect.y && b.right === rect.x + rect.width &&
      b.bottom === rect.y + rect.height ? h : 0;
  }

  /** @param {number} h */
  function above(h) {
    let next = os.previous(h);
    for (let n = 0; next && n < 512; n++) {
      if (os.visible(next)) return next;
      next = os.previous(next);
    }
    if (next) throw Error('Incomplete layer order');
    return 0;
  }

  /** @param {Window} win @param {Target} frame @param {Window|null} [strip] */
  function place(win, frame, strip) {
    try {
      const t = target(frame);
      if (!t) return false;
      const below = strip ? os.local(strip) : t;
      const h = os.local(win);
      if (!h || os.pid(h) !== process.pid || os.topmost(h)) return false;
      if (strip && (os.pid(below) !== process.pid || above(t) !== below)) return false;
      const confirmed = () => above(below) === h && !os.topmost(h);
      if (confirmed()) return true;
      try { win.moveAbove('window:' + below + ':0'); } catch { /* Native fallback below. */ }
      if (!confirmed()) {
        const prev = above(below);
        if (prev === h || os.topmost(h) || target(frame) !== t || os.pid(h) !== process.pid) return false;
        // Never pass a topmost handle as the insertion point.
        if (!os.insert(h, prev && !os.topmost(prev) ? prev : 0)) return false;
      }
      return target(frame) === t && confirmed() && (!strip || above(t) === below);
    } catch { return false; }
  }

  // Rectangles are physical pixels. Suppress the card even on partial
  // overlap. A partly covered strip may stay below the covering window.
  /** @param {Target} frame @param {Electron.Rectangle} area @param {number[]} skip @param {boolean} partial */
  function clear(frame, area, skip, partial) {
    try {
      const t = target(frame);
      if (!t) return false;
      let h = os.previous(t);
      let exposed = [{ left: area.x, top: area.y, right: area.x + area.width, bottom: area.y + area.height }];
      for (let n = 0; h && n < 512; n++, h = os.previous(h)) {
        if (skip.includes(h) || !os.visible(h)) continue;
        const b = os.bounds(h);
        const remaining = [];
        for (const r of exposed) {
          const left = Math.max(r.left, b.left), top = Math.max(r.top, b.top);
          const right = Math.min(r.right, b.right), bottom = Math.min(r.bottom, b.bottom);
          if (left >= right || top >= bottom) { remaining.push(r); continue; }
          if (os.intersects?.(h, left, top, right, bottom) === false) { remaining.push(r); continue; }
          if (partial) return false;
          if (top > r.top) remaining.push({ ...r, bottom: top });
          if (bottom < r.bottom) remaining.push({ ...r, top: bottom });
          if (left > r.left) remaining.push({ left: r.left, top, right: left, bottom });
          if (right < r.right) remaining.push({ left: right, top, right: r.right, bottom });
        }
        if (!remaining.length || remaining.length > 64) return false;
        exposed = remaining;
      }
      return !h && target(frame) === t;
    } catch { return false; }
  }
  return { place, clear, local: os.local };
}

module.exports = { createWindowLayer };
