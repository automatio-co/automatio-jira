import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createAutomatio } from '../src/automatio.js';
import { createTasks, Problem } from '../src/tasks.js';
import { fakeAutomatio, fakeJira, fakeStore, KEY } from './fake.js';

const ANA = { accountId: '712020:ana', issueId: '10001' };
const BEN = { accountId: '712020:ben', issueId: '10001' };

async function world({ connected = true, timeoutMs = 200 } = {}) {
  const automatio = fakeAutomatio();
  const store = fakeStore();
  const jira = fakeJira();
  const tasks = createTasks({ store, jira, automatio: createAutomatio(automatio.fetch, { timeoutMs }) });
  if (connected) await tasks.connect(ANA, { key: KEY });
  const starts = () => automatio.calls.filter(({ method, path }) => method === 'POST' && path === '/agent');
  return { automatio, store, jira, tasks, starts, start: (more) => tasks.start(ANA, { words: 'Find a venue', intent: randomUUID(), ...more }) };
}
const says = (words, more = {}) => (error) => {
  assert.ok(error instanceof Problem, String(error?.stack ?? error));
  assert.match(error.message, words);
  for (const [name, value] of Object.entries(more)) assert.equal(error[name], value, name);
  return true;
};

test('the work item becomes the draft of the task', async () => {
  const { tasks } = await world();
  assert.deepEqual(await tasks.open(ANA), { connected: true, draft: 'Find a venue\n\nFor 40 people in Tallinn.', task: null });
});

test('a key is checked, kept as a secret, and gone after disconnect', async () => {
  const { tasks, store } = await world({ connected: false });
  await assert.rejects(tasks.connect(ANA, { key: 'hello' }), says(/not an Automatio key/));
  await assert.rejects(tasks.connect(ANA, { key: 'aut_somebody_elses' }), says(/Invalid API key\. Make a new key\./));
  assert.equal(store.secrets.size, 0);
  await tasks.connect(ANA, { key: ` ${KEY}\n` });
  assert.equal(store.secrets.get(`key:${ANA.accountId}`), KEY);
  assert.ok(!JSON.stringify([...store.values]).includes('aut_'));
  assert.equal((await tasks.open(BEN)).connected, false);
  await tasks.disconnect(ANA);
  assert.equal(store.secrets.size, 0);
});

test('a key without agent runs is refused with the reason', async () => {
  const { tasks, automatio, store } = await world({ connected: false });
  automatio.agent = false;
  await assert.rejects(tasks.connect(ANA, { key: KEY }), says(/"Agent runs"/));
  assert.equal(store.secrets.size, 0);
});

test('start, poll, result, comment', async () => {
  const { tasks, start, jira } = await world();
  const started = await start();
  assert.equal(started.status, 'running');
  assert.equal((await tasks.read(ANA)).status, 'running');
  assert.equal((await tasks.read(ANA)).status, 'running');
  const done = await tasks.read(ANA);
  assert.equal(done.status, 'completed');
  assert.equal(done.creditsSpent, 42);
  assert.deepEqual(done.result.content[0].content[1], { type: 'text', text: 'done', marks: [{ type: 'strong' }] });
  assert.deepEqual(await tasks.comment(ANA), { commented: true });
  assert.deepEqual(jira.comments, [{ id: ANA.issueId, body: done.result }]);
  const again = await tasks.open(ANA);
  assert.equal(again.task.status, 'completed');
  assert.equal(again.task.commented, true);
});

test('long words are shown short, with a sign that there is more', async () => {
  const { start, starts } = await world();
  const words = 'word '.repeat(80).trim();
  assert.equal((await start({ words })).asked, `${'word '.repeat(39)}word…`);
  assert.equal(starts()[0].input.goal, words);
});

test('a colleague sees the status and never the result, the job or the key', async () => {
  const { tasks, start, automatio } = await world();
  automatio.readsUntilDone = 0;
  await start();
  const seen = await tasks.read(BEN);
  assert.equal(seen.status, 'completed');
  assert.deepEqual(Object.keys(seen).sort(), ['asked', 'commented', 'mine', 'startedAt', 'status']);
  await assert.rejects(tasks.comment(BEN), says(/Only the person who started/));
  await assert.rejects(tasks.retry(BEN), says(/no start to repeat/));
});

test('a person who cannot open the work item gets nothing', async () => {
  const { tasks, start, jira, starts } = await world();
  await start();
  jira.visible = false;
  await assert.rejects(tasks.read(BEN), says(/cannot open/));
  await assert.rejects(tasks.open(ANA), says(/cannot open/));
  await assert.rejects(start(), says(/cannot open/));
  assert.equal(starts().length, 1);
});

