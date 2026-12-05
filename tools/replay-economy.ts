/**
 * Stage 8's decision package (spec 2026-12-03, sections 3.4 and 3.5; the
 * write-up is docs/superpowers/specs/2026-12-05-pricing-and-pay-options.md):
 * every award round and payment since a day, replayed under each award rule
 * crossed with each pay rule (shared/economy.ts, engine/market/economy-replay.ts),
 * read-only, deterministic.
 *
 *   node --no-warnings --import tsx tools/replay-economy.ts <snapshot.db> [--since 2026-12-01] [--json out.json] [--shared-k] [--firms]
 *
 * <snapshot.db> is a copy of the live database, taken with
 * `sqlite3 -readonly <live.db> ".backup '<snapshot.db>'"`. The tool copies it
 * into a fresh temporary home and reads the copy; it refuses the live
 * database and the real data home. `--shared-k` replays with the cost
 * estimator of before Dec 5 (one shrinkage weight for every level).
 * `--firms` prints every rule's firm balances by day.
 *
 * Per rule it prints the city's spend on work, the pay still held back, the
 * value delivered, the award rate, the IQR of winning low-tier prices,
 * bad-value awards, awards below the firm's cost, how often the estimate
 * missed, and each firm's balance at the end, its lowest, and its hours
 * below zero. Then the estimator's error held out by time, before and after
 * Dec 5's per-level weights.
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { canonical, defaultHome, isRealDataHome } from '../engine/home.js';

const args = process.argv.slice(2);
const flag = (name: string): string | null => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? null) : null);
const src = args.find((a, i) => !a.startsWith('--') && !['--since', '--json'].includes(args[i - 1] ?? ''));
const sinceArg = flag('--since') ?? '2026-12-01';
const jsonOut = flag('--json');
if (!src || !existsSync(src)) {
  console.error('usage: tools/replay-economy.ts <snapshot.db> [--since YYYY-MM-DD] [--json out.json] [--shared-k] [--firms]  (snapshot with sqlite3 -readonly <live.db> ".backup \'<snapshot.db>\'")');
  process.exit(2);
}
if (isRealDataHome(dirname(resolve(src))) || canonical(src) === canonical(join(defaultHome(), 'palimpsest.db'))) {
  console.error('refused: that is the live database. Snapshot it first with sqlite3 .backup and pass the copy.');
  process.exit(2);
}
if (jsonOut && isRealDataHome(dirname(resolve(jsonOut)))) {
  console.error('refused: the JSON goes outside the data home.');
  process.exit(2);
}
const [y, m, d] = sinceArg.split('-').map(Number);
const since = new Date(y, (m ?? 1) - 1, d ?? 1).toISOString();

const home = mkdtempSync(join(tmpdir(), 'palimpsest-replay-economy-'));
process.env.PALIMPSEST_HOME = home;
copyFileSync(src, join(home, 'palimpsest.db'));

const { economyOptions } = await import('../engine/market/economy-options.js');
const { AWARD_RULES, AWARD_WORDS, PAY_RULES, PAY_WORDS } = await import('../shared/economy.js');
const { replayBalances } = await import('../engine/market/treasury.js');
const { query } = await import('../engine/ledger.js');

const view = economyOptions(since, { shared: args.includes('--shared-k'), proposals: true });
const fmt = (x: number) => (Math.round(x * 100) / 100).toFixed(2);
const pct = (a: number, b: number) => `${b ? Math.round((100 * a) / b) : 0}%`;
const out: string[] = [];
out.push(`Economy replay since ${since} (local ${sinceArg}) to ${view.end}${args.includes('--shared-k') ? ', with the estimator of before Dec 5' : ''}`);
const base = view.results.find((r) => r.award === 'ledger' && r.pay === 'today')!;
out.push(`rounds with bids: ${base.rounds}; jobs (episodes, one per real award, plus rounds after a job's last award): ${base.jobs}`);
out.push('');
out.push('rule (award / pay)                                   spend   held   value  surplus  rounds  jobs  guess  low IQR (median)  bad  <cost  over p80');
for (const r of view.results) {
  const name = `${AWARD_WORDS[r.award]} / ${PAY_WORDS[r.pay]}`.padEnd(50);
  const lp = r.lowPrices ? `${fmt(r.lowPrices.iqr)} (${fmt(r.lowPrices.median)})` : 'n/a';
  out.push(
    `${name} ${fmt(r.spend).padStart(7)} ${fmt(r.held).padStart(6)} ${fmt(r.value).padStart(7)} ${fmt(r.value - r.spend).padStart(8)}  ${pct(r.roundsAwarded, r.rounds).padStart(6)} ${String(r.jobsAwarded).padStart(5)} ${String(r.counterfactual).padStart(6)}  ${lp.padStart(16)} ${String(r.badValue).padStart(4)} ${String(r.belowCost).padStart(6)}  ${r.estimate.overP80}/${r.estimate.n}`,
  );
}
out.push('');
out.push('spend: what the city paid firms for work (advances, pay, releases, less takebacks); held: pay held back, not yet released;');
out.push('value: V of merges that held plus p x V for work that never ran; guess: awards whose work never ran (their outcome is p, expected);');
out.push('bad: EV at or below zero at the price paid, or to a chance more than 0.2 below a rival within 1.5 EV; <cost: paid below the firm\'s expected cost.');
out.push('');
const firms = base.firms.map((f) => f.firmId);
out.push(`firm balances at the end (lowest; hours below zero):  ${base.firms.map((f) => `${f.name} started ${fmt(f.start)}`).join(', ')}`);
for (const r of view.results) {
  const name = `${AWARD_WORDS[r.award]} / ${PAY_WORDS[r.pay]}`.padEnd(50);
  out.push(`${name} ${firms.map((id) => { const f = r.firms.find((x) => x.firmId === id)!; return `${f.name.split(' ')[0]} ${fmt(f.end)} (${fmt(f.low)}; ${f.hoursBelowZero}h)${f.held ? ` +${fmt(f.held)} held` : ''}`; }).join('  ')}`);
}
if (args.includes('--firms')) {
  out.push('');
  for (const r of view.results) {
    out.push(`${AWARD_WORDS[r.award]} / ${PAY_WORDS[r.pay]}:`);
    for (const f of r.firms) out.push(`  ${f.name.padEnd(16)} ${f.days.map((x) => `${x.day.slice(5)} ${fmt(x.balance)}`).join('  ')}`);
  }
}
out.push('');
out.push('winning low-tier prices by local day, IQR (median, awards):');
for (const a of AWARD_RULES) {
  const r = view.results.find((x) => x.award === a && x.pay === 'today')!;
  out.push(`  ${AWARD_WORDS[a].padEnd(28)} ${r.lowByDay.map((x) => `${x.day.slice(5)} ${x.iqr === null ? 'n/a' : fmt(x.iqr)} (${x.median === null ? 'n/a' : fmt(x.median)}, ${x.n})`).join('  ')}`);
}
// The check: as it happened, each award paid by the pay rule it ran under (today's before Dec 5's switch), must land on the ledger's own balances.
const real = replayBalances(query({ kind: ['firm.seeded', 'firm.founded', 'credits.moved'] }));
const asRun = view.recorded ?? base;
const off = asRun.firms.filter((f) => Math.abs((real[f.firmId] ?? 0) - f.end) > 0.05);
out.push('');
out.push(`check, as it happened under the pay each award ran under against the ledger's balances: ${off.length === 0 ? 'every firm matches' : off.map((f) => `${f.name} ${fmt(f.end)} vs ${fmt(real[f.firmId] ?? 0)}`).join(', ')}`);
if (view.active?.since) out.push(`live rules since ${view.active.since}: ${AWARD_WORDS[view.active.award]} / ${PAY_WORDS[view.active.pay]}`);
if (view.estimator) {
  const e = view.estimator;
  out.push(`cost estimator held out by time (each run since ${sinceArg} from the runs before it): one weight for every level (before Dec 5) MAE ${e.before.mae} log1p, mean bias ${fmt(e.before.meanBias)} credits, 80% coverage ${fmt(e.before.coverage)} over ${e.before.n} runs; one weight per level (Dec 5) MAE ${e.after.mae}, bias ${fmt(e.after.meanBias)}, coverage ${fmt(e.after.coverage)}`);
}
if (view.proposals) {
  out.push('');
  out.push('tier proposals (spec 3.4; shown in the app only with pricing hints on):');
  for (const p of view.proposals) out.push(`  ${p.tier}: ${p.why}`);
}
console.log(out.join('\n'));
if (jsonOut) writeFileSync(jsonOut, `${JSON.stringify(view, null, 2)}\n`);
rmSync(home, { recursive: true, force: true });
