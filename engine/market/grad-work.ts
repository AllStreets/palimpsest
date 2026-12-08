/**
 * A graduate's market work (Dec 2, the engine plan's step 2): the work mode
 * that matches how the Institute trained it. A graduate (market-rules.ts `isGraduateWorker`:
 * a school agent on an `mlx:grad-` model) never runs the generic tool loop;
 * it is asked the way its LoRA's examples were built (lora.ts `editPrompt`:
 * the same system turn, the repo and the job as the request, the job's
 * scope, and the files it needs shown as the arena's read_file turns) and
 * answers once with the arena's JSON edits. A source fix is asked with the
 * training system turn and ask word for word; a test job (its scope names
 * test files, bids.ts `graduateLaneRefusal`) with the same turn but its
 * task paragraph TESTS_DESCRIBE, and TESTS_ASK. A graduate always works in
 * the single shape (runs.ts), so no second pass stacks on this one.
 *
 * The engine applies the edits with the arena's applier (arenas.ts
 * `applyScopedEdits`: no link, no `..`, no other case, each find exactly
 * once, an empty find creating a new file under the arena's creation
 * deny-list), its allowed set the job's scope, test files included, never
 * a hidden path or one `denied()` keeps out of every scope.
 *
 * At most GRAD_ROUNDS answers: when the first applies, the repo's test
 * command runs on it (`execTool`, stage `checks`, in the run's sandbox), and
 * a failure goes back once as the arena's run_tests result; the second
 * answer replaces the first, on the code as it was (the first is undone
 * first, as the arena grades a final answer on a fresh copy). A second
 * answer that cannot be applied leaves the first in place. An answer that
 * cannot be read or applied in round one is told why, once, the same way.
 *
 * Everything else is the run's as for any agent: the caller charges the
 * usage (local seconds at the base's size), the caps hold (turns: at most
 * one answer per turn; minutes; credits, checked while a call runs), and
 * the change goes through the usual commit, inspection, scope check, the
 * Claude-only review and no push mode (runs.ts, ship.ts).
 */
import { join } from 'node:path';

import { CHECK_MS } from '../../shared/market-rules.js';
import { LORA } from '../../shared/school-rules.js';
import type { Job } from '../../shared/types.js';
import { firstJsonBlock, isTestFile } from '../audit/schema.js';
import { paths } from '../home.js';
import { getRepo } from '../repos.js';
import { applyScopedEdits, failingTests, newJournal, rollbackEdits, scopeRefusal, SUITE_OUTPUT_BYTES, testOutputFor } from '../school/arenas.js';
import { editPrompt, editSystem, estimateTokens, readTurns, testsPrompt, TRAIN_ASK, type ChatMessage } from '../school/lora.js';
import { writeMarketPass } from '../school/distil.js';
import { execFileTool, execTool, reapRun } from './broker.js';
import type { RunLogLine, Usage, WorkInput } from './provider.js';
import { spentOn } from './provider.js';
import { realish } from './sandbox.js';
import type { WorkResult } from './toolloop.js';

/** The most answers a graduate gives on one pass: its answer, and one more after the tests fail. */
export const GRAD_ROUNDS = 2;
/** The characters of test output fed back for the second answer (its failures, else its tail: arenas.ts `failureExcerpt`). */
export const GRAD_FEEDBACK_CHARS = 8_000;
/** The most files shown before the answer. */
export const GRAD_READ_FILES = 8;
/**
 * A test-only job's task paragraph and ask (lora.ts, Dec 5): the LoRA's
 * test examples are built with the same words (`testsPrompt`).
 */
export { TESTS_ASK, TESTS_DESCRIBE } from '../school/lora.js';
/** How often a call in flight is checked against the credit cap. */
const CAP_CHECK_MS = 500;
const LOG_CHARS = 2000;

