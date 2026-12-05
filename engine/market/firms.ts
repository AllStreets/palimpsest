/**
 * The firms of the market and the agents that work for them (spec 7.2).
 * Five firms are seeded, each with its own temperament, root style and
 * people; a firm can hire a specialist from a hand-written roster. An agent
 * is a genome Beagle can breed (ruling 22) plus its place in the city: a
 * tower in its firm's quarter whose silhouette follows how it works (ruling 25).
 *
 * Seeding happens only from engine/main.ts (test safety rule 9): startServer
 * never calls seedFirms, so no server test ever runs `ollama list`.
 *
 * Phase 4 Task 23: the roster also reads the school's bred specialists and
 * graduates (`rosterSeeds()`), and `hire()` offers a firm the school's first
 * where the router is trusted, a champion to the firm that commissioned it
 * first for 7 days. Both come through engine/school/hooks.ts, which
 * roster.ts fills; with nothing installed, or the router not trusted, the
 * roster and hire() are Phase 2's exactly.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { salePrice, START_BALANCE } from '../../shared/market-rules.js';
import { silhouetteFor } from '../../shared/silhouette.js';
import type { Agent, Era, Firm, Genome, ModelRef, Quarter, RootStyle, Tier, TowerSpec, WorkflowShape } from '../../shared/types.js';
import { openDb } from '../db.js';
import { getRunner } from '../exec.js';
import { quarterOrigin } from '../layout.js';
import { record } from '../ledger.js';
import { earnedFloors, nextSlot } from '../repos.js';
import { getSettings } from '../settings.js';
import { schoolCandidates, schoolSeeds } from '../school/hooks.js';
import { SYSTEM_PATH } from './sandbox.js';

const PERSONA_DIR = join(dirname(fileURLToPath(import.meta.url)), 'personas');

/** The file tools and the command tool every agent is given (Beagle's `tools`). */
export const AGENT_TOOLS = ['read', 'edit', 'write', 'glob', 'grep', 'run'];
/** Worked examples an agent is shown when nothing else is said (Beagle's `memory.examples`). */
export const DEFAULT_EXAMPLES = 3;
/** A quarter has four plots (ruling 6, Task 24). */
export const MAX_TOWERS = 4;
/** Why an agent whose model is missing sits out. */
export const NOT_INSTALLED = 'model not installed';
/** Why the agents of a bankrupt firm stop working; their towers go dark rather than vanish. */
export const BANKRUPT_REASON = 'firm bankrupt';
/**
 * Why the agents of a dissolved firm stop working (2.4). Their towers go
 * dark on its plots: a school agent's stays dark, held for it while it is
 * back on the Institute's roster (`hireable`), and moves with it when a firm
 * hires it again; any other's sells under the dark-tower rule.
 */
export const DISSOLVED_REASON = 'firm dissolved';

export interface AgentSeed {
  /** Also the persona file's name: `personas/<id>.md`. */
  id: string;
  name: string;
  /** A trailing `*` means "the first installed tag with this prefix" (resolveModel). */
  model: string;
  capability: Era;
  bidsOn: Tier[];
  examples: number;
  maxTurns: number;
}

export interface FirmSeed {
  firm: { id: string; name: string; root: RootStyle; motto: string };
  temperament: string;
  workflow: { shape: WorkflowShape; n?: number };
  agents: AgentSeed[];
}

export interface RosterSeed extends AgentSeed {
  specialty: 'tests' | 'docs' | 'UI' | 'refactor' | 'migration' | 'performance' | 'bug fixes';
  workflow: { shape: WorkflowShape; n?: number };
  /** `school`: bred by a voyage or graduated by the school (Phase 4 Task 23); absent for the hand-written roster. */
  origin?: 'school';
  /** A school seed has no persona file: its list line and its instructions travel with it. */
  persona?: { line: string; body: string };
  /** A school seed's genome parents and generation, for its lineage. */
  parents?: string[];
  generation?: number;
}

const ALL_TIERS: Tier[] = ['low', 'normal', 'high'];

