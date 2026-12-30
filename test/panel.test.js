/**
 * The whole app but Forge itself: the real panel, resolver and Rovo functions,
 * bundled as Forge does it, over stand-ins for Automatio, storage and Jira.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { after, afterEach, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import React from 'react';
import renderer from 'react-test-renderer';
import { fakeAutomatio, fakeStore, KEY } from './fake.js';

const { act } = renderer;
const root = fileURLToPath(new URL('..', import.meta.url));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** What the bundles get instead of Forge's packages. Read at the moment of each call. */
const STAND_INS = {
  '@forge/api': `const f = () => globalThis.forge;
    export const route = (parts, ...values) => parts.reduce((all, part, i) => all + encodeURIComponent(values[i - 1]) + part);
    export default { fetch: (...a) => f().automatio.fetch(...a), asUser: () => ({ requestJira: (...a) => f().requestJira(...a) }) };`,
  '@forge/kvs': 'export const kvs = new Proxy({}, { get: (_, name) => (...a) => globalThis.forge.store[name](...a) });',
  '@forge/bridge': 'export const invoke = (...a) => globalThis.forge.invoke(...a);',
  '@forge/react': `${['AdfRenderer', 'Button', 'ButtonGroup', 'HelperMessage', 'Inline', 'Label', 'Link', 'LoadingButton', 'Lozenge', 'SectionMessage', 'Spinner', 'Stack', 'Text', 'TextArea', 'Textfield']
    .map((name) => `export const ${name} = '${name}';`)
    .join('')} export default { render: (element) => { globalThis.forge.panel = element; } };`,
};
const standIns = {
  name: 'stand-ins',
  setup({ onResolve, onLoad }) {
    onResolve({ filter: /^@forge\/(api|kvs|bridge|react)$/ }, ({ path }) => ({ path, namespace: 'stand-in' }));
    onLoad({ filter: /.*/, namespace: 'stand-in' }, ({ path }) => ({ contents: STAND_INS[path] }));
  },
};

let folder;
let app;
before(async () => {
  folder = await mkdtemp(join(root, 'node_modules', '.panel-test-'));
  const shared = { bundle: true, format: 'cjs', platform: 'node', outdir: folder, outExtension: { '.js': '.cjs' }, absWorkingDir: root, plugins: [standIns] };
  await build({ ...shared, entryPoints: { app: 'src/index.js' } });
  await build({ ...shared, entryPoints: { panel: 'src/frontend/index.jsx' }, external: ['react'] });
  app = createRequire(import.meta.url)(join(folder, 'app.cjs'));
});
after(() => rm(folder, { recursive: true, force: true }));

let open = [];
afterEach(async () => {
  for (const tree of open) await act(async () => tree.unmount());
  open = [];
});

async function world() {
  const automatio = fakeAutomatio();
  const comments = [];
  const forge = {
    automatio,
    store: fakeStore(),
    accountId: '712020:ana',
    comments,
    requestJira: async (path, options) => {
      if (path === '/rest/api/3/issue/10001/comment') {
        comments.push(JSON.parse(options.body));
        return new Response('{}', { status: 201 });
      }
      assert.equal(path, '/rest/api/3/issue/10001?fields=summary,description');
      const description = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'For 40 people.' }] }] };
      return Response.json({ fields: { summary: 'Find a venue', description } });
    },
    invoke: (functionKey, payload) =>
      app.resolver(
        { call: { functionKey, payload }, context: { extension: { issue: { id: '10001' } } } },
        { principal: { accountId: forge.accountId } }
      ),
  };
  globalThis.forge = forge;
  return forge;
}

/** The panel as a person uses it: by its words. Its clocks run a hundred times faster. */
async function panel(forge) {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (work, ms, ...rest) => real(work, ms >= 1000 && ms !== 15_000 ? ms / 100 : ms, ...rest);
  const file = join(folder, 'panel.cjs');
  // Loaded anew for each test, with this project's own React.
  const require = createRequire(file);
  delete require.cache[file];
  require(file);
  let tree;
  await act(async () => {
    tree = renderer.create(forge.panel);
  });
  open.push(tree);
  const words = (node) => (typeof node === 'string' ? node : (node?.children ?? []).map(words).join(''));
  const all = () => tree.root.findAll((node) => typeof node.type === 'string');
  const button = (name) => all().find((node) => /Button$/.test(node.type) && words(node) === name);
  const self = {
    text: () => words(tree.root),
    all,
    button,
    field: (type) => all().find((node) => node.type === type),
    until: async (check, what) => {
      for (let turn = 0; turn < 300; turn += 1) {
        const value = check();
        if (value) return value;
        await act(async () => new Promise((resolve) => real(resolve, 10)));
      }
      throw new Error(`Never seen: ${what}. The panel says: ${self.text()}`);
    },
    sees: (text) => self.until(() => self.text().includes(text), text),
    press: async (name) => {
      const found = await self.until(() => button(name), `button ${name}`);
      assert.ok(!found.props.isDisabled, `${name} is disabled`);
      await act(async () => found.props.onClick());
    },
    type: async (type, value) => {
      const found = await self.until(() => self.field(type), type);
      await act(async () => found.props.onChange({ target: { value } }));
    },
  };
  return self;
}

