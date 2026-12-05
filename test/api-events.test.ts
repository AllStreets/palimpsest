import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { weekOf } from '../shared/tour.js';
import { api } from '../app/src/api.js';
import type { EngineEvent } from '../app/src/api.js';

/** Stands in for the browser's EventSource: the test opens, drops and reopens it by hand. */
class FakeEventSource {
  static last: FakeEventSource | null = null;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  private listeners = new Map<string, (msg: { data: string }) => void>();

  constructor(public url: string) {
    FakeEventSource.last = this;
  }

  addEventListener(type: string, fn: (msg: { data: string }) => void): void {
    this.listeners.set(type, fn);
  }

  close(): void {
    this.closed = true;
  }

  send(type: string, data: unknown): void {
    this.listeners.get(type)?.({ data: JSON.stringify(data) });
  }
}

const original = (globalThis as { EventSource?: unknown }).EventSource;

afterEach(() => {
  (globalThis as { EventSource?: unknown }).EventSource = original;
});

test('after the event stream drops and comes back, a reconnected event says the city and repos may be stale', () => {
  (globalThis as { EventSource?: unknown }).EventSource = FakeEventSource;
  const seen: EngineEvent[] = [];
  const close = api.events((e) => seen.push(e));
  const source = FakeEventSource.last!;

  source.onopen?.();
  assert.deepEqual(seen, [], 'the first open is not a reconnect');

  source.send('repo.connected', { repo: { fullName: 'acme/widgets' } });
  assert.equal(seen.length, 1);

  source.onerror?.();
  source.onerror?.();
  source.onopen?.();
  assert.deepEqual(seen.slice(1), [{ type: 'engine.reconnected', data: null }], 'one reconnect after the stream came back');

  source.onopen?.();
  assert.equal(seen.length, 2, 'an open with no error before it is not another reconnect');

  close();
  assert.equal(source.closed, true);
});

const MARKET_EVENTS = [
  'job.posted', 'job.proposed', 'job.changed', 'job.awarded', 'bid.placed', 'bid.satOut',
  'run.started', 'run.stage', 'run.progress', 'run.log', 'run.ended', 'inspection.done', 'site.changed',
  'floor.laid', 'floor.lit', 'floor.removed', 'floor.scarred', 'merge.detected', 'merge.reverted',
  'repo.halted', 'repo.resumed', 'firm.bankrupt', 'tower.sold', 'agent.hired', 'firm.founded', 'firm.dissolved', 'agent.retired',
  'trip.started', 'trip.ended', 'report.written',
];

test('every market event type reaches the page, and run.stage arrives with its data', () => {
  (globalThis as { EventSource?: unknown }).EventSource = FakeEventSource;
  const seen: EngineEvent[] = [];
  const close = api.events((e) => seen.push(e));
  const source = FakeEventSource.last!;
  for (const type of MARKET_EVENTS) source.send(type, { type });
  assert.deepEqual(seen.map((e) => e.type), MARKET_EVENTS);
  source.send('run.stage', { runId: 'run-1', stage: 'working' });
  assert.deepEqual(seen.at(-1), { type: 'run.stage', data: { runId: 'run-1', stage: 'working' } });
  close();
});

test('the market client calls each route with the right method, path and header', async () => {
  const calls: Array<{ method: string; path: string; header: string | null; body: string | null }> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ method: init?.method ?? 'GET', path: String(input), header: headers['x-palimpsest'] ?? null, body: (init?.body as string | undefined) ?? null });
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  try {
    await api.jobs({ status: 'open', repo: 'acme/widgets' });
    await api.job('job-1');
    await api.postJob({ repo: 'acme/widgets', title: 'T' });
    await api.withdrawJob('job-1');
    await api.repostJob('job-1');
    await api.acceptJob('job-1');
    await api.dismissJob('job-1');
    await api.resumeJob('job-1');
    await api.setJobTier('job-1', 'high');
    await api.firms();
    await api.firm('alpha');
    await api.agent('a1');
    await api.run('run-1');
    await api.runLog('run-1', 12);
    await api.runDiff('run-1');
    await api.killRun('run-1');
    await api.inspection('insp-1');
    await api.treasury();
    await api.resumeStale();
    await api.report('latest');
    await api.report('2026-11-09');
    await api.providers();
    await api.setApiKey('sk-ant-x');
    await api.removeApiKey();
    await api.quarters();
    await api.live();
    await api.resumeRepo('acme/widgets');
    await api.patchRepo('acme/widgets', { market: true, label: 'city', checks: { test: 'npm test' } });
    await api.patchSettings({ claudeConcurrency: 3, anthropicApi: { dailyUsd: 7 } });
  } finally {
    globalThis.fetch = realFetch;
  }
  const line = (c: (typeof calls)[number]) => `${c.method} ${c.path}${c.header ? ' +h' : ''}`;
  assert.deepEqual(calls.map(line), [
    'GET /api/jobs?status=open&repo=acme%2Fwidgets',
    'GET /api/jobs/job-1',
    'POST /api/jobs +h',
    'POST /api/jobs/job-1/withdraw +h',
    'POST /api/jobs/job-1/repost +h',
    'POST /api/jobs/job-1/accept +h',
    'POST /api/jobs/job-1/dismiss +h',
    'POST /api/jobs/job-1/resume +h',
    'PATCH /api/jobs/job-1 +h',
    'GET /api/firms',
    'GET /api/firms/alpha',
    'GET /api/agents/a1',
    'GET /api/runs/run-1',
    'GET /api/runs/run-1/log?since=12',
    'GET /api/runs/run-1/diff',
    'POST /api/runs/run-1/kill +h',
    'GET /api/inspections/insp-1',
    'GET /api/treasury',
    'POST /api/treasury/resume-stale +h',
    'GET /api/report/latest',
    'GET /api/report/2026-11-09',
    'GET /api/providers',
    'POST /api/providers/anthropic/key +h',
    'DELETE /api/providers/anthropic/key +h',
    'GET /api/quarters',
    'GET /api/live',
    'POST /api/repos/acme/widgets/resume +h',
    'PATCH /api/repos/acme/widgets +h',
    'PATCH /api/settings +h',
  ]);
  assert.equal(calls[8].body, JSON.stringify({ tier: 'high' }));
  assert.equal(calls[22].body, JSON.stringify({ key: 'sk-ant-x' }));
});

