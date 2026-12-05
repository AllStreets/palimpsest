/**
 * The view logic of the job, run and inspection pages (Task 37), kept free
 * of the page so the tests can read it: the run's log folded into a
 * transcript, the diff split by file, the issue body as markdown blocks,
 * the award told in prose, the ledger as dated sentences and the
 * inspection's verdict line.
 *
 * Everything a run produces (its log, its diff) and everything written on
 * GitHub is untrusted: it is cleaned and redacted here and the pages only
 * ever set it as text.
 */
import { localDay as dayOf } from '../../../shared/day.js';
import { TIER_VALUE } from '../../../shared/market-rules.js';
import type { Bid, CheckName, InspectionView, LedgerRow, RunLogLine, Tier } from '../../../shared/types.js';
import { bidOrder, cleanText, githubUrl, HIDDEN, money, pct } from './board.js';
import { clock as timeOfDay } from './time-words.js';

export interface Names {
  agent(id: string): string;
  firm(id: string): string;
}

// ---------------------------------------------------------------- untrusted text

/** Terminal escapes: colours and cursor moves (CSI), and titles and links (OSC). */
const ESCAPES = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-_]/g;
/** Control characters other than the tab and the newline. */
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;
/** The longest single log line or diff line the page holds. */
const LINE_MAX = 20_000;

/** A line from a run as text the page may hold: no escapes, no hidden or control characters, tabs and newlines kept. */
export function cleanLog(s: unknown): string {
  if (typeof s !== 'string') return '';
  const t = s.replace(ESCAPES, '').replace(/\r\n?/g, '\n').replace(CONTROL, '').replace(HIDDEN, '');
  return t.length > LINE_MAX ? `${t.slice(0, LINE_MAX)}…` : t;
}

/** A home folder on this Mac or another machine, as the start of a path. */
const HOME = /\/(?:Users|home)\/[^/\s'"`)\]]+|\/var\/root(?=\/|\b)/g;
/** Token shapes that are always secret, wherever they stand. */
const TOKENS: RegExp[] = [
  /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})/g,
  /\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\b(?:xox[abposr]-|glpat-)[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+)?/g,
];
const BEARER = /\b(Bearer)\s+[A-Za-z0-9._~+/-]{8,}=*/g;

function redactCommon(s: string): string {
  let t = s.replace(HOME, '~');
  for (const re of TOKENS) t = t.replace(re, '[redacted]');
  return t.replace(BEARER, '$1 [redacted]');
}

/**
 * A log line with this Mac's paths and anything shaped like a token taken
 * out (the engine has redacted it already; this is the page's own guard).
 * A long run of mixed letters and digits counts as a token; a bare sha does not.
 */
export function redactLog(s: string): string {
  return redactCommon(s).replace(/[A-Za-z0-9+_/]{40,}={0,2}/g, (m) => (/[A-Z]/.test(m) && /[a-z]/.test(m) && /\d/.test(m) ? '[redacted]' : m));
}

/** A diff line: homes and known token shapes only, so the code's own long names survive. */
export function redactDiff(s: string): string {
  return redactCommon(s);
}

// ---------------------------------------------------------------- the transcript

export type EntryKind = 'system' | 'engine' | 'assistant' | 'call' | 'output' | 'refused' | 'egress' | 'stderr' | 'result';

export interface Entry {
  index: number;
  kind: EntryKind;
  at: string;
  text: string;
  /** A call's results, in the order they came. */
  out: string[];
  /** A call whose result was an error. */
  failed: boolean;
  /** A refusal or a network decision: what was asked, and why it was answered as it was. */
  what?: string;
  reason?: string;
  /** A network decision: allowed, refused, or (a stage's list) neither. */
  allowed?: boolean | null;
}

export interface Change {
  added: Entry[];
  grown: Entry[];
}

/** A tool line that is a call, when it carries no data saying so. */
const CALL = /^(?:\$ |(?:run|read_file|write_file|edit_file|list_files|glob|grep|search|Read|Edit|Write|MultiEdit|Glob|Grep|LS|mcp__[\w-]+)(?:\s|$)|file (?:read|write|edit|list|search)\b)/;