/** What the job asks, as an example's request: its title, its body and its acceptance list. */
export function marketRequest(job: Pick<Job, 'title' | 'body' | 'acceptance'>): string {
  const parts = [job.title.trim()];
  if (job.body.trim()) parts.push('', job.body.trim());
  if (job.acceptance.length) parts.push('', 'Acceptance:', ...job.acceptance.map((a) => `- ${a}`));
  return parts.join('\n');
}

/** Whether a job is a test job: its scope names test files (the graduate's lane never mixes them with source). */
export function testsJob(job: Pick<Job, 'scope'>): boolean {
  return job.scope.some((g) => isTestFile(g.trim().replace(/^\.\//, '')));
}

/**
 * A graduate's market prompt: lora.ts `editPrompt` with the job as the
 * request, its scope, and the files shown. A source fix is asked with the
 * training system turn and ask word for word; a test job with the same turn
 * but TESTS_DESCRIBE as its task paragraph, and TESTS_ASK. A source fix's
 * last turn asks for the race's schema, as its training examples' does (Dec 8).
 */
export function marketPrompt(job: Pick<Job, 'repo' | 'title' | 'body' | 'acceptance' | 'scope'>, reads: Array<{ file: string; text: string }>): ChatMessage[] {
  if (testsJob(job)) return testsPrompt({ repo: job.repo, request: marketRequest(job), scope: job.scope, reads });
  return editPrompt({ system: editSystem(job.repo), repo: job.repo, request: marketRequest(job), scope: job.scope, ask: TRAIN_ASK, reads, race: true });
}

/** The edits a reply answers with (`{"action":"answer","answer":{"edits":[...]}}`, or `{"edits":[...]}` alone), or why there are none. */
export function answerEdits(text: string): { edits: unknown[] } | { error: string } {
  const v = firstJsonBlock(text);
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: 'the reply holds no JSON object' };
  const o = v as Record<string, unknown>;
  if (o.action !== undefined && o.action !== 'answer') return { error: `there are no tools here (the reply asked for ${JSON.stringify(String(o.action).slice(0, 40))}); answer with the edits` };
  const answer = o.action === 'answer' ? o.answer : o;
  const edits = answer && typeof answer === 'object' ? (answer as { edits?: unknown }).edits : undefined;
  if (!Array.isArray(edits)) return { error: 'the answer holds no list of edits' };
  return { edits };
}

/** What a reply is answered with when it cannot be used. */
const ASK_AGAIN = 'Reply with JSON only: {"action": "answer", "answer": {"edits": [{"file": "...", "find": "...", "replace": "..."}]}}.';

/** The second turn after the tests failed: the arena's run_tests result, then the ask. */
export function failureTurn(failing: string[], output: string): string {
  return [
    `Result of run_tests: ${JSON.stringify({ passed: false, failing: failing.slice(0, 50), output })}`,
    '',
    'Your edits were applied and the test command failed on them. Answer again with your whole answer: it replaces the first, on the code as it was before it.',
    ASK_AGAIN,
  ].join('\n');
}

/** One model call: the reply's text and its seconds. A failed call throws, carrying what it spent (`withSpent`). */
export type GradCall = (messages: ChatMessage[], signal: AbortSignal) => Promise<{ text: string; seconds: number }>;

export interface GradOptions {
  creditsFor(seconds: number): number;
  /** Kills whatever the run left behind (default reapRun). */
  reap?: (runRoot: string) => Promise<number[]>;
}

const now = () => new Date().toISOString();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n[cut: ${s.length - n} more characters]` : s);
const hidden = (p: string) => p.split('/').some((x) => x.startsWith('.'));

/**
 * The files shown before the answer, as the training showed the files a
 * change edits: files the job names (by their path, anywhere in its text),
 * then files inside its scope, each read whole through the file tool (in
 * the run's sandbox) and kept while the prompt stays within LORA.maxSeq
 * tokens, the length the LoRA was trained on. A file over LORA.maxFileBytes,
 * cut, hidden or not text is never shown.
 */
async function contextReads(i: WorkInput, runRoot: string, signal: AbortSignal, log: (l: RunLogLine) => void): Promise<Array<{ file: string; text: string }>> {
  const base = { runId: i.runId, runRoot, dir: i.dir, signal, log, stage: 'working' as const };
  const listed = await execFileTool({ ...base, op: 'list', args: { path: '.', recursive: true, skipDeps: true } });
  const res = listed.result as { ok?: unknown; entries?: unknown } | null;
  if (listed.refused || !res || res.ok !== true || !Array.isArray(res.entries)) return [];
  const files = new Set(
    (res.entries as Array<{ path?: unknown; type?: unknown }>)
      .filter((e) => e.type === 'file' && typeof e.path === 'string')
      .map((e) => (e.path as string).replace(/^\.\//, ''))
      .filter((p) => !hidden(p)),
  );
  const text = [i.job.title, i.job.body, ...i.job.acceptance].join('\n');
  const named = text
    .split(/[\s`'"()[\]<>{},;]+/)
    .map((t) => t.replace(/^\.\//, '').replace(/[.:!?]+$/, ''))
    .filter((t) => files.has(t));
  const scoped = [...files].filter((f) => scopeRefusal(f, i.job.scope) === null).sort();
  const want = [...new Set([...named, ...scoped])];

  const out: Array<{ file: string; text: string }> = [];
  let tokens = estimateTokens(marketPrompt(i.job, []));
  for (const file of want) {
    if (out.length >= GRAD_READ_FILES || signal.aborted) break;
    const r = await execFileTool({ ...base, op: 'read', args: { path: file } });
    const got = r.result as { ok?: unknown; content?: unknown; truncated?: unknown } | null;
    if (r.refused || !got || got.ok !== true || typeof got.content !== 'string' || got.truncated) continue;
    const body = got.content;
    if (Buffer.byteLength(body, 'utf8') > LORA.maxFileBytes || body.includes('\0')) continue;
    const more = estimateTokens(readTurns(file, body));
    if (tokens + more > LORA.maxSeq) continue;
    tokens += more;
    out.push({ file, text: body });
  }
  return out;
}

/**
 * A graduate's work on one pass (see the file header). Never throws: a
 * model call that fails ends the pass `crashed` with its seconds charged.
 */
export async function gradWork(i: WorkInput, call: GradCall, o: GradOptions): Promise<WorkResult> {
  let seconds = 0;
  const usage = (): Usage => ({ weightedTokens: 0, seconds: Math.round(seconds * 1000) / 1000, usd: 0, credits: Math.round(o.creditsFor(seconds) * 1e6) / 1e6 });
  const progress = { turns: 0, toolCalls: 0, refusals: 0, filesChanged: 0, testsRun: 0 };
  const tick = () => i.onProgress({ ...progress, credits: usage().credits });
  const log = (l: RunLogLine) => i.log(l);
  const end = (ended: WorkResult['ended'], reason: string | null, summary = ''): WorkResult => {
    log({ at: now(), kind: ended === 'finished' ? 'result' : 'engine', text: ended === 'finished' ? clip(summary, LOG_CHARS) : `the graduate's work ended ${ended}: ${reason}` });
    return { summary, usage: usage(), ended, reason };
  };

  const runRoot = join(paths().runs, i.runId);
  if (realish(i.dir) !== realish(join(runRoot, 'repo'))) return end('crashed', 'the work dir is not the run root repo');
  if (i.signal.aborted) return end('aborted', 'signal');

  const ctl = new AbortController();
  let why: 'signal' | 'time' | null = null;
  const onAbort = () => {
    why ??= 'signal';
    ctl.abort();
  };
  i.signal.addEventListener('abort', onAbort, { once: true });
  const maxMs = i.caps.maxMinutes * 60_000;
  const deadline = Date.now() + maxMs;
  const timer = setTimeout(() => {
    why ??= 'time';
    ctl.abort();
  }, Math.max(1, maxMs));
  const stopped = (): WorkResult | null =>
    why === 'signal' ? end('aborted', 'signal') : why === 'time' ? end('capped', `wall time cap of ${Math.round(maxMs / 1000)} s reached`) : null;
  const reap = async () => {
    try {
      const reaped = await (o.reap ?? reapRun)(runRoot);
      if (reaped.length) log({ at: now(), kind: 'engine', text: `[palimpsest] killed ${reaped.length} process(es) left by the tests` });
    } catch (err) {
      log({ at: now(), kind: 'engine', text: `[palimpsest] the reap failed: ${err instanceof Error ? err.message : String(err)}` });
    }
  };

  const rounds = Math.max(1, Math.min(GRAD_ROUNDS, i.caps.maxTurns));
  const journal = newJournal();
  /** The edits now in the tree, and the round they came from. */
  let kept: { edits: unknown[]; round: number } | null = null;
  /** Whether the test command passed on the kept answer (null: not run on it). */
  let passed: boolean | null = null;
  let firstFailed = false;
  let lastWhy = '';
  /** The turns up to the kept answer (Stage 6): its transcript, kept once the work finishes with it. */
  let keptTurns: ChatMessage[] | null = null;

  try {
    const reads = await contextReads(i, runRoot, ctl.signal, log);
    const halted0 = stopped();
    if (halted0) return halted0;
    log({ at: now(), kind: 'engine', text: `the graduate answers in its trained form: ${reads.length} file(s) shown${reads.length ? ` (${reads.map((r) => r.file).join(', ')})` : ''}` });
    const messages = marketPrompt(i.job, reads);

    for (let round = 1; round <= rounds; round++) {
      const halted = stopped();
      if (halted) return halted;
      if (usage().credits > i.caps.maxCredits) return end('capped', `credit cap of ${i.caps.maxCredits} reached`);

      // The call has its own controller, so the credit cap can stop it mid-flight.
      const callCtl = new AbortController();
      const onLoop = () => callCtl.abort();
      ctl.signal.addEventListener('abort', onLoop, { once: true });
      const started = Date.now();
      let capHit = false;
      const capTimer = setInterval(() => {
        if (!capHit && o.creditsFor(seconds + (Date.now() - started) / 1000) > i.caps.maxCredits) {
          capHit = true;
          callCtl.abort();
        }
      }, CAP_CHECK_MS);
      capTimer.unref();
      let reply: { text: string; seconds: number } | null = null;
      let failure: unknown = null;
      try {
        reply = await call(messages, callCtl.signal);
      } catch (err) {
        failure = err;
      } finally {
        clearInterval(capTimer);
        ctl.signal.removeEventListener('abort', onLoop);
      }
      seconds += reply ? reply.seconds : (spentOn(failure)?.seconds ?? (Date.now() - started) / 1000);
      progress.turns += 1;
      tick();
      const s = stopped();
      if (s) return s;
      if (capHit) return end('capped', `credit cap of ${i.caps.maxCredits} reached during a call`);
      if (!reply) return end('crashed', `the model call failed: ${failure instanceof Error ? failure.message : String(failure)}`);
      if (usage().credits > i.caps.maxCredits) return end('capped', `credit cap of ${i.caps.maxCredits} reached`);
      if (reply.text.trim()) log({ at: now(), kind: 'assistant', text: clip(reply.text, LOG_CHARS) });

      let feedback: string | null = null;
      const parsed = answerEdits(reply.text);
      if ('error' in parsed) {
        lastWhy = parsed.error;
        progress.refusals += 1;
        log({ at: now(), kind: 'refused', text: `the answer could not be read: ${parsed.error}` });
        feedback = `Your reply could not be used: ${parsed.error}.\n${ASK_AGAIN}`;
      } else {
        // An answer replaces the one before it, on the code as it was.
        if (kept) rollbackEdits(i.dir, journal);
        const bad = applyScopedEdits(i.dir, parsed.edits, i.job.scope, journal);
        if (bad) {
          rollbackEdits(i.dir, journal);
          lastWhy = bad;
          progress.refusals += 1;
          log({ at: now(), kind: 'refused', text: `the edits were refused: ${bad}` });
          feedback = `Your edits could not be applied, and none of them was kept: ${bad}.\n${ASK_AGAIN}`;
          // The answer before stands: it applied once from this same tree.
          if (kept && applyScopedEdits(i.dir, kept.edits, i.job.scope, journal)) {
            rollbackEdits(i.dir, journal);
            kept = null;
          }
        } else {
          kept = { edits: parsed.edits, round };
          // the answer as the arena's JSON, as a training example's is; the turns before it as they ran
          keptTurns = [...messages.map((x) => ({ ...x })), { role: 'assistant', content: JSON.stringify({ action: 'answer', answer: { edits: parsed.edits } }) }];
          passed = null;
          progress.filesChanged = new Set(journal.files.map((f) => f.file)).size;
          tick();
          const command = getRepo(i.job.repo)?.checks?.test?.trim();
          if (round === rounds || !command) break;
          const left = deadline - Date.now();
          if (left <= 0) break;
          // The engine reads the failing names from the whole suite (an arena's outCap, Dec 3): a long suite's failures
          // come after the tool's 64 KB. The model is shown only failureTurn's GRAD_FEEDBACK_CHARS of it.
          const r = await execTool({ runId: i.runId, runRoot, dir: i.dir, command, timeoutMs: Math.min(CHECK_MS, left), stage: 'checks', signal: ctl.signal, log, outCap: SUITE_OUTPUT_BYTES });
          progress.testsRun += 1;
          tick();
          // Nothing the suite started may run on while the tree is touched again.
          await reap();
          const s2 = stopped();
          if (s2) return s2;
          if (r.refused) {
            log({ at: now(), kind: 'engine', text: `the tests could not run: ${r.refused}; the answer stands` });
            break;
          }
          if (r.code === 0 && !r.timedOut) {
            passed = true;
            break;
          }
          passed = false;
          firstFailed = true;
          const raw = `${r.stdout}\n${r.stderr}`;
          feedback = failureTurn(failingTests(raw), testOutputFor(raw, [i.dir, runRoot], GRAD_FEEDBACK_CHARS));
        }
      }
      if (round === rounds || feedback === null) break;
      messages.push({ role: 'assistant', content: reply.text }, { role: 'user', content: feedback });
    }

    if (!kept) return end('finished', null, `No answer could be applied: ${lastWhy || 'none was given'}.`);
    // Stage 6: the whole transcript, which the run log clips; it is a training example only once its PR merges (distil.ts).
    if (keptTurns) {
      try {
        writeMarketPass({ runId: i.runId, model: i.agent.model, at: now(), messages: keptTurns });
      } catch (err) {
        log({ at: now(), kind: 'engine', text: `[palimpsest] the transcript could not be kept: ${err instanceof Error ? err.message : String(err)}` });
      }
    }
    const files = [...new Set(journal.files.map((f) => f.file))];
    progress.filesChanged = files.length;
    tick();
    const tests =
      passed === true
        ? ' The test command passed on it.'
        : passed === false
          ? ' The test command failed on it, and the second answer could not be used.'
          : firstFailed
            ? ' The test command failed on the first answer; this is the second.'
            : '';
    return end('finished', null, `Applied ${kept.edits.length} edit(s) to ${files.join(', ') || 'no file'} (answer ${kept.round} of ${rounds}).${tests}`);
  } finally {
    clearTimeout(timer);
    i.signal.removeEventListener('abort', onAbort);
    ctl.abort();
    await reap();
  }
}
