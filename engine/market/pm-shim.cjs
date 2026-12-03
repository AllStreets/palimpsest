'use strict';
/**
 * The package manager shim every sandboxed command finds first on its PATH
 * (`<data home>/toolchains/bin/pnpm`, `yarn`, ...; package-managers.ts).
 *
 * The node toolchain's own `pnpm` and `yarn` are corepack's shims, and
 * corepack cannot work inside the tool profile: it walks up from the working
 * directory reading every package.json, and the one in his home is denied
 * (EPERM, which corepack treats as fatal), and it downloads the manager into
 * a cache that starts empty in every run. Four Dependabot runs on Dec 3
 * ended with no change for it. The engine now installs pinned managers with
 * the host's corepack, outside the sandbox, into `<toolchains>/corepack`
 * (read only to every run), and this shim runs the right one of them
 * in-process, as corepack itself does, with no download and no walk past
 * the repo.
 *
 * Which version: the `packageManager` pin of the nearest package.json that
 * has one (exactly, else the newest provisioned of its major); for pnpm with
 * no pin, the major its nearest pnpm-lock.yaml was written by; else the
 * default. The walk up stops at the repo's root (the first folder holding
 * `.git`) and at the first folder it may not read.
 *
 * Plain CommonJS with no dependencies: the engine loads `choose` from it to
 * decide what to provision, and the sandbox runs it with node alone.
 */
const fs = require('node:fs');
const path = require('node:path');

/** The tools this shim stands in for: the manager each belongs to and its bin name in the manager's package. */
const TOOLS = {
  pnpm: { manager: 'pnpm', bin: 'pnpm' },
  pnpx: { manager: 'pnpm', bin: 'pnpx' },
  yarn: { manager: 'yarn', bin: 'yarn' },
  yarnpkg: { manager: 'yarn', bin: 'yarnpkg' },
};

/** The version each pnpm major is provisioned at, and which pnpm wrote each lockfile version. */
const PNPM_BY_MAJOR = { 7: '7.33.7', 8: '8.15.9', 9: '9.15.9', 10: '10.33.0' };
const PNPM_DEFAULT_MAJOR = 9;
const YARN_DEFAULT = '1.22.22';

/** The pnpm major that writes `lockfileVersion` (5.x: pnpm 7, 6.x: pnpm 8, 9.x: pnpm 9 and 10), or null. */
function pnpmMajorForLockfile(text) {
  const m = /^lockfileVersion:\s*['"]?(\d+)(?:\.(\d+))?/m.exec(text || '');
  if (!m) return null;
  const v = Number(m[1]);
  if (v === 5) return 7;
  if (v === 6) return 8;
  if (v >= 9) return 9;
  return null;
}

/** `pnpm@9.12.0+sha512.abc` as `{ name, version, spec }`, or null for anything else (a range, a URL). */
function parsePin(value) {
  const m = /^(pnpm|yarn|npm)@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(\+[0-9a-z]+\.[0-9a-fA-F]+)?$/.exec(typeof value === 'string' ? value.trim() : '');
  return m ? { name: m[1], version: m[2], spec: m[0] } : null;
}

/** Folders from `start` up to the repo's root (the first holding `.git`), stopping at the first one that cannot be read. */
function upward(start) {
  const out = [];
  let dir = path.resolve(start);
  for (;;) {
    out.push(dir);
    let isRoot = false;
    try {
      isRoot = fs.existsSync(path.join(dir, '.git'));
    } catch {
      break;
    }
    const up = path.dirname(dir);
    if (isRoot || up === dir) break;
    dir = up;
  }
  return out;
}

/**
 * The text of `file`, null when it is not there or is not a regular file
 * (a symlink is never followed: the engine reads the clone on the host),
 * and undefined when it may not be read (the walk stops there).
 */
function readOrNull(file) {
  try {
    if (!fs.lstatSync(file).isFile()) return null;
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    return err && (err.code === 'ENOENT' || err.code === 'ENOTDIR') ? null : undefined;
  }
}

/** What the folders above `cwd` ask for: the nearest `packageManager` pin and the nearest pnpm lockfile's major. */
function readProject(cwd) {
  let pin = null;
  let lockMajor = null;
  for (const dir of upward(cwd)) {
    if (!pin) {
      const text = readOrNull(path.join(dir, 'package.json'));
      if (text === undefined) break;
      if (text !== null) {
        try {
          const field = JSON.parse(text).packageManager;
          if (typeof field === 'string') pin = parsePin(field) || { name: field.split('@')[0], version: null, spec: field };
        } catch {
          // not JSON: the manager itself will say so
        }
      }
    }
    if (lockMajor === null) {
      const lock = readOrNull(path.join(dir, 'pnpm-lock.yaml'));
      if (lock === undefined) break;
      if (lock !== null) lockMajor = pnpmMajorForLockfile(lock.slice(0, 200));
    }
    if (pin && lockMajor !== null) break;
  }
  return { pin, lockMajor };
}

function compare(a, b) {
  const pa = a.split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  const pb = b.split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    return String(x) < String(y) ? -1 : 1;
  }
  return 0;
}