function dataOf(l: RunLogLine): Record<string, unknown> {
  return l.data && typeof l.data === 'object' && !Array.isArray(l.data) ? (l.data as Record<string, unknown>) : {};
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** "what: why", "refused: why", or "what refused, why" as a refusal's two halves. */
function refusalParts(text: string, data: Record<string, unknown>): { what: string; reason: string } {
  const w = str(data.what);
  const r = str(data.reason);
  if (w !== null && r !== null) return { what: cleanLog(redactLog(w)).split('\n')[0], reason: r };
  if (/^refused:\s*/.test(text)) return { what: '', reason: text.replace(/^refused:\s*/, '') };
  const m = /^(.*?):?\s(refused\b.*)$/s.exec(text);
  if (m && m[1]) return { what: m[1], reason: m[2] };
  const at = text.indexOf(': ');
  if (at > 0) return { what: text.slice(0, at), reason: text.slice(at + 2) };
  return { what: text, reason: '' };
}

/** "allowed CONNECT host:443 (install)", "refused host:443: why", or a stage's list. */
function egressParts(text: string, data: Record<string, unknown>): { allowed: boolean | null; what: string; reason: string } {
  const host = str(data.host);
  const allowed = typeof data.allowed === 'boolean' ? data.allowed : /^allowed\b/.test(text) ? true : /^refused\b/.test(text) ? false : null;
  if (allowed === null) return { allowed, what: text, reason: '' };
  const m = /^(?:allowed|refused)\s+(?:[A-Z]+\s+)?(\S+?)(?::\s+(.*)|\s+\((.*)\))?$/.exec(text);
  const what = host !== null ? `${host}${typeof data.port === 'number' ? `:${data.port}` : ''}` : m ? m[1] : text;
  const reason = str(data.reason) || (m ? (m[2] ?? '') : '');
  return { allowed, what, reason: allowed ? (m?.[3] ?? '') : reason || (m?.[3] ?? '') };
}

/**
 * A run's log as he reads it: each tool call folded with its results,
 * refusals and network decisions as lines of their own. Lines are pushed
 * as they arrive (paged by `since`, then live); each push says which
 * entries are new and which calls grew, so the page touches only those.
 */
export class Transcript {
  readonly entries: Entry[] = [];
  /** How many log lines have been read, for the next `since`. */
  lines = 0;
  private byId = new Map<string, Entry>();
  /** The call that results without an id belong to, until something else is said. */
  private open: Entry | null = null;

  push(lines: RunLogLine[]): Change {
    const added: Entry[] = [];
    const grown = new Set<Entry>();
    for (const l of lines) {
      this.lines++;
      const data = dataOf(l);
      const text = cleanLog(redactLog(String(l.text ?? '')));
      const at = typeof l.at === 'string' ? l.at : '';
      const add = (e: Omit<Entry, 'index' | 'out' | 'failed'> & Partial<Pick<Entry, 'failed'>>): Entry => {
        const entry: Entry = { index: this.entries.length, out: [], failed: false, ...e };
        this.entries.push(entry);
        added.push(entry);
        return entry;
      };
      switch (l.kind) {
        case 'tool': {
          const id = str(data.id);
          const isCall = str(data.name) !== null || (!('stream' in data) && !(id && this.byId.has(id)) && CALL.test(text));
          if (isCall) {
            const e = add({ kind: 'call', at, text });
            if (id) this.byId.set(id, e);
            this.open = e;
            break;
          }
          const owner = (id && this.byId.get(id)) || this.open;
          if (owner) {
            owner.out.push(text);
            if (data.error === true) owner.failed = true;
            if (!added.includes(owner)) grown.add(owner);
          } else add({ kind: 'output', at, text });
          break;
        }
        case 'refused': {
          const { what, reason } = refusalParts(text, data);
          add({ kind: 'refused', at, text, what, reason: cleanLog(redactLog(reason)) });
          break;
        }
        case 'egress': {
          const { allowed, what, reason } = egressParts(text, data);
          add({ kind: 'egress', at, text, allowed, what, reason: cleanLog(redactLog(reason)) });
          break;
        }
        case 'assistant':
        case 'result':
          this.open = null;
          add({ kind: l.kind, at, text });
          break;
        case 'stderr':
        case 'system':
        case 'engine':
          add({ kind: l.kind, at, text });
          break;
        default:
          add({ kind: 'engine', at, text });
      }
    }
    return { added, grown: [...grown] };
  }

  /** What the transcript holds so far, counted. */
  counts(): { calls: number; refused: number; stderr: number } {
    let calls = 0;
    let refused = 0;
    let stderr = 0;
    for (const e of this.entries) {
      if (e.kind === 'call') calls++;
      else if (e.kind === 'refused' || (e.kind === 'egress' && e.allowed === false)) refused++;
      else if (e.kind === 'stderr') stderr++;
    }
    return { calls, refused, stderr };
  }
}

// ---------------------------------------------------------------- the diff

export interface DiffLine {
  kind: 'hunk' | 'same' | 'add' | 'del' | 'note';
  text: string;
  /** The line's number before (same, del) and after (same, add). */
  a?: number;
  b?: number;
}

export interface DiffFile {
  path: string;
  /** The old path of a renamed file. */
  from: string | null;
  added: number;
  removed: number;
  binary: boolean;
  lines: DiffLine[];
}

const unquote = (p: string): string => p.replace(/^"(.*)"$/, '$1');
const side = (p: string): string => unquote(p).replace(/^[ab]\//, '');

/** A unified patch as files, each with its hunks and its added and removed counts. */
export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let f = null as DiffFile | null;
  let a = 0;
  let b = 0;
  const start = (path: string, from: string | null): DiffFile => {
    const next: DiffFile = { path, from, added: 0, removed: 0, binary: false, lines: [] };
    files.push(next);
    return next;
  };
  for (const raw of text.split('\n')) {
    const line = redactDiff(cleanLog(raw));
    const git = /^diff --git (\S+|"[^"]*") (\S+|"[^"]*")$/.exec(line);
    if (git) {
      const x = side(git[1]);
      const y = side(git[2]);
      f = start(y, x !== y ? x : null);
      continue;
    }
    if (line.startsWith('--- ') && (!f || f.lines.length > 0)) {
      const p = line.slice(4).trim();
      f = start(p === '/dev/null' ? '' : side(p), null);
      continue;
    }
    if (!f) continue;
    const cur: DiffFile = f;
    if (line.startsWith('+++ ') && cur.lines.length === 0) {
      const p = line.slice(4).trim();
      if (p !== '/dev/null') cur.path = side(p);
      continue;
    }
    if (line.startsWith('--- ') && cur.lines.length === 0) {
      if (!cur.path) cur.path = side(line.slice(4).trim());
      continue;
    }
    if (/^Binary files .* differ$/.test(line)) {
      cur.binary = true;
      continue;
    }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      a = Number(hunk[1]);
      b = Number(hunk[2]);
      cur.lines.push({ kind: 'hunk', text: line });
      continue;
    }
    if (cur.lines.length === 0) continue; // the header: index, modes, similarity, renames
    if (line.startsWith('+')) {
      cur.lines.push({ kind: 'add', text: line.slice(1), b: b++ });
      cur.added++;
    } else if (line.startsWith('-')) {
      cur.lines.push({ kind: 'del', text: line.slice(1), a: a++ });
      cur.removed++;
    } else if (line.startsWith(' ')) {
      cur.lines.push({ kind: 'same', text: line.slice(1), a: a++, b: b++ });
    } else if (line.startsWith('\\')) {
      cur.lines.push({ kind: 'note', text: line.slice(1).trim() });
    }
  }
  return files.filter((x) => x.path || x.from);
}

