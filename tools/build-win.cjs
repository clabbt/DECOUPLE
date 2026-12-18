#!/usr/bin/env node
'use strict';
/*
 * Reproducible Windows portable build for DECOUPLE.
 * - Builds into the OS temp directory and then copies the artifacts into ./dist.
 *   Some Windows workspace folders carry a Low integrity label where NSIS-based
 *   executables (setup and portable) fail to launch (exit code 2), and packaging
 *   intermediates can keep files locked in the workspace.
 * - Uses the already installed local electron-builder CLI (no network download of builder).
 * - Sets npmmirror defaults for the Electron / builder binary mirrors when unset.
 */
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const outDir = path.join(os.tmpdir(), 'decouple-build', 'dist');
const shimDir = path.join(os.tmpdir(), 'decouple-build', 'bin');
const cli = path.join(ROOT, 'node_modules', 'electron-builder', 'cli.js');

if (!fs.existsSync(cli)) {
  console.error('electron-builder is not installed. Run: pnpm install (and node node_modules/electron/install.js if needed).');
  process.exit(1);
}

const nodeParts = process.versions.node.split('.').map(Number);
if (nodeParts[0] < 22 || (nodeParts[0] === 22 && nodeParts[1] < 12)) {
  console.error('[build-win] 需要 Node.js >= 22.12（当前 ' + process.versions.node + '）：@electron/asar 4 使用 ESM 入口，旧版本会在打包时报 "Named export \'minimatch\' not found"。请升级 Node 后重试。');
  process.exit(1);
}

const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE;
delete env.ELECTRON_NO_ATTACH_CONSOLE;
if (process.env.DECOUPLE_OFFICIAL_MIRRORS === '1') {
  // Opt in to upstream endpoints for reproducible/offline-policy builds.
  delete env.ELECTRON_MIRROR;
  delete env.ELECTRON_BUILDER_BINARIES_MIRROR;
  delete env.npm_config_registry;
} else {
  env.ELECTRON_MIRROR = env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/';
  env.ELECTRON_BUILDER_BINARIES_MIRROR = env.ELECTRON_BUILDER_BINARIES_MIRROR || 'https://npmmirror.com/mirrors/electron-builder-binaries/';
  env.npm_config_registry = env.npm_config_registry || 'https://registry.npmmirror.com';
  console.log('[build-win] using mirrors: electron=' + env.ELECTRON_MIRROR +
    ', builder=' + env.ELECTRON_BUILDER_BINARIES_MIRROR +
    ', registry=' + env.npm_config_registry +
    ' (set DECOUPLE_OFFICIAL_MIRRORS=1 to disable)');
}
env.CSC_IDENTITY_AUTO_DISCOVERY = env.CSC_IDENTITY_AUTO_DISCOVERY || 'false';

// electron-builder asks the package manager for the production dependency tree.
// On machines without npm/pnpm on PATH, provide a small shim to the bundled pnpm.
let needShim = true;
try {
  const probe = spawnSync('pnpm --version', { env, stdio: 'ignore', shell: true });
  needShim = probe.status !== 0;
} catch (e) { needShim = true; }
let pathPrefix = path.dirname(process.execPath);
if (needShim) {
  const pnpmCjsCandidates = [
    process.env.DECOUPLE_PNPM_CJS,
    path.resolve(path.dirname(process.execPath), '..', '..', 'pnpm', 'bin', 'pnpm.cjs')
  ].filter(Boolean);
  const pnpmCjs = pnpmCjsCandidates.find((p) => fs.existsSync(p));
  if (pnpmCjs) {
    fs.mkdirSync(shimDir, { recursive: true });
    if (process.platform === 'win32') {
      fs.writeFileSync(path.join(shimDir, 'pnpm.cmd'),
        '@echo off\r\n"' + process.execPath + '" "' + pnpmCjs + '" %*\r\n');
    } else {
      const p = path.join(shimDir, 'pnpm');
      fs.writeFileSync(p, '#!/bin/sh\nexec "' + process.execPath + '" "' + pnpmCjs + '" "$@"\n');
      fs.chmodSync(p, 0o755);
    }
    pathPrefix = shimDir + path.delimiter + pathPrefix;
  }
}
const pathValue = pathPrefix + path.delimiter + (env.PATH || env.Path || '');
env.PATH = pathValue;
env.Path = pathValue;