/**
 * The version of `manager` wanted for a project: `{ want, why }`, where
 * `want` is the exact version to provision and to run. `pin` and
 * `lockMajor` are what readProject found.
 */
function wanted(manager, project) {
  const pin = project.pin && project.pin.name === manager && project.pin.version ? project.pin : null;
  if (pin) return { want: pin.version, spec: pin.spec, why: 'packageManager' };
  if (manager === 'pnpm') {
    const major = project.lockMajor ?? PNPM_DEFAULT_MAJOR;
    const v = PNPM_BY_MAJOR[major] ?? PNPM_BY_MAJOR[PNPM_DEFAULT_MAJOR];
    return { want: v, spec: `pnpm@${v}`, why: project.lockMajor === null ? 'default' : 'lockfile' };
  }
  return { want: YARN_DEFAULT, spec: `yarn@${YARN_DEFAULT}`, why: 'default' };
}

/**
 * Which provisioned version to run: the wanted one when it is there, else
 * the newest of its major, else the newest there is. `available` lists the
 * versions under `<cache>/v1/<manager>`. Null when none is provisioned.
 */
function choose(manager, project, available) {
  const w = wanted(manager, project);
  const list = [...available].sort(compare);
  if (list.includes(w.want)) return { version: w.want, exact: true, why: w.why };
  const major = w.want.split('.')[0];
  const same = list.filter((v) => v.split('.')[0] === major);
  if (same.length) return { version: same[same.length - 1], exact: false, why: w.why };
  if (list.length) return { version: list[list.length - 1], exact: false, why: w.why };
  return null;
}

/**
 * The config files a manager looks for in every folder up to the root
 * (yarn 1 reads `.yarnrc` and `.npmrc` all the way up, Dec 3). The tool
 * profile denies his home, so one he keeps there (his ~/.yarnrc) fails with
 * EPERM, which the managers treat as fatal where they skip ENOENT. To a run
 * a file the sandbox hides is a file that is not there: for these names
 * alone, a read the sandbox refuses reads as missing. Nothing is read that
 * the profile denies; the managers only stop dying on it.
 */
const HIDDEN_AS_MISSING = new Set(['.yarnrc', '.yarnrc.yml', '.npmrc', 'package.json', 'pnpm-workspace.yaml']);

function asMissing(err, file) {
  if (!err || err.code !== 'EPERM' || !HIDDEN_AS_MISSING.has(path.basename(String(file)))) return err;
  const missing = new Error(`ENOENT: no such file or directory (hidden by the sandbox), open '${file}'`);
  missing.code = 'ENOENT';
  missing.errno = -2;
  missing.syscall = 'open';
  missing.path = String(file);
  return missing;
}

