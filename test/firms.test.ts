import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { realRunner, setRunner } from '../engine/exec.js';
import { entries } from '../engine/ledger.js';
import {
  agent,
  firm,
  hire,
  hireSeed,
  idleAgents,
  installedModels,
  listAgents,
  listFirms,
  quarters,
  resolveModel,
  remodelAgents,
  retierAgent,
  retireAgent,
  reviveAgents,
  retireFirm,
  ROSTER,
  SEED_FIRMS,
  seedFirms,
  sellTower,
  toGenome,
} from '../engine/market/firms.js';
import { NEVER_LINE, readPersona } from '../engine/market/firms.js';
import { SYSTEM_PATH } from '../engine/market/sandbox.js';
import { layEarnedFloor } from '../engine/repos.js';
import { getSettings, patchSettings } from '../engine/settings.js';
import { netCard } from '../engine/school/nets.js';
import { graduates } from '../engine/school/lora.js';
import { firstRefusal, installRoster, schoolRoster } from '../engine/school/roster.js';
import { startServer } from '../engine/server.js';
import { repoMarketDefaults } from '../shared/market-rules.js';
import type { Agent, Floor, Graduate, Repo } from '../shared/types.js';
import { bredVoyage, readyArena } from './roster-fixtures.js';
import { constant, installNet } from './school-fixtures.js';

/** What `ollama list` showed on his Mac on 2026-11-09 (plan header). */
const INSTALLED = [
  'qwen3-coder:30b-a3b-q4_K_M',
  'gpt-oss:20b',
  'qwen2.5-coder:7b',
  'qwen3:1.7b',
  'qwen2.5vl:7b',
  'llama3.1:8b',
  'llama3.2:latest',
  'nomic-embed-text:latest',
];

let tempDir: string;
let previousHome: string | undefined;

beforeEach(() => {
  previousHome = process.env.PALIMPSEST_HOME;
  tempDir = mkdtempSync(join(tmpdir(), 'palimpsest-firms-test-'));
  process.env.PALIMPSEST_HOME = tempDir;
});

afterEach(() => {
  setRunner(realRunner);
  if (previousHome === undefined) delete process.env.PALIMPSEST_HOME;
  else process.env.PALIMPSEST_HOME = previousHome;
  rmSync(tempDir, { recursive: true, force: true });
});

function storeRepo(fullName: string, slot: number): void {
  const repo: Repo = {
    fullName,
    private: false,
    defaultBranch: 'main',
    language: null,
    description: null,
    connected: true,
    pushMode: false,
    root: 'gothic',
    slot,
    status: 'ready',
    error: null,
    connectedAt: new Date(Date.UTC(2026, 0, 1 + slot)).toISOString(),
    analyzedAt: null,
    ...repoMarketDefaults(),
  };
  openDb().prepare('INSERT INTO repos (full_name, json) VALUES (?, ?)').run(fullName, JSON.stringify(repo));
}

/** A copy of Beagle's genome validate() (beagle/src/genome.ts), with Palimpsest's tool names as the arena's tools. */
const SHAPES = ['single', 'plan-then-answer', 'self-check', 'vote'];
function beagleValidate(x: unknown, tools: string[]): void {
  const g = x as {
    id?: string;
    name?: string;
    model?: unknown;
    instructions?: unknown;
    tools?: unknown;
    workflow?: { shape?: string; n?: number };
    memory?: { examples?: number };
  };
  if (!g || typeof g !== 'object') throw new Error('not a genome');
  const bad = (why: string): never => {
    throw new Error(`genome "${g.name ?? g.id ?? '?'}": ${why}`);
  };
  if (!g.id || !g.name) bad('needs an id and a name');
  if (typeof g.model !== 'string' || !/^(claude|ollama):\S+$/.test(g.model)) bad('model must be claude:<name> or ollama:<name>');
  if (typeof g.instructions !== 'string' || !g.instructions.trim()) bad('instructions are empty');
  if (!Array.isArray(g.tools)) bad('tools must be a list');
  for (const t of g.tools as string[]) if (!tools.includes(t)) bad(`unknown tool "${t}"`);
  if (!g.workflow || !SHAPES.includes(g.workflow.shape ?? '')) bad('workflow shape');
  if (g.workflow!.shape === 'vote') {
    if (g.workflow!.n === undefined) bad('a vote needs n');
    if (!Number.isInteger(g.workflow!.n) || g.workflow!.n! < 2 || g.workflow!.n! > 7) bad('n must be 2 to 7');
  }
  if (!g.memory || !Number.isInteger(g.memory.examples) || g.memory.examples! < 0 || g.memory.examples! > 8) {
    bad('examples must be 0 to 8');
  }
}
function agentLine(id: string): string {
  return readPersona(id).line;
}
const TOOLS = ['read', 'edit', 'write', 'glob', 'grep', 'run'];

