import type { Agent, AgentDetail, FirmView, Job, RunView } from '../../../shared/types';
import { rivalWord } from '../../../shared/school-rules.js';
import { api, type EngineEvent } from '../api';
import { placeHref } from '../router';
import { cleanText } from './board';
import { el, plural } from './controls';
import { issueBlocks } from './detail';
import { balanceHead, drawIn, empty, forget, pageSection, para, slimBar, type PageRow } from './firm';
import { agentReadouts, calibrationLine, calibrationReadouts, runReadouts, runState } from './firms-words';
import { ERA_NAMES, floorList, ROOT_NAMES, type MarketNames } from './inspector';
import { osKey } from './os/control';
import { mountPage, type OsPage } from './os/page';
import type { OsCity } from './os/pins';
import { readoutRow, type Readout } from './os/readout';
import { blockNodes, coalesce, pageLink } from './pages';
import { lineageWords, longDate, shortDate, workflowWords } from './story';
import { bredLine, diffText, fixed, graduatedLine, intervalText, signed, sourcesLine } from './school-words';
import './firms.css';
import './firm-page.css';

export interface AgentPage {
  show(id: string): void;
  hide(): void;
}

export interface AgentPageOptions {
  listen(fn: (e: EngineEvent) => void): () => void;
  onDismiss(): void;
  /** The city under the pins: the agent's tower. */
  city?: OsCity;
  /** Follow the agent's figure through the city as it works (people.ts). */
  follow(agentId: string): void;
  /** Ride the lift up the agent's tower (Task 35). */
  rideUp(agentId: string): void;
}

const TOOL_WORDS: Record<string, string> = {
  read: 'read files',
  edit: 'edit files',
  write: 'write files',
  glob: 'find files by name',
  grep: 'search inside files',
  run: 'run commands in its sandbox',
};

const RUNS_SHOWN = 12;

/**
 * An agent's own page (#/agents/:id) on the page shell (stage 5, Task 15): the trail through its firm, its name, its
 * model, tiers and record as readouts, and its firm's balance instrument from Firms run the panel's width, so the
 * page reads as the same firm. Then its runs as rows; its own calibration, which every bid it makes is trimmed by;
 * its genome and lineage, the full reading behind Why; where the school made it, if it did; its tower floor by
 * floor, as the inspector lists a tower; and its persona in full. Follow, Ride up and the persona's jump are looks.
 * Its subject is its tower, pinned and locked while no row is aimed at. It only reads.
 */