/** `total` rows as half-open blocks of at most `size`, for a view that fills and empties a block at a time. */
export function blockRanges(total: number, size: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let from = 0; from < total; from += size) out.push([from, Math.min(total, from + size)]);
  return out;
}

/**
 * The text of rows `from` to `to`, a line per row, as an emptied block keeps
 * it: hidden until found, so a search in the page reaches a row that is not
 * drawn, and the block is drawn when the search lands on it.
 */
export function blockText(lines: DiffFile['lines'], from: number, to: number): string {
  return lines
    .slice(from, to)
    .map((l) => l.text)
    .join('\n');
}

/** What the credits figure means, said on the run page under the figures: so far, against the bid when there is one. */
export function creditsNote(spent: number, price: number | null): string {
  if (price === null) return 'What the work has cost so far.';
  return spent > price ? 'Over its bid: the firm pays the difference from its own books.' : 'What the work has cost so far. The firm is paid its price only if the change merges.';
}

// ---------------------------------------------------------------- the issue as markdown

export type InlineKind = 'text' | 'em' | 'strong' | 'code' | 'link';
export interface Inline {
  kind: InlineKind;
  text: string;
  /** A link's address: https on github.com only. */
  href?: string;
}

export type Block =
  | { kind: 'para'; inline: Inline[] }
  | { kind: 'heading'; level: number; inline: Inline[] }
  | { kind: 'list'; ordered: boolean; items: Inline[][] }
  | { kind: 'code'; text: string }
  | { kind: 'quote'; inline: Inline[] };

const SCOPE_HEADING = /^\s*(?:#{1,6}\s*scope\s*:?|scope\s*:)\s*(.*)$/i;
const BULLET = /^\s*(?:[-*+]|\d+[.)])\s+/;
const CHECKBOX = /^\s*[-*+]\s+\[[ xX]\]\s+/;
const BODY_MAX = 20_000;

/** Folds whitespace and takes out what hides or reorders text, without a length cap. */
function plain(s: string): string {
  return s.replace(HIDDEN, '').replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ').replace(/\s+/g, ' ');
}

/** Inline markdown: code, strong, emphasis and links; a link off GitHub keeps only its words. */
export function inline(src: string): Inline[] {
  const out: Inline[] = [];
  const push = (kind: InlineKind, text: string, href?: string) => {
    if (!text) return;
    const last = out.at(-1);
    if (kind === 'text' && last?.kind === 'text') last.text += text;
    else out.push(href ? { kind, text, href } : { kind, text });
  };
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|(?<![\w])_([^_\s][^_]*)_(?![\w])|!\[([^\]]*)\]\(([^)\s]*)[^)]*\)|\[([^\]]+)\]\(([^)\s]*)[^)]*\)/g;
  let at = 0;
  let m: RegExpExecArray | null;
  const s = plain(src);
  while ((m = re.exec(s))) {
    push('text', s.slice(at, m.index));
    if (m[1] !== undefined) push('code', m[1]);
    else if (m[2] !== undefined || m[3] !== undefined) push('strong', m[2] ?? m[3]);
    else if (m[4] !== undefined || m[5] !== undefined) push('em', m[4] ?? m[5]);
    else if (m[6] !== undefined) push('text', m[6]);
    else {
      const href = githubUrl(m[9]);
      if (href) push('link', m[8], href);
      else push('text', m[8]);
    }
    at = m.index + m[0].length;
  }
  push('text', s.slice(at));
  // Trim the run's outer whitespace.
  if (out[0]?.kind === 'text') out[0].text = out[0].text.replace(/^\s+/, '');
  const last = out.at(-1);
  if (last?.kind === 'text') last.text = last.text.replace(/\s+$/, '');
  return out.filter((x) => x.text !== '');
}