test('seedFirms is idempotent and allocates five firm slots after existing repo slots', () => {
  storeRepo('connor/one', 0);
  storeRepo('connor/two', 1);
  storeRepo('connor/three', 2);
  seedFirms(INSTALLED);
  seedFirms(INSTALLED);
  const firms = listFirms();
  assert.deepEqual(
    firms.map((f) => f.id),
    ['ashlar-vane', 'quickset', 'meridian', 'kiln', 'sparrow'],
  );
  assert.deepEqual(
    firms.map((f) => f.slot),
    [3, 4, 5, 6, 7],
  );
  assert.equal(listAgents().length, 10);
  assert.equal(firm('ashlar-vane')?.name, 'Ashlar & Vane');
  assert.equal(firm('ashlar-vane')?.root, 'gothic');
  assert.equal(firm('quickset')?.root, 'chicago');
  assert.equal(firm('meridian')?.root, 'beauxarts');
  assert.equal(firm('kiln')?.root, 'roman');
  assert.equal(firm('sparrow')?.root, 'pagoda');
  assert.ok(firms.every((f) => f.balance === 300 && f.status === 'active'));
});

test('seedFirms records firm.seeded and agent.seeded once each', () => {
  seedFirms(INSTALLED);
  seedFirms(INSTALLED);
  const log = entries();
  const firmRows = log.filter((e) => e.kind === 'firm.seeded');
  const agentRows = log.filter((e) => e.kind === 'agent.seeded');
  assert.equal(firmRows.length, 5);
  assert.equal(agentRows.length, 10);
  for (const row of firmRows) {
    const f = (row.data as { firm: { id: string } }).firm;
    assert.deepEqual(row.data, { firm: firm(f.id) });
  }
  for (const row of agentRows) {
    const a = (row.data as { agent: Agent }).agent;
    assert.deepEqual(row.data, { agent: agent(a.id) });
  }
});

test('seeded firms carry the agents, models, shapes and silhouettes of the brief', () => {
  seedFirms(INSTALLED);
  const byName = new Map(listAgents().map((a) => [a.name, a]));
  const expect: Array<[string, string, string, string, string]> = [
    ['Ines Ashlar', 'ashlar-vane', 'claude:sonnet', 'self-check', 'lens'],
    ['Teodor Vane', 'ashlar-vane', 'claude:sonnet', 'self-check', 'lens'],
    ['Mack Quickset', 'quickset', 'claude:haiku', 'single', 'cantilever'],
    ['Priya Rao', 'quickset', 'claude:haiku', 'single', 'cantilever'],
    ['Ola Bergstrom', 'quickset', 'claude:sonnet', 'single', 'cantilever'],
    ['Hal Meridian', 'meridian', 'claude:opus', 'plan-then-answer', 'needle'],
    ['Oskar Kiln', 'kiln', 'ollama:qwen3-coder:30b-a3b-q4_K_M', 'plan-then-answer', 'plain'],
    ['Bruno Kiln', 'kiln', 'ollama:qwen3-coder:30b-a3b-q4_K_M', 'plan-then-answer', 'plain'],
    ['Wren Sparrow', 'sparrow', 'ollama:qwen2.5-coder:7b', 'vote', 'plain'],
    ['Juno Pike', 'sparrow', 'ollama:qwen3:1.7b', 'vote', 'plain'],
  ];
  for (const [name, firmId, model, shape, silhouette] of expect) {
    const a = byName.get(name);
    assert.ok(a, `${name} is seeded`);
    assert.equal(a.firmId, firmId, name);
    assert.equal(a.model, model, name);
    assert.equal(a.workflow.shape, shape, name);
    assert.equal(a.silhouette, silhouette, name);
    assert.equal(a.retired, false, name);
    assert.deepEqual(a.tools, TOOLS, name);
    assert.ok(a.instructions.length > 400, `${name} has a persona body`);
  }
  assert.equal(byName.get('Wren Sparrow')!.workflow.n, 3);
  assert.deepEqual(byName.get('Hal Meridian')!.bidsOn, ['high']);
  // Every persona reads as its own person: no two bodies alike.
  const bodies = new Set(listAgents().map((a) => a.instructions));
  assert.equal(bodies.size, 10);
});

