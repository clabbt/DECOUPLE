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

const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE;
delete env.ELECTRON_NO_ATTACH_CONSOLE;
env.ELECTRON_MIRROR = env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/';
env.ELECTRON_BUILDER_BINARIES_MIRROR = env.ELECTRON_BUILDER_BINARIES_MIRROR || 'https://npmmirror.com/mirrors/electron-builder-binaries/';
env.npm_config_registry = env.npm_config_registry || 'https://registry.npmmirror.com';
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

fs.rmSync(outDir, { recursive: true, force: true });
console.log('[build-win] electron-builder output -> ' + outDir);
const res = spawnSync(process.execPath, [
  cli, '--win', 'portable', '--x64', '--publish', 'never',
  '--config.directories.output=' + outDir
], { cwd: ROOT, env, stdio: 'inherit' });
if (res.status !== 0) {
  console.error('[build-win] electron-builder failed with exit code ' + res.status);
  process.exit(res.status || 1);
}

const artifactName = 'DECOUPLE-' + pkg.version + '-portable.exe';
if (!fs.existsSync(path.join(outDir, artifactName))) {
  console.error('[build-win] expected portable artifact missing: ' + path.join(outDir, artifactName));
  process.exit(1);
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
if (!fs.existsSync(path.join(distDir, artifactName))) {
  console.error('[build-win] copy verification failed: ' + path.join(distDir, artifactName));
  process.exit(1);
}
console.log('[build-win] copied artifacts to ' + distDir);
console.log('[build-win] portable: ' + path.join(distDir, artifactName));
if (process.env.DECOUPLE_BUILD_NOTE !== '0') console.log('[build-win] Note: if the workspace has a restrictive integrity label and the portable exe will not start, copy it to a normal folder (e.g. Desktop) before running.');