/** The body's lines without its scope section and its checklist, which the page shows on their own. */
function withoutScopeAndChecklist(lines: string[]): string[] {
  const out: string[] = [];
  let inScope = false;
  let seenItem = false;
  for (const line of lines) {
    if (CHECKBOX.test(line)) {
      inScope = false;
      continue;
    }
    if (SCOPE_HEADING.test(line)) {
      inScope = true;
      seenItem = !!SCOPE_HEADING.exec(line)![1].trim();
      continue;
    }
    if (inScope) {
      if (!line.trim()) {
        if (seenItem) inScope = false;
        continue;
      }
      if (/^\s*#/.test(line) || !BULLET.test(line)) inScope = false;
      else {
        seenItem = true;
        continue;
      }
    }
    out.push(line);
  }
  return out;
}

/**
 * An issue body (untrusted, from GitHub) as blocks of markdown the page
 * builds with text nodes only: comments and tags are dropped, and the
 * scope and the checklist are left to their own sections.
 */
export function issueBlocks(body: unknown): Block[] {
  if (typeof body !== 'string' || !body.trim()) return [];
  const src = body.slice(0, BODY_MAX).replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(/\r\n?/g, '\n');
  const lines = withoutScopeAndChecklist(src.split('\n'));
  const blocks: Block[] = [];
  let i = 0;
  const strip = (s: string) => s.replace(/<[^>]*>/g, ' ');
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(cleanLog(lines[i++]));
      i++;
      blocks.push({ kind: 'code', text: body.join('\n') });
      continue;
    }
    const h = /^\s*(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      const inl = inline(strip(h[2]));
      if (inl.length) blocks.push({ kind: 'heading', level: h[1].length, inline: inl });
      i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const q: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ''));
      const inl = inline(strip(q.join(' ')));
      if (inl.length) blocks.push({ kind: 'quote', inline: inl });
      continue;
    }
    if (BULLET.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items: Inline[][] = [];
      while (i < lines.length && lines[i].trim()) {
        if (BULLET.test(lines[i])) items.push(inline(strip(lines[i].replace(BULLET, ''))));
        else if (items.length) items[items.length - 1].push(...inline(` ${strip(lines[i])}`));
        i++;
      }
      const kept = items.filter((x) => x.length);
      if (kept.length) blocks.push({ kind: 'list', ordered, items: kept });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !BULLET.test(lines[i]) && !/^\s*(#{1,6}\s|>|```|~~~)/.test(lines[i])) para.push(lines[i++]);
    const inl = inline(strip(para.join(' ')));
    if (inl.length) blocks.push({ kind: 'para', inline: inl });
  }
  return blocks;
}

/** The checklist items of an issue body with whether each is ticked there, matched to the job's acceptance. */
export function acceptanceTicks(body: unknown, acceptance: string[]): Array<{ text: string; ticked: boolean }> {
  const ticked = new Set<string>();
  if (typeof body === 'string') {
    for (const l of body.split(/\r?\n/)) {
      const m = /^\s*[-*+]\s+\[[xX]\]\s+(.+?)\s*$/.exec(l);
      if (m) ticked.add(m[1]);
    }
  }
  return acceptance.map((a) => ({ text: cleanText(a, 400), ticked: ticked.has(a) }));
}

// ---------------------------------------------------------------- the award

export interface Round {
  number: number;
  at: string;
  /** Every bid the round considered, in the award's order. */
  bids: Bid[];
  chosen: Bid | null;
  satOut: Array<{ agentId: string; firmId: string | null; reason: string }>;
  prose: string;
}

/** A chance as the award states it: two places at most, trailing zeros dropped. */

function isBid(x: unknown): x is Bid {
  const b = x as Bid;
  return !!b && typeof b === 'object' && typeof b.id === 'string' && typeof b.firmId === 'string' && typeof b.price === 'number' && typeof b.ev === 'number';
}

/**
 * Each bidding round the job went through, from its ledger: the bids it
 * weighed, who sat out, and the award in a sentence a newcomer can follow.
 */
export function awardRounds(ledger: LedgerRow[], names: Names, value: number, underWay = true): Round[] {
  const rounds: Round[] = [];
  let since: Bid[] = [];
  const awards = ledger.filter((r) => r.kind === 'job.awarded');
  for (const row of ledger) {
    if (row.kind === 'bid.placed') {
      const b = (row.data as { bid?: unknown })?.bid;
      if (isBid(b)) since.push(b);
      continue;
    }
    if (row.kind !== 'job.awarded') continue;
    const d = (row.data ?? {}) as { considered?: unknown; chosen?: unknown; satOut?: unknown; tier?: unknown };
    const considered = Array.isArray(d.considered) ? d.considered.filter(isBid) : since;
    const bids = bidOrder(considered.length ? considered : since);
    const chosen = isBid(d.chosen) ? d.chosen : null;
    const satOut = Array.isArray(d.satOut)
      ? (d.satOut as Array<Record<string, unknown>>).map((s) => ({
          agentId: String(s.agentId ?? ''),
          firmId: typeof s.firmId === 'string' ? s.firmId : null,
          reason: cleanText(s.reason, 240),
        }))
      : [];
    const worth = typeof d.tier === 'string' && d.tier in TIER_VALUE ? TIER_VALUE[d.tier as Tier] : value;
    const last = underWay && row === awards.at(-1);
    rounds.push({ number: rounds.length + 1, at: row.at, bids, chosen, satOut, prose: awardProse(chosen, bids, names, worth, last) });
    since = [];
  }
  return rounds;
}

/**
 * The award as prose a first-timer can follow (audit 2026-11-17): who won at what price, what the expected
 * value is made of, who does the work, and why the next best lost, a cheaper bid included.
 */