test('agents whose model is not installed seed as retired', () => {
  seedFirms([]);
  for (const a of listAgents()) {
    if (a.model.startsWith('ollama:')) {
      assert.equal(a.retired, true, a.name);
      assert.equal(a.retiredReason, 'model not installed', a.name);
    } else {
      assert.equal(a.retired, false, a.name);
      assert.equal(a.retiredReason, null, a.name);
    }
  }
  // A firm with no installed model keeps its plot but stands no towers.
  const kiln = quarters().find((q) => q.firmId === 'kiln');
  assert.ok(kiln);
  assert.equal(kiln.towers.length, 0);
});

test('resolveModel picks the installed tag', () => {
  assert.equal(resolveModel('qwen3-coder:30b-a3b', INSTALLED), 'qwen3-coder:30b-a3b-q4_K_M');
  assert.equal(resolveModel('gpt-oss:20b', INSTALLED), 'gpt-oss:20b');
  assert.equal(resolveModel('qwen3:1.7b', INSTALLED), 'qwen3:1.7b');
  assert.equal(resolveModel('qwen2.5-coder:7b', ['qwen2.5vl:7b']), null);
  assert.equal(resolveModel('qwen3-coder:30b-a3b', []), null);
});

test('installedModels reads ollama list through the runner and is empty when Ollama is not running', async () => {
  const calls: string[][] = [];
  const paths: Array<string | undefined> = [];
  setRunner(async (cmd, args, opts) => {
    calls.push([cmd, ...args]);
    paths.push(opts?.env?.PATH);
    return {
      stdout:
        'NAME                          ID              SIZE      MODIFIED\n' +
        'qwen3-coder:30b-a3b-q4_K_M    06c1097efce0    18 GB     3 weeks ago\n' +
        'Warning: client version is 0.12.1, server version is 0.12.3\n' +
        'gpt-oss:20b                   aa4295ac10c3    13 GB     2 months ago\n',
      stderr: '',
      code: 0,
    };
  });
  assert.deepEqual(await installedModels(), ['qwen3-coder:30b-a3b-q4_K_M', 'gpt-oss:20b']);
  assert.deepEqual(calls, [['ollama', 'list']]);
  assert.deepEqual(paths, [SYSTEM_PATH.join(':')], "run on the system PATH, not the engine's own");

  setRunner(async () => {
    throw new Error('spawn ollama ENOENT');
  });
  assert.deepEqual(await installedModels(), []);
  setRunner(async () => ({ stdout: '', stderr: 'could not connect to ollama app', code: 1 }));
  assert.deepEqual(await installedModels(), []);
});

test('installedModels asks the Ollama host his settings name, so a non-default host does not retire every local agent', async () => {
  patchSettings({ ollamaHost: '10.0.0.7:11500' });
  const hosts: Array<string | undefined> = [];
  setRunner(async (_cmd, _args, opts) => {
    hosts.push(opts?.env?.OLLAMA_HOST);
    return { stdout: 'NAME          ID              SIZE      MODIFIED\nqwen3:1.7b    06c1097efce0    1 GB      3 weeks ago\n', stderr: '', code: 0 };
  });
  assert.deepEqual(await installedModels(), ['qwen3:1.7b']);
  assert.deepEqual(hosts, ['http://10.0.0.7:11500']);
});

test("every agent's genome passes a copy of Beagle's validate rules", () => {
  seedFirms(INSTALLED);
  const everyone: Agent[] = [...listAgents()];
  for (let i = 0; i < ROSTER.length; i++) {
    const firmId = SEED_FIRMS[i % SEED_FIRMS.length].firm.id;
    const hired = hire(firmId);
    if (hired) everyone.push(hired);
  }
  assert.ok(everyone.length >= 14);
  for (const a of everyone) {
    const g = toGenome(a);
    assert.doesNotThrow(() => beagleValidate(g, TOOLS), a.name);
    assert.equal(g.id, a.id);
    assert.equal(g.instructions, a.instructions);
  }
  // An Anthropic API agent maps to claude: with a note.
  const api: Agent = { ...everyone[0], model: 'anthropic:claude-sonnet-4-5' };
  const g = toGenome(api);
  assert.equal(g.model, 'claude:claude-sonnet-4-5');
  assert.match(g.note ?? '', /anthropic/i);
  assert.doesNotThrow(() => beagleValidate(g, TOOLS));
});

