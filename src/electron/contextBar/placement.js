// @ts-check
'use strict';

/** @typedef {Electron.Rectangle} Rect */
/** @typedef {Pick<Electron.Screen,'screenToDipRect'|'dipToScreenRect'|'getDisplayMatching'>} Screen */
/** @typedef {{manual?:boolean,offsetX?:number,offsetY?:number}} Position */
/** @typedef {{rect:Rect,anchor:Rect|null,mode:'auto'|'locked',status?:string,analysis?:{context:unknown}|null}} Target */

const HEIGHT = 24;
const WIDTH = 360;
const CARD_WIDTH = 344;
const CARD_GAP = 10; // The card's 6 DIP transparent margin brings the visible gap to 16 DIP.

/** @param {number} value @param {number} min @param {number} max */
function clamp(value, min, max) {
  return Math.max(min, Math.min(value, max));
}

/** @param {Rect} a @param {Rect} b */
function intersect(a, b) {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

/**
 * Convert the portion on the anchor's display, not the whole spanning
 * window at the scale of whichever monitor happens to contain its centre.
 * @param {Screen} screen @param {Target} target @param {Position} position
 */
function placeBar(screen, { rect, anchor, mode, status, analysis }, { manual, offsetX = 0, offsetY = 0 }) {
  const area = manual ? rect : anchor;
  if (!area) return null;
  const { workArea } = screen.getDisplayMatching(screen.screenToDipRect(null, area));
  const pixels = intersect(rect, screen.dipToScreenRect(null, workArea));
  if (!pixels) return null;
  const clipped = intersect(area, pixels);
  if (!clipped) return null;
  const space = intersect(screen.screenToDipRect(null, clipped), workArea);
  if (!space) return null;

  // Electron rounds outwards when converting fractional screen pixels. Keep
  // the entire painted surface inside the physical blank, even at 175%.
  const roundTrip = screen.dipToScreenRect(null, space);
  if (roundTrip.x < clipped.x) { space.x++; space.width--; }
  if (roundTrip.y < clipped.y) { space.y++; space.height--; }
  if (roundTrip.x + roundTrip.width > clipped.x + clipped.width) space.width--;
  if (roundTrip.y + roundTrip.height > clipped.y + clipped.height) space.height--;
  if (space.height < HEIGHT || space.width < 80) return null;
  const textOnly = status && status !== 'estimated' && status !== 'partial' && !analysis?.context;
  const width = Math.min(space.width, textOnly ? (mode === 'locked' ? 182 : 116) : WIDTH);
  const right = space.x + space.width - width;
  const bottom = space.y + space.height - HEIGHT;
  const bar = {
    x: manual ? clamp(right - 16 + Math.round(offsetX), space.x, right) : right,
    y: manual ? clamp(bottom - 72 + Math.round(offsetY), space.y, bottom) : Math.floor((space.y + bottom) / 2),
    width, height: HEIGHT
  };
  const visible = intersect(screen.screenToDipRect(null, pixels), workArea);
  return visible && { bar, visible };
}

/**
 * Anchor to the strip, shifting sideways only at the visible window edges.
 * @param {Rect} bar @param {Rect} visible @param {number} height
 */
function placeCard(bar, visible, height) {
  const width = Math.min(CARD_WIDTH, visible.width);
  if (width < 304) return null;
  const x = clamp(Math.round(bar.x + (bar.width - width) / 2), visible.x, visible.x + visible.width - width);
  const above = bar.y - height - CARD_GAP;
  if (above >= visible.y) return { x, y: above, width, height };
  const below = bar.y + bar.height + CARD_GAP;
  if (below + height <= visible.y + visible.height) return { x, y: below, width, height };
  return null;
}

module.exports = { placeBar, placeCard };