function awardProse(chosen: Bid | null, bids: Bid[], names: Names, worth: number, current: boolean): string {
  if (!chosen) return bids.length ? 'No bid was worth taking at its price, so the job went back on the board.' : 'No firm bid in this round, so the job went back on the board.';
  const firm = names.firm(chosen.firmId);
  // In the table's own units, percentages, so the prose and the columns read alike.
  const stated = pct(chosen.calibrated) === pct(chosen.confidence) ? '(as it stated)' : `(it stated ${pct(chosen.confidence)}; its record trims that)`;
  const parts = [`${firm} won at ${money(chosen.price)} credits, an expected value of ${money(chosen.ev)}: the ${worth} credit job, times the ${pct(chosen.calibrated)} chance the city gives its work of passing ${stated}, less ${
      chosen.askedPrice === undefined && chosen.priced
        ? `the ${money(chosen.price)} it is paid. It asked ${money(chosen.priced.asked)}, ${
            chosen.priced.rule === 'markup-covered'
              ? "but the city prices every bid at its firm's expected cost times one plus its agent's markup, never below the markup at which its merges pay for its failures"
              : "but every bid asks its firm's expected cost, and the winner is paid the price that matches the runner-up's expected value"
          }`
        : chosen.askedPrice === undefined
        ? `the ${money(chosen.price)} it asked`
        : chosen.countered
          ? `the ${money(chosen.price)} it is paid. It asked ${money(chosen.askedPrice)}, and no bid was worth its price, so the city offered it the highest whole price still worth awarding at that chance, and the firm took it because it covers what the work is expected to cost`
          : `the ${money(chosen.price)} it is paid. It asked ${money(chosen.askedPrice)}, a little more than the work was worth at that chance, so the city shaded it to the highest whole price still worth awarding, which still covers what the work is expected to cost`
    }.`];
  parts.push(`${names.agent(chosen.agentId)} ${current ? 'does' : 'did'} the work.`);
  // The next best is another firm's best bid. A firm can bid more than once (one bid per agent),
  // so the winner's own other bids are told apart by agent, never named as its rival.
  const others = bids.filter((b) => b.id !== chosen.id);
  const own = others.find((b) => b.firmId === chosen.firmId);
  const next = others.find((b) => b.firmId !== chosen.firmId);
  if (!others.length) parts.push('It was the only bid.');
  else if (own) parts.push(`${firm} also bid through ${names.agent(own.agentId)}, at ${money(own.price)} credits.`);
  if (!next) {
    if (others.length) parts.push('No other firm bid.');
  } else if (next.price < chosen.price) parts.push(`${names.firm(next.firmId)} asked less, ${money(next.price)} credits, but at a ${pct(next.calibrated)} chance its expected value came to only ${money(next.ev)}, so it lost.`);
  else parts.push(`Next best was ${names.firm(next.firmId)} at ${money(next.price)} credits, an expected value of ${money(next.ev)}.`);
  return parts.join(' ');
}

// ---------------------------------------------------------------- the ledger trail

