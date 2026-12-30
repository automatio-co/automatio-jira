import { createHash, randomUUID } from 'node:crypto';
import { NoAnswer, Refused } from './automatio.js';
import { toAdf } from './markdown.js';

export const MAX_GOAL_CHARS = 25_000;
/** Jira refuses a comment over 32,767 characters. */
const MAX_COMMENT_CHARS = 30_000;
const ASKED_CHARS = 200;
const FINISHED = ['completed', 'failed', 'cancelled'];
const UUID = /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** Something the person can read and act on. */
export class Problem extends Error {
  constructor(message, more = {}) {
    super(message);
    Object.assign(this, more);
  }
}

const NOT_CONNECTED = () => new Problem('Connect your Automatio account first.', { connect: true });
const shorten = (words) => (words.length > ASKED_CHARS ? `${words.slice(0, ASKED_CHARS - 1).trimEnd()}…` : words);
const secretOf = (accountId) => `key:${accountId}`;
const taskOf = (issueId) => `task:${issueId}`;

/** What a refusal means here. A 401 also means the saved key is of no use any more. */
function explain(error) {
  if (error instanceof Refused) return new Problem(error.message, { url: error.url, connect: error.status === 401 });
  if (error instanceof NoAnswer) return new Problem('Automatio did not answer. Try again in a moment.');
  return error;
}

/**
 * @param store   Forge storage (`kvs`): keys as secrets, one task record per work item
 * @param jira    `issue(id)` and `comment(id, adf)`, both as the person who is asking
 * @param automatio  the client of ./automatio.js
 */
