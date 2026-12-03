/**
 * Mistral's tool calls (the breeding spec, 1.2): Devstral writes
 * `[TOOL_CALLS]name[ARGS]{...}` (the older form, a JSON list after
 * `[TOOL_CALLS]`), which `readReply` reads back when the server left the
 * text unparsed, as it reads Qwen's `<tool_call>` tags.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readReply } from '../engine/market/mlx.js';

const reply = (content: string) => ({ choices: [{ message: { content } }] });

test('one Mistral call is read, with the text before it kept', () => {
  const r = readReply(reply('I will read it.[TOOL_CALLS]read_file[ARGS]{"path": "src/a.ts"}'));
  assert.equal(r.text, 'I will read it.');
  assert.deepEqual(r.calls, [{ id: 'call_0', name: 'read_file', arguments: { path: 'src/a.ts' } }]);
});

test('two Mistral calls in a row are two calls, and a closing </s> is dropped', () => {
  const r = readReply(reply('[TOOL_CALLS]list_files[ARGS]{}[TOOL_CALLS]search[ARGS]{"query": "x[ARGS]y"}</s>'));
  assert.equal(r.text, '');
  assert.deepEqual(r.calls, [
    { id: 'call_0', name: 'list_files', arguments: {} },
    { id: 'call_1', name: 'search', arguments: { query: 'x[ARGS]y' } },
  ]);
});

test('the older Mistral form, a JSON list after [TOOL_CALLS], is read too', () => {
  const r = readReply(reply('[TOOL_CALLS][{"name": "run", "arguments": {"cmd": "npm test"}}, {"name": "finish", "arguments": {"summary": "done"}}]'));
  assert.deepEqual(
    r.calls.map((c) => [c.name, c.arguments]),
    [
      ['run', { cmd: 'npm test' }],
      ['finish', { summary: 'done' }],
    ],
  );
});

test('a malformed Mistral call stays as text and makes no call', () => {
  for (const text of ['[TOOL_CALLS]read_file', '[TOOL_CALLS][{"name": 3}]', '[TOOL_CALLS]bad name[ARGS]{}']) {
    const r = readReply(reply(text));
    assert.deepEqual(r.calls, [], text);
    assert.equal(r.text, text);
  }
});

test('arguments that are not JSON are kept raw for the loop to refuse, and Qwen tags still read', () => {
  assert.deepEqual(readReply(reply('[TOOL_CALLS]edit_file[ARGS]{"path": ')).calls, [{ id: 'call_0', name: 'edit_file', arguments: '{"path":' }]);
  const q = readReply(reply('<tool_call>\n{"name": "finish", "arguments": {"summary": "ok"}}\n</tool_call>'));
  assert.deepEqual(q.calls, [{ id: 'call_0', name: 'finish', arguments: { summary: 'ok' } }]);
});