function hideDeniedConfig() {
  // yarn asks whether a package.json is there before it reads it: one the sandbox hides is not there either.
  const openSync = fs.openSync;
  const closeSync = fs.closeSync;
  const hidden = (file) => {
    if (!HIDDEN_AS_MISSING.has(path.basename(String(file)))) return false;
    try {
      closeSync(openSync(file, 'r'));
      return false;
    } catch (err) {
      return !!err && err.code === 'EPERM';
    }
  };
  const existsSync = fs.existsSync;
  fs.existsSync = function (file) {
    return existsSync.call(this, file) && !hidden(file);
  };
  const exists = fs.exists;
  fs.exists = function (file, done) {
    return exists.call(this, file, (there) => done(there && !hidden(file)));
  };
  const readFileSync = fs.readFileSync;
  fs.readFileSync = function (file, ...rest) {
    try {
      return readFileSync.call(this, file, ...rest);
    } catch (err) {
      throw asMissing(err, file);
    }
  };
  const readFileAsync = fs.promises.readFile;
  fs.promises.readFile = function (file, ...rest) {
    return readFileAsync.call(this, file, ...rest).catch((err) => {
      throw asMissing(err, file);
    });
  };
  const readFile = fs.readFile;
  fs.readFile = function (file, ...rest) {
    const done = rest.pop();
    if (typeof done !== 'function') return readFile.call(this, file, ...rest, done);
    return readFile.call(this, file, ...rest, (err, data) => done(err ? asMissing(err, file) : err, data));
  };
}

/**
 * The variable the engine sets on a command that must run the pnpm the repo's CI runs (refresh.ts reads it from
 * the workflows' pnpm/action-setup `version`): an exact version, taken before any pin or lockfile.
 */
const CI_PNPM_ENV = 'PALIMPSEST_PNPM_VERSION';

/** The project as read, with the CI's pnpm version standing in as its pin when one is given (and is a plain x.y.z). */
function withCiPin(manager, project, value) {
  if (manager !== 'pnpm' || typeof value !== 'string' || !/^\d+\.\d+\.\d+$/.test(value)) return project;
  return { ...project, pin: { name: 'pnpm', version: value, spec: `pnpm@${value}` } };
}

function main() {
  const tool = process.argv[2];
  const args = process.argv.slice(3);
  const t = TOOLS[tool];
  if (!t) {
    process.stderr.write(`palimpsest: no package manager named ${tool}\n`);
    process.exit(127);
  }
  const cache = path.join(__dirname, 'corepack', 'v1', t.manager);
  let available = [];
  try {
    available = fs.readdirSync(cache).filter((v) => /^\d/.test(v) && fs.existsSync(path.join(cache, v, '.corepack')));
  } catch {
    available = [];
  }
  const project = withCiPin(t.manager, readProject(process.cwd()), process.env[CI_PNPM_ENV]);
  const picked = choose(t.manager, project, available);
  if (!picked) {
    const w = wanted(t.manager, project);
    process.stderr.write(`palimpsest: ${t.manager} ${w.want} is not provisioned in this run's toolchains\n`);
    process.exit(127);
  }
  const dir = path.join(cache, picked.version);
  let bin;
  try {
    bin = JSON.parse(fs.readFileSync(path.join(dir, '.corepack'), 'utf8')).bin[t.bin];
  } catch {
    bin = undefined;
  }
  if (typeof bin !== 'string') {
    process.stderr.write(`palimpsest: ${t.manager} ${picked.version} has no ${t.bin} binary\n`);
    process.exit(127);
  }
  // corepack's own variables, so the manager does not hand over to corepack or pin itself into package.json
  process.env.COREPACK_ROOT = process.env.COREPACK_ROOT || path.join(__dirname, 'corepack');
  process.env.COREPACK_ENABLE_AUTO_PIN = '0';
  const target = path.resolve(dir, bin);
  hideDeniedConfig();
  process.argv = [process.argv[0], target, ...args];
  require('node:module').runMain(target);
}

module.exports = { choose, wanted, readProject, withCiPin, CI_PNPM_ENV, parsePin, pnpmMajorForLockfile, asMissing, PNPM_BY_MAJOR, PNPM_DEFAULT_MAJOR, YARN_DEFAULT, TOOLS };

if (require.main === module) main();
