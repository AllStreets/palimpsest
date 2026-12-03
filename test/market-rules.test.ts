import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  AUDIT_CAPS,
  AUDIT_ESTIMATE,
  AUDIT_LOCAL_RESULT,
  AUDIT_MAX_EVIDENCE,
  AUDIT_MAX_FINDINGS,
  AUDIT_READ_CAPS,
  AUDIT_TEXT_CAPS,
  calibrated,
  canHire,
  COUNTER_MIN_P,
  COUNTER_MIN_RECORD,
  COUNTER_MIN_RUNS,
  counterOffer,
  counterRecordOk,
  smoothedPassRate,
  CREDITS_PER_USD,
  eraForScore,
  expectedValue,
  shadeCheck,
  shadedPrice,
  SHADE_MARGIN,
  SHADE_MAX_CUT,
  SHADE_MIN_P,
  HARNESS_KEY,
  HIRE_FEE,
  isBankrupt,
  LEGAL_MOVES,
  LIGHTS_DAYS,
  localSize,
  poolOfModel,
  runsUnderWay,
  PUSH_MODE_NEEDS,
  pushModeRefusal,
  claudeReviewed,
  legalMove,
  MAX_ATTEMPTS,
  NEW_AGENT_OVERCLAIM,
  OWN_RECORD_WEIGHT,
  agentOverclaimOf,
  overclaimOf,
  proposalKey,
  QUIET_DAYS,
  reputationScore,
  roundOpen,
  REVIEWER_SHARE,
  RIBBON_DAYS,
  salePrice,
  START_BALANCE,
  TIER_LABELS,
  TIER_VALUE,
  tierFromLabels,
  todayCap,
  TOUR,
} from '../shared/market-rules.js';

test('constants', () => {
  assert.deepEqual(TIER_VALUE, { low: 20, normal: 60, high: 150 });
  assert.deepEqual(TIER_LABELS(), ['palimpsest', 'palimpsest:low', 'palimpsest:high']);
  assert.deepEqual(TIER_LABELS('city'), ['city', 'city:low', 'city:high']);
  assert.equal(NEW_AGENT_OVERCLAIM, 0.15);
  assert.equal(OWN_RECORD_WEIGHT, 3);
  assert.equal(START_BALANCE, 300);
  assert.equal(HIRE_FEE, 80);
  assert.equal(REVIEWER_SHARE, 0.05);
  assert.equal(MAX_ATTEMPTS, 2);
  assert.equal(CREDITS_PER_USD, 20);
});

test('tier from labels', () => {
  assert.equal(tierFromLabels(['palimpsest', 'palimpsest:high']), 'high');
  assert.equal(tierFromLabels(['bug']), null);
  assert.equal(tierFromLabels([]), null);
  assert.equal(tierFromLabels(['palimpsest']), 'normal');
  assert.equal(tierFromLabels(['palimpsest:low']), 'low');
  assert.equal(tierFromLabels(['palimpsest:low', 'palimpsest']), 'normal');
  assert.equal(tierFromLabels(['city:high'], 'city'), 'high');
  assert.equal(tierFromLabels(['palimpsest:high'], 'city'), null);
});

test('calibrated discounts overclaim', () => {
  assert.equal(calibrated(0.9, 0.2), 0.72);
  assert.equal(calibrated(0.5, 0), 0.5);
});

test('expected value', () => {
  assert.equal(expectedValue(0.72, 60, 30), 13.2);
  assert.ok(expectedValue(0.2, 60, 30) < 0);
});

test('overclaim of a perfect firm is 0 and of a boaster is positive', () => {
  assert.equal(overclaimOf([]), NEW_AGENT_OVERCLAIM);
  assert.equal(
    overclaimOf([
      { confidence: 1, passed: true },
      { confidence: 0, passed: false },
    ]),
    0,
  );
  // an under-promiser is clamped at 0, never rewarded with a negative overclaim
  assert.equal(overclaimOf([{ confidence: 0.2, passed: true }]), 0);
  const boast = overclaimOf([
    { confidence: 0.9, passed: false },
    { confidence: 0.9, passed: true },
  ]);
  assert.ok(boast > 0);
  assert.equal(boast, 0.4);
});

test('overclaim counts only the last 20 resolved bids', () => {
  const old = Array.from({ length: 30 }, () => ({ confidence: 1, passed: false }));
  const recent = Array.from({ length: 20 }, () => ({ confidence: 1, passed: true }));
  assert.equal(overclaimOf([...old, ...recent]), 0);
});