export const SEED_FIRMS: FirmSeed[] = [
  {
    firm: { id: 'ashlar-vane', name: 'Ashlar & Vane', root: 'gothic', motto: 'Nothing leaves the yard unread.' },
    temperament: 'careful reviewers',
    workflow: { shape: 'self-check' },
    agents: [
      { id: 'ines-ashlar', name: 'Ines Ashlar', model: 'claude:sonnet', capability: 'scifi', bidsOn: ALL_TIERS, examples: 3, maxTurns: 50 },
      { id: 'teodor-vane', name: 'Teodor Vane', model: 'claude:sonnet', capability: 'scifi', bidsOn: ALL_TIERS, examples: 3, maxTurns: 50 },
    ],
  },
  {
    firm: { id: 'quickset', name: 'Quickset', root: 'chicago', motto: 'Poured by noon, walked on by two.' },
    temperament: 'fast builders',
    workflow: { shape: 'single' },
    agents: [
      { id: 'mack-quickset', name: 'Mack Quickset', model: 'claude:haiku', capability: 'titanium', bidsOn: ['low', 'normal'], examples: 2, maxTurns: 30 },
      { id: 'priya-rao', name: 'Priya Rao', model: 'claude:haiku', capability: 'titanium', bidsOn: ['low', 'normal'], examples: 3, maxTurns: 30 },
      { id: 'ola-bergstrom', name: 'Ola Bergstrom', model: 'claude:sonnet', capability: 'scifi', bidsOn: ALL_TIERS, examples: 3, maxTurns: 40 },
    ],
  },
  {
    firm: { id: 'meridian', name: 'Meridian Works', root: 'beauxarts', motto: 'Fewer jobs, set to the line.' },
    temperament: 'specialists on high tier only',
    workflow: { shape: 'plan-then-answer' },
    agents: [
      { id: 'hal-meridian', name: 'Hal Meridian', model: 'claude:opus', capability: 'scifi', bidsOn: ['high'], examples: 5, maxTurns: 60 },
    ],
  },
  {
    firm: { id: 'kiln', name: 'Kiln Brothers', root: 'roman', motto: 'Slow fire, hard brick.' },
    temperament: 'local heavy lifters',
    workflow: { shape: 'plan-then-answer' },
    agents: [
      { id: 'oskar-kiln', name: 'Oskar Kiln', model: 'ollama:qwen3-coder:30b-a3b*', capability: 'titanium', bidsOn: ['normal', 'high'], examples: 3, maxTurns: 40 },
      // Off gpt-oss:20b since Nov 19: it ran five times and changed nothing (remodelAgents moves a stored Bruno).
      { id: 'bruno-kiln', name: 'Bruno Kiln', model: 'ollama:qwen3-coder:30b-a3b*', capability: 'titanium', bidsOn: ['normal', 'high'], examples: 3, maxTurns: 40 },
    ],
  },
  {
    firm: { id: 'sparrow', name: 'Sparrow & Co', root: 'pagoda', motto: 'Small jobs, done today.' },
    temperament: 'cheap small jobs',
    // Three plan calls per bid, median taken (Task 12); the work itself runs once.
    workflow: { shape: 'vote', n: 3 },
    agents: [
      { id: 'wren-sparrow', name: 'Wren Sparrow', model: 'ollama:qwen2.5-coder:7b*', capability: 'glass', bidsOn: ['low'], examples: 2, maxTurns: 25 },
      // Docs and tests only: her persona says so and she bids accordingly.
      { id: 'juno-pike', name: 'Juno Pike', model: 'ollama:qwen3:1.7b*', capability: 'brick', bidsOn: ['low'], examples: 1, maxTurns: 20 },
    ],
  },
];

/** The never list, as every seeded persona words it (spec 9). */
export const NEVER_LINE =
  'Never without asking: delete a repo, force-push, rewrite history, change repo settings, secrets or visibility, touch billing, delete branches the city did not create.';

/**
 * An agent's instructions with the never list in them: a seeded persona
 * already carries it and is left as it is; a school agent's instructions
 * (a bred champion's from Beagle, a graduate's) get it appended, so every
 * agent the market runs is told it.
 */
export function withNeverList(body: string): string {
  if (body.split('\n').some((l) => l.trim() === NEVER_LINE)) return body;
  return `${body.trimEnd()}\n\n## What I will not do without asking\n\n${NEVER_LINE}\n`;
}

/** Specialists a firm can hire in Phase 2 (ruling 6); the school breeds them in Phase 4. Each is hired at most once. */
export const ROSTER: RosterSeed[] = [
  { id: 'dagny-hollis', name: 'Dagny Hollis', specialty: 'tests', model: 'claude:haiku', capability: 'titanium', bidsOn: ['low', 'normal'], examples: 4, maxTurns: 40, workflow: { shape: 'self-check' } },
  { id: 'ottilie-marsh', name: 'Ottilie Marsh', specialty: 'docs', model: 'claude:haiku', capability: 'titanium', bidsOn: ['low', 'normal'], examples: 3, maxTurns: 25, workflow: { shape: 'single' } },
  { id: 'sabine-okoro', name: 'Sabine Okoro', specialty: 'UI', model: 'claude:sonnet', capability: 'scifi', bidsOn: ALL_TIERS, examples: 4, maxTurns: 50, workflow: { shape: 'self-check' } },
  // Every tier since Dec 2 (tools/retier-agent.ts widens the Anselm already hired into Sparrow on Dec 1).
  { id: 'anselm-rook', name: 'Anselm Rook', specialty: 'refactor', model: 'claude:sonnet', capability: 'scifi', bidsOn: ALL_TIERS, examples: 3, maxTurns: 50, workflow: { shape: 'plan-then-answer' } },
  { id: 'marisol-vega', name: 'Marisol Vega', specialty: 'migration', model: 'claude:sonnet', capability: 'scifi', bidsOn: ['normal', 'high'], examples: 3, maxTurns: 50, workflow: { shape: 'plan-then-answer' } },
  { id: 'kenji-mori', name: 'Kenji Mori', specialty: 'performance', model: 'claude:sonnet', capability: 'scifi', bidsOn: ['normal', 'high'], examples: 3, maxTurns: 50, workflow: { shape: 'plan-then-answer' } },
  // Dec 2: Kiln's Claude worker on every tier, hired by a city grant (tools/grant-hire.ts), so a third firm competes with Sabine Okoro.
  { id: 'tamsin-hale', name: 'Tamsin Hale', specialty: 'bug fixes', model: 'claude:sonnet', capability: 'scifi', bidsOn: ALL_TIERS, examples: 3, maxTurns: 50, workflow: { shape: 'self-check' } },
];

