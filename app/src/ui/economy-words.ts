/**
 * The Treasury's pricing and pay section (Stage 8), the pure part: the
 * figures for the chosen award rule and pay rule against what happened, the
 * grid of every pair's spend, each firm's balance under the pair, the
 * estimator's line and the tier proposals. No DOM, so it runs in node.
 */
import { AWARD_RULES, AWARD_WORDS, PAY_RULES, PAY_WORDS, type AwardRuleId, type EconomyOptionsView, type PayRuleId, type RuleResult, type TierProposal } from '../../../shared/economy.js';
import type { Readout } from './os/readout-model.js';

export const ECONOMY_TITLE = 'Pricing and pay';
export const ECONOMY_READING = 'Replaying the rounds since Dec 1.';
export const ECONOMY_UNREAD = 'The engine did not answer for the replay.';
export const ECONOMY_NOTE = 'A replay of every round and payment since Dec 1, under each rule.';
/** Before the engine has put any rules in force. */
export const ECONOMY_LIVE_TODAY = "Live: today's award and today's pay.";
/** The disclosure that opens the replay under the summary line. */
export const ECONOMY_SHOW = 'Show the comparison';
export const ECONOMY_HIDE = 'Hide the comparison';
/** The two pickers' labels. */
export const AWARD_PICK = 'Award rule';
export const PAY_PICK = 'Pay rule';

/** The pay rules in the summary line's plain words, after the award rule. */
export const PAY_LIVE: Record<PayRuleId, string> = {
  today: "today's pay",
  holdback: 'a fifth of pay held for a week',
  'scaled-clawback': 'pay by cause',
  'cost-floor': 'pay with a cost floor',
  'cause-floor': 'pay by cause with a cost floor',
  mixed: 'pay by cause with a cost floor and a fifth held for a week',
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * The rules the market runs now, in one line: "Live: Markup covering
 * failures, pay by cause with a cost floor. Active since Dec 5." (local
 * date), the summary the section shows while folded. Null when the engine
 * did not say (an older engine).
 */
export function activeLine(v: Pick<EconomyOptionsView, 'active'>): string | null {
  const a = v.active;
  if (!a) return null;
  if (!a.since) return a.award === 'today' && a.pay === 'today' ? ECONOMY_LIVE_TODAY : `Live: ${AWARD_WORDS[a.award]}, ${PAY_LIVE[a.pay]}.`;
  const d = new Date(a.since);
  const when = Number.isFinite(d.getTime()) ? ` Active since ${MONTHS[d.getMonth()]} ${d.getDate()}.` : '';
  return `Live: ${AWARD_WORDS[a.award]}, ${PAY_LIVE[a.pay]}.${when}`;
}

/** A picker's option: its short name, marked when it is the rule in force. */
export function optionText(short: string, live: boolean): string {
  return live ? `${short} (live)` : short;
}

/** A rule's one line, as the sentence under its picker for the chosen rule. */
export function ruleSentence(sum: string): string {
  return sum ? `${sum[0].toUpperCase()}${sum.slice(1)}.` : '';
}

/** The short names the pickers and the grid show. */
export const AWARD_SHORT: Record<AwardRuleId, string> = {
  ledger: 'As it was',
  today: 'Today',
  'second-price': '2nd price',
  'second-price-at-cost': '2nd price at cost',
  markup: 'Markup',
  'markup-covered': 'Markup, covered',
};
export const PAY_SHORT: Record<PayRuleId, string> = {
  today: 'Today',
  holdback: 'Holdback',
  'scaled-clawback': 'By cause',
  'cost-floor': 'Cost floor',
  'cause-floor': 'Cause and floor',
  mixed: 'All three',
};

/** One line on what each rule does, shown under its picker for the chosen rule. */
export const AWARD_SUMS: Record<AwardRuleId, string> = {
  ledger: 'the winners and prices the ledger records',
  today: "today's award on the prices asked: failure cost, shading, counteroffer, record guard",
  'second-price': 'highest EV wins, paid the price that matches the runner-up, on the prices asked',
  'second-price-at-cost': 'the same, with every firm asking its expected cost',
  markup: 'each agent asks its cost times one plus a markup that falls when it loses and rises when it wins',
  'markup-covered': 'the markup rule, never below the markup at which merges pay for failures',
};
export const PAY_SUMS: Record<PayRuleId, string> = {
  today: 'half when the work ships, the rest at merge; a closed PR or revert takes the advance back',
  holdback: 'a fifth held until the merge has held a week; a revert forfeits it',
  'scaled-clawback': 'a declined PR takes back half the advance; broken work takes back everything',
  'cost-floor': 'a merge never pays less than its run cost',
  'cause-floor': 'clawback by cause and the cost floor, nothing held back',
  mixed: 'holdback, clawback by cause and the cost floor together',
};

export function result(v: EconomyOptionsView, award: AwardRuleId, pay: PayRuleId): RuleResult | null {
  return v.results.find((r) => r.award === award && r.pay === pay) ?? null;
}

