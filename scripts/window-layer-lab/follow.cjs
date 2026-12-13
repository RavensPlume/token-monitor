'use strict';

// Experiment only. All target/obstacle handles come from the lab peer.
// The anchor and the desktop/session validation gates are synthetic.
const os = require('./windows.cjs');

function intersects(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function createFollower({ strip, card, peer, screen,
  electronMove = (win, source) => win.moveAbove(source), nativeMove = os.placeAfter }) {
  const layer = os.local(strip);
  const panel = os.local(card);
  let last = null;
  const repairs = { electron: 0, native: 0 };

  function stop(reason) {
    if (card.isVisible()) card.hide();
    if (strip.isVisible()) strip.hide();
    last = null;
    return { shown: false, reason };
  }

  function place(win, below, strategy) {
    const id = os.local(win);
    const correct = () => os.adjacent(id, below, strategy === 'auto') && !os.style(id).topmost;
    if (correct()) return true;
    if (strategy !== 'native') {
      repairs.electron++;
      try { electronMove(win, 'window:' + below + ':0'); } catch { /* Verify before fallback. */ }
      if (correct()) return true;
      if (strategy === 'electron') return false;
    }
    const prev = os.reference(below, strategy === 'auto');
    if (prev === null || prev === id || os.style(id).topmost) return false;
    repairs.native++;
    // If the target begins the normal band, request its top. Never use
    // a topmost window as the reference, which could promote our strip.
    return nativeMove(win, prev && !os.style(prev).topmost ? prev : 0) && correct();
  }

  function step(target, obstacles, { strategy = 'auto', sameDesktop = true, verified = true,
    gap = true, hover = false } = {}) {
    if (!verified || !sameDesktop || !gap) return stop('unverified');
    if (os.pid(target) !== peer || !os.visible(target) || os.style(target).topmost) return stop('lost');
    const box = os.rect(target);
    const area = screen.screenToDipRect(null, { x: box.left, y: box.top,
      width: box.right - box.left, height: box.bottom - box.top });
    if (area.width < 320 || area.height < 290) return stop('no-space');
    const next = { x: area.x + area.width - 282, y: area.y + area.height - 60, width: 210, height: 24 };
    const popup = { x: next.x - 36, y: next.y - 166, width: 282, height: 150 };
    if (!last || last.x !== next.x || last.y !== next.y || last.target !== target) {
      if (card.isVisible()) card.hide();
      strip.setBounds(next);
      card.setBounds(popup);
      last = { ...next, target };
    }
    const track = os.rect(layer);
    const detail = os.rect(panel);
    const covers = obstacles.filter(h => h !== layer && h !== panel && os.visible(h) && os.above(h, target));
    const blocked = covers.some(h => intersects(track, os.rect(h)));
    const allowCard = hover && !blocked && !covers.some(h => intersects(detail, os.rect(h)));
    // C is deliberately separate. This lab knows only its own obstacles.
    // Never use this short list as a desktop-wide occlusion test.
    if (strategy === 'coverage') {
      if (blocked) return stop('covered');
      if (!strip.isVisible()) strip.showInactive();
      if (!strip.isAlwaysOnTop()) strip.setAlwaysOnTop(true);
      if (allowCard) {
        if (!card.isVisible()) card.showInactive();
        if (!card.isAlwaysOnTop()) card.setAlwaysOnTop(true);
      } else if (card.isVisible()) card.hide();
      return { shown: true, card: card.isVisible() };
    }
    if (!strip.isVisible()) strip.showInactive();
    if (!place(strip, target, strategy)) {
      const prev = os.previous(target);
      const nearest = os.reference(target, true);
      const active = os.foreground();
      const facts = { above: os.above(layer, target), promoted: os.style(layer).topmost,
        referenceKnown: nearest !== null, atBandTop: nearest === 0 || (!!nearest && os.style(nearest).topmost),
        targetAboveActive: !!active && os.above(target, active),
        activeAboveStrip: !!active && os.above(active, layer),
        precedingTopmost: !!prev && os.style(prev).topmost, precedingVisible: !!prev && os.visible(prev) };
      return { ...stop('unconfirmed'), facts };
    }
    if (allowCard) {
      if (!card.isVisible()) card.showInactive();
      if (!place(card, layer, strategy)) card.hide();
    } else if (card.isVisible()) card.hide();
    if (os.pid(target) !== peer || !os.visible(target) || !os.adjacent(layer, target, strategy === 'auto') ||
        os.style(layer).topmost) return stop('changed');
    return { shown: true, blocked, card: card.isVisible() };
  }
  return { step, stop, repairs };
}

module.exports = { createFollower };
