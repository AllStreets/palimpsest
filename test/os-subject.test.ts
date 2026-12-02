/**
 * Subjects (app/src/ui/os/subject.ts, stage 4 Task 1): what a pin stands on, as a key. Each kind round-trips, and
 * anything malformed parses to null, so a bad key gets no pin rather than the wrong tower.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseSubject, subjectKey, type Subject } from '../app/src/ui/os/subject.js';

test('each kind round-trips through its key', () => {
  const cases: Array<[Subject, string]> = [
    [{ kind: 'repo', repo: 'a/b' }, 'repo:a/b'],
    [{ kind: 'floor', repo: 'a/b', floorId: 'f-12' }, 'floor:a/b#f-12'],
    [{ kind: 'firm', firmId: 'quickset' }, 'firm:quickset'],
    [{ kind: 'agent', agentId: 'ola-bergstrom' }, 'agent:ola-bergstrom'],
    [{ kind: 'campus', part: 'library' }, 'campus:library'],
    [{ kind: 'campus', part: 'dome' }, 'campus:dome'],
    [{ kind: 'campus', part: 'clock' }, 'campus:clock'],
  ];
  for (const [s, key] of cases) {
    assert.equal(subjectKey(s), key);
    assert.deepEqual(parseSubject(key), s);
  }
});

test('anything malformed is null', () => {
  for (const bad of ['repo:', 'floor:a/b', 'floor:a/b#', 'floor:#f-1', 'firm:', 'agent:', 'ship:x', '', 'repo', 'a/b']) assert.equal(parseSubject(bad), null, JSON.stringify(bad));
});

test("a floor's id is everything after the repo's first #, so the city's own floor ids round-trip (stage 4 Task 6)", () => {
  // The city names a floor by its repo and its own id: 'hoshi/kumo#job-…' (ship.ts), 'acme/widgets#founding'.
  for (const floorId of ['hoshi/kumo#job-job-33d6eab20c86', 'acme/widgets#founding', 'f-12']) {
    const s = { kind: 'floor' as const, repo: 'hoshi/kumo', floorId };
    assert.deepEqual(parseSubject(subjectKey(s)), s);
  }
  assert.deepEqual(parseSubject('floor:a/b#c#f-1'), { kind: 'floor', repo: 'a/b', floorId: 'c#f-1' });
});

test('a repo name with a # is kept whole in a repo key (GitHub names never hold one, so a floor key splits at the first)', () => {
  assert.deepEqual(parseSubject('repo:a/b#c'), { kind: 'repo', repo: 'a/b#c' });
  assert.equal(subjectKey({ kind: 'repo', repo: 'a/b#c' }), 'repo:a/b#c');
});

test('a campus key names one of its three buildings, and nothing else (stage 5 Task 1)', () => {
  for (const bad of ['campus:', 'campus:gate', 'campus:tower', 'campus:dome#x', 'campus:Dome', 'campus']) assert.equal(parseSubject(bad), null, JSON.stringify(bad));
});