export function createTasks({ store, jira, automatio, now = Date.now }) {
  const keyOf = (accountId) => store.getSecret(secretOf(accountId));

  async function requireKey(accountId) {
    const key = await keyOf(accountId);
    if (!key) throw NOT_CONNECTED();
    return key;
  }

  async function requireIssue(issueId) {
    const issue = await jira.issue(issueId);
    if (!issue) throw new Problem('You cannot open this work item.');
    return issue;
  }

  /**
   * What the panel may show to this person. The words of a start that got no
   * answer, the id of the job and the result belong to the person who started it.
   */
  const view = (record, accountId, more = {}) => {
    if (!record) return null;
    const mine = record.startedBy === accountId;
    return {
      mine,
      status: record.status,
      asked: record.asked,
      startedAt: record.startedAt,
      commented: Boolean(record.commented),
      ...(mine && record.jobId && { jobId: record.jobId }),
      ...more,
    };
  };

  /** Sends a start that is written down in `record`. The same record can be sent again: it is the same task. */
  async function send(issueId, record, key, { before, repeated = false } = {}) {
    try {
      const started = await automatio.startTask(key, {
        goal: record.words,
        idempotencyKey: record.intent,
        conversationId: record.conversationId,
      });
      const { words, ...rest } = record;
      const running = { ...rest, jobId: started.jobId, status: started.status ?? 'running' };
      await store.set(taskOf(issueId), running);
      return view(running, record.startedBy);
    } catch (error) {
      if (error instanceof Refused) {
        // A repeated start may have begun a task the first time: its record stays.
        if (!repeated) await (before ? store.set(taskOf(issueId), before) : store.delete(taskOf(issueId)));
        throw explain(error);
      }
      if (error instanceof NoAnswer) return view(record, record.startedBy, { unanswered: true });
      throw error;
    }
  }

  return {
    async open({ accountId, issueId }) {
      const issue = await requireIssue(issueId);
      const [key, record] = await Promise.all([keyOf(accountId), store.get(taskOf(issueId))]);
      return {
        connected: Boolean(key),
        draft: [issue.summary, issue.description].filter(Boolean).join('\n\n').slice(0, MAX_GOAL_CHARS),
        task: view(record, accountId),
      };
    },

    async connect({ accountId }, { key }) {
      const clean = String(key ?? '').trim();
      if (!/^aut_\S{8,200}$/.test(clean)) throw new Problem('This is not an Automatio key. A key starts with aut_.');
      let about;
      try {
        about = await automatio.checkKey(clean);
      } catch (error) {
        throw explain(error);
      }
      if (!about.capabilities?.agent?.granted) {
        throw new Problem('This key cannot run tasks. Make a key with "Agent runs" ticked.');
      }
      await store.setSecret(secretOf(accountId), clean);
      return { connected: true };
    },

    async disconnect({ accountId }) {
      await store.deleteSecret(secretOf(accountId));
      return { connected: false };
    },

    async start({ accountId, issueId }, { words, intent, followUp }) {
      const goal = String(words ?? '').trim();
      if (!goal) throw new Problem('Write what Automatio should do.');
      if (goal.length > MAX_GOAL_CHARS) throw new Problem(`The task is longer than ${MAX_GOAL_CHARS.toLocaleString('en-US')} characters.`);
      if (!UUID.test(String(intent))) throw new Problem('Reload the page and try again.');
      await requireIssue(issueId);
      const key = await requireKey(accountId);
      const before = await store.get(taskOf(issueId));
      // The same press, sent twice: the second one gets the task of the first.
      if (before?.intent === intent && before.startedBy === accountId) {
        return before.jobId ? view(before, accountId) : send(issueId, before, key, { repeated: true });
      }
      const record = {
        intent,
        status: 'starting',
        words: goal,
        asked: shorten(goal.replace(/\s+/g, ' ')),
        startedBy: accountId,
        startedAt: now(),
        ...(followUp && before?.jobId && before.startedBy === accountId && { conversationId: before.jobId }),
      };
      // Written before it is sent, so a lost answer can be asked for again.
      await store.set(taskOf(issueId), record);
      return send(issueId, record, key, { before });
    },

    /** Asks again for a start that got no answer. Never a second task. */
    async retry({ accountId, issueId }) {
      const record = await store.get(taskOf(issueId));
      if (!record || record.startedBy !== accountId) throw new Problem('There is no start to repeat here.');
      if (record.jobId) return view(record, accountId);
      return send(issueId, record, await requireKey(accountId), { repeated: true });
    },

    async read({ accountId, issueId }) {
      const record = await store.get(taskOf(issueId));
      if (!record) return null;
      const mine = record.startedBy === accountId;
      if (!mine) await requireIssue(issueId);
      if (!record.jobId || (!mine && FINISHED.includes(record.status))) return view(record, accountId);
      const key = await keyOf(record.startedBy);
      if (!key) {
        if (mine) throw NOT_CONNECTED();
        return view(record, accountId);
      }
      let answer;
      try {
        answer = await automatio.readTask(key, record.jobId);
      } catch (error) {
        // Another person can do nothing about the starter's key or credits.
        if (!mine && (error instanceof Refused || error instanceof NoAnswer)) return view(record, accountId);
        throw explain(error);
      }
      if (answer.status !== record.status) {
        const current = await store.get(taskOf(issueId));
        if (current?.intent === record.intent) await store.set(taskOf(issueId), { ...current, status: answer.status });
      }
      return view(
        { ...record, status: answer.status },
        accountId,
        mine ? { result: answer.result ? toAdf(answer.result) : null, creditsSpent: answer.creditsSpent } : {}
      );
    },

    async comment({ accountId, issueId }) {
      const record = await store.get(taskOf(issueId));
      if (!record?.jobId || record.startedBy !== accountId) throw new Problem('Only the person who started the task can add its result.');
      let answer;
      try {
        answer = await automatio.readTask(await requireKey(accountId), record.jobId);
      } catch (error) {
        throw explain(error);
      }
      if (answer.status !== 'completed' || !answer.result) throw new Problem('There is no result to add yet.');
      const text =
        answer.result.length > MAX_COMMENT_CHARS
          ? `${answer.result.slice(0, MAX_COMMENT_CHARS)}\n\n(The result is longer. The rest is in Automatio.)`
          : answer.result;
      if (!(await jira.comment(issueId, toAdf(text)))) throw new Problem('Jira did not accept the comment. You may not have the permission to comment here.');
      const done = { ...record, status: answer.status, commented: true };
      await store.set(taskOf(issueId), done);
      return { commented: true };
    },

    /** Rovo can send one request twice. The same words within ten minutes are one task. */
    async rovoStart({ accountId }, { goal }) {
      const words = String(goal ?? '').trim();
      if (!accountId) throw NOT_CONNECTED();
      if (!words || words.length > MAX_GOAL_CHARS) throw new Problem('The goal is empty or too long.');
      const key = await requireKey(accountId);
      const place = `rovo:${accountId}:${createHash('sha256').update(words).digest('hex')}`;
      const ttl = { value: 10, unit: 'MINUTES' };
      const intent = randomUUID();
      const first = await store.set(place, intent, { keyPolicy: 'FAIL_IF_EXISTS', ttl }).then(() => true, () => false);
      const idempotencyKey = first ? intent : await store.get(place);
      if (!idempotencyKey) throw new Problem('The task was not started. Try again in a moment.');
      try {
        const started = await automatio.startTask(key, { goal: words, idempotencyKey });
        return { jobId: started.jobId, status: started.status ?? 'running' };
      } catch (error) {
        if (error instanceof NoAnswer) {
          throw new Problem('Automatio did not answer. The task may have started. Ask again with the same words within ten minutes: it will not run twice.');
        }
        throw explain(error);
      }
    },

    async rovoRead({ accountId }, { jobId }) {
      if (!accountId) throw NOT_CONNECTED();
      const key = await requireKey(accountId);
      try {
        const { status, result } = await automatio.readTask(key, String(jobId ?? ''));
        return { status, result: result ?? null };
      } catch (error) {
        throw explain(error);
      }
    },
  };
}