test('seeded agents carry seeded lineage', () => {
  seedFirms(INSTALLED);
  for (const a of listAgents()) {
    assert.equal(a.lineage.origin, 'seeded');
    assert.deepEqual(a.lineage.parents, []);
    assert.equal(a.lineage.generation, 0);
    assert.ok(Number.isFinite(Date.parse(a.lineage.at)));
    assert.ok(a.memory.examples >= 0 && a.memory.examples <= 8);
  }
});

test('quarters carry one agent tower per active agent with the firm root and silhouette', () => {
  seedFirms(INSTALLED.filter((m) => m !== 'qwen3:1.7b'));
  const floor: Floor = {
    id: 'job-1-agent',
    repo: 'connor/one',
    kind: 'pr',
    refs: ['#4'],
    title: 'Fix the empty state',
    at: '2026-11-10T10:00:00.000Z',
    era: 'glass',
    size: 'small',
    lines: 40,
    claude: true,
    founding: false,
    url: null,
  };
  layEarnedFloor('agent:ines-ashlar', floor);
  const qs = quarters();
  assert.equal(qs.length, 5);
  const counts = Object.fromEntries(qs.map((q) => [q.firmId, q.towers.length]));
  assert.deepEqual(counts, { 'ashlar-vane': 2, quickset: 3, meridian: 1, kiln: 2, sparrow: 1 });
  for (const q of qs) {
    const f = firm(q.firmId)!;
    assert.equal(q.slot, f.slot);
    assert.equal(q.root, f.root);
    assert.equal(q.dark, false);
    for (const t of q.towers) {
      const a = agent(t.agentId!)!;
      assert.equal(t.kind, 'agent');
      assert.equal(t.firmId, q.firmId);
      assert.equal(t.root, f.root);
      assert.equal(t.silhouette, a.silhouette);
      assert.equal(t.datumIndex, 0);
      assert.equal(a.retired, false);
    }
  }
  const ines = qs.find((q) => q.firmId === 'ashlar-vane')!.towers.find((t) => t.agentId === 'ines-ashlar')!;
  assert.equal(ines.floors.length, 1);
  assert.equal(ines.floors[0].title, 'Fix the empty state');
});

test('hire adds a roster agent with roster lineage and refuses a fifth tower', () => {
  seedFirms(INSTALLED);
  // Quickset stands three towers; one hire fills the fourth plot.
  const first = hire('quickset');
  assert.ok(first);
  assert.equal(first.lineage.origin, 'roster');
  assert.equal(first.firmId, 'quickset');
  assert.equal(first.silhouette, 'needle');
  assert.equal(first.towerIndex, 3);
  assert.ok(ROSTER.some((r) => r.name === first.name));
  assert.equal(hire('quickset'), null, 'a fifth tower is refused');
  const hiredRows = entries().filter((e) => e.kind === 'agent.hired');
  assert.equal(hiredRows.length, 1);
  assert.deepEqual(hiredRows[0].data, { agent: agent(first.id) });
  // The same specialist is never hired twice.
  const second = hire('meridian');
  assert.ok(second);
  assert.notEqual(second.name, first.name);
  assert.equal(quarters().find((q) => q.firmId === 'quickset')!.towers.length, 4);
});

