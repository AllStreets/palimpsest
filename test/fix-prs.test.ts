/**
 * The fix PRs his maintenance sessions open outside the market (Dec 1):
 * read through a fake gh, at most one list call per repo every 10 minutes,
 * shown in the Brief under Waiting on you, moved to Handled today once
 * merged or closed, and kept out of the school's data. Temp home only; no
 * model, no real gh.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { actOn, briefData, briefItems } from '../engine/brief.js';
import { openDb } from '../engine/db.js';
import { setRunner, realRunner, type Runner } from '../engine/exec.js';
import { FIX_POLL_MS, FIX_POLL_PER_TICK, fixPRsNow, pollFixPRs, resetFixPRs } from '../engine/fix-prs.js';
import { entries, record } from '../engine/ledger.js';
import { installTreasury } from '../engine/market/treasury.js';
import { rowsFor } from '../engine/school/datasets.js';
import { briefHandled } from '../shared/brief-rules.js';
import { repoMarketDefaults } from '../shared/market-rules.js';
import { FEATURES } from '../shared/net-features.js';
import type { Repo } from '../shared/types.js';
import { checks, setUp, tearDown } from './guild-fixtures.js';

let off: () => void = () => {};
beforeEach(() => {
  setUp('fixprs');
  off = installTreasury();
  resetFixPRs();
});
afterEach(async () => {
  off();
  setRunner(realRunner);
  resetFixPRs();
  await tearDown();
});

const MIN = 60_000;

function addRepo(full: string, over: Partial<Repo> = {}): Repo {
  const repo: Repo = {
    fullName: full,
    private: false,
    defaultBranch: 'main',
    language: 'TypeScript',
    description: null,
    connected: true,
    pushMode: false,
    root: 'gothic',
    slot: 0,
    status: 'ready',
    error: null,
    connectedAt: '2026-11-01T00:00:00.000Z',
    analyzedAt: '2026-11-01T00:00:00.000Z',
    ...repoMarketDefaults(),
    market: false,
    joinedAt: '2026-11-01T00:00:00.000Z',
    checks: checks(),
    ...over,
  };
  openDb().prepare('INSERT OR REPLACE INTO repos (full_name, json) VALUES (?, ?)').run(repo.fullName, JSON.stringify(repo));
  return repo;
}

interface Row {
  number: number;
  title: string;
  headRefName: string;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  createdAt: string;
  mergedAt: string | null;
  closedAt: string | null;
}

/** A fake gh: answers `gh pr list -R <repo> ...` from `prs`, logs every call, refuses anything else. */
function fakeGh(prs: Map<string, Row[]>, fail: Set<string> = new Set()): { calls: string[][]; lists: string[] } {
  const calls: string[][] = [];
  const lists: string[] = [];
  const runner: Runner = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'gh' && args[0] === 'auth') return { stdout: '', stderr: '', code: 0 };
    if (cmd !== 'gh' || args[0] !== 'pr' || args[1] !== 'list') return { stdout: '', stderr: `refused: ${args.join(' ')}`, code: 1 };
    const repo = args[args.indexOf('-R') + 1];
    lists.push(repo);
    if (fail.has(repo)) return { stdout: '', stderr: 'HTTP 502', code: 1 };
    const rows = (prs.get(repo) ?? []).map((r) => ({ ...r, url: `https://github.com/${repo}/pull/${r.number}` }));
    return { stdout: JSON.stringify(rows), stderr: '', code: 0 };
  };
  setRunner(runner);
  return { calls, lists };
}

const at = (ms: number) => new Date(ms).toISOString();

