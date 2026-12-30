import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import Resolver from '@forge/resolver';
import { createAutomatio } from './automatio.js';
import { toText } from './markdown.js';
import { createTasks, Problem } from './tasks.js';

const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

const jira = {
  async issue(id) {
    const response = await api.asUser().requestJira(route`/rest/api/3/issue/${id}?fields=summary,description`);
    if (!response.ok) return null;
    const { fields } = await response.json();
    return { summary: fields.summary, description: toText(fields.description) };
  },
  async comment(id, body) {
    const response = await api.asUser().requestJira(route`/rest/api/3/issue/${id}/comment`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ body }),
    });
    return response.ok;
  },
};

const tasks = createTasks({ store: kvs, jira, automatio: createAutomatio((url, options) => api.fetch(url, options)) });

/** An error that crosses to the panel loses its words, so a problem travels as an answer. */
async function answer(work) {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    if (!(error instanceof Problem)) {
      console.error('Unexpected error', error?.name);
      return { ok: false, problem: { message: 'Something went wrong. Try again in a moment.' } };
    }
    return { ok: false, problem: { message: error.message, url: error.url, connect: error.connect } };
  }
}

const definitions = new Resolver();
for (const name of ['open', 'connect', 'disconnect', 'start', 'retry', 'read', 'comment']) {
  definitions.define(name, ({ payload, context }) =>
    answer(() => tasks[name]({ accountId: context.accountId, issueId: context.extension.issue.id }, payload))
  );
}
export const resolver = definitions.getDefinitions();

const HOW_TO_CONNECT = 'Open any Jira work item, press Automatio under the title and connect the account there.';

/** Who is asking comes from the context only: the payload is written by a model. */
async function forRovo(work) {
  const { ok, value, problem } = await answer(work);
  if (ok) return value;
  return { error: problem.connect ? `${problem.message} ${HOW_TO_CONNECT}` : problem.message };
}
const caller = (context) => ({ accountId: context?.principal?.accountId ?? context?.accountId });
export const rovoStart = (payload, context) => forRovo(() => tasks.rovoStart(caller(context), payload));
export const rovoRead = (payload, context) => forRovo(() => tasks.rovoRead(caller(context), payload));
