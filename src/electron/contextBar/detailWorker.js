// @ts-check
'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
const { resolveSessionDetailForPlatform } = require('../../shared/sessionDetailResolver');
const { createPinnedBindingResolver, fingerprint } = require('./binding');

// Only selected Windows dashboard reads use this entry point. Keep the normal
// detail result even when a Work-only, WSL or ambiguous file cannot be pinned.
(async () => {
  try {
    let opened = '', version = '';
    const reader = Object.create(fs);
    // The detail reader can reach a path that conservative discovery skips.
    // Sign only the exact file descriptor that supplied this drawer.
    reader.openSync = (/** @type {string} */ file, /** @type {string|number} */ flags) => {
      const fd = fs.openSync(file, flags);
      opened = version = '';
      try {
        opened = fs.realpathSync.native(file);
        version = fingerprint(fs.fstatSync(fd,{bigint:true}));
      } catch (_) { /* Leave the detail usable without a ticket. */ }
      return fd;
    };
    const detail = await resolveSessionDetailForPlatform({ ...workerData, deps: { fs: reader } });
    if (detail.found && detail.canonicalSessionId && !detail.error && !detail.usageSource) {
      const source = createPinnedBindingResolver({ customScanPaths: workerData.customScanPaths });
      const verified = source?.resolveWithReason({
        lock: { sessionId: workerData.sessionId, canonicalSessionId: detail.canonicalSessionId }
      });
      detail.contextBarVerified = !!verified?.hit && !verified.child && !!opened &&
        path.relative(opened,verified.hit.file) === '' && verified.leafVersion === version;
      if (verified?.hit && detail.contextBarVerified) detail.contextBarProof = verified.proof;
    }
    parentPort?.postMessage({ ok: true, detail });
  } catch (error) {
    parentPort?.postMessage({ ok: false, error: { message: error instanceof Error ? error.message : 'Session detail failed' } });
  }
})();
