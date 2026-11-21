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
  ];
  for (const [s, key] of cases) {
    assert.equal(subjectKey(s), key);
    assert.deepEqual(parseSubject(key), s);
  }
});

test('anything malformed is null', () => {
  for (const bad of ['repo:', 'floor:a/b', 'floor:a/b#', 'floor:#f-1', 'firm:', 'agent:', 'ship:x', '', 'repo', 'a/b']) assert.equal(parseSubject(bad), null, JSON.stringify(bad));
});

test('a repo name with a # is refused in a floor key and kept whole in a repo key', () => {
  assert.equal(parseSubject(subjectKey({ kind: 'floor', repo: 'a/b#c', floorId: 'f-1' })), null);
  assert.equal(parseSubject('floor:a/b#c#f-1'), null);
  assert.deepEqual(parseSubject('repo:a/b#c'), { kind: 'repo', repo: 'a/b#c' });
  assert.equal(subjectKey({ kind: 'repo', repo: 'a/b#c' }), 'repo:a/b#c');
});