test('two repos: an open fix PR waits on him, a merged one stands under Handled today, and the counts agree', async () => {
  const now = Date.parse('2026-12-01T15:00:00.000Z');
  addRepo('AllStreets/crucible');
  addRepo('AllStreets/SMADP');
  const prs = new Map<string, Row[]>([
    ['AllStreets/crucible', [{ number: 4, title: 'Revert the <b>pinning</b> rule', headRefName: 'fix/palimpsest-audit-crucible-pins', state: 'OPEN', createdAt: at(now - 3 * 60 * MIN), mergedAt: null, closedAt: null }]],
    [
      'AllStreets/SMADP',
      [
        { number: 37, title: 'Stop the deploy loop', headRefName: 'fix/palimpsest-deploy', state: 'MERGED', createdAt: at(now - 5 * 60 * MIN), mergedAt: at(now - 60 * MIN), closedAt: at(now - 60 * MIN) },
        // Not a maintenance fix: the search matched, the head does not.
        { number: 38, title: 'Something else', headRefName: 'feature/fix-palimpsest', state: 'OPEN', createdAt: at(now - 60 * MIN), mergedAt: null, closedAt: null },
      ],
    ],
  ]);
  const gh = fakeGh(prs);
  const ledgerBefore = entries().length;
  await pollFixPRs(now);
  assert.deepEqual(gh.lists.sort(), ['AllStreets/SMADP', 'AllStreets/crucible']);
  // Every call is a read: never a merge, a close or a comment.
  assert.ok(gh.calls.every((c) => c[0] === 'gh' && c[1] === 'pr' && c[2] === 'list'), JSON.stringify(gh.calls));
  assert.ok(gh.calls.every((c) => c.includes('head:fix/palimpsest-')), 'the list asks for the fix branches');

  const b = briefData(now);
  const open = b.sections.waiting.find((i) => i.id === 'fixpr:AllStreets/crucible#4');
  const merged = b.sections.waiting.find((i) => i.id === 'fixpr:AllStreets/SMADP#37');
  assert.ok(open, 'the open fix PR is in Waiting on you');
  assert.ok(merged, 'the merged fix PR is in Waiting on you, handled');
  assert.equal(b.sections.waiting.some((i) => i.id.includes('#38')), false, 'a branch that is not fix/palimpsest-* is left out');
  assert.equal(open.kind, 'fix');
  assert.equal(open.repo, 'AllStreets/crucible');
  assert.equal(open.title, 'Revert the <b>pinning</b> rule');
  assert.equal(open.at, at(now - 3 * 60 * MIN));
  assert.deepEqual(open.actions, ['open-pr', 'diff']);
  assert.equal(open.refs.prUrl, 'https://github.com/AllStreets/crucible/pull/4');
  assert.equal(open.refs.firmId, undefined, 'no firm');
  assert.equal(open.refs.jobId, undefined, 'no job');
  assert.deepEqual(open.figures, { kind: 'pr', pr: 4 });
  assert.equal(briefHandled(open), false);
  assert.doesNotMatch(open.text, /firm/i);
  assert.deepEqual(merged.merged, { pr: 37, at: at(now - 60 * MIN) });
  assert.equal(briefHandled(merged), true);
  assert.equal(b.counts.waiting, 1, 'only the open one waits');
  assert.match(b.lead, /^1 thing waits on you/);
  assert.equal(entries().length, ledgerBefore, 'reading them records nothing');

  // He merges #4 and closes nothing; the next read, 10 minutes on, moves it to Handled today.
  prs.set('AllStreets/crucible', [{ ...prs.get('AllStreets/crucible')![0], state: 'MERGED', mergedAt: at(now + 5 * MIN), closedAt: at(now + 5 * MIN) }]);
  await pollFixPRs(now + 2 * MIN);
  assert.equal(briefData(now + 2 * MIN).counts.waiting, 1, 'not read again within 10 minutes');
  await pollFixPRs(now + FIX_POLL_MS);
  const later = briefData(now + FIX_POLL_MS);
  const four = later.sections.waiting.find((i) => i.id === 'fixpr:AllStreets/crucible#4')!;
  assert.deepEqual(four.merged, { pr: 4, at: at(now + 5 * MIN) });
  assert.equal(later.counts.waiting, 0);

  // A closed one is handled too, and says so with `closed`.
  prs.set('AllStreets/crucible', [{ ...prs.get('AllStreets/crucible')![0], number: 5, state: 'CLOSED', mergedAt: null, closedAt: at(now + 15 * MIN) }]);
  await pollFixPRs(now + 2 * FIX_POLL_MS);
  const five = briefData(now + 2 * FIX_POLL_MS).sections.waiting.find((i) => i.id === 'fixpr:AllStreets/crucible#5')!;
  assert.deepEqual(five.closed, { pr: 5, at: at(now + 15 * MIN) });
  assert.equal(five.merged, undefined);
  assert.equal(briefHandled(five), true);
});

test('a fix PR merged or closed before the window is not news, and a disconnected or halted repo is not read', async () => {
  const now = Date.parse('2026-12-01T15:00:00.000Z');
  addRepo('AllStreets/AUSPEX');
  addRepo('AllStreets/gone', { connected: false });
  addRepo('AllStreets/stopped', { halted: { at: at(now - MIN), reason: 'Three strikes.' } });
  const prs = new Map<string, Row[]>([
    ['AllStreets/AUSPEX', [{ number: 9, title: 'Old', headRefName: 'fix/palimpsest-old', state: 'MERGED', createdAt: at(now - 72 * 60 * MIN), mergedAt: at(now - 48 * 60 * MIN), closedAt: at(now - 48 * 60 * MIN) }]],
    ['AllStreets/gone', [{ number: 1, title: 'x', headRefName: 'fix/palimpsest-x', state: 'OPEN', createdAt: at(now - MIN), mergedAt: null, closedAt: null }]],
    ['AllStreets/stopped', [{ number: 2, title: 'y', headRefName: 'fix/palimpsest-y', state: 'OPEN', createdAt: at(now - MIN), mergedAt: null, closedAt: null }]],
  ]);
  const gh = fakeGh(prs);
  await pollFixPRs(now);
  assert.deepEqual(gh.lists, ['AllStreets/AUSPEX']);
  const b = briefData(now);
  assert.equal(briefItems(b).filter((i) => i.kind === 'fix').length, 0);
});

