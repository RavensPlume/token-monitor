// @ts-check
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

/** @param {{root?: string, output?: string, checks?: string}} [options] */
function buildWindowsContext({ root = path.resolve(__dirname, '..'), output, checks } = {}) {
  if (process.platform !== 'win32') throw new Error('The context locator must be built on Windows.');
  const framework = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  const target = output || path.join(root, 'build', 'windows-context', 'TokenMonitor.Context.exe');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'token-monitor-uia-'));
  const src = path.join(root, 'src', 'windows-context');
  const csc = path.join(framework, 'csc.exe');
  const flags = ['/nologo', '/target:exe', '/platform:x64', '/optimize+'];
  const importer = path.join(tmp, 'ImportUIA.exe');
  const options = /** @type {const} */ ({ stdio: 'inherit', windowsHide: true });
  try {
    // Framework's managed UIA wrapper lacks ARIA state. Embed just the used
    // COM interfaces from Windows, without requiring an SDK or shipping a DLL.
    execFileSync(csc, [...flags, '/out:' + importer, path.join(src, 'ImportUIA.cs')], options);
    execFileSync(importer, [], { ...options, cwd: tmp });
    execFileSync(csc, [
      ...flags, '/out:' + target, '/r:System.Web.Extensions.dll', '/link:' + path.join(tmp, 'UIA.dll'),
      path.join(src, 'Locator.cs'), path.join(src, 'Accessibility.cs'),
      ...(checks ? ['/main:LocatorChecks', checks] : [])
    ], options);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return target;
}

if (require.main === module) console.log(buildWindowsContext());
module.exports = { buildWindowsContext };
