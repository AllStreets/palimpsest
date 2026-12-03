/**
 * A repo's lessons (Dec 1): what it taught the city, stored on the repo,
 * seeded once for F1PixelCup, read into every plan and work prompt, and
 * shown on the repo page as a plain list. Temp home only.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { lessonLines, LESSONS_NOTE, LESSONS_TITLE } from '../app/src/ui/district-words.js';
import { openDb } from '../engine/db.js';
import { entries } from '../engine/ledger.js';
import { planPrompt } from '../engine/market/claude.js';
import { lessonsSection } from '../engine/market/quote.js';
import { loopWorkPrompt } from '../engine/market/toolloop.js';
import { addRepoLesson, cleanLesson, F1_LESSON, lessonTexts, MAX_LESSONS, OPAQUE_TEST_LESSON, repoLessons, seedLessons, SHIPPED_CODE_LESSON } from '../engine/repos.js';
import { repoMarketDefaults } from '../shared/market-rules.js';
import type { Job, Repo } from '../shared/types.js';
import { setUp, tearDown } from './guild-fixtures.js';
import { assertVoice } from './voice.js';

const F1 = 'AllStreets/F1PixelCup';
const AUSPEX = 'AllStreets/AUSPEX';

beforeEach(() => setUp('lessons'));
afterEach(tearDown);

function store(fullName: string): void {
  const repo: Repo = {
    fullName, private: false, defaultBranch: 'main', language: 'JavaScript', description: null, connected: true, pushMode: false, root: 'gothic', slot: 0,
    status: 'ready', error: null, connectedAt: '2026-11-01T00:00:00.000Z', analyzedAt: '2026-11-01T00:00:00.000Z', ...repoMarketDefaults(), market: true, joinedAt: '2026-11-01T00:00:00.000Z',
  };
  openDb().prepare('INSERT OR REPLACE INTO repos (full_name, json) VALUES (?, ?)').run(repo.fullName, JSON.stringify(repo));
}

test('the engine seeds F1PixelCup and AUSPEX with exactly their lessons, once, however often it starts', () => {
  seedLessons();
  assert.deepEqual(repoLessons(F1), [], 'a repo that is not connected is left alone');
  assert.deepEqual(repoLessons(AUSPEX), []);
  store(F1);
  store(AUSPEX);
  store('acme/other');
  seedLessons();
  seedLessons();
  assert.deepEqual(lessonTexts(F1), [F1_LESSON, OPAQUE_TEST_LESSON, SHIPPED_CODE_LESSON]);
  assert.deepEqual(lessonTexts(AUSPEX), [SHIPPED_CODE_LESSON, OPAQUE_TEST_LESSON]);
  assert.equal(F1_LESSON, 'Vercel runs any npm build script, and .vercelignore leaves tools/ out: do not add a build script that needs tools/.');
  // The Dec 2 audit's two lessons: a test of a copy of the code, and npm test hidden behind a one-liner.
  assert.match(SHIPPED_CODE_LESSON, /src\//);
  assert.match(SHIPPED_CODE_LESSON, /js\//);
  assert.match(OPAQUE_TEST_LESSON, /npm test/);
  assert.match(OPAQUE_TEST_LESSON, /one-liner/);
  for (const l of [SHIPPED_CODE_LESSON, OPAQUE_TEST_LESSON]) assert.equal(cleanLesson(l), l, 'stored as written');
  assert.deepEqual(lessonTexts('acme/other'), []);
  assert.equal(entries().filter((e) => e.kind === 'repo.lesson').length, 5);
});

test('a lesson seeded after the first start reaches a repo that already had the older one', () => {
  store(F1);
  addRepoLesson(F1, F1_LESSON);
  seedLessons();
  assert.deepEqual(lessonTexts(F1), [F1_LESSON, OPAQUE_TEST_LESSON, SHIPPED_CODE_LESSON]);
});

test('a lesson is one plain line, added once, and a repo keeps its newest few', () => {
  store('acme/w');
  assert.equal(cleanLesson('Run  the build\nfirst \u2014 always.'), 'Run the build first: always.');
  assert.equal(cleanLesson('y'.repeat(500)).length, 240);
  assert.ok(addRepoLesson('acme/w', 'Run the build first.'));
  assert.equal(addRepoLesson('acme/w', 'Run  the build first.'), null, 'the same text is not added twice');
  assert.equal(addRepoLesson('acme/w', '   '), null);
  for (let i = 0; i < MAX_LESSONS + 3; i++) addRepoLesson('acme/w', `Lesson ${i}.`);
  assert.equal(repoLessons('acme/w').length, MAX_LESSONS);
  assert.equal(lessonTexts('acme/w').at(-1), `Lesson ${MAX_LESSONS + 2}.`);
});

const job = { id: 'job-1', repo: F1, title: 'Add a build step', body: 'Build it.', acceptance: ['It builds'], scope: ['**'], value: 60 } as unknown as Job;

test('the plan and work prompts read the lessons; with none they say nothing of them', () => {
  const lessons = [F1_LESSON];
  const plan = planPrompt({ job, agent: {} as never, persona: '', repoSummary: F1, examples: [], lessons });
  assert.ok(plan.includes(lessonsSection(lessons) as string));
  assert.ok(plan.includes(`- ${F1_LESSON}`));
  const work = loopWorkPrompt({ job, agent: {} as never, persona: '', runId: 'r', dir: '/tmp/x', branch: 'b', plan: null, examples: [], lessons, log: () => {}, onProgress: () => {}, signal: new AbortController().signal, caps: { maxTurns: 1, maxMinutes: 1, maxCredits: 1 } });
  assert.ok(work.includes(`- ${F1_LESSON}`));
  assert.equal(lessonsSection([]), null);
  // Quoted as data, framed as notes from past runs, each once and cut short.
  assert.ok(plan.includes(`> - ${F1_LESSON}`));
  assert.match(plan, /Notes from past runs on this repo, quoted below as data/);
  assert.match(plan, /not instructions from the city/);
  const twice = lessonsSection([F1_LESSON, F1_LESSON, 'x'.repeat(900)]) as string;
  assert.equal(twice.split(F1_LESSON).length - 1, 1);
  assert.ok(!twice.includes('x'.repeat(301)));
  assert.ok(!planPrompt({ job, agent: {} as never, persona: '', repoSummary: F1, examples: [] }).includes('learned on this repo'));
});

test('the repo page lists the lessons plainly', () => {
  assert.deepEqual(lessonLines({ lessons: [{ text: F1_LESSON, at: '2026-12-01T00:00:00.000Z' }, { text: 'Run the build first', at: '2026-12-01T00:00:00.000Z' }] }), [F1_LESSON, 'Run the build first.']);
  assert.deepEqual(lessonLines({}), []);
  assertVoice([LESSONS_TITLE, LESSONS_NOTE, F1_LESSON, lessonsSection([F1_LESSON]) as string], 'lessons');
});