test('the first visit: connect, start, result, comment', async () => {
  const forge = await world();
  const seen = await panel(forge);
  await seen.sees('free to start');
  assert.equal((await seen.until(() => seen.field('Textfield'), 'key field')).props.type, 'password');
  await seen.type('Textfield', 'aut_wrong_key_here');
  await seen.press('Connect');
  await seen.sees('Invalid API key. Make a new key.');
  await seen.type('Textfield', KEY);
  await seen.press('Connect');
  await seen.until(() => seen.field('TextArea')?.props.value === 'Find a venue\n\nFor 40 people.', 'the draft');
  await seen.press('Start');
  await seen.sees('Working on it');
  await seen.sees('Done');
  await seen.sees('42 credits');
  assert.equal(seen.field('AdfRenderer').props.document.type, 'doc');
  await seen.press('Add as comment');
  await seen.sees('Added as a comment');
  assert.equal(forge.comments.length, 1);
  assert.equal(forge.automatio.started.size, 1);
  assert.equal(seen.field('Link').props.href, 'https://automatio.ai/chat/job-1');
});

test('no answer to the start: the person asks again and there is one task', async () => {
  const forge = await world();
  await forge.store.setSecret('key:712020:ana', KEY);
  forge.automatio.before = (method, path, turn) => (path === '/agent' && turn === 1 ? 'lost' : undefined);
  const seen = await panel(forge);
  await seen.press('Start');
  await seen.sees('It will not run twice'.replace('It', 'it'));
  await seen.press('Ask again');
  await seen.sees('Done');
  assert.equal(forge.automatio.started.size, 1);
});

test('out of credits: the reason and the way out, and the words are still there', async () => {
  const forge = await world();
  await forge.store.setSecret('key:712020:ana', KEY);
  forge.automatio.before = (method) =>
    method === 'POST' ? forge.automatio.refuse(402, 'You are out of credits.', { action: 'Add credits.', url: 'https://automatio.ai/pricing' }) : undefined;
  const seen = await panel(forge);
  await seen.type('TextArea', 'My own words');
  await seen.press('Start');
  await seen.sees('You are out of credits. Add credits.');
  assert.ok(seen.all().some((node) => node.type === 'Link' && node.props.href === 'https://automatio.ai/pricing'));
  assert.equal(seen.field('TextArea').props.value, 'My own words');
  assert.ok(!seen.button('Start').props.isDisabled);
});

test('a colleague sees that it is done and no result', async () => {
  const forge = await world();
  await forge.store.setSecret('key:712020:ana', KEY);
  const ana = await panel(forge);
  await ana.press('Start');
  await ana.sees('Done');
  forge.accountId = '712020:ben';
  const ben = await panel(forge);
  await ben.sees('They can add the result as a comment.');
  assert.equal(ben.field('AdfRenderer'), undefined);
  assert.equal(ben.button('Add as comment'), undefined);
  assert.equal(ben.field('Link'), undefined);
});

test('a key that ended while the task ran: connect again and read the result', async () => {
  const forge = await world();
  await forge.store.setSecret('key:712020:ana', KEY);
  const seen = await panel(forge);
  await seen.press('Start');
  await seen.sees('Working on it');
  await forge.store.setSecret('key:712020:ana', 'aut_ended_key');
  await seen.sees('Invalid API key');
  await seen.type('Textfield', KEY);
  await seen.press('Connect');
  await seen.sees('Done');
  assert.equal(forge.automatio.started.size, 1);
});

test('Rovo: who asks comes from the context, never from the payload', async () => {
  const forge = await world();
  const ana = { principal: { accountId: '712020:ana' } };
  assert.match((await app.rovoStart({ goal: 'Find a venue', accountId: '712020:ana' }, { principal: { accountId: '712020:ben' } })).error, /Connect.*Open any Jira work item/);
  await forge.store.setSecret('key:712020:ana', KEY);
  const { jobId } = await app.rovoStart({ goal: 'Find a venue' }, ana);
  assert.equal(jobId, 'job-1');
  forge.automatio.readsUntilDone = 0;
  assert.equal((await app.rovoRead({ jobId }, ana)).status, 'completed');
});

test('package.json has no "type": Forge\'s bundler then breaks every call to the app', async () => {
  // With "module" the bundle imports @forge/resolver the strict way, and `new Resolver()` is "not a constructor".
  assert.equal(createRequire(import.meta.url)('../package.json').type, undefined);
});
