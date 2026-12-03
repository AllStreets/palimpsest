/**
 * The provisioned package managers (engine/market/package-managers.ts and
 * pm-shim.cjs): the versions a clone needs, the host corepack call that
 * installs them (a fake runner: never the network), the shims every
 * sandboxed command finds first, and the shim itself running a stand-in
 * pnpm, outside and inside the tool profile, from below a home whose
 * package.json the profile denies (the Dec 3 failure's shape).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import type { Runner } from '../engine/exec.js';
import { corepackHome, installShims, isProvisioned, neededSpecs, provisionPackageManagers, shim, shimBin } from '../engine/market/package-managers.js';
import { childEnv, detectToolchains, wrap } from '../engine/market/sandbox.js';
import { runEcosystems } from '../shared/market-rules.js';
import { NEEDS, outsideToolSandbox } from './tool-sandbox.js';

let t: string;
beforeEach(() => {
  t = realpathSync(mkdtempSync(join(tmpdir(), 'palimpsest-pm-')));
});
afterEach(() => {
  rmSync(t, { recursive: true, force: true });
});

function write(path: string, text: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
}

/** A stand-in for a manager corepack would have installed: its `.corepack` record and a bin that prints what it was run with. */
function fakeManager(root: string, name: 'pnpm' | 'yarn', version: string): void {
  const dir = join(corepackHome(root), 'v1', name, version);
  const bins = name === 'pnpm' ? { pnpm: './bin/pnpm.cjs', pnpx: './bin/pnpx.cjs' } : { yarn: './bin/yarn.js', yarnpkg: './bin/yarn.js' };
  write(join(dir, '.corepack'), JSON.stringify({ locator: { name, reference: version }, bin: bins }));
  for (const rel of new Set(Object.values(bins))) {
    write(join(dir, rel), `console.log(JSON.stringify({ name: ${JSON.stringify(name)}, version: ${JSON.stringify(version)}, args: process.argv.slice(2), cwd: process.cwd(), main: require.main === module }));\n`);
  }
}

const LOCK9 = "lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n";
const LOCK6 = "lockfileVersion: '6.0'\n";

test('the version wanted: the packageManager pin, else the pnpm that wrote the lockfile, else the default', () => {
  const none = { pin: null, lockMajor: null };
  assert.deepEqual(shim.wanted('pnpm', none), { want: '9.15.9', spec: 'pnpm@9.15.9', why: 'default' });
  assert.deepEqual(shim.wanted('pnpm', { pin: null, lockMajor: 8 }), { want: '8.15.9', spec: 'pnpm@8.15.9', why: 'lockfile' });
  const pin = { name: 'pnpm', version: '9.12.0', spec: 'pnpm@9.12.0+sha512.abc123' };
  assert.deepEqual(shim.wanted('pnpm', { pin, lockMajor: 9 }), { want: '9.12.0', spec: 'pnpm@9.12.0+sha512.abc123', why: 'packageManager' });
  assert.equal(shim.wanted('yarn', { pin, lockMajor: 9 }).spec, 'yarn@1.22.22', 'a pnpm pin says nothing about yarn');
  assert.equal(shim.pnpmMajorForLockfile(LOCK9), 9);
  assert.equal(shim.pnpmMajorForLockfile(LOCK6), 8);
  assert.equal(shim.pnpmMajorForLockfile("lockfileVersion: 5.4\n"), 7);
  // Which provisioned version runs: exact, else the newest of the major, else the newest.
  assert.equal(shim.choose('pnpm', { pin, lockMajor: 9 }, ['9.12.0', '9.15.9'])?.version, '9.12.0');
  assert.deepEqual(shim.choose('pnpm', { pin, lockMajor: 9 }, ['8.15.9', '9.15.9', '9.2.0']), { version: '9.15.9', exact: false, why: 'packageManager' });
  assert.equal(shim.choose('pnpm', none, ['10.33.0'])?.version, '10.33.0');
  assert.equal(shim.choose('pnpm', none, []), null);
});