test('the client names the Phase 3 routes and listens for the Phase 3 events', async () => {
  const seen: Array<{ method: string; url: string; body: unknown }> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    seen.push({ method: init?.method ?? 'GET', url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response('null', { status: 200 });
  }) as typeof fetch;
  try {
    await api.audits();
    await api.audits('acme/widgets');
    await api.audit('audit-1');
    await api.startAudit('acme', 'widgets');
    await api.killAudit('audit-1');
    await api.brief();
    await api.openBrief();
    await api.briefAct('proposal:job-1', 'tier', { tier: 'high' });
    await api.milestones(true);
    await api.tour('2026-11-09');
    await api.tour();
    await api.setJobScope('job-1', { scope: ['src/**'] });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(
    seen.map((s) => `${s.method} ${s.url}`),
    [
      'GET /api/audits',
      'GET /api/audits?repo=acme%2Fwidgets',
      'GET /api/audits/audit-1',
      'POST /api/repos/acme/widgets/audit',
      'POST /api/audits/audit-1/kill',
      'GET /api/brief',
      'POST /api/brief/open',
      'POST /api/brief/items/proposal%3Ajob-1/tier',
      'GET /api/milestones?active=1',
      'GET /api/tour?week=2026-11-09',
      `GET /api/tour?week=${weekOf(Date.now()).week}`,
      'PATCH /api/jobs/job-1',
    ],
  );
  assert.deepEqual(seen[7].body, { tier: 'high' });
  assert.deepEqual(seen[11].body, { scope: ['src/**'] });

  (globalThis as { EventSource?: unknown }).EventSource = FakeEventSource;
  const got: string[] = [];
  const close = api.events((e) => got.push(e.type));
  for (const t of ['audit.started', 'audit.stage', 'audit.ended', 'brief.action', 'milestone.reached']) FakeEventSource.last!.send(t, {});
  close();
  assert.deepEqual(got, ['audit.started', 'audit.stage', 'audit.ended', 'brief.action', 'milestone.reached']);
});

test('the client names the school routes and listens for its events', async () => {
  const seen: Array<{ method: string; url: string; header: string | null; body: unknown }> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    seen.push({ method: init?.method ?? 'GET', url, header: headers['x-palimpsest'] ?? null, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response('null', { status: 200 });
  }) as typeof fetch;
  try {
    await api.school();
    await api.net('appraiser-pass');
    await api.voyage('voy-1');
    await api.graduate('grad-qwen25c7-1');
    await api.campus();
    await api.trainNow();
    await api.stopTrainNow();
    await api.downloadBase();
    await api.buildArena('tidewater/harbor-ledger', 'planted');
    await api.grant('merge:low', 'hoshi/kumo');
    await api.grant('merge:low', 'hoshi/kumo', { fromSettings: true });
    await api.decline('propose:readme-gap', 'tidewater/harbor-ledger');
    await api.revoke('merge:low', 'hoshi/kumo');
    await api.patchSettings({ school: { idleMinutes: 20 } });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(
    seen.map((s) => `${s.method} ${s.url}${s.header ? ' +h' : ''}`),
    [
      'GET /api/school',
      'GET /api/school/nets/appraiser-pass',
      'GET /api/school/voyages/voy-1',
      'GET /api/school/graduates/grad-qwen25c7-1',
      'GET /api/school/campus',
      'POST /api/school/train-now +h',
      'DELETE /api/school/train-now +h',
      'POST /api/school/download-base +h',
      'POST /api/school/arenas/tidewater/harbor-ledger +h',
      'POST /api/autonomy/merge%3Alow/hoshi/kumo/grant +h',
      'POST /api/autonomy/merge%3Alow/hoshi/kumo/grant +h',
      'POST /api/autonomy/propose%3Areadme-gap/tidewater/harbor-ledger/decline +h',
      'POST /api/autonomy/merge%3Alow/hoshi/kumo/revoke +h',
      'PATCH /api/settings +h',
    ],
  );
  assert.deepEqual(seen[8].body, { kind: 'planted' });
  assert.equal(seen[9].body, undefined);
  assert.deepEqual(seen[10].body, { fromSettings: true });
  assert.deepEqual(seen[13].body, { school: { idleMinutes: 20 } });

  (globalThis as { EventSource?: unknown }).EventSource = FakeEventSource;
  const events: EngineEvent[] = [];
  const close = api.events((e) => events.push(e));
  const source = FakeEventSource.last!;
  const SCHOOL_EVENTS = [
    'train.started', 'train.paused', 'train.ended', 'net.trained', 'net.promoted',
    'voyage.started', 'voyage.commissioned', 'voyage.generation', 'voyage.ended', 'graduate.made', 'arena.refused',
    'autonomy.asked', 'autonomy.granted', 'autonomy.declined', 'autonomy.suspended', 'autonomy.revoked', 'autonomy.acted',
  ];
  for (const type of SCHOOL_EVENTS) source.send(type, { type });
  assert.deepEqual(events.map((e) => e.type), SCHOOL_EVENTS);
  close();
});