function fileDigest(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function updateTreeDigest(hash, relativePath) {
  const abs = path.join(ROOT, relativePath);
  if (!fs.existsSync(abs)) return;
  const stat = fs.statSync(abs);
  if (stat.isDirectory()) {
    for (const name of fs.readdirSync(abs).sort()) updateTreeDigest(hash, path.join(relativePath, name));
    return;
  }
  hash.update(relativePath.replace(/\\/g, '/'));
  hash.update('\0');
  hash.update(fs.readFileSync(abs));
  hash.update('\0');
}

function cacheDirectoryName() {
  const hash = crypto.createHash('sha256');
  for (const rel of ['index.html', 'package.json', 'desktop', 'assets', 'js', 'build/icon.ico']) {
    updateTreeDigest(hash, rel);
  }
  return 'DECOUPLE-' + pkg.version + '-' + hash.digest('hex').slice(0, 8);
}

const cacheName = cacheDirectoryName();
console.log('[build-win] portable temp cache: %TEMP%\\' + cacheName);

const templatePath = path.join(ROOT, 'node_modules', 'app-builder-lib', 'templates', 'nsis', 'portable.nsi');
const backupPath = templatePath + '.decouple-backup';
let res;
try {
  let current = fs.readFileSync(templatePath, 'utf8');
  if (current.includes('DECOUPLE_PERSISTENT_CACHE')) {
    // Previous run was killed mid-patch: restore from the backup instead of
    // silently abandoning the restore and leaving node_modules modified.
    if (!fs.existsSync(backupPath)) throw new Error('portable.nsi is patched but backup is missing: ' + backupPath);
    const backup = fs.readFileSync(backupPath, 'utf8');
    if (backup.includes('DECOUPLE_PERSISTENT_CACHE')) throw new Error('portable.nsi backup is also patched; reinstall app-builder-lib');
    fs.writeFileSync(templatePath, backup, 'utf8');
    current = backup;
  }
  fs.writeFileSync(backupPath, current, 'utf8');
  if (!current.includes('DECOUPLE_PERSISTENT_CACHE')) {
    let patched = current.replace(
      /  RMDir \/r \$INSTDIR\r?\n  SetOutPath \$INSTDIR\r?\n/,
      '  ; DECOUPLE_PERSISTENT_CACHE: reuse a completed extraction across launches.\r\n' +
      '  IfFileExists "$INSTDIR\\decouple-cache.ok" 0 decouple_extract\r\n' +
      '  IfFileExists "$INSTDIR\\${APP_EXECUTABLE_FILENAME}\" 0 decouple_extract\r\n' +
      '  Goto decouple_launch\r\n' +
      '\r\n' +
      '  decouple_extract:\r\n' +
      '  RMDir /r $INSTDIR\r\n' +
      '  SetOutPath $INSTDIR\r\n'
    );
    const markerAnchor = "  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i (\"PORTABLE_EXECUTABLE_DIR\", \"$EXEDIR\").r0'";
    if (!patched.includes(markerAnchor)) throw new Error('portable.nsi launch anchor not found');
    patched = patched.replace(
      markerAnchor,
      '  ; DECOUPLE_PERSISTENT_CACHE: write the completion marker after a successful extraction.\r\n' +
      '  FileOpen $9 "$INSTDIR\\decouple-cache.ok" w\r\n' +
      '  FileWrite $9 "ok"\r\n' +
      '  FileClose $9\r\n' +
      '\r\n' +
      '  decouple_launch:\r\n' +
      markerAnchor
    );
    if (!/[ \t]*RMDir \/r \$INSTDIR\r?\nSectionEnd/.test(patched)) throw new Error('portable.nsi cleanup block not found');
    patched = patched.replace(
      /[ \t]*RMDir \/r \$INSTDIR\r?\nSectionEnd/,
      '  ; DECOUPLE_PERSISTENT_CACHE: keep the extracted app for faster next launch.\r\nSectionEnd'
    );
    fs.writeFileSync(templatePath, patched, 'utf8');
  }
  fs.rmSync(outDir, { recursive: true, force: true });
  console.log('[build-win] electron-builder output -> ' + outDir);
  res = spawnSync(process.execPath, [
    cli, '--win', '--x64', '--publish', 'never',
    '--config.directories.output=' + outDir,
    '--config.portable.unpackDirName=' + cacheName
  ], { cwd: ROOT, env, stdio: 'inherit' });
} finally {
  if (fs.existsSync(backupPath)) {
    try {
      fs.writeFileSync(templatePath, fs.readFileSync(backupPath, 'utf8'), 'utf8');
      fs.rmSync(backupPath, { force: true });
    } catch (e) {
      console.error('[build-win] failed to restore portable.nsi template: ' + e.message);
    }
  }
}
if (!res || res.status !== 0) {
  console.error('[build-win] electron-builder failed with exit code ' + (res ? res.status : 'unknown'));
  process.exit((res && res.status) || 1);
}

const artifactNames = [
  'DECOUPLE-' + pkg.version + '-portable.exe',
  'DECOUPLE-' + pkg.version + '-win-x64.zip'
];
for (const artifactName of artifactNames) {
  if (!fs.existsSync(path.join(outDir, artifactName))) {
    console.error('[build-win] expected artifact missing: ' + path.join(outDir, artifactName));
    process.exit(1);
  }
}
const distDir = path.join(ROOT, 'dist');
try {
  fs.rmSync(distDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
} catch (err) {
  // Windows can keep dist itself open as a working directory; clear its contents instead of failing the build.
  if (fs.existsSync(distDir)) {
    for (const name of fs.readdirSync(distDir)) {
      try {
        fs.rmSync(path.join(distDir, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch (inner) {
        console.warn('[build-win] warning: could not fully clear ' + name + ' (will overwrite in place): ' + (inner && inner.message ? inner.message : inner));
      }
    }
  }
}
fs.mkdirSync(distDir, { recursive: true });
fs.cpSync(outDir, distDir, { recursive: true, force: true });
for (const artifactName of artifactNames) {
  const copied = path.join(distDir, artifactName);
  if (!fs.existsSync(copied)) {
    console.error('[build-win] copy verification failed: ' + copied);
    process.exit(1);
  }
  console.log('[build-win] artifact: ' + copied + ' (' + fs.statSync(copied).size + ' bytes, sha256 ' + fileDigest(copied) + ')');
}
console.log('[build-win] copied artifacts to ' + distDir);
if (process.env.DECOUPLE_BUILD_NOTE !== '0') console.log('[build-win] Note: if the workspace has a restrictive integrity label and the portable exe will not start, copy it to a normal folder (e.g. Desktop) before running.');
