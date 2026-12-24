/**
 * Tests that cannot run inside a sandbox like the tool profile. The
 * inspection runs a repo's suite under it with IN_TOOL_SANDBOX_ENV set
 * (sandbox.ts childEnv, stage `checks`); an audit or a job runs `npm test`
 * under it with no such flag, so each need is also tried once. There macOS
 * refuses a nested sandbox-exec and the profile refuses a setuid /bin/ps (and
 * real network, which no test here needs). A test that needs one skips itself
 * there, with a reason from NEEDS in words the test check reads back
 * (checks.ts parseSandboxSkips) and names in its detail. Only a refusal
 * skips: any other failure of the probe leaves the test to run and fail.
 * Everywhere else (npm test on his Mac, CI) it runs as before.
 */
import { spawnSync } from 'node:child_process';

import { SANDBOX_REFUSAL, SANDBOX_SKIP } from '../engine/guild/checks.js';
import { IN_TOOL_SANDBOX_ENV, SANDBOX_EXEC } from '../engine/market/sandbox.js';

/** The reasons, said the same way in every file. */
export const NEEDS = {
  nestedSandbox: 'needs a nested sandbox-exec, which macOS refuses inside a sandbox',
  ps: 'reads a process with the setuid /bin/ps, which the tool profile refuses to execute',
} as const;

/** What a probe's spawnSync answers, as far as a refusal shows in it. */
export interface Probe {
  error?: Error;
  stderr?: string | null;
}

/** True when the probe was refused by a sandbox, not merely failed or missing. */
export function refused(r: Probe): boolean {
  const code = (r.error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'EPERM' || SANDBOX_REFUSAL.test(r.stderr ?? '');
}

function probe(cmd: string, args: string[]): boolean {
  return refused(spawnSync(cmd, args, { encoding: 'utf8', timeout: 10_000 }));
}

const flagged = process.env[IN_TOOL_SANDBOX_ENV] === '1';
const noNestedSandbox = flagged || probe(SANDBOX_EXEC, ['-p', '(version 1)(allow default)', '/usr/bin/true']);
const noPs = flagged || probe('/bin/ps', ['-p', String(process.pid)]);

/** True when this suite runs where a nested sandbox-exec cannot: the inspection's test check, or any tool sandbox. */
export const IN_TOOL_SANDBOX = noNestedSandbox;

/** The `skip` option of a test that cannot run in the tool sandbox: the reason there, false elsewhere. */
export function outsideToolSandbox(why: (typeof NEEDS)[keyof typeof NEEDS]): string | false {
  const cannot = why === NEEDS.ps ? noPs : noNestedSandbox;
  return cannot ? `${SANDBOX_SKIP}${why}` : false;
}
