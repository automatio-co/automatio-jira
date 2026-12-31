/** Stand-ins for Automatio (as a `fetch`), Forge storage and Jira. No network and no server. */
export const KEY = 'aut_fake_key_for_tests';

export function fakeAutomatio() {
  const api = {
    calls: [],
    started: new Map(),
    readsUntilDone: 2,
    /** (method, path, times this path was asked) => a Response, 'lost', 'hang', or undefined to go on. */
    before: () => undefined,
    result: 'It is **done**.',
    status: 'completed',
    agent: true,
  };
  const reply = (status, body, headers) => new Response(JSON.stringify(body), { status, headers });
  api.refuse = (status, error, remedy) => reply(status, { error, ...(remedy && { remedy }) });
  api.fetch = async (address, { method, headers, body }) => {
    const url = new URL(address);
    if (url.origin !== 'https://api.automatio.ai') throw new Error(`Egress to ${url.origin}`);
    const path = url.pathname.replace('/api/v1', '');
    const input = body && JSON.parse(body);
    api.calls.push({ method, path, input });
    const turn = api.calls.filter((call) => call.path === path).length;
    const first = api.before(method, path, turn);
    if (first instanceof Response) return first;
    if (first === 'hang') return new Promise(() => {});
    if (headers.Authorization !== `Bearer ${KEY}`) return api.refuse(401, 'Invalid API key.', { action: 'Make a new key.', url: 'https://automatio.ai/integrations?tab=api-keys' });
    if (path === '/me') return reply(200, { key: {}, capabilities: { agent: { granted: api.agent } }, limits: {} });
    if (path === '/agent') {
      const known = api.started.get(input.idempotencyKey);
      const job = known ?? { jobId: `job-${api.started.size + 1}`, goal: input.goal, reads: 0 };
      if (known && known.goal !== input.goal) return api.refuse(409, 'The idempotency key was used for another goal.');
      api.started.set(input.idempotencyKey, job);
      if (first === 'lost') throw new TypeError('fetch failed');
      return reply(202, { jobId: job.jobId, status: 'running' });
    }
    const job = [...api.started.values()].find(({ jobId }) => path === `/agent/${jobId}`);
    if (!job) return api.refuse(404, 'No such task.');
    job.reads += 1;
    if (job.reads <= api.readsUntilDone) return reply(200, { jobId: job.jobId, status: 'running', creditsSpent: 1 });
    return reply(200, { jobId: job.jobId, status: api.status, result: api.result, creditsSpent: 42 });
  };
  return api;
}

/** Like `kvs`: values are copied, and secrets are not readable as values. */
export function fakeStore() {
  const values = new Map();
  const secrets = new Map();
  const copy = (value) => (value === undefined ? undefined : structuredClone(value));
  return {
    values,
    secrets,
    get: async (key) => copy(values.get(key)),
    set: async (key, value, options) => {
      if (options?.keyPolicy === 'FAIL_IF_EXISTS' && values.has(key)) throw new Error('KEY_ALREADY_EXISTS');
      values.set(key, copy(value));
    },
    delete: async (key) => void values.delete(key),
    getSecret: async (key) => copy(secrets.get(key)),
    setSecret: async (key, value) => void secrets.set(key, copy(value)),
    deleteSecret: async (key) => void secrets.delete(key),
  };
}

export function fakeJira() {
  const jira = {
    comments: [],
    visible: true,
    mayComment: true,
    issue: async () => (jira.visible ? { summary: 'Find a venue', description: 'For 40 people in Tallinn.' } : null),
    comment: async (id, body) => {
      if (jira.mayComment) jira.comments.push({ id, body });
      return jira.mayComment;
    },
  };
  return jira;
}