const fig = (x: number): string => (Math.abs(x) >= 100 ? String(Math.round(x)) : (Math.round(x * 10) / 10).toFixed(1));
const signed = (x: number): string => (Math.abs(x) < 0.05 ? 'same' : `${x > 0 ? '+' : '-'}${fig(Math.abs(x))}`);
const pct = (a: number, b: number): string => (b > 0 ? `${Math.round((100 * a) / b)}%` : 'none');

/** The pair's figures, each with how far it moved from what happened (as it was, today's pay). */
export function economyReadouts(v: EconomyOptionsView, award: AwardRuleId, pay: PayRuleId): Array<Readout & { key: string }> {
  const r = result(v, award, pay);
  const base = result(v, 'ledger', 'today');
  if (!r || !base) return [];
  const vs = (a: number, b: number): string => (award === 'ledger' && pay === 'today' ? '' : ` (${signed(a - b)})`);
  return [
    { key: 'spend', v: fig(r.spend), k: `paid for work${vs(r.spend, base.spend)}` },
    { key: 'held', v: r.held > 0 ? fig(r.held) : '', k: 'held back, not yet due' },
    { key: 'surplus', v: fig(r.value - r.spend), k: `value kept by the city${vs(r.value - r.spend, base.value - base.spend)}` },
    { key: 'award', v: pct(r.roundsAwarded, r.rounds), k: 'of rounds awarded' },
    { key: 'iqr', v: r.lowPrices ? fig(r.lowPrices.iqr) : 'none', k: 'spread of low prices (IQR)' },
    { key: 'bad', v: String(r.badValue), k: r.badValue === 1 ? 'bad-value award' : 'bad-value awards', ...(r.badValue > 0 ? { tone: 'warn' as const } : {}) },
    { key: 'below', v: String(r.belowCost), k: 'paid below cost' },
  ];
}

/** One firm's line under the pair: its balance at the end, against what happened, its lowest, and its hours below zero. */
export interface FirmBar {
  firmId: string;
  name: string;
  end: number;
  real: number;
  low: number;
  hours: number;
  held: number;
  words: string;
}

export function firmBars(v: EconomyOptionsView, award: AwardRuleId, pay: PayRuleId): FirmBar[] {
  const r = result(v, award, pay);
  const base = result(v, 'ledger', 'today');
  if (!r || !base) return [];
  return r.firms.map((f) => {
    const real = base.firms.find((x) => x.firmId === f.firmId)?.end ?? f.end;
    const parts = [`ends at ${fig(f.end)}`];
    if (!(award === 'ledger' && pay === 'today')) parts.push(`${signed(f.end - real)} against what happened`);
    if (f.held > 0) parts.push(`${fig(f.held)} held back`);
    parts.push(f.hoursBelowZero > 0 ? `${f.hoursBelowZero} hours below zero, lowest ${fig(f.low)}` : 'never below zero');
    return { firmId: f.firmId, name: f.name, end: f.end, real, low: f.low, hours: f.hoursBelowZero, held: f.held, words: parts.join(', ') };
  });
}

/** The grid: a row per award rule, a cell per pay rule, each the spend on work and the value the city kept. */
export function economyGrid(v: EconomyOptionsView): Array<{ award: AwardRuleId; label: string; cells: Array<{ pay: PayRuleId; label: string; spend: string; kept: string; title: string }> }> {
  return AWARD_RULES.map((award) => ({
    award,
    label: AWARD_SHORT[award],
    cells: PAY_RULES.map((pay) => {
      const r = result(v, award, pay);
      return {
        pay,
        label: PAY_SHORT[pay],
        spend: r ? fig(r.spend) : '',
        kept: r ? fig(r.value - r.spend) : '',
        title: r ? `${AWARD_WORDS[award]} with ${PAY_WORDS[pay]}: paid ${fig(r.spend)} for work, the city kept ${fig(r.value - r.spend)} of value` : '',
      };
    }),
  }));
}

/** The estimator's line: its error on runs it had not seen, before and after Dec 5. */
export function estimatorLine(v: EconomyOptionsView): string {
  const e = v.estimator;
  if (!e) return '';
  return `Cost estimate on ${e.after.n} runs it had not seen: off by ${e.before.mae.toFixed(3)} before Dec 5, ${e.after.mae.toFixed(3)} now (log credits); it ran ${fig(e.before.meanBias)} credits a run dear, now ${fig(e.after.meanBias)}.`;
}

/** A tier proposal as one line of figures. */
export function proposalReadouts(p: TierProposal): Array<Readout & { key: string }> {
  return [
    { key: 'value', v: String(p.value), k: 'value now' },
    { key: 'suggested', v: p.suggested === null ? 'wait' : String(p.suggested), k: p.suggested === null ? 'too few merges' : 'lowest that clears' },
    { key: 'cost', v: p.cost ? fig(p.cost.p50) : 'none', k: 'median run cost' },
    { key: 'clearing', v: p.clearing === null ? 'none' : fig(p.clearing), k: 'clearing price' },
    { key: 'merge', v: p.mergeRate === null ? 'none' : `${Math.round(p.mergeRate * 100)}%`, k: 'merged' },
    { key: 'dismiss', v: p.dismissRate === null ? 'none' : `${Math.round(p.dismissRate * 100)}%`, k: 'dismissed' },
  ];
}