test('a clone needs the pnpm its lockfiles were written by and the exact version a package.json pins, and nothing for a Python repo', () => {
  const repo = join(t, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  write(join(repo, 'pyproject.toml'), '[project]\nname = "x"\n');
  assert.deepEqual(neededSpecs(repo), { specs: [], managers: [], dropped: [] });

  // ONEXUS-Agents' shape: a Python root with an Astro site in /site, pnpm-lock.yaml 9.0 and no pin.
  write(join(repo, 'site', 'package.json'), JSON.stringify({ name: 'site', dependencies: { astro: '^7.4.7' } }));
  write(join(repo, 'site', 'pnpm-lock.yaml'), LOCK9);
  assert.deepEqual(neededSpecs(repo), { specs: ['pnpm@9.15.9'], managers: ['pnpm'], dropped: [] });

  // A pinned project and a yarn one beside it; node_modules is never searched.
  write(join(repo, 'app', 'package.json'), JSON.stringify({ packageManager: 'pnpm@9.12.0+sha512.4abf725084d7' }));
  write(join(repo, 'app', 'pnpm-lock.yaml'), LOCK9);
  write(join(repo, 'web', 'package.json'), '{}');
  write(join(repo, 'web', 'yarn.lock'), '# yarn lockfile v1\n');
  write(join(repo, 'site', 'node_modules', 'x', 'pnpm-lock.yaml'), LOCK6);
  // At most two versions per clone, in the order the folders are found (root first, then by name): the rest are named, never installed.
  assert.deepEqual(neededSpecs(repo), { specs: ['pnpm@9.12.0+sha512.4abf725084d7', 'pnpm@9.15.9'], managers: ['pnpm', 'yarn'], dropped: ['yarn@1.22.22'] });
});

test("a package.json or lockfile that is a symlink is never followed: the host reads only the clone's own regular files", () => {
  const repo = join(t, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  write(join(t, 'elsewhere', 'package.json'), JSON.stringify({ packageManager: 'pnpm@8.15.9' }));
  write(join(t, 'elsewhere', 'pnpm-lock.yaml'), LOCK6);
  mkdirSync(join(repo, 'site'), { recursive: true });
  symlinkSync(join(t, 'elsewhere', 'package.json'), join(repo, 'site', 'package.json'));
  symlinkSync(join(t, 'elsewhere', 'pnpm-lock.yaml'), join(repo, 'site', 'pnpm-lock.yaml'));
  assert.deepEqual(shim.readProject(join(repo, 'site')), { pin: null, lockMajor: null });
});

test('provisioning installs what is missing with the host corepack, outside the sandbox, once, and writes the shims', async () => {
  const repo = join(t, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  write(join(repo, 'site', 'package.json'), '{}');
  write(join(repo, 'site', 'pnpm-lock.yaml'), LOCK9);
  const root = join(t, 'toolchains');
  const calls: Array<{ cmd: string; args: string[]; env?: Record<string, string>; cwd?: string }> = [];
  const runner: Runner = async (cmd, args, opts) => {
    calls.push({ cmd, args, env: opts?.env, cwd: opts?.cwd });
    for (const spec of args.slice(3)) fakeManager(root, spec.split('@')[0] as 'pnpm', spec.split('@')[1]);
    return { stdout: '', stderr: '', code: 0 };
  };
  const got = await provisionPackageManagers(repo, { root, runner, corepack: '/host/corepack.js' });
  assert.deepEqual(got, { specs: ['pnpm@9.15.9'], installed: ['pnpm@9.15.9'], skipped: [] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, process.execPath);
  assert.deepEqual(calls[0].args, ['/host/corepack.js', 'install', '-g', 'pnpm@9.15.9']);
  assert.equal(calls[0].env?.COREPACK_HOME, corepackHome(root));
  assert.equal(calls[0].env?.COREPACK_ENABLE_DOWNLOAD_PROMPT, '0');
  assert.ok(isProvisioned('pnpm@9.15.9', root));
  for (const tool of ['pnpm', 'pnpx', 'yarn', 'yarnpkg']) assert.ok(existsSync(join(shimBin(root), tool)), tool);
  assert.ok(existsSync(join(root, 'pm-shim.cjs')));

  // Already there: no second corepack call.
  assert.deepEqual(await provisionPackageManagers(repo, { root, runner, corepack: '/host/corepack.js' }), { specs: ['pnpm@9.15.9'], installed: [], skipped: [] });
  assert.equal(calls.length, 1);
});

test('a version corepack cannot install is named, and nothing is provisioned for a repo with no pnpm or yarn', async () => {
  const repo = join(t, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  write(join(repo, 'pnpm-lock.yaml'), LOCK9);
  const root = join(t, 'toolchains');
  const failing: Runner = async () => ({ stdout: '', stderr: 'Error when performing the request to https://registry.npmjs.org/pnpm/-/pnpm-9.15.9.tgz', code: 1 });
  await assert.rejects(provisionPackageManagers(repo, { root, runner: failing, corepack: '/host/corepack.js' }), /could not provide pnpm@9\.15\.9: corepack install exited 1: Error when performing the request/);
  await assert.rejects(provisionPackageManagers(repo, { root, runner: failing, corepack: null }), /could not provide pnpm@9\.15\.9: its node .* has no corepack/);

  // A version the registry does not have is the repo's own pin, not the engine's failure: skipped with a note.
  write(join(repo, 'package.json'), JSON.stringify({ packageManager: 'pnpm@999.0.0' }));
  const notes: string[] = [];
  const missing: Runner = async () => ({ stdout: '', stderr: 'Internal Error: Server answered with HTTP 404 when performing the request to https://registry.npmjs.org/pnpm/-/pnpm-999.0.0.tgz', code: 1 });
  const got = await provisionPackageManagers(repo, { root, runner: missing, corepack: '/host/corepack.js', log: (l) => notes.push(l.text) });
  assert.deepEqual(got.installed, []);
  assert.deepEqual(got.skipped.map((x) => x.spec), ['pnpm@999.0.0']);
  assert.match(got.skipped[0].why, /the registry has no such version/);
  assert.ok(notes.some((n) => /pnpm@999\.0\.0, the registry has no such version/.test(n)), notes.join('\n'));

  const py = join(t, 'py');
  mkdirSync(join(py, '.git'), { recursive: true });
  let called = false;
  const runner: Runner = async () => {
    called = true;
    return { stdout: '', stderr: '', code: 0 };
  };
  assert.deepEqual(await provisionPackageManagers(py, { root: join(t, 'other'), runner, corepack: '/host/corepack.js' }), { specs: [], installed: [], skipped: [] });
  assert.equal(called, false);
});

/** A provisioned toolchains folder with pnpm 9.15.9 and 9.12.0 and yarn 1.22.22 stand-ins, and its shims. */
function provisioned(): string {
  const root = join(t, 'data', 'toolchains');
  fakeManager(root, 'pnpm', '9.15.9');
  fakeManager(root, 'pnpm', '9.12.0');
  fakeManager(root, 'yarn', '1.22.22');
  installShims(root);
  return root;
}

function runShim(root: string, tool: string, cwd: string, args: string[], env: Record<string, string> = {}) {
  return spawnSync(join(shimBin(root), tool), args, { cwd, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', ...env } });
}

test('the shim runs the provisioned pnpm the project asks for, in-process, from a subfolder of the repo', () => {
  const root = provisioned();
  const repo = join(t, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  write(join(repo, 'site', 'package.json'), '{}');
  write(join(repo, 'site', 'pnpm-lock.yaml'), LOCK9);
  // A package.json above the repo with a pin is never read: the walk stops at the repo's root.
  write(join(t, 'package.json'), JSON.stringify({ packageManager: 'yarn@4.0.0' }));
  const r = runShim(root, 'pnpm', join(repo, 'site'), ['install', '--lockfile-only']);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout) as { name: string; version: string; args: string[]; cwd: string; main: boolean };
  assert.deepEqual([out.name, out.version, out.args, out.cwd, out.main], ['pnpm', '9.15.9', ['install', '--lockfile-only'], join(repo, 'site'), true]);

  // An exact pin runs that version; yarn runs yarn.
  write(join(repo, 'site', 'package.json'), JSON.stringify({ packageManager: 'pnpm@9.12.0+sha512.4abf' }));
  assert.equal((JSON.parse(runShim(root, 'pnpm', join(repo, 'site'), ['-v']).stdout) as { version: string }).version, '9.12.0');
  assert.equal((JSON.parse(runShim(root, 'yarn', join(repo, 'site'), []).stdout) as { name: string }).name, 'yarn');

  // A manager nobody provisioned says so, plainly, with a code a shell reads as not found.
  rmSync(join(corepackHome(root), 'v1', 'yarn'), { recursive: true });
  const missing = runShim(root, 'yarn', join(repo, 'site'), []);
  assert.equal(missing.status, 127);
  assert.match(missing.stderr, /palimpsest: yarn 1\.22\.22 is not provisioned/);
});

test("the shims come first on a run's PATH, ahead of corepack's, and corepack reads the provisioned cache", () => {
  const root = provisioned();
  const home = join(t, 'home');
  const nvm = join(home, '.nvm', 'versions', 'node', 'v22.23.0');
  mkdirSync(join(nvm, 'bin'), { recursive: true });
  writeFileSync(join(nvm, 'bin', 'node'), '');
  const toolchains = detectToolchains(home, join(nvm, 'bin', 'node'), root);
  assert.deepEqual(toolchains, [join(home, '.nvm'), root]);
  const env = childEnv(join(t, 'run'), { toolchains, proxyPort: 9, proxyToken: 't' });
  assert.equal(env.PATH.split(':')[0], shimBin(root));
  assert.equal(env.COREPACK_HOME, corepackHome(root));
  assert.equal(env.COREPACK_ENABLE_AUTO_PIN, '0');
  // Without provisioned managers nothing changes.
  const plain = childEnv(join(t, 'run'), { toolchains: [join(home, '.nvm')], proxyPort: 9, proxyToken: 't' });
  assert.ok(!('COREPACK_HOME' in plain));
  assert.notEqual(plain.PATH.split(':')[0], shimBin(root));
});

test('a dependency job opens its own ecosystem\'s registry to the run, beside the repo\'s', () => {
  const python = { install: "python3 -m venv .venv && .venv/bin/pip install -e '.[dev]'", ecosystems: ['python' as const] };
  const dep = (ecosystem: string) => ({ dependency: { ecosystem, family: 'astro', bump: 'patch' as const, prs: [], superseded: [] } });
  assert.deepEqual(runEcosystems(python, dep('npm_and_yarn')), ['python', 'npm']);
  assert.deepEqual(runEcosystems(python, dep('pip')), ['python']);
  assert.deepEqual(runEcosystems(python, dep('cargo')), ['python', 'rust']);
  assert.deepEqual(runEcosystems(python, dep('github_actions')), ['python'], 'no registry for an Actions update');
  assert.deepEqual(runEcosystems(python, { dependency: null }), ['python']);
  assert.deepEqual(runEcosystems(null, dep('gomod')), ['go']);
  // A name that is an inherited property of a plain object is no ecosystem.
  for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) assert.deepEqual(runEcosystems(python, dep(name)), ['python'], name);
});

test('under the tool profile the shim runs pnpm below a home whose package.json is denied, and the managers stay read-only', {
  skip: process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec') ? 'sandbox-exec is missing' : outsideToolSandbox(NEEDS.nestedSandbox),
}, () => {
  // His home as the profile sees it: a package.json at its top (corepack's EPERM on Dec 3), the data home inside it.
  const home = join(t, 'home');
  write(join(home, 'package.json'), JSON.stringify({ dependencies: { expo: '^55.0.12' } }));
  const data = join(home, 'Library', 'Application Support', 'Palimpsest');
  const root = join(data, 'toolchains');
  fakeManager(root, 'pnpm', '9.15.9');
  installShims(root);
  const runRoot = join(data, 'runs', 'run-1');
  for (const d of ['repo/.git', 'tmp', 'ctmp', 'home', 'cache', 'ctl']) mkdirSync(join(runRoot, d), { recursive: true });
  write(join(runRoot, 'repo', 'site', 'package.json'), '{}');
  write(join(runRoot, 'repo', 'site', 'pnpm-lock.yaml'), LOCK9);
  writeFileSync(join(runRoot, 'ctl', 'gitconfig'), '');
  const nodeDir = join(process.execPath, '..', '..');
  const toolchains = [realpathSync(nodeDir), root];
  const o = { runRoot, home, dataHome: data, enginePort: 9, proxyPort: 9, toolchains, otherPorts: [] };
  const env = childEnv(runRoot, { toolchains, proxyPort: 9, proxyToken: 't' });
  const sh = (cmd: string) => {
    const argv = wrap(['/bin/sh', '-c', cmd], 'tool', o);
    return spawnSync(argv[0], argv.slice(1), { cwd: join(runRoot, 'repo', 'site'), encoding: 'utf8', env });
  };
  // The denial the shim must live with is real.
  const denied = sh(`cat '${join(home, 'package.json')}'`);
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /Operation not permitted/);

  const r = sh('pnpm install --lockfile-only');
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout) as { version: string; args: string[] };
  assert.deepEqual([out.version, out.args], ['9.15.9', ['install', '--lockfile-only']]);

  // yarn 1 reads .yarnrc and package.json in every folder up to the root and dies on anything but ENOENT: his
  // ~/.yarnrc is hidden by the profile, and through the shim it reads as missing (its text is never read).
  write(join(home, '.yarnrc'), '--install.secret-token "his"\n');
  const yarnDir = join(corepackHome(root), 'v1', 'yarn', '1.22.22');
  write(join(yarnDir, '.corepack'), JSON.stringify({ locator: { name: 'yarn', reference: '1.22.22' }, bin: { yarn: './bin/yarn.js', yarnpkg: './bin/yarn.js' } }));
  write(
    join(yarnDir, 'bin', 'yarn.js'),
    [
      "const fs = require('fs'); const path = require('path');",
      'let d = process.cwd(); const seen = [];',
      'for (;;) {',
      "  for (const n of ['.yarnrc', 'package.json']) { const p = path.join(d, n); try { seen.push(n + ':' + fs.readFileSync(p, 'utf8').length); } catch (e) { if (e.code !== 'ENOENT') throw e; } if (fs.existsSync(p) && p.startsWith(" + JSON.stringify(home + '/') + ") && !p.startsWith(" + JSON.stringify(data) + ')) throw new Error("exists " + p); }',
      '  const up = path.dirname(d); if (up === d) break; d = up;',
      '}',
      "console.log(JSON.stringify({ ok: true, seen }));",
    ].join('\n'),
  );
  const y = sh('yarn');
  assert.equal(y.status, 0, y.stderr);
  assert.doesNotMatch(y.stdout, /his/);
  assert.equal((JSON.parse(y.stdout) as { ok: boolean }).ok, true);
  // Under the bare node toolchain the same walk dies on the denied file, as yarn did.
  const bare = sh(`node '${join(yarnDir, 'bin', 'yarn.js')}'`);
  assert.notEqual(bare.status, 0);
  assert.match(bare.stderr, /EPERM/);

  // A run can never change the managers the next run will use.
  const bin = join(shimBin(root), 'pnpm');
  const before = readFileSync(bin, 'utf8');
  const tamper = sh(`echo 'echo owned' > '${bin}'; echo x > '${join(corepackHome(root), 'v1', 'pnpm', '9.15.9', 'bin', 'pnpm.cjs')}'; mkdir '${join(root, 'new')}'`);
  assert.match(tamper.stderr, /Operation not permitted/);
  assert.equal(readFileSync(bin, 'utf8'), before);
  assert.ok(!existsSync(join(root, 'new')));
  chmodSync(bin, 0o555);
});

test("a command can ask the shim for the CI's pnpm (refresh.ts): it runs that version before any pin, and it is provisioned beside the clone's", async () => {
  const root = provisioned();
  const repo = join(t, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  write(join(repo, 'site', 'package.json'), JSON.stringify({ packageManager: 'pnpm@9.15.9' }));
  write(join(repo, 'site', 'pnpm-lock.yaml'), LOCK9);
  const r = runShim(root, 'pnpm', join(repo, 'site'), ['-v'], { [shim.CI_PNPM_ENV]: '9.12.0' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal((JSON.parse(r.stdout) as { version: string }).version, '9.12.0');
  // Anything but a plain x.y.z is ignored: the pin stands.
  assert.equal((JSON.parse(runShim(root, 'pnpm', join(repo, 'site'), ['-v'], { [shim.CI_PNPM_ENV]: 'latest' }).stdout) as { version: string }).version, '9.15.9');

  const fresh = join(t, 'toolchains-ci');
  const calls: string[][] = [];
  const runner: Runner = async (_cmd, args) => {
    calls.push(args);
    for (const spec of args.slice(3)) fakeManager(fresh, spec.split('@')[0] as 'pnpm', spec.split('@')[1]);
    return { stdout: '', stderr: '', code: 0 };
  };
  const got = await provisionPackageManagers(repo, { root: fresh, runner, corepack: '/host/corepack.js', extra: ['pnpm@9.12.3', 'npm@10.0.0', 'pnpm@latest'] });
  assert.deepEqual(got.specs, ['pnpm@9.15.9', 'pnpm@9.12.3']);
  assert.deepEqual(calls.map((a) => a[3]), ['pnpm@9.15.9', 'pnpm@9.12.3']);
});