for (const [status, words, more] of [
  [401, /Invalid API key/, { connect: true }],
  [402, /out of credits\. Add credits\./, { connect: false, url: 'https://automatio.ai/pricing' }],
  [429, /Too many requests/, { connect: false }],
]) {
  test(`${status} at the start: the person reads the reason and the task before stays`, async () => {
    const { tasks, automatio, start } = await world();
    const first = await start();
    automatio.before = (method) => {
      if (method !== 'POST') return undefined;
      if (status === 402) return automatio.refuse(402, 'You are out of credits.', { action: 'Add credits.', url: 'https://automatio.ai/pricing' });
      return automatio.refuse(status, status === 401 ? 'Invalid API key.' : 'Too many requests.');
    };
    await assert.rejects(start(), says(words, more));
    assert.equal((await tasks.open(ANA)).task.jobId, first.jobId);
  });
}

test('429 while polling is said, and the task is not lost', async () => {
  const { tasks, automatio, start } = await world();
  await start();
  automatio.before = (method, path, turn) => (method === 'GET' && turn === 1 ? automatio.refuse(429, 'Too many requests.') : undefined);
  await assert.rejects(tasks.read(ANA), says(/Too many requests/));
  assert.equal((await tasks.read(ANA)).status, 'running');
});

test('a slow task stays running for as long as it takes', async () => {
  const { tasks, automatio, start } = await world();
  automatio.readsUntilDone = 50;
  await start();
  for (let turn = 0; turn < 50; turn += 1) assert.equal((await tasks.read(ANA)).status, 'running');
  assert.equal((await tasks.read(ANA)).status, 'completed');
});

for (const how of ['lost', 'hang', 'error 502']) {
  test(`no answer to the start (${how}): asking again is the same task`, async () => {
    const { tasks, automatio, start, starts } = await world();
    automatio.before = (method, path, turn) => {
      if (path !== '/agent' || turn > 1) return undefined;
      return how === 'error 502' ? new Response('<html>', { status: 502 }) : how;
    };
    const intent = randomUUID();
    const answer = await start({ intent });
    assert.equal(answer.status, 'starting');
    assert.equal(answer.unanswered, true);
    // The panel was closed and opened again in between.
    assert.equal((await tasks.open(ANA)).task.status, 'starting');
    const [one, two] = [await tasks.retry(ANA), await start({ intent })];
    assert.equal(one.status, 'running');
    assert.equal(two.jobId, one.jobId);
    assert.equal(automatio.started.size, 1);
    assert.equal(new Set(starts().map(({ input }) => input.idempotencyKey)).size, 1);
  });
}

test('a refusal of the second try does not throw the first away', async () => {
  const { tasks, automatio, start } = await world();
  automatio.before = (method, path, turn) => (path !== '/agent' || turn > 2 ? undefined : turn === 1 ? 'lost' : automatio.refuse(429, 'Too many requests.'));
  await start();
  await assert.rejects(tasks.retry(ANA), says(/Too many requests/));
  assert.equal((await tasks.retry(ANA)).status, 'running');
  assert.equal(automatio.started.size, 1);
});

test('pressing Start twice at once starts one task', async () => {
  const { automatio, start } = await world();
  const intent = randomUUID();
  const [one, two] = await Promise.all([start({ intent }), start({ intent })]);
  assert.equal(one.jobId, two.jobId);
  assert.equal(automatio.started.size, 1);
});

test('"Ask for more" goes on in the same conversation, and only in one\'s own', async () => {
  const { tasks, start, starts } = await world();
  const first = await start();
  await start({ words: 'Now compare prices', followUp: true });
  assert.equal(starts()[1].input.conversationId, first.jobId);
  await tasks.connect(BEN, { key: KEY });
  await tasks.start(BEN, { words: 'Mine', intent: randomUUID(), followUp: true });
  assert.equal(starts()[2].input.conversationId, undefined);
});

test('Jira refuses the comment', async () => {
  const { tasks, automatio, start, jira } = await world();
  automatio.readsUntilDone = 0;
  jira.mayComment = false;
  await start();
  await assert.rejects(tasks.comment(ANA), says(/permission to comment/));
  assert.equal((await tasks.open(ANA)).task.commented, false);
});

test('Rovo: the same words twice are one task, and nobody reads without a key of their own', async () => {
  const { tasks, automatio } = await world();
  const [one, two] = await Promise.all([tasks.rovoStart(ANA, { goal: 'Find a venue' }), tasks.rovoStart(ANA, { goal: 'Find a venue' })]);
  assert.equal(one.jobId, two.jobId);
  assert.equal(automatio.started.size, 1);
  automatio.readsUntilDone = 0;
  assert.deepEqual(await tasks.rovoRead(ANA, { jobId: one.jobId }), { status: 'completed', result: 'It is **done**.' });
  await assert.rejects(tasks.rovoRead(BEN, { jobId: one.jobId }), says(/Connect/, { connect: true }));
  await assert.rejects(tasks.rovoStart({}, { goal: 'x' }), says(/Connect/));
});