test('an agent’s own overclaim starts at the new agent overclaim and moves one bid at a time, with no cliff', () => {
  const fail = { confidence: 0.9, passed: false };
  assert.equal(agentOverclaimOf([]), NEW_AGENT_OVERCLAIM);
  // n failures at 0.9: (n * 0.9 + 3 * 0.15) / (n + 3).
  assert.equal(agentOverclaimOf([fail]), 0.3375);
  assert.equal(agentOverclaimOf([fail, fail]), 0.45);
  assert.equal(agentOverclaimOf([fail, fail, fail]), 0.525);
  const steps = Array.from({ length: 25 }, (_, n) => agentOverclaimOf(Array.from({ length: n }, () => fail)));
  for (let n = 1; n < 20; n++) assert.ok(steps[n] > steps[n - 1] && steps[n] - steps[n - 1] < 0.2, `step ${n} is small and upward`);
  // With a full window of its own the prior is gone.
  assert.equal(steps[20], 0.9);
  assert.equal(steps[24], 0.9);
  // A good record pulls the trim under 0.15 as gently: three merges at 0.8 give (3 * 0 + 0.45) / 6.
  assert.equal(agentOverclaimOf(Array.from({ length: 3 }, () => ({ confidence: 0.8, passed: true }))), 0.075);
  // The firm's own figure has no prior: one resolved bid is its record.
  assert.equal(overclaimOf([fail]), 0.9);
});

test('the Sparrow round of Dec 1: a new agent at 0.15 bids 25 on a 60 credit job at 0.8 and is worth 15.8', () => {
  const cal = calibrated(0.8, agentOverclaimOf([]));
  assert.equal(cal, 0.68);
  assert.equal(expectedValue(cal, TIER_VALUE.normal, 25), 15.8);
  // Charged its firm's overclaim of 0.9 instead, as before, it was worth -20.2.
  assert.equal(expectedValue(calibrated(0.8, 0.9), TIER_VALUE.normal, 25), -20.2);
});

test('reputation score weighs pass rate, calibration and durability, unknowns at half', () => {
  assert.equal(reputationScore({ passRateAll: null, brier: null, durability: null }), 0.5);
  assert.equal(reputationScore({ passRateAll: 1, brier: 0, durability: 1 }), 1);
  assert.equal(reputationScore({ passRateAll: 0.8, brier: 0.1, durability: 1 }), 0.87);
});

test('era ranges are half-open', () => {
  assert.equal(eraForScore(0, 'scifi'), 'stone');
  assert.equal(eraForScore(0.3499, 'scifi'), 'stone');
  assert.equal(eraForScore(0.35, 'scifi'), 'brick');
  assert.equal(eraForScore(0.5, 'scifi'), 'glass');
  assert.equal(eraForScore(0.65, 'scifi'), 'titanium');
  assert.equal(eraForScore(0.7999, 'scifi'), 'titanium');
  assert.equal(eraForScore(0.8, 'scifi'), 'scifi');
  assert.equal(eraForScore(1, 'scifi'), 'scifi');
});

test('era caps at capability', () => {
  assert.equal(eraForScore(0.95, 'glass'), 'glass');
  assert.equal(eraForScore(0.4, 'glass'), 'brick');
  assert.equal(eraForScore(0.9, 'titanium'), 'titanium');
});

test('bankrupt after 72 hours negative', () => {
  const since = '2026-11-01T00:00:00.000Z';
  const t0 = Date.parse(since);
  assert.equal(isBankrupt(null, t0 + 1e10), false);
  assert.equal(isBankrupt(since, t0 + 71 * 3600_000), false);
  assert.equal(isBankrupt(since, t0 + 72 * 3600_000), true);
  assert.equal(isBankrupt(since, new Date(t0 + 80 * 3600_000)), true);
});

test('sale price', () => {
  assert.equal(salePrice(10), 40);
  assert.equal(salePrice(0), 20);
});

test('canHire needs an active firm, balance over 400, more open jobs than idle agents, fewer than four towers', () => {
  assert.equal(canHire(401, 3, 1, 2, 'active'), true);
  assert.equal(canHire(400, 3, 1, 2, 'active'), false);
  assert.equal(canHire(500, 2, 2, 2, 'active'), false);
  assert.equal(canHire(500, 3, 2, 4, 'active'), false);
  assert.equal(canHire(500, 3, 2, 3, 'active'), true);
  assert.equal(canHire(900, 9, 0, 0, 'bankrupt'), false, 'only an active firm hires');
});