test('the reads are rate limited: one list per repo per 10 minutes, a few repos a tick, staggered, a failure waiting its turn too', async () => {
  const t0 = Date.parse('2026-12-01T15:00:00.000Z');
  const names = ['o/a', 'o/b', 'o/c', 'o/d', 'o/e'];
  for (const n of names) addRepo(n);
  const gh = fakeGh(new Map(), new Set(['o/c']));
  const perTick: string[][] = [];
  const last = new Map<string, number>();
  // Ticks every 15 s for 25 minutes.
  for (let t = t0; t <= t0 + 25 * MIN; t += 15_000) {
    const before = gh.lists.length;
    await pollFixPRs(t);
    const read = gh.lists.slice(before);
    perTick.push(read);
    assert.ok(read.length <= FIX_POLL_PER_TICK, `at most ${FIX_POLL_PER_TICK} a tick (${read.length})`);
    for (const r of read) {
      const prev = last.get(r);
      if (prev !== undefined) assert.ok(t - prev >= FIX_POLL_MS, `${r} read again after ${(t - prev) / MIN} minutes`);
      last.set(r, t);
    }
  }
  // Staggered: the first ticks share the five repos out, two, two, then one.
  assert.deepEqual(perTick.slice(0, 4).map((r) => r.length), [2, 2, 1, 0]);
  // Every repo, the failing one too, read three times in 25 minutes (at 0, 10 and 20 minutes), no more.
  for (const n of names) assert.equal(gh.lists.filter((r) => r === n).length, 3, n);
  // gh auth status is asked only to classify the failure; nothing but reads.
  assert.ok(gh.calls.every((c) => (c[1] === 'pr' && c[2] === 'list') || c[1] === 'auth'));
});

test('a failed read keeps what the repo last held', async () => {
  const now = Date.parse('2026-12-01T15:00:00.000Z');
  addRepo('o/a');
  const fail = new Set<string>();
  fakeGh(new Map([['o/a', [{ number: 3, title: 'Fix', headRefName: 'fix/palimpsest-a', state: 'OPEN' as const, createdAt: at(now - MIN), mergedAt: null, closedAt: null }]]]), fail);
  await pollFixPRs(now);
  fail.add('o/a');
  await pollFixPRs(now + FIX_POLL_MS);
  assert.deepEqual(fixPRsNow().map((p) => p.number), [3]);
});

test('his looks at a fix PR are the only actions it offers, and the school never learns from one', async () => {
  const now = Date.parse('2026-12-01T15:00:00.000Z');
  addRepo('AllStreets/ONEXUS-Agents');
  fakeGh(new Map([['AllStreets/ONEXUS-Agents', [{ number: 380, title: 'Fix the agents', headRefName: 'fix/palimpsest-agents', state: 'OPEN' as const, createdAt: at(now - 60 * MIN), mergedAt: null, closedAt: null }]]]));
  await pollFixPRs(now);
  const id = 'fixpr:AllStreets/ONEXUS-Agents#380';
  assert.throws(() => actOn(id, 'dismiss', {}, now), /does not offer dismiss/);
  assert.throws(() => actOn(id, 'accept', {}, now), /does not offer accept/);
  const { item } = actOn(id, 'open-pr', {}, now);
  assert.equal(item.acted?.action, 'open-pr');
  assert.equal(briefHandled(item), false, 'a look settles nothing');

  // A finished brief day that showed the fix PR beside a halt: the triage rows hold the halt alone, at position 0.
  const day = '2026-11-30';
  record('brief.opened', { day, since: '2026-11-29T06:40:00.000Z', items: [id, 'halt:AllStreets/ONEXUS-Agents'], at: '2026-11-30T06:40:00.000Z' });
  record('brief.action', { day, itemId: id, kind: 'fix', action: 'open-pr', taught: false, at: '2026-11-30T06:41:00.000Z', patch: {} });
  const rows = rowsFor('triage', now);
  assert.deepEqual(rows.map((r) => r.id), [`${day}:halt:AllStreets/ONEXUS-Agents`]);
  assert.equal(rows[0].x[FEATURES.triage.indexOf('position')], 0);
});
