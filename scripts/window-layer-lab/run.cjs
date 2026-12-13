'use strict';

// Standalone Windows lab. Never run a collector or open a real user profile.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
const out = path.resolve(process.env.TM_LAYER_EVIDENCE);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.mkdirSync(out);
const temp = path.resolve(__dirname, '../../tmp');
fs.mkdirSync(temp, { recursive: true });
const root = fs.mkdtempSync(path.join(temp, 'layer-lab-'));
try {
  const env = { HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root, TEMP: root, TMP: root };
  for (const key of ['SystemRoot', 'WINDIR', 'SystemDrive', 'PATH', 'PATHEXT', 'COMSPEC', 'PROCESSOR_ARCHITECTURE']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const mode = process.argv[2] || '--layers';
  assert.ok(['--layers', '--coverage', '--topmost', '--integrated'].includes(mode));
  if (mode === '--integrated' && process.argv[3]) env.TM_TEST_ASAR = path.resolve(process.argv[3]);
  const result = spawnSync(require('electron'), ['--user-data-dir=' + path.join(root, 'probe'),
    path.join(__dirname, 'probe.cjs'), mode], { env, windowsHide: true, timeout: 75000, encoding: 'utf8' });
  const lines = (result.stdout || '').split(/\r?\n/).filter(line => line.startsWith('LAYER '));
  const events = lines.map(line => JSON.parse(line.slice(6)));
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ status: result.status, events }, null, 2) + '\n');
  for (const event of events) console.log(JSON.stringify(event));
  if (result.error || result.status !== 0 || events.at(-1)?.stage !== 'done') {
    console.error('Lab incomplete', result.status, result.error?.code);
    process.exitCode = 1;
  }
} finally {
  // Only the new scratch profile, never the separate evidence directory.
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