/**
 * The roster a firm hires from: the hand-written specialists, then the
 * school's bred specialists and graduates (none with nothing installed).
 * Each is hired at most once.
 */
export function rosterSeeds(): RosterSeed[] {
  return [...ROSTER, ...schoolSeeds()];
}

/** A stored agent: the Agent itself, plus who bought its tower if its firm went bankrupt and the tower was sold. */
type StoredAgent = Agent & { soldTo?: string };

function publicAgent(a: StoredAgent): Agent {
  const { soldTo: _soldTo, ...rest } = a;
  return rest;
}

/** A persona file: a one-line `line:` header for lists, then the body the agent is given as its instructions. */
export function readPersona(id: string): { line: string; body: string } {
  const text = readFileSync(join(PERSONA_DIR, `${id}.md`), 'utf8');
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!m) throw new Error(`persona ${id} has no header`);
  const line = /^line:\s*(.+)$/m.exec(m[1])?.[1].trim();
  if (!line) throw new Error(`persona ${id} has no line`);
  return { line, body: m[2].trim() + '\n' };
}

/**
 * The installed tag `prefix` names: the first tag in `installed` that starts
 * with it (an exact match counts), else null. `qwen3-coder:30b-a3b` resolves
 * to `qwen3-coder:30b-a3b-q4_K_M`.
 */
export function resolveModel(prefix: string, installed: string[]): string | null {
  return installed.find((tag) => tag.startsWith(prefix)) ?? null;
}

/** A model row of `ollama list`: a name (name:tag) followed by its id; warnings and errors are not. */
const MODEL_ROW = /^([A-Za-z0-9][A-Za-z0-9._\/-]*(?::[A-Za-z0-9._-]+)?)\s+[0-9a-f]{6,}\s/;

/** Model names from `ollama list` output: the first column of each model row under the header. */
export function parseOllamaList(stdout: string): string[] {
  const out: string[] = [];
  for (const line of stdout.split('\n').slice(1)) {
    const m = MODEL_ROW.exec(line.trim());
    if (m) out.push(m[1]);
  }
  return out;
}

/**
 * The environment `ollama list` runs in: the system PATH (where Homebrew and
 * the Ollama app put the CLI, whatever PATH the engine was started with), his
 * home, and the host to ask when one is given.
 */
export function ollamaListEnv(host?: string): Record<string, string> {
  return { PATH: SYSTEM_PATH.join(':'), HOME: homedir(), ...(host ? { OLLAMA_HOST: `http://${host}` } : {}) };
}

/**
 * The Ollama models installed on this Mac, from `ollama list` through the
 * runner. Empty when Ollama is missing, not running or answers with an error.
 */
export async function installedModels(): Promise<string[]> {
  try {
    // The host his settings name, as the providers page asks: a non-default host would otherwise read as no models.
    const { stdout, code } = await getRunner()('ollama', ['list'], { timeoutMs: 10_000, env: ollamaListEnv(getSettings().ollamaHost) });
    installed = code !== 0 ? [] : parseOllamaList(stdout);
  } catch {
    installed = [];
  }
  return installed;
}

let installed: string[] = [];

/** The last answer `installedModels()` took (the engine asks at start and when it revives agents); the audit's model pick reads it, so no route or tick runs `ollama list`. */
export function lastInstalled(): string[] {
  return installed;
}

/** The model an agent seeds with, and whether it can run here. */
function seedModel(spec: string, installed: string[]): { model: ModelRef; installed: boolean } {
  if (!spec.endsWith('*')) return { model: spec as ModelRef, installed: true };
  const bare = spec.slice(0, -1);
  const colon = bare.indexOf(':');
  const provider = bare.slice(0, colon);
  const tag = resolveModel(bare.slice(colon + 1), installed);
  return tag ? { model: `${provider}:${tag}` as ModelRef, installed: true } : { model: bare as ModelRef, installed: false };
}

