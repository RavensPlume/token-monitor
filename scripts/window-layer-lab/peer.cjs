'use strict';

const { app, BaseWindow } = require('electron');
const path = require('node:path');
const os = require('./windows.cjs');
let phase = 'ready';
process.on('uncaughtException', e => {
  console.log('PEER ' + JSON.stringify({ error: phase + ' ' + e.name + ' ' + e.message.slice(0, 72) }));
  app.exit(4);
});
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-background-networking');
app.on('window-all-closed', () => {});
setTimeout(() => app.exit(1), 55000).unref();
app.whenReady().then(() => {
  const role = process.argv.includes('--cover') ? 'cover' : 'peer';
  if (app.getPath('userData') !== path.join(process.env.HOME, role)) return app.exit(2);
  const windows = new Map();
  let focusEvents = 0;
  function respond(data) { console.log('PEER ' + JSON.stringify(data)); }
  if (typeof process.send !== 'function') return app.exit(5);
  process.once('disconnect', () => app.exit(0));
  process.on('message', ({ action, name, bounds }) => {
    if (action === 'quit') return app.exit(0);
    let win = windows.get(name);
    if (action === 'create') {
      phase = 'construct';
      win = new BaseWindow({ ...bounds, show: false, focusable: false, skipTaskbar: true,
        frame: false, hasShadow: false, thickFrame: false, opacity: 0 });
      phase = 'opacity';
      win.setOpacity(0);
      phase = 'passive';
      win.setIgnoreMouseEvents(true);
      win.on('focus', () => { focusEvents++; });
      phase = 'show';
      win.showInactive();
      windows.set(name, win);
      phase = 'id';
      return respond({ handle: os.local(win), source: win.getMediaSourceId() });
    }
    if (action === 'move') win.setBounds(bounds);
    if (action === 'behind') os.placeAfter(win, bounds);
    if (action === 'minimize') os.showInactive(win, true);
    if (action === 'restore') os.showInactive(win, false);
    if (action === 'hide') win.hide();
    if (action === 'show') win.showInactive();
    if (action === 'close') { win.destroy(); windows.delete(name); }
    respond({ focusEvents });
  });
  respond({ ready: true });
}).catch(() => app.exit(3));
