// @ts-check
'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { buildWindowsContext } = require('../../scripts/build-windows-context');

test('Windows locator validates identity, selection, geometry and parent lifetime',
  { skip: process.platform !== 'win32', timeout: 20000 }, async (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'token-monitor-locator-'));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const checks = buildWindowsContext({
      output: path.join(tmp, 'checks.exe'), checks: path.join(__dirname, 'LocatorChecks.cs')
    });
    const options = /** @type {const} */ ({ windowsHide: true, timeout: 5000, encoding: 'utf8' });
    const digest = execFileSync(checks, [], options).trim();
    assert.equal(digest, createHash('sha256').update('Café TEST').digest('hex'));
    // Test entry point supplies a non-target foreground, even on a real desktop.
    const hidden = '{"visible":false}';
    assert.equal(execFileSync(checks, ['--once'], options).trim(), hidden);
    const child = spawn(checks, ['--watch'], { windowsHide: true, timeout: 5000 });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', chunk => {
      output += chunk;
      if (output.trim().includes('\n')) child.stdin.end();
    });
    const [code] = await once(child, 'close');
    assert.equal(code, 0);
    assert.deepEqual(output.trim().split(/\r?\n/), [hidden, hidden]);
  });