function saveFirm(f: Firm): void {
  openDb()
    .prepare('INSERT INTO firms (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json')
    .run(f.id, JSON.stringify(f));
}

function saveAgent(a: StoredAgent): void {
  openDb()
    .prepare('INSERT INTO agents (id, firm_id, json) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET firm_id = excluded.firm_id, json = excluded.json')
    .run(a.id, a.firmId, JSON.stringify(a));
}

function storedAgents(firmId?: string): StoredAgent[] {
  const db = openDb();
  const rows = (
    firmId === undefined
      ? db.prepare('SELECT json FROM agents').all()
      : db.prepare('SELECT json FROM agents WHERE firm_id = ?').all(firmId)
  ) as Array<{ json: string }>;
  const slots = new Map(listFirms().map((f) => [f.id, f.slot]));
  return rows
    .map((r) => JSON.parse(r.json) as StoredAgent)
    .sort((a, b) => (slots.get(a.firmId) ?? 0) - (slots.get(b.firmId) ?? 0) || a.towerIndex - b.towerIndex);
}

function storedAgent(id: string): StoredAgent | null {
  const row = openDb().prepare('SELECT json FROM agents WHERE id = ?').get(id) as { json: string } | undefined;
  return row ? (JSON.parse(row.json) as StoredAgent) : null;
}

/** True while an agent's tower stands on its plot: working agents, and the dark (or sold) towers of a bankrupt or dissolved firm. */
function standing(a: StoredAgent): boolean {
  return !a.retired || a.retiredReason === BANKRUPT_REASON || a.retiredReason === DISSOLVED_REASON;
}

/** A dark tower that may be sold: a bankrupt firm's, or a dissolved firm's that is no school agent's (those are held for it on the roster). */
function forSale(a: StoredAgent): boolean {
  if (!a.retired || a.soldTo) return false;
  if (a.retiredReason === BANKRUPT_REASON) return firm(a.firmId)?.status === 'bankrupt';
  return a.retiredReason === DISSOLVED_REASON && a.lineage.origin !== 'school' && firm(a.firmId)?.status === 'dissolved';
}

/**
 * Whether a seed's id may be hired: nobody has it, or it is a school agent
 * whose firm dissolved (2.4), back on the Institute's roster with its
 * record and lineage. A hand-written (Claude) hire of a dissolved firm left
 * with it and is not hired again.
 */
export function hireable(id: string): boolean {
  const a = storedAgent(id);
  return !a || (a.retired && a.retiredReason === DISSOLVED_REASON && a.lineage.origin === 'school');
}

function makeAgent(
  seed: AgentSeed,
  firmId: string,
  temperament: string,
  workflow: { shape: WorkflowShape; n?: number },
  origin: 'seeded' | 'roster' | 'school',
  towerIndex: number,
  model: ModelRef,
  installed: boolean,
  at: string,
  school: { persona?: { line: string; body: string }; parents?: string[]; generation?: number } = {},
): Agent {
  const persona = school.persona ?? readPersona(seed.id);
  return {
    id: seed.id,
    firmId,
    name: seed.name,
    model,
    persona: persona.line,
    temperament,
    instructions: withNeverList(persona.body),
    tools: [...AGENT_TOOLS],
    workflow: { ...workflow },
    memory: { examples: seed.examples },
    lineage: { origin, parents: [...(school.parents ?? [])], generation: school.generation ?? 0, at },
    silhouette: silhouetteFor(temperament),
    maxTurns: seed.maxTurns,
    capability: seed.capability,
    bidsOn: [...seed.bidsOn],
    retired: !installed,
    retiredReason: installed ? null : NOT_INSTALLED,
    towerIndex,
  };
}

/**
 * Seeds the five firms and their agents. Idempotent, keyed on the firm id: a
 * firm already stored is left exactly as it is. Each new firm takes the next
 * plot (`nextSlot('firm', id)`), so firms stand after every repo already
 * connected, and is recorded as `firm.seeded` with the full firm, each agent
 * as `agent.seeded` with the full agent, so replay can rebuild them.
 * An agent whose model is not in `installed` seeds retired.
 */
export function seedFirms(installed: string[], now: Date = new Date()): void {
  const at = now.toISOString();
  for (const seed of SEED_FIRMS) {
    if (firm(seed.firm.id)) continue;
    const f: Firm = {
      ...seed.firm,
      slot: nextSlot('firm', seed.firm.id),
      balance: START_BALANCE,
      status: 'active',
      negativeSince: null,
      bankruptAt: null,
      createdAt: at,
    };
    saveFirm(f);
    record('firm.seeded', { firm: f });
    seed.agents.forEach((a, i) => {
      const { model, installed: ok } = seedModel(a.model, installed);
      const agent = makeAgent(a, f.id, seed.temperament, seed.workflow, 'seeded', i, model, ok, at);
      saveAgent(agent);
      record('agent.seeded', { agent });
    });
  }
}

