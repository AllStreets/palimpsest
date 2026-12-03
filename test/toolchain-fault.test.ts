/**
 * When a run that changed nothing is the engine's for failing to provide
 * the repo's own package manager (engine/market/toolchain-fault.ts), read
 * from lines as the Dec 3 ONEXUS-Agents runs logged them, and when it is
 * not.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { isCommandOutput, managerFolders, missingManager, repoManagers, toolchainFaultReason } from '../engine/market/toolchain-fault.js';
import type { RunLogLine } from '../shared/types.js';

const at = '2026-12-03T05:16:20.962Z';
const streamed = (text: string): RunLogLine => ({ at, kind: 'tool', text, data: { stream: 'stdout' } });
const result = (text: string): RunLogLine => ({ at, kind: 'tool', text, data: { id: 'toolu_01', error: false } });

/** Lines as run-34cc3dfe96b1 and run-e19107979c30 logged them. */
const COREPACK_STACK = streamed('    at async loadSpec (/Users/connorevans/.nvm/versions/node/v22.23.0/lib/node_modules/corepack/dist/lib/corepack.cjs:22689:17)');
const COREPACK_RESULT = result("stdout:\nnode:internal/fs/promises:639\n\nError: EPERM: operation not permitted, open '/Users/connorevans/package.json'\n    at async loadSpec (/Users/connorevans/.nvm/versions/node/v22.23.0/lib/node_modules/corepack/dist/lib/corepack.cjs:22689:17)\n\nexit code 0");
const COREPACK_DOWNLOAD = result('stdout:\n M package.json\n\nstderr:\nError: Error when performing the request to https://registry.npmjs.org/pnpm/latest; for troubleshooting help, see https://github.com/nodejs/corepack#troubleshooting\n\nexit code 0');
const TOOL_CALL: RunLogLine = { at, kind: 'tool', text: 'mcp__palimpsest__run {"command":"cd site && pnpm install --lockfile-only 2>&1 | tail -15 # corepack/dist/ pnpm: command not found"}', data: { id: 'toolu_02', name: 'mcp__palimpsest__run' } };
const ECHO: RunLogLine = { at, kind: 'tool', text: '$ cd site && pnpm install --lockfile-only', data: { stage: 'working', timeoutMs: 120000 } };
const SAID: RunLogLine = { at, kind: 'assistant', text: "pnpm doesn't run: it is a corepack shim (node_modules/corepack/dist/lib/corepack.cjs), pnpm: command not found" };

test('only a command\'s own output counts: never the call, the echo of the command or the agent\'s words', () => {
  assert.equal(isCommandOutput(COREPACK_STACK), true);
  assert.equal(isCommandOutput(COREPACK_RESULT), true);
  assert.equal(isCommandOutput(TOOL_CALL), false);
  assert.equal(isCommandOutput(ECHO), false);
  assert.equal(isCommandOutput(SAID), false);
});

test('corepack failing to start pnpm, in a clone that uses pnpm, is a missing pnpm', () => {
  for (const line of [COREPACK_STACK, COREPACK_RESULT, COREPACK_DOWNLOAD]) assert.equal(missingManager(line, ['pnpm']), 'pnpm', line.text.slice(0, 60));
  assert.equal(missingManager(COREPACK_STACK, ['npm', 'yarn']), 'yarn');
  // Corepack serves pnpm and yarn alone: an npm repo's run is not excused by it.
  assert.equal(missingManager(COREPACK_STACK, ['npm']), null);
  assert.equal(missingManager(COREPACK_STACK, []), null);
  for (const line of [TOOL_CALL, ECHO, SAID]) assert.equal(missingManager(line, ['pnpm']), null);
});

test("the shell's not found and the engine shim's not provisioned count for the repo's own manager only", () => {
  assert.equal(missingManager(result('stderr:\n/bin/sh: pnpm: command not found\n\nexit code 127'), ['pnpm']), 'pnpm');
  assert.equal(missingManager(streamed('zsh:1: command not found: yarn'), ['yarn']), 'yarn');
  assert.equal(missingManager(streamed('sh: 1: pnpx: not found'), ['pnpm']), 'pnpm');
  assert.equal(missingManager(streamed('palimpsest: pnpm 9.15.9 is not provisioned in this run\'s toolchains'), ['pnpm']), 'pnpm');
  // A manager the repo does not use, or a tool that is not a package manager, is never the engine's.
  assert.equal(missingManager(streamed('/bin/sh: yarn: command not found'), ['pnpm']), null);
  assert.equal(missingManager(streamed('/bin/sh: ruff: command not found'), ['pnpm']), null);
  // A real failure of a manager that did start is the agent's to handle.
  assert.equal(missingManager(result('stderr:\n ERR_PNPM_OUTDATED_LOCKFILE  Cannot install with "frozen-lockfile"\n\nexit code 1'), ['pnpm']), null);
  assert.equal(missingManager(result('stderr:\nnpm error 403 403 Forbidden - GET https://registry.npmjs.org/astro\n\nexit code 1'), ['pnpm']), null);
});

test("a clone's managers come from its lockfiles, nested ones too, never from node_modules", () => {
  const dir = mkdtempSync(join(tmpdir(), 'palimpsest-managers-'));
  try {
    writeFileSync(join(dir, 'pyproject.toml'), '');
    assert.deepEqual(repoManagers(dir), []);
    mkdirSync(join(dir, 'site', 'node_modules', 'x'), { recursive: true });
    writeFileSync(join(dir, 'site', 'node_modules', 'x', 'yarn.lock'), '');
    writeFileSync(join(dir, 'site', 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
    assert.deepEqual(repoManagers(dir), ['pnpm']);
    writeFileSync(join(dir, 'package-lock.json'), '{}');
    assert.deepEqual(repoManagers(dir), ['npm', 'pnpm']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.match(toolchainFaultReason('pnpm'), /could not provide pnpm, the repo's own package manager/);
});

test('the probe goes to the first folder holding each lockfile, root first, never through a symlinked lockfile or node_modules', () => {
  const dir = mkdtempSync(join(tmpdir(), 'palimpsest-folders-'));
  try {
    assert.deepEqual(managerFolders(dir), []);
    mkdirSync(join(dir, 'site', 'node_modules', 'x'), { recursive: true });
    writeFileSync(join(dir, 'site', 'node_modules', 'x', 'yarn.lock'), '');
    writeFileSync(join(dir, 'site', 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
    mkdirSync(join(dir, 'web'));
    symlinkSync(join(dir, 'site', 'pnpm-lock.yaml'), join(dir, 'web', 'yarn.lock'));
    assert.deepEqual(managerFolders(dir), [{ manager: 'pnpm', folder: 'site' }]);
    writeFileSync(join(dir, 'yarn.lock'), '');
    assert.deepEqual(managerFolders(dir), [{ manager: 'pnpm', folder: 'site' }, { manager: 'yarn', folder: '.' }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
