// @ts-check
/* global document, MutationObserver */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Only the display payload crosses the page bridge. Observe the final layout
// after render or resize, not individual metric changes or cursor positions.
let width = 0;
let observing = false;
function observeStrip() {
  const next = document.querySelector('.strip')?.getBoundingClientRect().width;
  if (!next || width === Math.round(next)) return;
  width = Math.round(next);
  ipcRenderer.send('context-bar:width', width);
}

contextBridge.exposeInMainWorld('contextBar', {
  onDisplay(/** @type {(data:import('./overlay').Payload)=>void} */ render) {
    ipcRenderer.on('context-bar:display', (_, data) => {
      if (!data.card && !observing) {
        const root = document.querySelector('main');
        if (root) {
          new MutationObserver(observeStrip).observe(root, {
            childList: true, subtree: true, attributeFilter: ['class', 'style', 'hidden']
          });
          observing = true;
        }
      }
      render(data);
    });
  }
});