/** Every firm, in slot order. */
export function listFirms(): Firm[] {
  const rows = openDb().prepare('SELECT json FROM firms').all() as Array<{ json: string }>;
  return rows.map((r) => JSON.parse(r.json) as Firm).sort((a, b) => a.slot - b.slot);
}

/** Every agent (retired too), or one firm's, by firm slot then tower. */
export function listAgents(firmId?: string): Agent[] {
  return storedAgents(firmId).map(publicAgent);
}

export function firm(id: string): Firm | null {
  const row = openDb().prepare('SELECT json FROM firms WHERE id = ?').get(id) as { json: string } | undefined;
  return row ? (JSON.parse(row.json) as Firm) : null;
}

/**
 * Writes the treasury's view of a firm's books onto the stored firm: its
 * balance, when it last went below zero (null while it is not) and since
 * when it has been benched (null while it is not; economy change D). The
 * credits rows stay the truth (treasury `balances()` rebuilds from them).
 */
export function setFirmBooks(id: string, balance: number, negativeSince: string | null, benchedSince: string | null = firm(id)?.benchedSince ?? null): Firm | null {
  const f = firm(id);
  if (!f) return null;
  if (f.balance === balance && f.negativeSince === negativeSince && (f.benchedSince ?? null) === benchedSince) return f;
  return saveBooks(f, balance, negativeSince, benchedSince);
}

/** A firm with these books: `benchedSince` is kept only while it is benched, so a firm never benched carries no such key (replay writes it the same way). */
export function withBooks<T extends Firm>(f: T, balance: number, negativeSince: string | null, benchedSince: string | null): T {
  const { benchedSince: _was, ...rest } = f;
  return { ...rest, balance, negativeSince, ...(benchedSince ? { benchedSince } : {}) } as T;
}

function saveBooks(f: Firm, balance: number, negativeSince: string | null, benchedSince: string | null): Firm {
  const next = withBooks(f, balance, negativeSince, benchedSince);
  saveFirm(next);
  return next;
}

/**
 * Every dark tower of a bankrupt or dissolved firm not yet sold, by firm
 * slot then plot (a dissolved firm's school agents' towers are held, not
 * sold). Towers of a firm in `busy` (one with a run still live, being
 * killed) are left out: they are not for sale until its last run has ended.
 */
export function darkTowers(busy: ReadonlySet<string> = new Set()): Array<{ agentId: string; firmId: string; floors: number }> {
  const gone = new Set(listFirms().filter((f) => (f.status === 'bankrupt' || f.status === 'dissolved') && !busy.has(f.id)).map((f) => f.id));
  return storedAgents()
    .filter((a) => gone.has(a.firmId) && forSale(a))
    .map((a) => ({ agentId: a.id, firmId: a.firmId, floors: earnedFloors(agentTowerId(a.id)).length }));
}

export function agent(id: string): Agent | null {
  const a = storedAgent(id);
  return a ? publicAgent(a) : null;
}

/** Whether `a` is a school graduate (Phase 4 ruling 25): a school agent on an `mlx:` model, its LoRA over the base. */
export function isGraduateAgent(a: Pick<Agent, 'model' | 'lineage'>): boolean {
  return a.lineage.origin === 'school' && a.model.startsWith('mlx:');
}

/** The tower id an agent's earned floors are laid on (`earned_floors.tower_id`). */
export function agentTowerId(agentId: string): string {
  return `agent:${agentId}`;
}

/**
 * Every firm's quarter, in slot order: one agent tower per standing agent at
 * its plot in the quarter, in the firm's root with the agent's silhouette,
 * holding the floors the agent has earned (an agent tower has no founding
 * history, so its datum is at 0). A graduate of the school stands on the
 * collegiate root in its firm's quarter. A bankrupt firm's towers are dark
 * until sold; a sold tower stays on its plot, re-clad in its buyer's root.
 */
