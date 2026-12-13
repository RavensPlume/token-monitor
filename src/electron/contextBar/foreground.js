// @ts-check
'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

const HEARTBEAT_TIMEOUT = 2200;
const MAX_LINE = 1024;
const HASH = /^[0-9a-f]{64}$/;

/** @typedef {{x:number,y:number,width:number,height:number}} Rect */
/** @typedef {import('./binding').Signal} Binding */
/** @typedef {{windowId:string,dpi:number,rect:Rect,anchor:Rect|null,binding:Binding|null,background:boolean}} Frame */

/** @param {any} value @returns {Rect|null} */
function rectangle(value) {
  const { x, y, width, height } = value ?? {};
  if (![x, y, width, height].every(Number.isInteger) || Math.abs(x) > 2 ** 31 || Math.abs(y) > 2 ** 31
    || width <= 0 || height <= 0 || width > 32768 || height > 32768) return null;
  return { x, y, width, height };
}

/** @param {string} line @returns {Frame|null|undefined} Invalid lines don't renew the lease. */
function decode(line) {
  let frame;
  try { frame = JSON.parse(line); } catch (_) { return undefined; }
  if (frame?.visible === false) return null;
  if (frame?.visible !== true) return undefined;
  const { windowId, dpi, binding } = frame;
  if (typeof windowId !== 'string' || !/^[1-9]\d{0,9}:-?[1-9]\d{0,18}$/.test(windowId)
    || !Number.isInteger(dpi) || dpi < 48 || dpi > 960) return undefined;
  const rect = rectangle(frame.rect);
  if (!rect || rect.width < 300 || rect.height < 240) return undefined;
  const anchor = rectangle(frame.anchor);
  if (frame.anchor !== null && (!anchor || anchor.x < rect.x || anchor.y < rect.y
    || anchor.x + anchor.width > rect.x + rect.width || anchor.y + anchor.height > rect.y + rect.height)) return undefined;
  /** @type {Binding|null} */
  let signal = null;
  if (binding !== null) {
    if (typeof binding?.titleHash !== 'string' || !HASH.test(binding.titleHash)) return undefined;
    if (binding.headerVerified === true && !Object.hasOwn(binding, 'projectHash') && !Object.hasOwn(binding, 'pageVerified')) {
      signal = { titleHash: binding.titleHash, headerVerified: true };
    } else if (!Object.hasOwn(binding, 'headerVerified') && typeof binding.projectHash === 'string' && HASH.test(binding.projectHash)) {
      if (Object.hasOwn(binding, 'pageVerified') && binding.pageVerified !== true) return undefined;
      signal = { titleHash: binding.titleHash, projectHash: binding.projectHash,
        ...(binding.pageVerified === true ? { pageVerified: true } : {}) };
    } else return undefined;
  }
  if (frame.background !== undefined && typeof frame.background !== 'boolean') return undefined;
  return { windowId, dpi, rect, anchor, binding: signal, background: frame.background === true };
}

/** @param {string} executable */
function spawnHelper(executable, followWindow = false) {
  return spawn(executable, [followWindow ? '--follow-window' : '--watch'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
}

/**
 * @param {{app:{isPackaged:boolean}}} electron
 * @param {(frame:Frame|null,failed?:boolean)=>void} onFrame
 * @param {typeof spawnHelper} [launch]
 * @param {boolean} [followWindow]
 */
function followForeground(electron, onFrame, launch = spawnHelper, followWindow = false) {
  const root = electron.app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '../../../build');
  const executable = path.join(root, 'windows-context', 'TokenMonitor.Context.exe');
  /** @type {ReturnType<typeof spawnHelper>|null} */
  let child = null;
  /** @type {NodeJS.Timeout|undefined} */
  let timer;
  let backoff = 2000;
  let stopped = false;

  function close() {
    clearTimeout(timer);
    const previous = child;
    child = null;
    if (!previous || previous.exitCode !== null || previous.signalCode !== null) return;
    previous.stdin.end();
    if (previous.pid) {
      const fallback = setTimeout(() => previous.kill(), 1000);
      fallback.unref();
      previous.once('exit', () => clearTimeout(fallback));
    }
  }

  function retry() {
    close();
    if (stopped) return;
    timer = setTimeout(start, backoff);
    backoff = Math.min(60000, backoff * 2);
    onFrame(null, true);
  }

  function start() {
    let helper;
    try { helper = launch(executable, followWindow); } catch (_) { retry(); return; }
    child = helper;
    const failed = () => { if (child === helper) retry(); };
    helper.on('error', failed);
    helper.once('exit', failed);
    helper.stdin.on('error', failed);
    helper.stdout.on('error', failed);
    helper.stdout.once('end', failed);
    helper.stdout.once('close', failed);
    let buffer = '';
    let received = 0;
    timer = setTimeout(failed, HEARTBEAT_TIMEOUT);
    helper.stdout.setEncoding('utf8');
    helper.stdout.on('data', chunk => {
      if (child !== helper) return;
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n')) !== -1) {
        if (end > MAX_LINE) return failed();
        const frame = decode(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (frame !== undefined) {
          clearTimeout(timer);
          timer = setTimeout(failed, HEARTBEAT_TIMEOUT);
          if (++received === 5) backoff = 2000;
        }
        onFrame(frame ?? null);
        if (child !== helper) return;
      }
      if (buffer.length > MAX_LINE) failed();
    });
  }

  start();
  return () => {
    stopped = true;
    close();
  };
}

module.exports = { followForeground };
