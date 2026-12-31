import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toAdf, toText } from '../src/markdown.js';

test('Markdown becomes a Jira document', () => {
  const { content } = toAdf('## Best\n\nOne **two** `three`\nfour\n\n1. a\n   - b\n2. c\n\n| x | y |\n|---|---|\n| 1 | [p](https://example.com/a) |\n\n```js\nlet a\n```\n---');
  assert.deepEqual(content.map(({ type }) => type), ['heading', 'paragraph', 'orderedList', 'table', 'codeBlock', 'rule']);
  assert.deepEqual(content[1].content.map(({ type, text }) => text ?? type), ['One ', 'two', ' ', 'three', 'hardBreak', 'four']);
  assert.equal(content[2].content.length, 2);
  assert.equal(content[2].content[0].content[1].type, 'bulletList');
  assert.deepEqual(content[3].content[1].content[1].content[0].content[0].marks, [{ type: 'link', attrs: { href: 'https://example.com/a' } }]);
});

test('only web addresses become links, and markup stays text', () => {
  const json = JSON.stringify(toAdf('[a](javascript:alert(1)) <img src=x onerror=y> https://example.com/b.'));
  assert.ok(!json.includes('"href":"javascript'));
  assert.ok(json.includes('<img src=x onerror=y>'));
  assert.ok(json.includes('"href":"https://example.com/b"'));
});

test('the tags and names of Jira in an answer stay plain words', () => {
  const answer = '{{issue.key}} {panel}x{panel} [~accountid:1] @anna';
  assert.deepEqual(toAdf(answer).content, [{ type: 'paragraph', content: [{ type: 'text', text: answer }] }]);
});

test('a long or odd text does not hang the reader', () => {
  const start = Date.now();
  for (const piece of ['*', '**a', '[', '`', '| ', '- ', '#']) toAdf(piece.repeat(20_000));
  assert.ok(Date.now() - start < 3000, `${Date.now() - start} ms`);
});

test('a Jira description becomes plain words', () => {
  const p = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  assert.equal(
    toText({ type: 'doc', content: [p('Hello'), { type: 'bulletList', content: [{ type: 'listItem', content: [p('one')] }, { type: 'listItem', content: [p('two')] }] }] }),
    'Hello\n- one\n- two'
  );
  assert.equal(toText(null), '');
});