export function quarters(): Quarter[] {
  const firms = listFirms();
  const byId = new Map(firms.map((f) => [f.id, f]));
  return firms.map((f) => {
    const towers: TowerSpec[] = storedAgents(f.id)
      .filter(standing)
      .map((a) => {
        const buyer = a.soldTo ? byId.get(a.soldTo) : undefined;
        const id = agentTowerId(a.id);
        return {
          id,
          // An agent tower belongs to no repo; its floors name the repos they were earned on.
          repo: '',
          kind: 'agent',
          // A school agent stands on the university's own collegiate root (Phase 4 ruling 25 for a graduate, the city's
          // Task 38 for every agent of school lineage); a sold tower is re-clad in its buyer's.
          root: buyer ? buyer.root : isGraduateAgent(a) || a.lineage.origin === 'school' ? 'collegiate' : f.root,
          floors: earnedFloors(id),
          datumIndex: 0,
          firmId: buyer ? buyer.id : f.id,
          agentId: a.id,
          dark: !buyer && a.retired,
          silhouette: a.silhouette,
          towerIndex: a.towerIndex,
          ...(a.lineage.origin === 'school' ? { school: true } : {}),
        };
      });
    return { firmId: f.id, slot: f.slot, origin: quarterOrigin(f.slot), root: f.root, dark: f.status !== 'active', ...(f.status === 'dissolved' ? { dissolved: true } : {}), towers };
  });
}

/**
 * Hires the next roster specialist nobody has hired yet into `firmId`, on the
 * lowest free plot of its quarter, and records `agent.hired`. Null when the
 * firm is missing or bankrupt, its quarter already stands four towers, or the
 * roster is spent. The fee and canHire() are the treasury's (Task 17).
 *
 * Where the router is trusted (Phase 4 Task 23), the school's seeds this
 * firm may hire come first, best first: a champion its commissioning firm
 * holds first refusal on is offered to that firm only, for 7 days. Otherwise
 * the hand-written roster, in its order, as in Phase 2.
 */
export function hire(firmId: string, now: Date = new Date()): Agent | null {
  const f = firm(firmId);
  if (!f || f.status !== 'active') return null;
  const seed = schoolCandidates(firmId, now.getTime()).find((r) => hireable(r.id)) ?? ROSTER.find((r) => !storedAgent(r.id));
  return seed ? hireSeed(firmId, seed, now) : null;
}

/**
 * Hires `seed` (a hand-written specialist, or a school seed from
 * roster.ts `schoolRoster()`: a bred champion or a graduate) into
 * `firmId`, on the lowest free plot of its quarter, through makeAgent, and
 * records `agent.hired`. A school seed keeps its persona and lineage
 * (origin `school`), so a graduate's tower stands on the collegiate root
 * (quarters). Null when the firm is missing or bankrupt, its quarter
 * already stands four towers, or the seed was hired already. hire() picks
 * the seed; the sample economy hires its graduate by name.
 *
 * A city grant (`opts.grant`, Dec 1 and 2) is a hire the city pays for:
 * no fee moves and canHire() is not asked, and `agent.hired` says so with
 * `fee: 0` and the grant, so the firm's story shows what it paid.
 */
export function hireSeed(firmId: string, seed: RosterSeed, now: Date = new Date(), opts: { grant?: HireGrant } = {}): Agent | null {
  const f = firm(firmId);
  if (!f || f.status !== 'active' || !hireable(seed.id)) return null;
  const taken = new Set(storedAgents(firmId).filter(standing).map((a) => a.towerIndex));
  if (taken.size >= MAX_TOWERS) return null;
  let towerIndex = 0;
  while (taken.has(towerIndex)) towerIndex += 1;
  // A school agent of a dissolved firm (2.4) comes back whole: its record, lineage and floors, its held tower moving to this quarter.
  const back = storedAgent(seed.id);
  if (back) {
    const { soldTo: _soldTo, ...rest } = back;
    const a: Agent = { ...rest, firmId, towerIndex, retired: false, retiredReason: null };
    saveAgent(a);
    record('agent.hired', opts.grant ? { agent: a, fee: 0, grant: { ...opts.grant }, returned: true } : { agent: a, returned: true });
    return a;
  }
  const origin = seed.origin === 'school' ? 'school' : 'roster';
  const a = makeAgent(seed, firmId, `specialist in ${seed.specialty}`, seed.workflow, origin, towerIndex, seed.model as ModelRef, true, now.toISOString(), {
    persona: seed.persona,
    parents: seed.parents,
    generation: seed.generation,
  });
  saveAgent(a);
  record('agent.hired', opts.grant ? { agent: a, fee: 0, grant: { ...opts.grant } } : { agent: a });
  return a;
}

/** A hire the city pays for, and why (hireSeed `opts.grant`). */
export interface HireGrant {
  by: 'city';
  reason: string;
}

const TIER_ORDER: Tier[] = ['low', 'normal', 'high'];

/**
 * Sets the tiers a working agent bids on (Dec 2): `bidsOn` in tier order,
 * with no repeats; nothing else about it changes. Recorded as
 * `agent.retiered { agent, from, to, at }`, which replay reads like a hire.
 * The tiers it already bids on change nothing and record nothing. Null for
 * an unknown or retired agent, or a list that is empty or names a tier
 * that does not exist. Only tools/retier-agent.ts calls it, with the
 * engine stopped.
 */