test("a graduate of the school joins a firm on the collegiate root, with school lineage, and its tower stands in the firm's quarter", () => {
  seedFirms(INSTALLED);
  // A graduate as lora.ts graduate() stores it (Task 27), unhired; the roster names it and makeAgent hires it.
  const made: Graduate = {
    id: 'grad-qwen25c7-1',
    model: 'mlx:grad-qwen25c7-1',
    base: 'mlx-community/Qwen2.5-Coder-7B-Instruct-4bit',
    loraId: 'lora-1',
    sealed: { value: 0.62, lo: 0.5, hi: 0.74, n: 12 },
    baseSealed: { value: 0.41, lo: 0.29, hi: 0.53, n: 12 },
    vsBase: { diff: 0.21, lo: 0.06, hi: 0.36 },
    examples: 112,
    arenas: ['arena-1'],
    at: '2026-11-11T04:00:00.000Z',
    agentId: null,
  };
  openDb().prepare('INSERT INTO graduates (id, json) VALUES (?, ?)').run(made.id, JSON.stringify(made));
  const seed = schoolRoster().find((s) => s.id === 'grad-qwen25c7-1')!;
  assert.ok(seed, 'the graduate is on the Institute roster under its own id');
  const g = hireSeed('ashlar-vane', seed);
  assert.ok(g);
  assert.equal(g.id, 'grad-qwen25c7-1');
  assert.equal(g.name, 'Ada Quarry', 'the first graduate takes the first name');
  assert.equal(g.firmId, 'ashlar-vane');
  assert.equal(g.lineage.origin, 'school');
  assert.equal(g.model, 'mlx:grad-qwen25c7-1');
  assert.equal(g.towerIndex, 2, 'the lowest free plot');
  assert.equal(g.retired, false);
  assert.equal(graduates()[0].agentId, 'grad-qwen25c7-1', 'the graduate names the agent it became once hired');
  const hiredRows = entries().filter((e) => e.kind === 'agent.hired');
  assert.equal(hiredRows.length, 1);
  assert.deepEqual(hiredRows[0].data, { agent: agent(g.id) });
  const q = quarters().find((x) => x.firmId === 'ashlar-vane')!;
  const t = q.towers.find((x) => x.agentId === g.id)!;
  assert.equal(t.root, 'collegiate', "a graduate's tower stands on the Institute's root, not the firm's");
  assert.equal(t.school, true);
  assert.equal(q.root, 'gothic', "the quarter itself keeps the firm's root");
  assert.ok(q.towers.filter((x) => x.agentId !== g.id).every((x) => x.root === 'gothic'));
  assert.equal(hireSeed('ashlar-vane', seed), null, 'never hired twice');
});

test('retiring frees the plot; a bankrupt firm goes dark and a sold tower is re-clad by its buyer', () => {
  seedFirms(INSTALLED);
  retireAgent('priya-rao', 'left the firm');
  assert.equal(agent('priya-rao')!.retired, true);
  assert.equal(agent('priya-rao')!.retiredReason, 'left the firm');
  assert.equal(quarters().find((q) => q.firmId === 'quickset')!.towers.length, 2);
  assert.ok(entries().some((e) => e.kind === 'agent.retired'));
  assert.ok(!idleAgents('quickset').some((a) => a.id === 'priya-rao'));

  retireFirm('sparrow');
  assert.equal(firm('sparrow')!.status, 'bankrupt');
  const dark = quarters().find((q) => q.firmId === 'sparrow')!;
  assert.equal(dark.dark, true);
  assert.equal(dark.towers.length, 2);
  assert.ok(dark.towers.every((t) => t.dark === true));
  assert.ok(listAgents('sparrow').every((a) => a.retired));

  sellTower('wren-sparrow', 'quickset');
  const after = quarters().find((q) => q.firmId === 'sparrow')!;
  const sold = after.towers.find((t) => t.agentId === 'wren-sparrow')!;
  assert.equal(sold.dark, false);
  assert.equal(sold.firmId, 'quickset');
  assert.equal(sold.root, 'chicago');
  assert.ok(entries().some((e) => e.kind === 'tower.sold'));
});

test('idle agents are the active agents of a firm with no live run', () => {
  seedFirms(INSTALLED);
  assert.deepEqual(
    idleAgents('ashlar-vane').map((a) => a.id),
    ['ines-ashlar', 'teodor-vane'],
  );
  openDb()
    .prepare('INSERT INTO runs (id, job_id, repo, stage, json) VALUES (?, ?, ?, ?, ?)')
    .run('run-1', 'job-1', 'connor/one', 'working', JSON.stringify({ id: 'run-1', agentId: 'ines-ashlar', stage: 'working' }));
  assert.deepEqual(
    idleAgents('ashlar-vane').map((a) => a.id),
    ['teodor-vane'],
  );
});

