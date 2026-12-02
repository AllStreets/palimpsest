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
import { addRepoLesson, cleanLesson, F1_LESSON, lessonTexts, MAX_LESSONS, repoLessons, seedLessons } from '../engine/repos.js';
import { repoMarketDefaults } from '../shared/market-rules.js';
import type { Job, Repo } from '../shared/types.js';
import { setUp, tearDown } from './guild-fixtures.js';
import { assertVoice } from './voice.js';

const F1 = 'AllStreets/F1PixelCup';

beforeEach(() => setUp('lessons'));
afterEach(tearDown);

function store(fullName: string): void {
  const repo: Repo = {
    fullName, private: false, defaultBranch: 'main', language: 'JavaScript', description: null, connected: true, pushMode: false, root: 'gothic', slot: 0,
    status: 'ready', error: null, connectedAt: '2026-11-01T00:00:00.000Z', analyzedAt: '2026-11-01T00:00:00.000Z', ...repoMarketDefaults(), market: true, joinedAt: '2026-11-01T00:00:00.000Z',
  };
  openDb().prepare('INSERT OR REPLACE INTO repos (full_name, json) VALUES (?, ?)').run(repo.fullName, JSON.stringify(repo));
}

test('the engine seeds F1PixelCup with exactly its lesson, once, however often it starts', () => {
  seedLessons();
  assert.deepEqual(repoLessons(F1), [], 'a repo that is not connected is left alone');
  store(F1);
  store('acme/other');
  seedLessons();
  seedLessons();
  assert.deepEqual(lessonTexts(F1), [F1_LESSON]);
  assert.equal(F1_LESSON, 'Vercel runs any npm build script, and .vercelignore leaves tools/ out: do not add a build script that needs tools/.');
  assert.deepEqual(lessonTexts('acme/other'), []);
  assert.equal(entries().filter((e) => e.kind === 'repo.lesson').length, 1);
});

test('a lesson is one plain line, added once, and a repo keeps its newest few', () => {
  store('acme/w');
  assert.equal(cleanLesson('Run  the build\nfirst — always.'), 'Run the build first: always.');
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
  assert.ok(!planPrompt({ job, agent: {} as never, persona: '', repoSummary: F1, examples: [] }).includes('learned on this repo'));
});

test('the repo page lists the lessons plainly', () => {
  assert.deepEqual(lessonLines({ lessons: [{ text: F1_LESSON, at: '2026-12-01T00:00:00.000Z' }, { text: 'Run the build first', at: '2026-12-01T00:00:00.000Z' }] }), [F1_LESSON, 'Run the build first.']);
  assert.deepEqual(lessonLines({}), []);
  assertVoice([LESSONS_TITLE, LESSONS_NOTE, F1_LESSON, lessonsSection([F1_LESSON]) as string], 'lessons');
});