export function retierAgent(agentId: string, tiers: readonly Tier[], now: Date = new Date()): Agent | null {
  const a = storedAgent(agentId);
  if (!a || a.retired) return null;
  if (tiers.length === 0 || tiers.some((t) => !TIER_ORDER.includes(t))) return null;
  const to = TIER_ORDER.filter((t) => tiers.includes(t));
  if (to.length === a.bidsOn.length && to.every((t, i) => a.bidsOn[i] === t)) return publicAgent(a);
  const next: StoredAgent = { ...a, bidsOn: to };
  saveAgent(next);
  const pub = publicAgent(next);
  record('agent.retiered', { agent: pub, from: [...a.bidsOn], to: [...to], at: now.toISOString() });
  return pub;
}

/**
 * Brings back every agent that seeded retired because its model was missing
 * and whose seed prefix now resolves in `installed`: it takes the resolved
 * tag and the lowest free plot in its quarter (a hire may have taken its old
 * one meanwhile), and is recorded as `agent.revived` with the full agent.
 * An agent whose quarter is full, or that was retired for any other reason,
 * stays retired. Called from engine/main.ts right after seedFirms.
 */
export function reviveAgents(installed: string[]): Agent[] {
  const seeds = new Map(SEED_FIRMS.flatMap((f) => f.agents.map((a) => [a.id, a] as const)));
  const revived: Agent[] = [];
  for (const a of storedAgents()) {
    if (!a.retired || a.retiredReason !== NOT_INSTALLED) continue;
    const seed = seeds.get(a.id);
    if (!seed) continue;
    const { model, installed: ok } = seedModel(seed.model, installed);
    if (!ok) continue;
    const f = firm(a.firmId);
    if (!f || f.status !== 'active') continue;
    const taken = new Set(storedAgents(a.firmId).filter(standing).map((x) => x.towerIndex));
    if (taken.size >= MAX_TOWERS) continue;
    let towerIndex = 0;
    while (taken.has(towerIndex)) towerIndex += 1;
    const back: StoredAgent = { ...a, model, retired: false, retiredReason: null, towerIndex };
    saveAgent(back);
    const pub = publicAgent(back);
    record('agent.revived', { agent: pub });
    revived.push(pub);
  }
  return revived;
}

/**
 * Seeded agents whose model has changed since they were stored: an agent on
 * `from` exactly moves to the installed tag `to` names (a seed spec, `*`
 * for the installed tag that starts with it).
 */
export const MODEL_MOVES: Array<{ agentId: string; from: ModelRef; to: string }> = [
  // Nov 19: Bruno Kiln's gpt-oss:20b ran five times and changed nothing; the firm's one merge came from qwen3-coder.
  { agentId: 'bruno-kiln', from: 'ollama:gpt-oss:20b', to: 'ollama:qwen3-coder:30b-a3b*' },
];

/**
 * Moves every stored agent MODEL_MOVES names off its old model, once its new
 * model is installed: only the model changes, everything else it holds (its
 * plot, its floors, its history) stays. Recorded as `agent.remodelled`
 * `{ agent, from, to }`. A retired agent is left alone; an agent already
 * moved (or never on `from`) is left alone, so it runs once. Called from
 * engine/main.ts on every start, after reviveAgents, so his database takes
 * the move on the next start with nothing wiped.
 */
export function remodelAgents(installed: string[]): Agent[] {
  const moved: Agent[] = [];
  for (const m of MODEL_MOVES) {
    const a = storedAgent(m.agentId);
    if (!a || a.retired || a.model !== m.from) continue;
    const { model, installed: ok } = seedModel(m.to, installed);
    if (!ok || model === a.model) continue;
    const next: StoredAgent = { ...a, model };
    saveAgent(next);
    const pub = publicAgent(next);
    record('agent.remodelled', { agent: pub, from: m.from, to: model });
    moved.push(pub);
  }
  return moved;
}

/** Retires an agent (it stops bidding and working) and records `agent.retired`. An agent already retired is left alone. */
export function retireAgent(agentId: string, reason: string, now: Date = new Date()): Agent | null {
  const a = storedAgent(agentId);
  if (!a) return null;
  if (a.retired) return publicAgent(a);
  const retired: StoredAgent = { ...a, retired: true, retiredReason: reason };
  saveAgent(retired);
  record('agent.retired', { agentId, firmId: a.firmId, reason, at: now.toISOString() });
  return publicAgent(retired);
}

/**
 * Declares a firm bankrupt: every working agent retires and its tower goes
 * dark on its plot. Records `firm.bankrupt`. The 72-hour rule that decides
 * when is the treasury's (Task 17).
 */