export function createAgentPage(parent: HTMLElement, opts: AgentPageOptions): AgentPage {
  const page: OsPage = mountPage(parent, 'agentpage', { title: '', onDismiss: opts.onDismiss, city: opts.city, quietPins: false });
  page.sheet.root.classList.add('fp');
  const { head, list: body } = page;
  const title = head.querySelector<HTMLElement>('.sheet-title')!;
  const reads = el('div', 'fp-head-reads');
  const balance = el('div', 'fp-head-balance');
  const keys = el('div', 'fp-keys');
  const slim = slimBar();
  // The readouts and the page's looks share one line, as a Firms row has its keys at its right.
  const line = el('div', 'fp-head-line');
  line.append(reads, keys);
  head.append(line, balance, slim.root);

  const trouble = el('p', 'fp-trouble');
  trouble.hidden = true;
  const parts = {
    runs: el('div', 'fp-slot'),
    calibration: el('div', 'fp-slot'),
    genome: el('div', 'fp-slot'),
    // Where a school agent came from: the voyage that bred it, or the race it graduated by (Phase 4 Task 33).
    school: el('div', 'fp-slot'),
    // The Institute's family tree: its bases and every genome bred on them (Stage 3).
    family: el('div', 'fp-slot'),
    tower: el('div', 'fp-slot'),
    persona: el('div', 'fp-slot'),
  };
  body.append(trouble, ...Object.values(parts));

  let id: string | null = null;
  let detail: AgentDetail | null = null;
  let firms: FirmView[] = [];
  let jobs = new Map<string, Job>();
  let unlisten: (() => void) | null = null;
  let allRuns = false;
  const open = new Set<string>();

  const firmName = (x: string): string => cleanText(firms.find((f) => f.id === x)?.name ?? x, 80);

  const read = coalesce(async () => {
    const want = id;
    if (!want) return;
    try {
      const [d, fs, js] = await Promise.all([api.agent(want), api.firms(), api.jobs().catch(() => [...jobs.values()])]);
      if (want !== id) return;
      detail = d;
      firms = fs;
      jobs = new Map(js.map((j) => [j.id, j]));
      trouble.hidden = true;
    } catch (err) {
      if (want !== id) return;
      trouble.textContent = err instanceof Error && /unknown agent/.test(err.message) ? 'There is no such agent. It may belong to another city.' : `The engine did not answer. ${err instanceof Error ? err.message : String(err)}`;
      trouble.hidden = false;
    }
    render();
  });

  function onEvent(e: EngineEvent): void {
    if (!id) return;
    if (e.type === 'engine.reconnected') return read();
    const d = (e.data ?? {}) as Record<string, any>;
    const agentId = d.agentId ?? d.agent?.id ?? d.run?.agentId ?? d.bid?.agentId ?? d.site?.agentId ?? d.floor?.earned?.agentId ?? null;
    if (agentId === id || (detail && (d.firmId ?? d.run?.firmId) === detail.agent.firmId) || e.type === 'tower.sold' || e.type === 'merge.detected' || e.type === 'merge.reverted') read();
  }

  /** The agent in a sentence: its role at its firm, where its tower stands, and whether it retired. The title's hover. */
  function subLine(d: AgentDetail): string {
    const a = d.agent;
    const firm = d.firm ? cleanText(d.firm.name, 80) : a.firmId;
    const role = a.lineage.origin === 'roster' ? `${cleanText(a.temperament, 60).replace(/^specialist/, 'Specialist')} at ${firm}` : `Of ${firm}, ${cleanText(a.temperament, 60)}`;
    const floors = d.tower ? d.tower.floors.filter((f) => f.earned?.state !== 'scar').length : 0;
    const where = d.tower ? `Its tower stands in ${d.towerFirmId && d.towerFirmId !== a.firmId ? `${firmName(d.towerFirmId)}’s root now` : 'the firm’s quarter'}, ${plural(floors, 'floor')} up.` : 'It has no tower standing.';
    const state = a.retired ? ` Retired: ${cleanText(a.retiredReason ?? '', 80)}.` : '';
    return `${role}. ${where}${state}`;
  }

  // ---------------------------------------------------------------- the head

  function drawHead(d: AgentDetail, now: number): void {
    const a = d.agent;
    const said = agentReadouts(a, d.runs);
    drawIn(reads, JSON.stringify(said), () => [readoutRow(said)]);
    const f = d.firm;
    drawIn(balance, JSON.stringify(f ? [f.id, f.name, f.balance, f.status, f.negativeSince, f.benchedSince ?? null, f.bankruptAt, firms.map((x) => [x.status, x.balance]), Math.floor(now / 60_000)] : null), () => {
      if (!f) return [];
      const label = el('span', 'fp-balance-of');
      label.append(pageLink('fp-balance-firm', cleanText(f.name, 80), 'firm', f.id), ' holds');
      return [balanceHead(f, firms, now, label)];
    });
    drawIn(keys, a.id, () => {
      const name = cleanText(a.name, 80);
      const follow = osKey('Follow', 'look', () => opts.follow(a.id), { className: 'agent-follow' });
      follow.dataset.follow = a.id;
      follow.dataset.focus = 'follow';
      follow.setAttribute('aria-label', `Follow ${name} through the city`);
      const ride = osKey('Ride up', 'look', () => opts.rideUp(a.id), { className: 'agent-ride' });
      ride.dataset.ride = a.id;
      ride.dataset.focus = 'ride';
      ride.setAttribute('aria-label', `Ride up ${name}’s tower`);
      const jump = osKey('Read its persona', 'look', () => {
        const p = body.querySelector<HTMLElement>('.persona');
        const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
        p?.scrollIntoView({ block: 'start', behavior: still ? 'auto' : 'smooth' });
        p?.querySelector<HTMLElement>('.fp-sec-head')?.focus({ preventScroll: true });
      }, { className: 'agent-jump' });
      jump.dataset.focus = 'jump';
      return [follow, ride, jump];
    });
    slim.title.textContent = cleanText(a.name, 80);
    slim.figs.textContent = cleanText(a.model, 60);
  }

  // ---------------------------------------------------------------- runs

  function runsSection(d: AgentDetail): HTMLElement {
    const merged = d.runs.filter((r) => r.outcome === 'merged').length;
    const newest = [...d.runs].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    const rows: PageRow[] = (allRuns ? newest : newest.slice(0, RUNS_SHOWN)).map((r: RunView) => {
      const j = jobs.get(r.jobId);
      const when = el('time', 'fp-meta-when', shortDate(r.startedAt));
      when.dateTime = r.startedAt;
      const state = runState(r.outcome);
      return {
        cls: `agent-run ${r.outcome ?? 'live'}`,
        data: { run: r.id },
        meta: [el('span', 'fp-meta-k', state), when, el('span', 'fp-meta-when', cleanText(r.repo.split('/')[1] ?? r.repo, 60))],
        title: cleanText(j?.title ?? r.jobId, 140),
        href: placeHref('run', r.id),
        linkCls: 'round-title',
        reads: runReadouts(r.progress),
        why: [para('round-said', `${state.charAt(0).toUpperCase()}${state.slice(1)}, on ${cleanText(r.repo, 80)}. The credits are what the work cost its firm.`)],
        tone: r.outcome && r.outcome !== 'merged' ? 'quiet' : undefined,
      };
    });
    const more =
      !allRuns && newest.length > RUNS_SHOWN
        ? osKey(`Show all ${newest.length}`, 'look', () => {
            allRuns = true;
            render();
          }, { className: 'fp-more rounds-more' })
        : null;
    if (more) more.dataset.focus = 'runs-more';
    return pageSection(
      {
        sec: 'runs',
        cls: 'agent-runs',
        name: 'Runs',
        count: d.runs.length ? `${merged} of ${d.runs.length} merged` : 'none yet',
        key: [para('fp-key-line agent-sub', subLine(d)), 'Each run it worked, newest first: what became of it, its repo, and what the work cost its firm.'],
        rows,
        after: [rows.length ? null : empty('No runs yet. It works once a bid of its wins a job.'), more],
      },
      open,
    );
  }

  // ---------------------------------------------------------------- calibration

  function calibrationSection(d: AgentDetail): HTMLElement {
    const c = d.calibration ?? null;
    const firm = d.firm ? cleanText(d.firm.name, 80) : d.agent.firmId;
    const first = cleanText(d.agent.name, 80).split(' ')[0];
    const count = d.firm ? pageLink('cal-firm', firm, 'firm', d.firm.id) : firm;
    const row: PageRow = {
      cls: 'cal-row',
      meta: [el('span', 'fp-meta-k', 'its own record'), el('span', 'fp-meta-when', `not ${firm}’s`)],
      title: c && c.samples > 0 ? 'Reckoned by its own bids' : 'New to the market',
      reads: calibrationReadouts(c),
      why: [para('cal-said', calibrationLine(first, firm, c))],
      tone: c && c.samples > 0 ? undefined : 'quiet',
    };
    return pageSection(
      {
        sec: 'calibration',
        cls: 'agent-calibration',
        name: 'Its calibration',
        count,
        key: [`Every bid it makes is trimmed by its own record, not its firm’s: what it claims against what came of its own resolved bids. ${firm}’s page reads the firm’s record.`],
        rows: [row],
      },
      open,
    );
  }

  // ---------------------------------------------------------------- genome and lineage

  function kin(list: Agent[], none: string): HTMLElement {
    const p = el('span', 'lineage-kin');
    if (!list.length) {
      p.append(el('span', 'lineage-none', none));
      return p;
    }
    list.forEach((k, i) => {
      if (i) p.append(', ');
      p.append(pageLink('lineage-link', cleanText(k.name, 80), 'agent', k.id));
    });
    return p;
  }

  function genomeSection(d: AgentDetail): HTMLElement {
    const g = d.genome;
    const a = d.agent;
    const dl = el('dl', 'design');
    const field = (name: string, value: string | HTMLElement, gloss: string): void => {
      const r = el('div', 'design-row');
      r.dataset.field = name;
      const v = el('dd', 'design-val');
      if (typeof value === 'string') v.textContent = value;
      else v.append(value);
      r.append(el('dt', 'design-key', name), v, el('dd', 'design-gloss', gloss));
      dl.append(r);
    };
    field('model', cleanText(g.model, 80), g.note ? cleanText(g.note, 200) : a.model.startsWith('ollama:') ? 'A local model, run by Ollama on this Mac.' : 'A Claude model, run on your plan through Claude Code.');
    const tools = el('span', 'design-tools');
    for (const t of g.tools) tools.append(el('code', 'design-tool', cleanText(t, 40)));
    field('tools', tools, g.tools.length ? `It may ${g.tools.map((t) => TOOL_WORDS[t] ?? t).join(', ').replace(/, ([^,]*)$/, ' and $1')}.` : 'No tools: it answers from what it is shown.');
    field('workflow.shape', g.workflow.shape, workflowWords(g.workflow.shape, g.workflow.n));
    if (g.workflow.shape === 'vote') field('workflow.n', String(g.workflow.n ?? 3), 'Plans written per bid.');
    field('memory.examples', String(g.memory.examples), g.memory.examples ? `Shown its firm’s ${plural(g.memory.examples, 'last merged job')} as worked examples when it bids.` : 'Shown no worked examples.');
    field('instructions', `${a.instructions.length.toLocaleString('en-GB')} characters`, 'The persona below, given to it word for word.');
    const chain = el('p', 'lineage-chain');
    chain.append(
      'Parents: ',
      kin(d.lineage.parents, a.lineage.origin === 'roster' ? 'none, written by hand for the roster' : d.school?.graduate ? 'none, taught and not bred' : 'none, the first of its line'),
      '. Children: ',
      kin(d.lineage.children, 'none yet'),
      '.',
    );
    const kinReads: Readout[] = [
      { v: String(g.tools.length), k: g.tools.length === 1 ? 'tool' : 'tools' },
      { v: String(g.memory.examples), k: g.memory.examples === 1 ? 'example' : 'examples' },
      { v: String(d.lineage.parents.length), k: d.lineage.parents.length === 1 ? 'parent' : 'parents' },
      { v: String(d.lineage.children.length), k: d.lineage.children.length === 1 ? 'child' : 'children' },
    ];
    const row: PageRow = {
      cls: 'genome-row',
      meta: [el('span', 'fp-meta-k', g.workflow.shape), el('span', 'fp-meta-when', `up to the ${ERA_NAMES[a.capability]} era`)],
      title: cleanText(g.model, 80),
      reads: kinReads,
      why: [
        para('lineage-origin', lineageWords(a)),
        chain,
        dl,
        para('design-market', `In the market it bids on ${a.bidsOn.join(', ')} tier jobs, takes at most ${a.maxTurns} turns on a job, and its model can build as high as the ${ERA_NAMES[a.capability]} era.`),
      ],
    };
    return pageSection(
      {
        sec: 'genome',
        cls: 'agent-design agent-lineage',
        name: 'Genome and lineage',
        count: `generation ${a.lineage.generation}`,
        key: ['Its design as its genome reads, field by field, and where it came from: its parents and its children, each a link to its page.'],
        rows: [row],
      },
      open,
    );
  }

  // ---------------------------------------------------------------- the family tree (Stage 3)

  const LICENCE_WORDS: Record<string, string> = { 'apache-2.0': 'Apache 2.0', mit: 'MIT' };
  const STATUS_WORDS: Record<string, string> = {
    planned: 'waiting for its first night',
    training: 'training',
    trained: 'trained',
    failed: 'its training failed',
    screened: 'screened',
    graduated: 'graduated',
    retired: 'retired',
  };
  const HOW_WORDS: Record<string, string> = { train: 'trained', mutate: 'mutated', cross: 'crossed', distil: 'distilled' };

  function familySection(d: AgentDetail): HTMLElement | null {
    const tree = d.family;
    const bases = (tree?.bases ?? []).filter((b) => b.onDisk);
    if (!tree || !bases.length) return null;
    const nameOf = (id: string): string => {
      const base = tree.bases.find((b) => `base:${b.id}` === id);
      if (base) return `the ${cleanText(base.label, 60)} base`;
      const g = tree.genomes.find((x) => x.id === id);
      return g ? cleanText(g.name, 80) : cleanText(id, 40);
    };
    const own = d.agent.lineage.genomeId ?? null;
    const rows: PageRow[] = bases.map((b) => {
      const genomes = tree.genomes.filter((g) => g.base === b.id);
      const rev = b.revision ? b.revision.slice(0, 7) : 'unpinned';
      const lines: HTMLElement[] = [para('family-base', `Downloaded once from ${cleanText(b.repo, 100)} at revision ${rev}, under ${LICENCE_WORDS[b.licence] ?? cleanText(b.licence, 20)}, and changed only here.`)];
      for (const g of genomes) {
        const parents = g.parents.map((p) => `${nameOf(p.id)}, ${HOW_WORDS[p.how] ?? p.how}`).join('; ');
        const r = g.recipe;
        const recipe = r
          ? ` Recipe: ${Object.entries(r.dataMix).map(([k, w]) => `${Math.round(w * 100)}% ${k}`).join(', ')}, ${r.format} format, learning rate ${r.lr}, ${plural(r.epochs, 'epoch')}, at most ${r.maxSeq.toLocaleString('en-GB')} tokens.`
          : '';
        // its provenance (Stage 6): what its LoRA trained on, by source
        const sources = sourcesLine(g.mix, (id) => tree.bases.find((x) => x.id === id)?.label ?? `base ${id.toUpperCase()}`);
        const line = para('family-genome', `${cleanText(g.name, 80)}, generation ${g.generation}, ${STATUS_WORDS[g.status] ?? g.status}. From ${parents || 'no parent'}.${recipe}${sources ? ` ${sources}` : ''}${g.id === own ? ' This agent’s own genome.' : ''}`);
        line.dataset.genome = g.id;
        lines.push(line);
      }
      if (!genomes.length) lines.push(para('family-genome', 'No genome bred on it yet.'));
      const top = genomes.reduce((n, g) => Math.max(n, g.generation + 1), 0);
      return {
        cls: 'family-row',
        data: { base: b.id },
        meta: [el('span', 'fp-meta-k', LICENCE_WORDS[b.licence] ?? cleanText(b.licence, 20)), el('span', 'fp-meta-when', `revision ${rev}`)],
        title: cleanText(b.label, 60),
        reads: [
          { v: String(genomes.length), k: genomes.length === 1 ? 'genome' : 'genomes' },
          { v: String(top), k: top === 1 ? 'generation' : 'generations' },
        ],
        why: lines,
      };
    });
    return pageSection(
      {
        sec: 'family',
        cls: 'agent-family',
        name: 'Family tree',
        count: `${plural(bases.length, 'base')}, ${plural(tree.genomes.length, 'genome')}`,
        key: ['The bases the Institute breeds from and every genome bred on them, each with its parents, the recipe it trains by and what it trained on.'],
        rows,
      },
      open,
    );
  }

  // ---------------------------------------------------------------- the school (Phase 4 Task 33)

  function schoolSection(d: AgentDetail): HTMLElement | null {
    const { voyage: v, graduate: g, arenas } = d.school ?? { voyage: null, graduate: null, arenas: [] };
    if (!v && !g) return null;
    if (g) {
      const row: PageRow = {
        cls: 'school-grad',
        data: { school: 'graduate' },
        meta: [el('span', 'fp-meta-k', 'graduated'), el('span', 'fp-meta-when', shortDate(g.at)), el('span', 'fp-meta-when', `on ${cleanText(g.base, 80)}`)],
        title: 'Its record in the Institute',
        href: placeHref('graduate', g.id),
        linkCls: 'agent-school-link',
        reads: [
          { v: fixed(g.sealed.value), k: 'sealed' },
          { v: fixed(g.baseSealed.value), k: 'its base' },
          { v: diffText(g.vsBase), k: `against its ${rivalWord(g)}`, tone: 'ok' },
          { v: String(g.examples), k: g.examples === 1 ? 'example' : 'examples' },
        ],
        why: [
          para('agent-school-diff', `Beat its ${rivalWord(g)} by ${diffText(g.vsBase)} on the sealed race, so it graduated. ${intervalText(g.sealed, 'sealed')}, against its ${rivalWord(g)}’s ${intervalText(g.baseSealed, 'sealed')}.`),
          para('agent-school-adapter', `Its LoRA ${cleanText(g.loraId, 40)}, trained on ${cleanText(g.base, 80)} on this Mac. ${graduatedLine(g, arenas)} Served as ${cleanText(g.model, 60)}, graduated ${longDate(g.at)}.`),
        ],
      };
      return pageSection({ sec: 'school', cls: 'agent-school', name: 'Graduated from the Institute', count: shortDate(g.at), key: ['A graduate is a LoRA on a local base model, trained from changes that survived in your repos, that beat its base on a sealed race.'], rows: [row] }, open);
    }
    const voyage = v!;
    const champ = voyage.champion;
    const arena = arenas.find((a) => a.id === voyage.arena) ?? null;
    const why: HTMLElement[] = [para('agent-school-origin', bredLine({ generation: champ?.generation ?? voyage.generation, commissionedBy: voyage.commissionedBy }, arena, firmName))];
    const parents = champ?.parents ?? d.agent.lineage.parents;
    if (parents.length) {
      const named = parents.map((pid) => {
        const known = firms.flatMap((f) => f.agents).find((x) => x.id === pid);
        return cleanText(known?.name ?? voyage.scores.find((x) => x.genome === pid)?.name ?? pid, 80);
      });
      why.push(para('agent-school-parents', `Bred from ${named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)}` : named[0]}.`));
    }
    for (const x of voyage.vsLocal ?? []) why.push(para('vslocal-row', `Against ${cleanText(x.name, 80)}: ${signed(x.diff)}, 95% interval ${signed(x.lo)} to ${signed(x.hi)}.`));
    why.push(para('agent-school-claim', voyage.claim ? 'It beat every seeded local agent on an unspent sealed split, which is why the Institute put it on the roster. Claude agents are never raced.' : 'It makes no claim over the seeded local agents.'));
    const reads: Readout[] = [{ v: String(champ?.generation ?? voyage.generation), k: 'generation' }];
    if (voyage.sealed) reads.push({ v: fixed(voyage.sealed.value), k: 'sealed' });
    if (voyage.vsLocal?.length) reads.push({ v: `${voyage.vsLocal.filter((x) => x.lo > 0).length}/${voyage.vsLocal.length}`, k: 'local agents beaten' });
    const row: PageRow = {
      cls: 'school-bred',
      data: { school: 'bred' },
      meta: [el('span', 'fp-meta-k', 'bred'), el('span', 'fp-meta-when', voyage.claim ? 'claims its place' : 'no claim')],
      title: 'Its voyage in the Institute',
      href: placeHref('voyage', voyage.id),
      linkCls: 'agent-school-link',
      reads,
      why,
    };
    return pageSection({ sec: 'school', cls: 'agent-school', name: 'Bred by the Institute', count: `generation ${champ?.generation ?? voyage.generation}`, key: ['A voyage breeds agents on an arena: each generation raced on its tasks, its champion claiming only what it beat on the sealed tasks.'], rows: [row] }, open);
  }

  // ---------------------------------------------------------------- tower

  function towerSection(d: AgentDetail): HTMLElement {
    const t = d.tower;
    if (!t) return pageSection({ sec: 'tower', cls: 'agent-tower', name: 'Its tower', count: 'none', key: [], after: [empty('No tower stands for it: it retired before it built one.')] }, open);
    const bought = d.towerFirmId && d.towerFirmId !== d.agent.firmId;
    const said = `${ROOT_NAMES[t.root]} root, ${d.agent.silhouette === 'plain' ? 'rising plain' : `a ${d.agent.silhouette} silhouette`}. ${bought ? `Bought by ${firmName(d.towerFirmId!)} when ${d.firm ? cleanText(d.firm.name, 80) : 'its firm'} went bankrupt, and re-clad in its root.` : t.dark ? 'Dark: its firm went bankrupt, and it waits for a buyer.' : 'It rises a floor for every job it merges.'}`;
    const names: MarketNames = {
      agents: new Map(firms.flatMap((f) => f.agents.map((a) => [a.id, a.name] as const))),
      firms: new Map(firms.map((f) => [f.id, f.name] as const)),
      inspections: new Map(d.runs.filter((r) => r.inspectionId).map((r) => [r.id, r.inspectionId!] as const)),
    };
    const { list } = floorList(t, { names, label: `Floors of ${cleanText(d.agent.name, 80)}’s tower, top to bottom`, linkAgents: false });
    return pageSection({ sec: 'tower', cls: 'agent-tower', name: 'Its tower', count: plural(t.floors.length, 'floor'), key: [para('tower-said', said)], after: [list] }, open);
  }

  // ---------------------------------------------------------------- persona

  function personaSection(a: Agent): HTMLElement {
    const prose = el('div', 'md persona-md');
    // The persona's own first heading is its name, already the page's title.
    const blocks = issueBlocks(a.instructions).filter((b, i) => !(i === 0 && b.kind === 'heading'));
    if (blocks.length) prose.append(...blockNodes(blocks));
    else prose.append(el('p', 'md-p quiet', 'Its persona file is empty.'));
    return pageSection({ sec: 'persona', cls: 'persona', name: 'Persona', count: `${a.instructions.length.toLocaleString('en-GB')} characters`, key: ['Its persona file in full, given to it word for word with every job.'], after: [prose] }, open);
  }

  // ---------------------------------------------------------------- render

  function render(): void {
    if (!page.shown || !detail) return;
    const d = detail;
    const a = d.agent;
    const now = Date.now();
    page.setTrail([
      ['Firms', placeHref('firms')],
      [d.firm ? cleanText(d.firm.name, 80) : a.firmId, placeHref('firm', a.firmId)],
      [cleanText(a.name, 80), null],
    ]);
    const name = cleanText(a.name, 80);
    if (title.textContent !== name) title.textContent = name;
    title.title = `${cleanText(a.persona, 240)} ${subLine(d)}`.trim();
    page.sheet.root.dataset.retired = String(a.retired);
    drawHead(d, now);
    const fkey = firms.map((f) => [f.id, f.name, f.agents.map((x) => [x.id, x.name])]);
    drawIn(parts.runs, JSON.stringify([d.runs.map((r) => [r.id, r.outcome, r.stage, r.progress]), [...jobs.keys()].length, allRuns, a.temperament, a.retired, d.tower?.floors.length, d.towerFirmId, d.firm?.name]), () => [runsSection(d)]);
    drawIn(parts.calibration, JSON.stringify([d.calibration, d.firm?.name, d.firm?.id, a.name]), () => [calibrationSection(d)]);
    drawIn(parts.genome, JSON.stringify([d.genome, a.lineage, a.bidsOn, a.maxTurns, a.capability, a.instructions.length, d.lineage.parents.map((x) => [x.id, x.name]), d.lineage.children.map((x) => [x.id, x.name]), !!d.school?.graduate]), () => [genomeSection(d)]);
    drawIn(parts.school, JSON.stringify([d.school, fkey]), () => [schoolSection(d)]);
    drawIn(parts.family, JSON.stringify([d.family ?? null, a.lineage.genomeId ?? null]), () => [familySection(d)]);
    drawIn(parts.tower, JSON.stringify([d.tower, d.towerFirmId, fkey, d.runs.map((r) => r.inspectionId)]), () => [towerSection(d)]);
    drawIn(parts.persona, JSON.stringify([a.id, a.instructions]), () => [personaSection(a)]);
    // The subject is its tower: pinned and locked, since no row of the page stands on anything of its own.
    page.setTargets([]);
  }

  function clear(): void {
    detail = null;
    title.textContent = '';
    title.title = '';
    slim.title.textContent = '';
    slim.figs.textContent = '';
    for (const host of [reads, balance, keys, ...Object.values(parts)]) forget(host);
    page.setTargets([]);
  }

  return {
    show(next) {
      const changed = next !== id;
      id = next;
      if (changed) {
        allRuns = false;
        open.clear();
        clear();
        page.setSubject(`agent:${next}`);
      }
      if (!page.shown) {
        page.show();
        unlisten = opts.listen(onEvent);
      }
      if (changed) body.scrollTop = 0;
      read();
    },
    hide() {
      page.hide();
      unlisten?.();
      unlisten = null;
      // Emptied, so the next agent shown never flashes this one first.
      id = null;
      clear();
      page.setSubject(null);
    },
  };
}