export interface TrailDay {
  day: string;
  heading: string;
  rows: Array<{ id: number; at: string; time: string; kind: string; text: string }>;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const localDay = (d: Date): string => dayOf(d.getTime());

/** "Today", "Yesterday", or "Wednesday 4 November". */
export function dayHeading(at: string, now = Date.now()): string {
  const d = new Date(at);
  const today = new Date(now);
  if (localDay(d) === localDay(today)) return 'Today';
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  if (localDay(d) === localDay(y)) return 'Yesterday';
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** "14:05" in local time: the app's one clock (time-words.ts). */
export function clock(at: string): string {
  return timeOfDay(at);
}

const STATUS_WORDS: Partial<Record<string, string>> = {
  bidding: 'Opened for bids.',
  awarded: 'Awarded.',
  running: 'Work began.',
  inspecting: 'Sent to the inspectors.',
  shipping: 'Passed; shipping.',
  waiting: 'Waiting on your review.',
  merged: 'Merged.',
  failed: 'Marked failed.',
  closed: 'Closed without merging.',
  halted: 'Halted.',
  withdrawn: 'Withdrawn.',
};

/**
 * A refresh of a waiting dependency PR (Dec 3, engine/market/refresh.ts), in words: the city merged the default
 * branch in and regenerated the lockfile another merge had changed, or it could not, and why. Null for any other row.
 */
export function refreshWords(row: LedgerRow): string | null {
  if (row.kind !== 'pr.refreshed' && row.kind !== 'pr.conflicted') return null;
  const d = (row.data ?? {}) as Record<string, unknown>;
  const pr = typeof d.pr === 'number' && d.pr > 0 ? `Pull request #${d.pr}` : 'The pull request';
  const base = cleanText(d.base, 60) || 'main';
  if (row.kind === 'pr.conflicted') {
    const why = cleanText(d.why, 300).replace(/\.$/, '');
    return `${pr} conflicts with ${base}; the city could not refresh it${why ? `: ${why}` : ''}.`;
  }
  const files = Array.isArray(d.lockfiles) ? d.lockfiles.map((f) => cleanText(f, 120)).filter(Boolean) : [];
  const tools = Array.isArray(d.managers) ? [...new Set(d.managers.map((m) => cleanText(m, 40)).filter(Boolean))] : [];
  const what = files.length ? files.join(', ') : 'the lockfile';
  return `The city refreshed ${pr.charAt(0).toLowerCase()}${pr.slice(1)}: another merge had changed its lockfile, so it merged ${base} in and regenerated ${what}${tools.length ? ` with ${tools.join(' and ')}` : ''}. Its checks passed again before it was pushed.`;
}

/**
 * A city PR another merge left conflicting (Dec 3, engine/market/pr-update.ts), in words: seen, the update begun,
 * landed (and how), or not, and why. Untrusted text is cut and cleaned; no dashes.
 */
export function prUpdateSentence(row: LedgerRow): string {
  const d = (row.data ?? {}) as Record<string, unknown>;
  const pr = typeof d.pr === 'number' && d.pr > 0 ? `pull request #${d.pr}` : 'the pull request';
  switch (row.kind) {
    case 'pr.unmergeable':
      return d.cleared === true ? `GitHub calls ${pr} mergeable again.` : `Another merge left ${pr} conflicting with main; the city brings it up to date.`;
    case 'pr.update.started':
      return `The city began bringing ${pr} up to date with main.`;
    case 'pr.updated':
      return d.how === 'conflict'
        ? `The firm that built ${pr} rebuilt it against main, it passed inspection, and the city pushed the merge.`
        : d.how === 'checks'
          ? `Main merged into ${pr} cleanly but a check failed; the firm fixed it, it passed inspection, and the city pushed the merge.`
          : d.how === 'current'
            ? `${pr.charAt(0).toUpperCase()}${pr.slice(1)} already had main in it.`
            : `Main merged into ${pr} cleanly and its checks passed; the city pushed the merge.`;
    default: {
      const why = cleanText(d.why, 300).replace(/\.$/, '');
      return `The city could not bring ${pr} up to date${why ? `: ${why}` : ''}.${d.needsYou === true ? ' It needs you.' : ''}`;
    }
  }
}

function sentence(row: LedgerRow, names: Names): string {
  const d = (row.data ?? {}) as Record<string, any>;
  const t = (v: unknown, max = 200) => cleanText(v, max);
  switch (row.kind) {
    case 'job.posted': {
      const j = d.job ?? {};
      if (j.source === 'issue' && typeof j.issue === 'number') return `Posted from issue #${j.issue}.`;
      if (j.source === 'deploy-fix') return 'Proposed by the city after a failed deploy.';
      if (j.source === 'dependency') return "Posted by the city from Dependabot's open PRs.";
      return j.source === 'harness' ? 'Proposed by the city.' : 'Posted by you.';
    }
    case 'job.proposed':
      return d.job?.source === 'dependency' ? "Proposed by the city from Dependabot's open PRs." : 'Proposed by the city.';
    case 'job.changed': {
      if (d.from === d.to) return d.job?.tier ? `Tier set to ${t(d.job.tier)}, worth ${money(Number(d.job.value) || 0)} credits.` : 'Changed.';
      if (d.to === 'open') return d.from === 'failed' ? 'Reposted.' : d.from === 'proposed' ? 'Accepted.' : d.from === 'halted' ? 'Resumed.' : 'Back on the board.';
      return STATUS_WORDS[String(d.to)] ?? `Moved from ${t(d.from)} to ${t(d.to)}.`;
    }
    case 'bid.placed': {
      const b = d.bid;
      return isBid(b) ? `${names.firm(b.firmId)} bid ${money(b.price)} credits, ${pct(b.confidence)} sure.` : 'A bid was placed.';
    }
    case 'job.awarded':
      return isBid(d.chosen) ? `Awarded to ${names.firm(d.chosen.firmId)} at ${money(d.chosen.price)} credits.` : 'No bid won; back on the board.';
    case 'run.started': {
      const r = d.run ?? {};
      return r.agentId ? `${names.agent(String(r.agentId))} of ${names.firm(String(r.firmId))} started the run.` : 'The run started.';
    }
    case 'run.stage':
      if (d.stage === 'awaiting-reviewer') return 'The checks passed. Every reviewer was busy or paused, so the change waits for one.';
      if (d.stage === 'inspecting' && d.resumed === true) return 'A reviewer was free, so the review was taken up.';
      return d.stage === 'waiting' ? 'The run is waiting on you.' : d.stage === 'done' ? 'The run finished.' : `The run started ${t(d.stage, 40)}.`;
    case 'run.refused':
      return `Refused: ${t(d.what, 120)}${d.reason ? ` (${t(d.reason, 160)})` : ''}.`;
    case 'run.diff': {
      const files = Array.isArray(d.files) ? d.files.length : 0;
      return `The change: ${files} ${files === 1 ? 'file' : 'files'}, ${Number(d.lines) || 0} lines.`;
    }
    case 'check.done':
      return `Check ${t(d.check?.name, 40)}: ${t(d.check?.status, 40)}.`;
    case 'inspection.done':
      return `Inspected. ${t(d.summary, 240)}`.trim();
    case 'run.ended': {
      const head = RUN_ENDED[String(d.outcome)] ?? `The run ended ${t(d.outcome, 40)}`;
      const why = d.reason ? t(d.reason, 200).replace(/\.$/, '') : '';
      return why ? `${head}: ${why.charAt(0).toLowerCase()}${why.slice(1)}.` : `${head}.`;
    }
    case 'credits.moved': {
      const amount = money(Math.round((Number(d.amount) || 0) * 100) / 100);
      if (d.kind === 'pay') return `${names.firm(String(d.to))} was paid ${amount} credits.`;
      if (d.kind === 'advance') return `${names.firm(String(d.to))} was paid ${amount} credits in advance, half its price: the work passed inspection.`;
      if (d.kind === 'clawback') {
        if (d.reason === 'deploy failed') return `${names.firm(String(d.from))} gave back ${amount} credits, its advance and pay: the production deploy failed after the merge.`;
        const why = d.reason === 'reverted' ? 'the merge was reverted' : d.reason === 'withdrawn' ? 'the job was withdrawn' : 'the PR closed without a merge';
        return `${names.firm(String(d.from))} gave back its ${amount} credit advance: ${why}.`;
      }
      if (d.kind === 'review-pay') return `${names.firm(String(d.to))} was paid ${amount} credits for the review.`;
      if (d.kind === 'correction' && d.reason === 'local-refusal') return `${names.firm(String(d.to))} got back the ${amount} credits the work cost: only a local reviewer refused it, before such a refusal went to a Claude second opinion.`;
      if (d.kind === 'correction' && d.reason === 'toolless-review') return `${names.firm(String(d.to))} got back the ${amount} credits the work cost: the reviewer that failed it had no tools to read the repo.`;
      if (d.kind === 'correction') return `${names.firm(String(d.to))} got back ${amount} credits when the city restated last week’s books under the new rules.`;
      if (d.kind === 'stipend') return `${names.firm(String(d.to))} was paid its ${amount} credit stipend: it is benched, so the city pays it once a day.`;
      const party = (x: unknown) => (String(x) === 'fund' ? 'the city venture fund' : names.firm(String(x)));
      if (d.kind === 'invest') return `${names.firm(String(d.from))} invested ${amount} credits in ${names.firm(String(d.to))}, a firm founded from within.`;
      if (d.kind === 'capital') return `${names.firm(String(d.to))} received ${amount} credits of founding capital from ${party(d.from)}.`;
      if (d.kind === 'dividend') return `${names.firm(String(d.from))} paid ${party(d.to)} a ${amount} credit dividend, a fifth of its pay, until its stake is back one and a half times.`;
      if (d.kind === 'dividend-in') return `${names.firm(String(d.to))} was paid a ${amount} credit dividend by ${names.firm(String(d.from))}.`;
      if (d.kind === 'wind-up') return d.part === 'rest' ? `${names.firm(String(d.from))} dissolved and paid what was left, ${amount} credits, to the city venture fund.` : `${names.firm(String(d.from))} dissolved and repaid ${party(d.to)} ${amount} credits of its stake.`;
      if (d.kind === 'wind-up-in') return `${names.firm(String(d.to))} got back ${amount} credits of its stake when ${names.firm(String(d.from))} dissolved.`;
      if (d.kind === 'levy') return `${names.firm(String(d.from))} paid the city venture fund a ${amount} credit levy.`;
      if (d.kind === 'refund') return `${names.firm(String(d.to))} got back the ${amount} credits the work cost: the city ended the run, not the firm.`;
      return `${amount} credits moved (${t(d.kind, 40)}).`;
    }
    case 'pr.opened':
      return `Pull request #${Number(d.number) || 0} opened.`;
    case 'pr.refreshed':
    case 'pr.conflicted':
      return refreshWords(row) ?? 'The pull request was refreshed.';
    case 'pr.unmergeable':
    case 'pr.update.started':
    case 'pr.updated':
    case 'pr.update.failed':
      return prUpdateSentence(row);
    case 'pushed':
      return 'Pushed to the default branch.';
    case 'merge.detected':
      return `Merged${d.pr ? ` as pull request #${Number(d.pr)}` : ''}.`;
    case 'merge.reverted':
      return d.kind === 'declined' ? 'The merge was reverted: you declined it.' : 'The merge was reverted.';
    case 'deploy.ok':
      return 'The production deploy on Vercel went through.';
    case 'deploy.failed':
      return 'The production deploy on Vercel failed after the merge.';
    case 'floor.laid':
      return String(d.towerId ?? '').startsWith('agent:') ? `A floor laid on ${names.agent(String(d.towerId).slice(6))}'s tower.` : 'A floor laid on the job site.';
    case 'floor.lit':
      return String(d.towerId ?? '').startsWith('agent:') ? `The floor on ${names.agent(String(d.towerId).slice(6))}'s tower lit.` : 'The floor on the job site lit.';
    case 'floor.scarred':
      return 'A scar floor laid on the job site.';
    case 'floor.removed':
      return 'The floor came down.';
    case 'trip.started':
      return d.trip?.agentId ? `${names.agent(String(d.trip.agentId))} set off.` : 'A trip began.';
    case 'trip.ended':
      return 'A trip ended.';
    case 'run.note':
      return t(d.text ?? d.note, 240) || 'A note.';
    // Phase 4: the master's guess, written down before he decided, and his decision against it; the city's own act.
    case 'master.predicted':
      return typeof d.p === 'number' ? `The master wrote down its guess: ${d.p.toFixed(2)} that you approve.` : `The master made no guess${d.reason ? `: ${t(d.reason, 160).replace(/^./, (c) => c.toLowerCase()).replace(/\.?$/, '.')}` : '.'}`;
    case 'decision.resolved':
      return d.agreed === true ? 'You decided as the master guessed.' : d.agreed === false ? 'You decided against the master’s guess.' : 'You decided; the master had no guess before.';
    case 'autonomy.acted':
      return d.result ? (d.result.ok ? 'The city’s own act went through.' : `The city’s own act did not go through${d.result.reason ? `: ${t(d.result.reason, 160).replace(/\.?$/, '.')}` : '.'}`) : 'The city acted on its own, under your grant.';
    default:
      return t(row.kind, 60);
  }
}

const RUN_ENDED: Record<string, string> = {
  merged: 'The run ended; the change merged',
  failed: 'The run failed',
  killed: 'The run was stopped',
  capped: 'The run hit its credit cap',
  crashed: 'The run crashed',
  closed: 'The run ended; its pull request was closed',
};

/** Rows another row already says better: the award says who won, the job's own moves say when work began. */
function repeats(row: LedgerRow): boolean {
  const d = (row.data ?? {}) as Record<string, unknown>;
  if (row.kind === 'job.changed') return d.from !== d.to && d.to === 'awarded';
  if (row.kind === 'run.stage') return d.stage === 'preparing' || d.stage === 'working' || (d.stage === 'inspecting' && d.resumed !== true);
  return false;
}

/** A run of checks as one line: "Checks passed: install, test; failed: review." */
function checksLine(rows: LedgerRow[]): string {
  const by: Record<string, string[]> = {};
  for (const r of rows) {
    const c = ((r.data ?? {}) as { check?: { name?: unknown; status?: unknown } }).check ?? {};
    const status = cleanText(c.status, 20) || 'done';
    (by[status] ??= []).push(cleanText(c.name, 40));
  }
  const order = ['pass', 'fail', 'preexisting', 'skipped'];
  const word: Record<string, string> = { pass: 'passed', fail: 'failed', preexisting: 'failing before too', skipped: 'skipped' };
  const keys = Object.keys(by).sort((a, b) => (order.indexOf(a) + 1 || 9) - (order.indexOf(b) + 1 || 9));
  return `Checks ${keys.map((k) => `${word[k] ?? k}: ${by[k].join(', ')}`).join('; ')}.`;
}

/** The job's ledger as days of plain sentences, oldest first; a run of checks reads as one line. */
export function ledgerTrail(rows: LedgerRow[], names: Names, now = Date.now()): TrailDay[] {
  const days: TrailDay[] = [];
  const kept = rows.filter((r) => !repeats(r));
  for (let i = 0; i < kept.length; i++) {
    const row = kept[i];
    const d = new Date(row.at);
    if (Number.isNaN(d.getTime())) continue;
    const day = localDay(d);
    let cur = days.at(-1);
    if (!cur || cur.day !== day) {
      cur = { day, heading: dayHeading(row.at, now), rows: [] };
      days.push(cur);
    }
    if (row.kind === 'check.done') {
      const run: LedgerRow[] = [row];
      while (kept[i + 1]?.kind === 'check.done' && localDay(new Date(kept[i + 1].at)) === day) run.push(kept[++i]);
      const last = run.at(-1)!;
      cur.rows.push({ id: last.id, at: last.at, time: clock(last.at), kind: row.kind, text: checksLine(run) });
      continue;
    }
    cur.rows.push({ id: row.id, at: row.at, time: clock(row.at), kind: row.kind, text: sentence(row, names) });
  }
  return days;
}

// ---------------------------------------------------------------- the inspection

export const CHECK_WORDS: Record<CheckName, { name: string; what: string }> = {
  install: { name: 'Install', what: 'The dependencies install cleanly.' },
  test: { name: 'Tests', what: "The repo's own tests pass, and none that passed before fails." },
  typecheck: { name: 'Type check', what: 'The types check.' },
  lint: { name: 'Lint', what: "The repo's linter is clean." },
  build: { name: 'Build', what: 'The project builds.' },
  deploy: { name: 'Deploy', what: 'The build Vercel runs passes, without the files .vercelignore leaves out.' },
  ci: { name: 'CI', what: "A lint, format or test step of the repo's own CI, with no new failures." },
  scope: { name: 'Scope', what: "Every changed file is inside the job's scope." },
  review: { name: 'Review', what: 'An agent from another firm read the change against the issue.' },
  design: { name: 'Design', what: 'A vision judge scored the screens before and after.' },
};

export interface Verdict {
  state: 'pass' | 'fail' | 'inconclusive';
  text: string;
}

/** "Passed; pushable", "Failed: test, scope", or why no verdict could be reached. */
export function verdict(i: InspectionView): Verdict {
  if (i.inconclusive) return { state: 'inconclusive', text: `Inconclusive: ${cleanText(i.inconclusive, 200)}` };
  if (i.passed) return { state: 'pass', text: i.pushable ? 'Passed; pushable' : 'Passed; opens a pull request, not pushable' };
  const failed = i.checks.filter((c) => c.status === 'fail').map((c) => c.name);
  return { state: 'fail', text: failed.length ? `Failed: ${failed.join(', ')}` : 'Failed' };
}

/** A check as it reads inside a sentence: "the scope", "the tests". */
const CHECK_IN_TEXT: Record<CheckName, string> = {
  install: 'the install',
  test: 'the tests',
  typecheck: 'the type check',
  lint: 'the lint',
  build: 'the build',
  deploy: 'the deploy build',
  ci: 'a CI step',
  scope: 'the scope',
  review: 'the review',
  design: 'the design',
};

/**
 * The inspection page's title, plain for a first read: "Failed the scope
 * and the review" (the count stands beside the checks), "Passed all 8
 * checks; it may be pushed", or why it could not be judged.
 */
export function inspectionTitle(i: InspectionView): string {
  if (i.inconclusive) return verdict(i).text;
  const total = i.checks.length;
  if (i.passed) return `Passed ${total ? `all ${total} checks` : 'inspection'}; ${i.pushable ? 'it may be pushed' : 'it opens a pull request'}`;
  const failed = i.checks.filter((c) => c.status === 'fail').map((c) => CHECK_IN_TEXT[c.name] ?? c.name);
  if (!failed.length) return 'Failed inspection';
  const list = failed.length === 1 ? failed[0] : `${failed.slice(0, -1).join(', ')} and ${failed.at(-1)}`;
  return `Failed ${list}`;
}

/**
 * What a check found, as its table cell says it: whole when it fits, else
 * cut between sentences, so the key reason is never broken off; one long
 * sentence is cut at a clause. The rest stays under More.
 */
export function checkSummary(text: unknown, max = 400): string {
  const t = cleanText(text, Number.MAX_SAFE_INTEGER);
  if (t.length <= max) return t;
  const head = t.slice(0, max + 1);
  let end = -1;
  for (const m of head.matchAll(/[.!?](?=\s)/g)) if (m.index !== undefined && m.index < max) end = m.index;
  if (end > 0) return t.slice(0, end + 1);
  const clause = Math.max(head.lastIndexOf('; '), head.lastIndexOf(', '));
  const cut = clause > 0 ? clause : head.lastIndexOf(' ');
  return `${t.slice(0, cut > 0 ? cut : max).trimEnd()}…`;
}

/** A check's duration: "3 ms", "42 s", "1 min 12 s". */
export function duration(ms: number): string {
  if (!(ms > 0)) return '';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`;
}