export function retireFirm(firmId: string, now: Date = new Date()): Firm | null {
  const f = firm(firmId);
  if (!f) return null;
  if (f.status === 'bankrupt') return f;
  const at = now.toISOString();
  const bankrupt: Firm = { ...f, status: 'bankrupt', bankruptAt: at };
  saveFirm(bankrupt);
  record('firm.bankrupt', { firmId, at });
  for (const a of storedAgents(firmId)) if (!a.retired) retireAgent(a.id, BANKRUPT_REASON, now);
  return bankrupt;
}

/**
 * Dissolves a firm (2.4; the treasury's dissolution, founding.ts
 * `dissolveDue`, which records `firm.dissolved` and moves its money in the
 * same write): it is `dissolved` from `now`, never revived, and every
 * working agent retires (`agent.retired`, DISSOLVED_REASON), its tower dark
 * on its plot. Null for a firm missing or not active.
 */
export function dissolveFirm(firmId: string, now: Date = new Date()): Firm | null {
  const f = firm(firmId);
  if (!f || f.status !== 'active') return null;
  const gone: Firm = { ...f, status: 'dissolved', dissolvedAt: now.toISOString() };
  saveFirm(gone);
  for (const a of storedAgents(firmId)) if (!a.retired) retireAgent(a.id, DISSOLVED_REASON, now);
  return gone;
}

/**
 * Sells a bankrupt (or dissolved) firm's dark tower to `buyerFirmId`: it stays on its plot
 * and is re-clad in the buyer's root. Records `tower.sold` with the price
 * (ruling 6's `salePrice` of its floors unless the treasury names one). Null
 * when the tower is not dark, already sold, or the buyer cannot buy.
 */
export function sellTower(agentId: string, buyerFirmId: string, price?: number): Agent | null {
  const a = storedAgent(agentId);
  const buyer = firm(buyerFirmId);
  if (!a || !buyer || buyer.status !== 'active' || buyer.id === a.firmId) return null;
  if (!forSale(a)) return null;
  const sold: StoredAgent = { ...a, soldTo: buyer.id };
  saveAgent(sold);
  const cost = price ?? salePrice(earnedFloors(agentTowerId(a.id)).length);
  record('tower.sold', { from: a.firmId, to: buyer.id, price: cost, agentId });
  return publicAgent(sold);
}

/** A firm's working agents with no run in a live stage, by tower. */
export function idleAgents(firmId: string): Agent[] {
  const live = openDb().prepare("SELECT json FROM runs WHERE stage != 'done'").all() as Array<{ json: string }>;
  const busy = new Set(live.map((r) => (JSON.parse(r.json) as { agentId?: string }).agentId));
  return listAgents(firmId).filter((a) => !a.retired && !busy.has(a.id));
}

export type { Genome };

/**
 * The agent as a genome Beagle's validate() accepts (ruling 22). Beagle knows
 * only `claude:` and `ollama:` models, so an `anthropic:` agent maps to
 * `claude:` with a note saying it runs on the API key here.
 */
export function toGenome(a: Agent): Genome {
  const g: Genome = {
    id: a.id,
    name: a.name,
    model: a.model,
    instructions: a.instructions,
    tools: [...a.tools],
    workflow: a.workflow.shape === 'vote' ? { shape: 'vote', n: a.workflow.n } : { shape: a.workflow.shape },
    memory: { examples: a.memory.examples },
  };
  if (a.model.startsWith('anthropic:')) {
    g.model = `claude:${a.model.slice('anthropic:'.length)}`;
    g.note = 'runs on the Anthropic API key in Palimpsest (anthropic:), mapped to claude: for Beagle';
  }
  return g;
}

/**
 * Stores a firm founded from within (Stage 7, engine/market/founding.ts),
 * which records it as `firm.founded` in the same write. Its quarter is the
 * next plot on the district spiral (`nextSlot`), as a seeded firm's.
 */
export function saveFoundedFirm(f: Omit<Firm, 'slot'>): Firm {
  const stored: Firm = { ...f, slot: nextSlot('firm', f.id) };
  saveFirm(stored);
  return stored;
}

/**
 * Moves a working agent to `firmId` (a spin-off's founder, Stage 7): its
 * tower leaves its old quarter for the lowest free plot of the new one,
 * keeping its floors, its record and its lineage. Records nothing: the
 * founding's `firm.founded` carries the moved agent whole. Null when the
 * agent is missing or retired, or the firm is missing, not active or full.
 */
export function moveAgentTo(agentId: string, firmId: string): Agent | null {
  const a = storedAgent(agentId);
  const f = firm(firmId);
  if (!a || a.retired || !f || f.status !== 'active') return null;
  const taken = new Set(storedAgents(firmId).filter(standing).map((x) => x.towerIndex));
  if (taken.size >= MAX_TOWERS) return null;
  let towerIndex = 0;
  while (taken.has(towerIndex)) towerIndex += 1;
  const moved: StoredAgent = { ...a, firmId, towerIndex };
  saveAgent(moved);
  return publicAgent(moved);
}
