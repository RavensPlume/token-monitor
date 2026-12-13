'use strict';

// Optional, read-only check on a real Store Codex. Compile a scratch copy
// that cannot read sidebar or title labels, and does not run the watcher.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { buildWindowsContext } = require('../build-windows-context');
const base = path.resolve(__dirname, '../../tmp');
fs.mkdirSync(base, { recursive: true });
const root = fs.mkdtempSync(path.join(base, 'layer-geometry-'));
const dest = path.join(root, 'src/windows-context');
const original = path.resolve(__dirname, '../../src/windows-context');
function substitute(src, needle, replacement) {
  if (src.split(needle).length !== 2) throw Error('Review changed locator source');
  return src.replace(needle, replacement);
}
try {
  fs.mkdirSync(dest, { recursive: true });
  fs.copyFileSync(path.join(original, 'ImportUIA.cs'), path.join(dest, 'ImportUIA.cs'));
  fs.copyFileSync(path.join(original, 'Locator.cs'), path.join(dest, 'Locator.cs'));
  let ui = fs.readFileSync(path.join(original, 'Accessibility.cs'), 'utf8');
  ui = substitute(ui, 'binding = scan.Binding(current)', 'binding = null');
  ui = substitute(ui, 'sidebar = true;', 'return;');
  // Fail closed on any unexpected label access, even after future edits.
  ui = ui.replace(/\b\w+\.Current(?:Name|AriaProperties)\b/g, 'BlockedText()');
  ui = substitute(ui, '    const int Window =', '    static string BlockedText() { throw new InvalidOperationException(); }\n    const int Window =');
  fs.writeFileSync(path.join(dest, 'Accessibility.cs'), ui);
  const file = buildWindowsContext({ root, checks: path.join(__dirname, 'Geometry.cs') });
  const result = spawnSync(file, [], { windowsHide: true, timeout: 16000, encoding: 'utf8' });
  if (result.status !== 0) throw Error('No stable observation or helper timeout');
  const summary = JSON.parse(result.stdout);
  const output = path.resolve(process.env.TM_LAYER_EVIDENCE);
  fs.mkdirSync(output);
  fs.writeFileSync(path.join(output, 'geometry.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(summary);
} finally {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
}