test('legal moves include bidding to open, awarded to failed, running to open and failed, inspecting to failed, halted to open and to waiting, proposed to open', () => {
  assert.ok(legalMove('bidding', 'open'));
  assert.ok(legalMove('awarded', 'failed'));
  assert.ok(legalMove('running', 'open'));
  assert.ok(legalMove('running', 'failed'));
  assert.ok(legalMove('inspecting', 'failed'));
  assert.ok(legalMove('halted', 'open'));
  assert.ok(legalMove('halted', 'waiting'));
  assert.ok(legalMove('proposed', 'open'));
  assert.equal(legalMove('proposed', 'bidding'), false);
  assert.equal(legalMove('open', 'merged'), false);
  assert.equal(legalMove('waiting', 'open'), false, 'a waiting PR never goes back to the board');
});

test('merged is terminal', () => {
  assert.deepEqual(LEGAL_MOVES.merged, []);
  assert.deepEqual(LEGAL_MOVES.closed, []);
  assert.deepEqual(LEGAL_MOVES.withdrawn, []);
  for (const to of Object.keys(LEGAL_MOVES) as Array<keyof typeof LEGAL_MOVES>) {
    assert.equal(legalMove('merged', to), false);
  }
});

test('push mode needs a test and a build command, and says so', () => {
  assert.equal(pushModeRefusal({ test: 'npm test', build: 'vite build' }), null);
  assert.equal(pushModeRefusal({ test: 'npm test', build: null }), PUSH_MODE_NEEDS);
  assert.equal(pushModeRefusal({ test: null, build: 'vite build' }), PUSH_MODE_NEEDS);
  assert.equal(pushModeRefusal(null), PUSH_MODE_NEEDS);
});

test('a typecheck command stands as the build for push mode; an empty one does not', () => {
  assert.equal(pushModeRefusal({ test: 'npm test', build: 'npm run typecheck' }), null);
  assert.equal(pushModeRefusal({ test: 'pytest -q', build: 'python -m compileall -q .' }), null);
  assert.equal(pushModeRefusal({ test: 'npm test', build: '' }), PUSH_MODE_NEEDS);
});

test('only a Claude model, on his plan or the API, counts as a Claude review', () => {
  assert.equal(claudeReviewed('claude:sonnet'), true);
  assert.equal(claudeReviewed('anthropic:claude-sonnet-4-5'), true);
  assert.equal(claudeReviewed('ollama:coder:7b'), false);
  assert.equal(claudeReviewed('mlx:qwen'), false);
  assert.equal(claudeReviewed(null), false);
  assert.equal(claudeReviewed(undefined), false);
});

// ---------------------------------------------------------------- Phase 3: the audit, the brief and the milestones

test('the audit, milestone and tour constants', () => {
  assert.equal(AUDIT_ESTIMATE, 20);
  assert.equal(AUDIT_MAX_FINDINGS, 60);
  assert.equal(AUDIT_MAX_EVIDENCE, 3);
  assert.deepEqual(AUDIT_TEXT_CAPS, { claim: 400, note: 300, title: 120, body: 4000 });
  assert.deepEqual(AUDIT_READ_CAPS, { claude: 200_000, local: 24_000 });
  assert.equal(AUDIT_LOCAL_RESULT, 8_000);
  assert.deepEqual(AUDIT_CAPS, { claude: { maxTurns: 60, maxMinutes: 25 }, local: { maxTurns: 40, maxMinutes: 25 } });
  assert.equal(QUIET_DAYS, 90);
  assert.equal(LIGHTS_DAYS, 7);
  assert.equal(RIBBON_DAYS, 7);
  assert.deepEqual(TOUR, { maxStops: 8, dwell: 6, glide: 4, exchange: 3, minStops: 2 });
  assert.equal(HARNESS_KEY('acme/widgets'), 'acme/widgets#harness');
});

