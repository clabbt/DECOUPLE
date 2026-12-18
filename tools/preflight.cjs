#!/usr/bin/env node
'use strict';
/* DECOUPLE release preflight.
 * Runs the cheap checks that must pass before packaging, and (with --full)
 * also builds Windows artifacts and runs the desktop smoke test.
 * The override review remains a manual checklist: this script prints the
 * current overrides so that each entry can be re-evaluated after an upstream
 * dependency fix. */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const FULL = process.argv.includes('--full');
const parts = process.versions.node.split('.').map(Number);
if (parts[0] < 22 || (parts[0] === 22 && parts[1] < 12)) {
  console.error('[preflight] 需要 Node.js >= 22.12（当前 ' + process.versions.node + '）。');
  process.exit(1);
}

function run(cmd, args) {
  console.log('\n[preflight] ' + [cmd].concat(args).join(' '));
  const res = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' });
  if (res.status !== 0) {
    console.error('[preflight] FAILED: ' + cmd + ' (exit ' + res.status + ')');
    process.exit(res.status || 1);
  }
}

run(process.execPath, ['tools/build-worker.cjs', '--check']);
run('npm', ['test']);
run('pnpm', ['audit']);

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const overrides = pkg.pnpm && pkg.pnpm.overrides ? Object.keys(pkg.pnpm.overrides) : [];
console.log('\n[preflight] 当前 pnpm.overrides (' + overrides.length + '):');
for (const key of overrides) console.log('  - ' + key + ' -> ' + pkg.pnpm.overrides[key]);
console.log('[preflight] 请在每次依赖升级后复核上述条目：上游修复后应移除对应 override。');

if (FULL) {
  run('npm', ['run', 'build:win']);
  run('node', ['tests/desktop-smoke.cjs']);
  console.log('\n[preflight] 手动补充：E2E（npm run test:e2e）与导出复核（npm run test:exports）。');
}
console.log('\n[preflight] PASS');