test('startServer does not seed firms', async () => {
  setRunner(async (cmd, args) => {
    if (cmd === 'ollama' || args.includes('ollama')) throw new Error('startServer must never call ollama');
    throw new Error(`unexpected command ${cmd}`);
  });
  const settingsPath = join(tempDir, 'claude-settings.json');
  writeFileSync(settingsPath, '{}');
  const server = await startServer({ port: 0, claudeSettingsPath: settingsPath });
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/city`);
    assert.equal(res.status, 200);
    assert.equal(listFirms().length, 0);
    assert.ok(!entries().some((e) => e.kind === 'firm.seeded'));
  } finally {
    await server.close();
  }
});

test('reviveAgents brings back an agent whose model is now installed, on the lowest free plot', () => {
  seedFirms(INSTALLED.filter((m) => m !== 'qwen3:1.7b'));
  assert.equal(agent('juno-pike')!.towerIndex, 1);
  // Meanwhile Sparrow hires into Juno's empty plot.
  const hired = hire('sparrow');
  assert.ok(hired);
  assert.equal(hired.towerIndex, 1);
  // An agent retired for another reason is never revived.
  retireAgent('priya-rao', 'left the firm');

  const revived = reviveAgents(INSTALLED);
  assert.deepEqual(
    revived.map((a) => a.id),
    ['juno-pike'],
  );
  const juno = agent('juno-pike')!;
  assert.equal(juno.retired, false);
  assert.equal(juno.retiredReason, null);
  assert.equal(juno.model, 'ollama:qwen3:1.7b');
  assert.equal(juno.towerIndex, 2);
  const indexes = quarters()
    .find((q) => q.firmId === 'sparrow')!
    .towers.map((t) => agent(t.agentId!)!.towerIndex);
  assert.deepEqual(indexes, [0, 1, 2]);
  assert.equal(agent('priya-rao')!.retired, true);
  const rows = entries().filter((e) => e.kind === 'agent.revived');
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].data, { agent: juno });
  // Idempotent: nothing more to revive.
  assert.deepEqual(reviveAgents(INSTALLED), []);
});

test('reviveAgents leaves an agent retired while its model is still missing or its quarter is full', () => {
  seedFirms(INSTALLED.filter((m) => m !== 'qwen3:1.7b'));
  assert.deepEqual(reviveAgents(INSTALLED.filter((m) => m !== 'qwen3:1.7b')), []);
  assert.ok(hire('sparrow'));
  assert.ok(hire('sparrow'));
  assert.ok(hire('sparrow'));
  assert.deepEqual(reviveAgents(INSTALLED), []);
  assert.equal(agent('juno-pike')!.retiredReason, 'model not installed');
});

test('roster persona lines carry a person, not a job title', () => {
  for (const r of ROSTER) assert.doesNotMatch(agentLine(r.id), /from the roster/i, r.name);
});

// ---------------------------------------------------------------- the school's roster (Phase 4 Task 23)

const SCHOOL_NOW = Date.parse('2026-11-12T09:00:00.000Z');
const DAY_MS = 24 * 3600_000;

test('the commissioning firm hires the champion first for 7 days', () => {
  seedFirms(INSTALLED);
  patchSettings({ school: { ...getSettings().school, enabled: true } });
  const uninstall = installRoster({ trusted: () => true });
  try {
    readyArena('arena-1', 'connor/one');
    const ended = SCHOOL_NOW - DAY_MS;
    bredVoyage({ id: 'v-1', arena: 'arena-1', repo: 'connor/one', starter: 'bruno-kiln', genome: 'g-sharp', endedAt: new Date(ended).toISOString(), commissionedBy: 'quickset' });
    assert.equal(firstRefusal('bred-g-sharp', SCHOOL_NOW), 'quickset');
    // another firm, inside the 7 days, is offered the hand-written roster instead
    const other = hire('meridian', new Date(SCHOOL_NOW));
    assert.equal(other?.id, ROSTER[0].id);
    // the commissioning firm hires its champion
    const own = hire('quickset', new Date(SCHOOL_NOW));
    assert.equal(own?.id, 'bred-g-sharp');
    assert.equal(own?.lineage.origin, 'school');
    assert.equal(firstRefusal('bred-g-sharp', SCHOOL_NOW), null, 'hired, nobody holds a refusal on it');

    // a second champion the same firm commissioned: once its 7 days are over, anyone may hire it
    bredVoyage({ id: 'v-2', arena: 'arena-1', repo: 'connor/one', starter: 'bruno-kiln', genome: 'g-keen', endedAt: new Date(ended).toISOString(), commissionedBy: 'quickset' });
    assert.equal(hire('meridian', new Date(ended + 7 * DAY_MS - 1))?.id, ROSTER[1].id);
    assert.equal(hire('meridian', new Date(ended + 7 * DAY_MS))?.id, 'bred-g-keen');
  } finally {
    uninstall();
  }
});

test('hire prefers a school agent only where the router is trusted', () => {
  seedFirms(INSTALLED);
  patchSettings({ school: { ...getSettings().school, enabled: true } });
  readyArena('arena-1', 'connor/one');
  bredVoyage({ id: 'v-1', arena: 'arena-1', repo: 'connor/one', starter: 'bruno-kiln', genome: 'g-sharp', endedAt: new Date(SCHOOL_NOW - DAY_MS).toISOString() });

  // nothing installed: Phase 2's hire exactly
  assert.equal(hire('meridian', new Date(SCHOOL_NOW))?.id, ROSTER[0].id);

  // installed, the router as its card has it: a trusted version on too few labels is not trusted, so Phase 2 still
  let uninstall = installRoster();
  try {
    installNet(constant('router', 1, 0.7));
    assert.notEqual(netCard('router', SCHOOL_NOW).status, 'trusted');
    assert.equal(hire('meridian', new Date(SCHOOL_NOW))?.id, ROSTER[1].id);
  } finally {
    uninstall();
  }

  uninstall = installRoster({ trusted: () => true });
  try {
    // trusted: the school's agent before the hand-written roster
    assert.equal(hire('meridian', new Date(SCHOOL_NOW))?.id, 'bred-g-sharp');
    assert.equal(hire('meridian', new Date(SCHOOL_NOW)), null, 'a fifth tower is refused');
    // trusted with no school agent left: the hand-written roster in its own order
    assert.equal(hire('kiln', new Date(SCHOOL_NOW))?.id, ROSTER[2].id);
  } finally {
    uninstall();
  }
  const hired = entries().filter((e) => e.kind === 'agent.hired').map((e) => (e.data as { agent: Agent }).agent.id);
  assert.deepEqual(hired, [ROSTER[0].id, ROSTER[1].id, 'bred-g-sharp', ROSTER[2].id]);
});

test("Bruno Kiln moves off gpt-oss:20b to the installed qwen3-coder on the next start, once, keeping everything else", async () => {
  seedFirms(INSTALLED);
  // His database: Bruno seeded on gpt-oss:20b before the move.
  const old = { ...(agent('bruno-kiln') as Agent), model: 'ollama:gpt-oss:20b' as const };
  openDb().prepare('UPDATE agents SET json = ? WHERE id = ?').run(JSON.stringify(old), old.id);
  const moved = remodelAgents(INSTALLED);
  assert.deepEqual(moved.map((a) => [a.id, a.model]), [['bruno-kiln', 'ollama:qwen3-coder:30b-a3b-q4_K_M']]);
  const now = agent('bruno-kiln') as Agent;
  assert.deepEqual({ ...now, model: old.model }, old, 'only the model changed');
  assert.equal(now.maxTurns, 40);
  const row = entries().filter((e) => e.kind === 'agent.remodelled').at(-1);
  assert.deepEqual(row?.data, { agent: now, from: 'ollama:gpt-oss:20b', to: 'ollama:qwen3-coder:30b-a3b-q4_K_M' });
  // Once: the next start finds nothing to move.
  assert.deepEqual(remodelAgents(INSTALLED), []);
  // Replay reads the move from the ledger alone.
  const { replay } = await import('../engine/market/replay.js');
  assert.equal(replay(entries()).agents['bruno-kiln'].model, 'ollama:qwen3-coder:30b-a3b-q4_K_M');
});

test('the move waits while its model is not installed, and leaves a retired agent alone', () => {
  seedFirms(INSTALLED);
  const old = { ...(agent('bruno-kiln') as Agent), model: 'ollama:gpt-oss:20b' as const };
  openDb().prepare('UPDATE agents SET json = ? WHERE id = ?').run(JSON.stringify(old), old.id);
  assert.deepEqual(remodelAgents(INSTALLED.filter((m) => !m.startsWith('qwen3-coder'))), []);
  assert.equal(agent('bruno-kiln')?.model, 'ollama:gpt-oss:20b');
  retireFirm('kiln');
  assert.deepEqual(remodelAgents(INSTALLED), []);
  assert.equal(agent('bruno-kiln')?.model, 'ollama:gpt-oss:20b');
});

// ---------------------------------------------------------------- a second and third capable worker (Dec 2)

test('Anselm Rook is on the roster for every tier now, as Sabine Okoro is', () => {
  const anselm = ROSTER.find((r) => r.id === 'anselm-rook');
  assert.deepEqual(anselm?.bidsOn, ['low', 'normal', 'high']);
});

test("the roster holds a Claude Sonnet hire for every tier whose specialty is not Sabine Okoro's, with a persona of its own", () => {
  const sabine = ROSTER.find((r) => r.id === 'sabine-okoro')!;
  const tamsin = ROSTER.find((r) => r.id === 'tamsin-hale');
  assert.ok(tamsin, 'Tamsin Hale is on the roster');
  assert.equal(tamsin.model, 'claude:sonnet');
  assert.deepEqual(tamsin.bidsOn, ['low', 'normal', 'high']);
  assert.notEqual(tamsin.specialty, sabine.specialty);
  assert.equal(tamsin.specialty, 'bug fixes');
  const p = readPersona('tamsin-hale');
  assert.doesNotMatch(p.line, /from the roster/i);
  assert.ok(p.body.split('\n').some((l) => l.trim() === NEVER_LINE), 'her persona carries the never list');
  assert.match(p.body, /"price": \d+/);
});

test('a grant hire through hireSeed records no fee and the grant, and the firm keeps its credits', async () => {
  seedFirms(INSTALLED);
  const seed = ROSTER.find((r) => r.id === 'tamsin-hale')!;
  const a = hireSeed('kiln', seed, new Date('2026-12-02T20:00:00.000Z'), { grant: { by: 'city', reason: 'a Claude worker for Kiln' } });
  assert.ok(a);
  assert.equal(a.firmId, 'kiln');
  assert.equal(a.towerIndex, 2);
  assert.equal(a.lineage.origin, 'roster');
  assert.equal(a.temperament, 'specialist in bug fixes');
  const row = entries().filter((e) => e.kind === 'agent.hired').at(-1);
  assert.deepEqual(row?.data, { agent: a, fee: 0, grant: { by: 'city', reason: 'a Claude worker for Kiln' } });
  assert.equal(entries().filter((e) => e.kind === 'credits.moved').length, 0, 'no money moves');
  const { firmDeals } = await import('../engine/market/firm-story.js');
  assert.equal(firmDeals('kiln').find((d) => d.agentId === 'tamsin-hale')?.price, 0);
  // A plain hire still records only the agent.
  const plain = hireSeed('sparrow', ROSTER[0]);
  assert.deepEqual(entries().filter((e) => e.kind === 'agent.hired').at(-1)?.data, { agent: plain });
});

test('retierAgent changes only the tiers a working agent bids on, records it once, and replay follows', async () => {
  seedFirms(INSTALLED);
  const before = agent('oskar-kiln') as Agent;
  const after = retierAgent('oskar-kiln', ['high', 'low', 'normal', 'low'], new Date('2026-12-02T20:00:00.000Z'));
  assert.deepEqual(after?.bidsOn, ['low', 'normal', 'high'], 'in tier order, no repeats');
  assert.deepEqual({ ...(agent('oskar-kiln') as Agent), bidsOn: before.bidsOn }, before, 'only the tiers changed');
  const rows = entries().filter((e) => e.kind === 'agent.retiered');
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].data, { agent: after, from: ['normal', 'high'], to: ['low', 'normal', 'high'], at: '2026-12-02T20:00:00.000Z' });
  // The same tiers again change nothing and record nothing.
  assert.deepEqual(retierAgent('oskar-kiln', ['low', 'normal', 'high'])?.bidsOn, ['low', 'normal', 'high']);
  assert.equal(entries().filter((e) => e.kind === 'agent.retiered').length, 1);
  const { replay } = await import('../engine/market/replay.js');
  assert.deepEqual(replay(entries()).agents['oskar-kiln'].bidsOn, ['low', 'normal', 'high']);
});

test('retierAgent refuses an unknown or retired agent and an empty or unknown tier list', () => {
  seedFirms(INSTALLED);
  assert.equal(retierAgent('nobody', ['low']), null);
  assert.equal(retierAgent('oskar-kiln', []), null);
  assert.equal(retierAgent('oskar-kiln', ['huge' as never]), null);
  retireFirm('kiln');
  assert.equal(retierAgent('oskar-kiln', ['low']), null);
  assert.deepEqual(agent('oskar-kiln')?.bidsOn, ['normal', 'high']);
  assert.equal(entries().filter((e) => e.kind === 'agent.retiered').length, 0);
});