test('proposalKey is stable across whitespace and case', () => {
  const a = proposalKey('acme/widgets', 'Supports  hot reload');
  const b = proposalKey('acme/widgets', '  supports hot\treload \n');
  const c = proposalKey('acme/widgets', 'SUPPORTS HOT RELOAD');
  assert.equal(a, b);
  assert.equal(a, c);
  assert.match(a, /^acme\/widgets#[0-9a-f]{12}$/);
  assert.notEqual(a, proposalKey('acme/widgets', 'Supports cold reload'), 'a different claim has a different key');
  assert.notEqual(a, proposalKey('acme/gadgets', 'Supports hot reload'), 'the same claim on another repo has a different key');
  // The first twelve hex digits of the sha1 of "supports hot reload": the key carries nothing of the claim itself.
  assert.equal(a, 'acme/widgets#1299ebc1ff22');
});

test('todayCap clamps and expires at midnight', () => {
  const base = { dayCapPct: 50, hardStopPct: 90 };
  assert.equal(todayCap({ ...base, todayCapPct: null }, '2026-11-11'), 50);
  assert.equal(todayCap({ ...base, todayCapPct: { day: '2026-11-10', pct: 30 } }, '2026-11-11'), 50, "yesterday's limit has expired");
  assert.equal(todayCap({ ...base, todayCapPct: { day: '2026-11-11', pct: 30 } }, '2026-11-11'), 30);
  assert.equal(todayCap({ ...base, todayCapPct: { day: '2026-11-11', pct: 2 } }, '2026-11-11'), 5, 'never under 5');
  assert.equal(todayCap({ ...base, todayCapPct: { day: '2026-11-11', pct: 99 } }, '2026-11-11'), 85, 'never nearer than 5 to the hard stop');
  assert.equal(todayCap({ ...base, todayCapPct: { day: '2026-11-11', pct: 70 } }, '2026-11-11'), 70, 'it may stand above the day cap');
});

test('localSize ranks 30b-a3b over 7b over a name without a tag', () => {
  assert.equal(localSize('qwen3-coder:30b-a3b-q4_K_M'), 30);
  assert.equal(localSize('qwen2.5-coder:7b'), 7);
  assert.equal(localSize('gpt-oss:20b'), 20);
  assert.equal(localSize('qwen3:1.7b'), 1.7);
  assert.equal(localSize('deepseek-coder:latest'), 0);
  assert.equal(localSize(''), 0);
  assert.ok(localSize('qwen3-coder:30b-a3b') > localSize('qwen2.5-coder:7b'));
  assert.ok(localSize('qwen2.5-coder:7b') > localSize('codellama'));
});

test('the deny globs and their matcher live in shared and inspect.ts re-exports them', async () => {
  const shared = await import('../shared/market-rules.js');
  const inspect = await import('../engine/guild/inspect.js');
  assert.ok(Array.isArray(shared.DENY_SCOPE) && shared.DENY_SCOPE.includes('.git/**'));
  assert.equal(shared.denied('**/.env'), '.env');
  assert.equal(shared.denied('deep/.env.local'), '.env.*');
  assert.equal(shared.denied('a/.git/HEAD'), '.git/**');
  assert.equal(shared.denied('.claude/settings.json'), '.claude/**');
  assert.equal(shared.denied('keys/id_rsa.pub'), '**/id_rsa*');
  assert.equal(shared.denied('src/env.ts'), null);
  assert.equal(shared.denied('.ENV'), '.env');
  assert.equal(shared.denied('.GitHub/workflows/a.yml'), '.github/workflows/**');
  assert.equal(shared.denied('.CLAUDE/x'), '.claude/**');
  assert.equal(shared.denied('a/.GIT/config'), '.git/**');
  assert.equal(shared.denied('certs/Server.PEM'), '**/*.pem');
  assert.equal(shared.denied('.env/x'), '.env');
  assert.equal(shared.denied('src/app.ts'), null);
  assert.equal(shared.denied('docs/env.md'), null);
  assert.ok(shared.globRegex('src/**/*.ts').test('src/a/b.ts'));
  assert.ok(!shared.globRegex('src/*.ts').test('src/a/b.ts'));
  assert.ok(shared.globRegex('{a,b}.md').test('b.md'));
  assert.equal(inspect.denied, shared.denied);
  assert.equal(inspect.globRegex, shared.globRegex);
  assert.equal(inspect.DENY_SCOPE, shared.DENY_SCOPE);
});

test('localSize reads an NxMb tag as the whole model: mixtral:8x7b ranks as 56', () => {
  // A mixture of experts loads every expert, so its name's product is its weight for the rank (ruling 5).
  assert.equal(localSize('mixtral:8x7b'), 56);
  assert.equal(localSize('mixtral:8x22b-instruct-q4_K_M'), 176);
  assert.ok(localSize('mixtral:8x7b') > localSize('qwen3-coder:30b-a3b'));
  assert.equal(localSize('qwen2.5-coder:7b'), 7, 'a plain tag is unchanged');
});

test('runs under way are the runs with no end, counted by the pool their model draws on', () => {
  assert.equal(poolOfModel('claude:sonnet'), 'claude');
  assert.equal(poolOfModel('anthropic:claude-sonnet-4-5'), 'api');
  assert.equal(poolOfModel('ollama:qwen2.5-coder:7b'), 'local');
  const jobs = [
    { id: 'j1', status: 'running' as const },
    { id: 'j2', status: 'inspecting' as const },
    { id: 'j3', status: 'awarded' as const },
    { id: 'j4', status: 'shipping' as const },
    { id: 'j5', status: 'merged' as const },
    { id: 'j6', status: 'waiting' as const },
  ];
  const runs = [
    { model: 'claude:sonnet' as const, endedAt: null, jobId: 'j1' },
    { model: 'claude:opus' as const, endedAt: null, jobId: 'j2' },
    { model: 'ollama:qwen2.5-coder:7b' as const, endedAt: null, jobId: 'j3' },
    { model: 'anthropic:claude-sonnet-4-5' as const, endedAt: null, jobId: 'j4' },
    { model: 'claude:sonnet' as const, endedAt: '2026-11-10T14:00:00.000Z', jobId: 'j5' },
    // Its PR waits on him: no end yet, but nothing works on it.
    { model: 'claude:sonnet' as const, endedAt: null, jobId: 'j6' },
    // Parked for a reviewer: its job is inspecting, but it holds no slot.
    { model: 'claude:sonnet' as const, endedAt: null, jobId: 'j2', stage: 'awaiting-reviewer' as const },
  ];
  assert.deepEqual(runsUnderWay(runs, jobs), { total: 4, claude: 2, local: 1, api: 1 });
  assert.deepEqual(runsUnderWay([], []), { total: 0, claude: 0, local: 0, api: 0 });
});

test('bid.placed outside the current round is refused: a round is open only while bidding and before its close', () => {
  const close = '2026-11-10T12:02:00.000Z';
  const at = Date.parse(close);
  assert.equal(roundOpen({ status: 'bidding', bidsCloseAt: close }, at - 1), true);
  assert.equal(roundOpen({ status: 'bidding', bidsCloseAt: close }, at), false, 'at the close the round is over');
  assert.equal(roundOpen({ status: 'bidding', bidsCloseAt: close }, at + 60_000), false);
  assert.equal(roundOpen({ status: 'awarded', bidsCloseAt: close }, at - 1), false, 'an awarded job takes no bid');
  assert.equal(roundOpen({ status: 'open', bidsCloseAt: null }, at), false);
  assert.equal(roundOpen({ status: 'bidding', bidsCloseAt: 'not a time' }, at), false);
  assert.equal(roundOpen(null, at), false);
});

test('credits are set one way on every screen: a thousands comma, whole bare, else to the cent', async () => {
  const { creditsText } = await import('../shared/market-rules.js');
  assert.equal(creditsText(2809.888), '2,809.89', 'never three places');
  assert.equal(creditsText(82.22), '82.22');
  assert.equal(creditsText(300), '300');
  assert.equal(creditsText(23.4), '23.40');
  assert.equal(creditsText(12345.6), '12,345.60');
  assert.equal(creditsText(-419.42), '−419.42', 'a true minus');
  assert.equal(creditsText(0.004), '0');
  assert.equal(creditsText(-0.001), '0', 'no minus on nothing');
  assert.equal(creditsText(59.999), '60');
  assert.equal(creditsText(-0.004), '0', 'no minus on nothing');
});

test('a non-finite credit prints as zero, never NaN or Infinity', async () => {
  const { creditsText } = await import('../shared/market-rules.js');
  assert.equal(creditsText(NaN), '0');
  assert.equal(creditsText(Infinity), '0');
  assert.equal(creditsText(-Infinity), '0');
});

test('a plan window now is one figure: the larger of the reading and the estimate, whole', async () => {
  const { windowNowPct } = await import('../shared/market-rules.js');
  assert.equal(windowNowPct({ usedPct: 44, estimatedPct: 44.6 }), 45, 'the reading plus what the city spent since');
  assert.equal(windowNowPct({ usedPct: 50, estimatedPct: 20 }), 50, 'never under the reading');
  assert.equal(windowNowPct({ usedPct: null, estimatedPct: 3.2 }), 3, 'an estimate with no reading');
  assert.equal(windowNowPct({ usedPct: null, estimatedPct: 0 }), null, 'nothing read and nothing spent');
});

test('a column of credits keeps two places, with the same comma and true minus', async () => {
  const { creditsFixed } = await import('../shared/market-rules.js');
  assert.equal(creditsFixed(300), '300.00');
  assert.equal(creditsFixed(2809.888), '2,809.89');
  assert.equal(creditsFixed(-419.42), '−419.42');
  assert.equal(creditsFixed(-0.001), '0.00');
  assert.equal(creditsFixed(59.999), '60.00');
  assert.equal(creditsFixed(-0.004), '0.00');
});

test('a non-finite column figure prints as 0.00, never NaN or Infinity', async () => {
  const { creditsFixed } = await import('../shared/market-rules.js');
  assert.equal(creditsFixed(NaN), '0.00');
  assert.equal(creditsFixed(Infinity), '0.00');
  assert.equal(creditsFixed(-Infinity), '0.00');
});

test('TIER_LABELS with custom base label', () => {
  assert.deepEqual(TIER_LABELS('city'), ['city', 'city:low', 'city:high']);
});

test('TIER_VALUE gives low < normal < high', () => {
  assert.ok(TIER_VALUE.low < TIER_VALUE.normal);
  assert.ok(TIER_VALUE.normal < TIER_VALUE.high);
});

test('a job that awards nothing cools off longer each round in a row: 10 minutes doubling, at most a day', async () => {
  const { BID_COOL_OFF, coolOffMs } = await import('../shared/market-rules.js');
  const MIN = 60_000;
  assert.equal(BID_COOL_OFF.firstMs, 10 * MIN);
  assert.equal(BID_COOL_OFF.capMs, 24 * 60 * MIN);
  assert.equal(coolOffMs(1), 10 * MIN);
  assert.equal(coolOffMs(2), 20 * MIN);
  assert.equal(coolOffMs(3), 40 * MIN);
  assert.equal(coolOffMs(8), 1280 * MIN);
  assert.equal(coolOffMs(9), 24 * 60 * MIN, 'capped at 24 hours');
  assert.equal(coolOffMs(500), 24 * 60 * MIN);
  assert.equal(coolOffMs(0), 10 * MIN, 'a round always waits at least the first step');
});

test('a firm at or below -150 credits is benched: it places no bids until it is back above -150', async () => {
  const { BENCH_AT, benched } = await import('../shared/market-rules.js');
  assert.equal(BENCH_AT, -150);
  assert.equal(benched({ balance: -150, status: 'active' }), true);
  assert.equal(benched({ balance: -400, status: 'active' }), true);
  assert.equal(benched({ balance: -149.99, status: 'active' }), false);
  assert.equal(benched({ balance: 20, status: 'active' }), false);
  assert.equal(benched({ balance: -400, status: 'bankrupt' }), false, 'a bankrupt firm is past the bench');
});

test('a benched firm is never bankrupt, and its clock stands where the bench began', async () => {
  const { isBankrupt, STIPEND } = await import('../shared/market-rules.js');
  const H = 3_600_000;
  const now = Date.parse('2026-11-19T12:00:00.000Z');
  const since = new Date(now - 100 * H).toISOString();
  assert.equal(STIPEND, 15);
  assert.equal(isBankrupt(since, now), true);
  assert.equal(isBankrupt(since, now, new Date(now - 50 * H).toISOString()), false, 'benched: the clock is paused');
  assert.equal(isBankrupt(since, now, null), true);
});

test('counterOffer: with no bid worth its price, the city offers the break-even price less the margin, and the firm takes it only at or above its expected cost', () => {
  assert.equal(COUNTER_MIN_P, 0.5);
  // job-bed23020ef82 of Dec 2: Oskar Kiln asked 45 at a calibrated 0.646 on a 60 credit job, EV -6.24.
  // 0.646 x 60 - 0.5 is 38.26, so the city offers 38 (EV 0.76); his normal runs cost 1.96, so Kiln takes it.
  assert.deepEqual(counterOffer(0.646, 60, 45, () => 1.96), { kind: 'accepted', price: 38, cost: 1.96 });
  assert.ok(expectedValue(0.646, 60, 38) >= SHADE_MARGIN);
  // Exactly at its cost it still takes it: the firm is never paid below its cost, and at cost it loses nothing.
  assert.deepEqual(counterOffer(0.646, 60, 45, () => 38), { kind: 'accepted', price: 38, cost: 38 });
  // Below its cost the firm declines, by its own number and no model call.
  assert.deepEqual(counterOffer(0.646, 60, 45, () => 38.01), { kind: 'declined', price: 38, cost: 38.01 });
  // A bid more likely to fail than pass is never offered anything (Bruno Kiln at 0.43, Sabine Okoro and Anselm Rook at 0.38); its cost is not read.
  let read = 0;
  assert.deepEqual(counterOffer(0.43, 60, 40, () => ++read), { kind: 'chance' });
  assert.deepEqual(counterOffer(0.38, 60, 35, () => ++read), { kind: 'chance' });
  assert.equal(read, 0);
  // A bid already worth its price needs no offer, and one whose break-even is under 1 gets none.
  assert.deepEqual(counterOffer(0.646, 60, 30, () => 0), { kind: 'positive' });
  assert.deepEqual(counterOffer(0.5, 2, 5, () => 0), { kind: 'hopeless' });
  // Never above what it asked: a near-miss is offered the same price shading reaches.
  assert.deepEqual(counterOffer(0.6, 20, 12, () => 0), { kind: 'accepted', price: 11, cost: 0 });
});

test('counterRecordOk: an agent with 3 or more finished runs on the tier needs a smoothed pass rate of 0.4 to be offered a price', () => {
  assert.equal(COUNTER_MIN_RUNS, 3);
  assert.equal(COUNTER_MIN_RECORD, 0.4);
  // Wren Sparrow of Dec 2: 0 merged of 3 low runs, (0 + 1) / (3 + 2) = 0.2.
  assert.equal(smoothedPassRate(0, 3), 0.2);
  assert.equal(counterRecordOk(0, 3), false);
  // Oskar Kiln: 1 of 3 normal runs is exactly 0.4, and that is enough.
  assert.equal(smoothedPassRate(1, 3), 0.4);
  assert.equal(counterRecordOk(1, 3), true);
  // Under 3 runs the record is not judged: the chance bar alone holds.
  assert.equal(counterRecordOk(0, 2), true);
  assert.equal(counterRecordOk(0, 0), true);
  // Sabine Okoro's low record, 16 of 37, is 0.436.
  assert.equal(counterRecordOk(16, 37), true);
  assert.equal(counterRecordOk(1, 5), false);
});

test('shadedPrice shades a bid just short of break-even to the largest whole price that keeps the margin, never below cost', () => {
  assert.equal(SHADE_MARGIN, 0.5);
  // The live case of Dec 1: 0.57642 x 20 = 11.53, so 11 leaves 0.53.
  assert.equal(shadedPrice(0.57642, 20, 12, 6), 11);
  assert.ok(expectedValue(0.57642, 20, 11) >= SHADE_MARGIN);
  // Below the firm's expected cost: not shaded.
  assert.equal(shadedPrice(0.57642, 20, 12, 11.5), null);
  // A bid already above zero is left alone.
  assert.equal(shadedPrice(0.57642, 20, 10, 0), null);
  // Exactly at break-even it is shaded too, since the award takes only a value above zero.
  assert.equal(shadedPrice(0.6, 20, 12, 0), 11);
  // Only near-misses: a chance under one half is not shaded (Wren of Dec 1, 15 asked at about 0.08), nor is a cut of more than a tenth.
  assert.equal(SHADE_MIN_P, 0.5);
  assert.equal(SHADE_MAX_CUT, 0.1);
  assert.equal(shadedPrice(0.0775, 20, 15, 0), null);
  assert.deepEqual(shadeCheck(0.0775, 20, 15, () => 0), { kind: 'chance', reach: 1 });
  // 0.6 x 20 - 0.5 reaches 11: from 13.75 that is a cut of 20%, refused; from 12.2 it is 9.8%, taken.
  assert.equal(shadedPrice(0.6, 20, 13.75, 0), null);
  assert.deepEqual(shadeCheck(0.6, 20, 13.75, () => 0), { kind: 'cut', reach: 11 });
  assert.equal(shadedPrice(0.6, 20, 12.2, 0), 11);
  // The cost is read last, and only when the chance and the cut allow it.
  let read = 0;
  assert.deepEqual(shadeCheck(0.6, 20, 13.75, () => ++read), { kind: 'cut', reach: 11 });
  assert.equal(read, 0);
  assert.deepEqual(shadeCheck(0.57642, 20, 12, () => 11.5), { kind: 'cost', reach: 11 });
  // It never goes under 1.
  assert.equal(shadedPrice(0.05, 20, 5, 0), null);
});

test('failureCost: a failed attempt costs the city its review, the reviewer’s pay and a share of the job for the attempt it uses (spec 3.1)', async () => {
  const { failureCost, FAILURE_ATTEMPT_SHARE, REVIEW_COST_DEFAULT } = await import('../shared/market-rules.js');
  // A quarter of the value for any attempt: on the last one, winBar's even-chance rule is the only extra guard (no double count).
  assert.equal(FAILURE_ATTEMPT_SHARE, 0.25);
  assert.equal(REVIEW_COST_DEFAULT, 1.5);
  // The Juno case of Dec 2: a low job (20) on its first attempt, a review of about 1.5: 1.5 + 1 + 5 = 7.5.
  assert.deepEqual(failureCost(20, false, 1.5), { credits: 7.5, review: 1.5, reviewerPay: 1, attempt: 5, lastAttempt: false });
  // The last attempt is charged the same quarter.
  assert.deepEqual(failureCost(60, true, 1.2), { credits: 19.2, review: 1.2, reviewerPay: 3, attempt: 15, lastAttempt: true });
  // A review cost that is not a finite, non-negative number is read as the default.
  assert.equal(failureCost(20, false, Number.NaN).review, REVIEW_COST_DEFAULT);
  assert.equal(failureCost(20, false, -3).review, REVIEW_COST_DEFAULT);
});

test('expectedValue with a failure cost: p x V - price - (1 - p) x F; the Juno round of Dec 2 goes to Sabine', () => {
  // Without F (the old rule) Juno's 1 credit at 0.5 edged Sabine's 6.5 at 0.77.
  assert.equal(expectedValue(0.5, 20, 1), 9);
  assert.equal(expectedValue(0.77, 20, 6.5), 8.9);
  // With F = 7.5: Juno 9 - 0.5 x 7.5 = 5.25, Sabine 8.9 - 0.23 x 7.5 = 7.175.
  assert.equal(expectedValue(0.5, 20, 1, 7.5), 5.25);
  assert.equal(expectedValue(0.77, 20, 6.5, 7.5), 7.175);
  // F of zero is the old rule.
  assert.equal(expectedValue(0.72, 60, 30, 0), 13.2);
});

test('shading and the counteroffer reach a price that keeps the margin after the failure cost', () => {
  // 0.6 x 20 - 0.4 x 7.5 - 0.5 = 8.5: reach 8, and the EV there is 1, at least the margin.
  assert.deepEqual(counterOffer(0.6, 20, 12, () => 0, 7.5), { kind: 'accepted', price: 8, cost: 0 });
  assert.ok(expectedValue(0.6, 20, 8, 7.5) >= SHADE_MARGIN);
  // A bid already worth its price after F needs no offer.
  assert.deepEqual(counterOffer(0.9, 20, 10, () => 0, 7.5), { kind: 'positive' });
  // Shading: 0.9 x 20 - 0.1 x 7.5 - 0.5 = 16.75; from an asked 17.5 (EV -0.25) that is a cut of 1.5, under a tenth.
  assert.deepEqual(shadeCheck(0.9, 20, 17.5, () => 5, 7.5), { kind: 'shaded', price: 16 });
  assert.equal(shadedPrice(0.9, 20, 17.5, 5, 7.5), 16);
  // Below cost it is refused, as before.
  assert.deepEqual(shadeCheck(0.9, 20, 17.5, () => 16.5, 7.5), { kind: 'cost', reach: 16 });
});

test('guardRate: the record guard starts from a prior worth 3 runs at the model’s (or parent’s) pass rate on the tier (spec 3.2)', async () => {
  const { guardRate, RECORD_PRIOR_WEIGHT } = await import('../shared/market-rules.js');
  assert.equal(RECORD_PRIOR_WEIGHT, 3);
  // No prior: the old guard, judged only from 3 runs of its own.
  assert.deepEqual(guardRate(0, 1, null), { rate: smoothedPassRate(0, 1), judged: false, ok: true });
  assert.deepEqual(guardRate(0, 3, null), { rate: 0.2, judged: true, ok: false });
  // Juno of Dec 2: 0 of 1 of his own, and qwen3 1.7B's 0 of 2 as the prior: (0 + 0 + 1) / (1 + 3 + 2), judged, under 0.4.
  assert.deepEqual(guardRate(0, 1, { merges: 0, runs: 2 }), { rate: 0.166666667, judged: true, ok: false });
  // A new Sonnet hire starts from Sonnet's 29 of 39 low runs: (0 + 3 x 0.744 + 1) / 5.
  assert.deepEqual(guardRate(0, 0, { merges: 29, runs: 39 }), { rate: 0.646153846, judged: true, ok: true });
  // A prior with no runs is no prior.
  assert.deepEqual(guardRate(0, 1, { merges: 0, runs: 0 }), guardRate(0, 1, null));
  // counterRecordOk reads the prior too.
  assert.equal(counterRecordOk(0, 1, { merges: 0, runs: 2 }), false);
  assert.equal(counterRecordOk(0, 0, { merges: 29, runs: 39 }), true);
});

test('agentOverclaimOf takes a starting overclaim: its model’s record in place of the generic 0.15', () => {
  const fail = { confidence: 0.6, passed: false };
  // No record of its own: the prior is the starting overclaim.
  assert.equal(agentOverclaimOf([], 0.6), 0.6);
  // One of its own at 0.6 with a prior of 0.3: (0.6 + 3 x 0.3) / 4.
  assert.equal(agentOverclaimOf([fail], 0.3), 0.375);
  // The default prior is still NEW_AGENT_OVERCLAIM.
  assert.equal(agentOverclaimOf([fail]), agentOverclaimOf([fail], NEW_AGENT_OVERCLAIM));
});
