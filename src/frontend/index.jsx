import React, { useCallback, useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  AdfRenderer,
  Button,
  HelperMessage,
  Inline,
  Label,
  Link,
  LoadingButton,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  TextArea,
  Textfield,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const SITE = 'https://automatio.ai';
const KEYS = `${SITE}/integrations?tab=api-keys`;
const MINE_EVERY_MS = 5000;
const OTHERS_EVERY_MS = 30_000;
/** A start older than this has no call behind it any more. */
const START_LOST_MS = 30_000;

const STATUS = {
  starting: ['Starting', 'inprogress'],
  running: ['Working on it', 'inprogress'],
  awaiting_input: ['Needs an answer', 'moved'],
  completed: ['Done', 'success'],
  failed: ['Failed', 'removed'],
  cancelled: ['Stopped', 'default'],
};
const isOpen = (task) => task && ['starting', 'running', 'awaiting_input'].includes(task.status);

/** Calls the app. A problem comes back as an answer, with words for the person. */
async function call(name, payload) {
  let reply;
  try {
    reply = await invoke(name, payload);
  } catch {
    throw { message: 'Jira could not reach the app. Try again in a moment.' };
  }
  if (!reply.ok) throw reply.problem;
  return reply.value;
}

const Problem = ({ problem }) =>
  problem ? (
    <SectionMessage appearance="warning">
      <Text>{problem.message}</Text>
      {problem.url && (
        <Text>
          <Link href={problem.url} openNewTab>
            Open Automatio
          </Link>
        </Text>
      )}
    </SectionMessage>
  ) : null;

function Connect({ onDone }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await call('connect', { key });
      await onDone();
    } catch (error) {
      setProblem(error);
      setBusy(false);
    }
  };
  return (
    <Stack space="space.100">
      <Text>
        Automatio is a separate service with its own account. It is free to start: 1,000 credits, no card. Each task uses credits of
        your account.
      </Text>
      <Text>
        <Link href={KEYS} openNewTab>
          Make an API key in Automatio
        </Link>
        , tick "Agent runs" and give it a spending limit you are happy with.
      </Text>
      <Label labelFor="automatio-key">Your Automatio API key</Label>
      <Textfield
        id="automatio-key"
        name="automatio-key"
        type="password"
        placeholder="aut_..."
        value={key}
        onChange={(event) => setKey(event.target.value)}
      />
      <HelperMessage>Kept in Atlassian's encrypted storage for you alone. Your colleagues use their own.</HelperMessage>
      <Problem problem={problem} />
      <Inline>
        <LoadingButton appearance="primary" isLoading={busy} isDisabled={!key.trim()} onClick={save}>
          Connect
        </LoadingButton>
      </Inline>
    </Stack>
  );
}

function NewTask({ draft, followUp, warning, onStarted, onConnect, onCancel }) {
  const [words, setWords] = useState(draft);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  // One value for one intent: pressing Start twice starts one task.
  const intent = useRef(crypto.randomUUID());
  const start = async () => {
    setBusy(true);
    setProblem(null);
    try {
      onStarted(await call('start', { words, intent: intent.current, followUp }));
    } catch (error) {
      if (error.connect) onConnect(error);
      else {
        setProblem(error);
        setBusy(false);
      }
    }
  };
  return (
    <Stack space="space.100">
      <Label labelFor="automatio-words">{followUp ? 'What should Automatio do next?' : 'What should Automatio do?'}</Label>
      <TextArea
        id="automatio-words"
        name="automatio-words"
        minimumRows={4}
        value={words}
        onChange={(event) => setWords(event.target.value)}
      />
      <HelperMessage>
        This text is sent to Automatio, attachments are not. The task uses your credits and can take several minutes.
      </HelperMessage>
      {warning && <Text>{warning}</Text>}
      <Problem problem={problem} />
      <Inline space="space.100">
        <LoadingButton appearance="primary" isLoading={busy} isDisabled={!words.trim()} onClick={start}>
          Start
        </LoadingButton>
        {onCancel && (
          <Button appearance="subtle" isDisabled={busy} onClick={onCancel}>
            Back
          </Button>
        )}
      </Inline>
    </Stack>
  );
}

function Task({ task, problem, onRetry, onNew, onFollowUp, onCommented }) {
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState(null);
  const [name, appearance] = STATUS[task.status] ?? [task.status, 'default'];
  const press = (which, work) => async () => {
    setBusy(which);
    setNote(null);
    try {
      await work();
    } catch (error) {
      setNote(error);
    }
    setBusy('');
  };
  const lost = task.status === 'starting' && (task.unanswered || Date.now() - task.startedAt > START_LOST_MS);
  return (
    <Stack space="space.150">
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Lozenge appearance={appearance}>{name}</Lozenge>
        <Text>{task.asked}</Text>
      </Inline>
      {task.mine && lost && (
        <SectionMessage appearance="warning">
          <Text>Automatio did not answer. The task may have started. Ask again: it will not run twice.</Text>
        </SectionMessage>
      )}
      {task.mine && task.status === 'running' && <Text>You can close this page. The task goes on without it.</Text>}
      {task.mine && task.status === 'awaiting_input' && <Text>Automatio has a question for you. Answer it in Automatio.</Text>}
      {!task.mine && (
        <Text>
          {isOpen(task)
            ? 'A colleague gave this work item to Automatio.'
            : 'A colleague gave this work item to Automatio. They can add the result as a comment.'}
        </Text>
      )}
      {task.result && <AdfRenderer document={task.result} />}
      {task.mine && task.result === null && !isOpen(task) && <Text>There is no text to show. Open the task in Automatio.</Text>}
      <Problem problem={problem ?? note} />
      <Inline space="space.100" alignBlock="center" shouldWrap>
        {task.mine && lost && (
          <LoadingButton isLoading={busy === 'retry'} onClick={press('retry', onRetry)}>
            Ask again
          </LoadingButton>
        )}
        {task.result && task.status === 'completed' && (
          <LoadingButton
            isLoading={busy === 'comment'}
            isDisabled={task.commented}
            onClick={press('comment', async () => onCommented(await call('comment')))}
          >
            {task.commented ? 'Added as a comment' : 'Add as comment'}
          </LoadingButton>
        )}
        {task.mine && task.jobId && !isOpen(task) && <Button onClick={onFollowUp}>Ask for more</Button>}
        {(!isOpen(task) || lost || !task.mine) && (
          <Button appearance="subtle" onClick={onNew}>
            New task
          </Button>
        )}
        {task.jobId && (
          <Link href={`${SITE}/chat/${task.jobId}`} openNewTab>
            Open in Automatio
          </Link>
        )}
        {typeof task.creditsSpent === 'number' && <Text>{Math.round(task.creditsSpent).toLocaleString('en-US')} credits</Text>}
      </Inline>
    </Stack>
  );
}

function App() {
  const [state, setState] = useState(null);
  const [problem, setProblem] = useState(null);
  /** '' the task, 'new' or 'more' the form, 'connect' the key. */
  const [screen, setScreen] = useState('');

  const open = useCallback(async () => {
    try {
      setState(await call('open'));
      setProblem(null);
      setScreen('');
    } catch (error) {
      setProblem(error);
    }
  }, []);
  useEffect(() => {
    open();
  }, [open]);

  const task = state?.task;
  const setTask = (change) => setState((now) => ({ ...now, task: { ...now.task, ...change } }));
  // A finished task of mine is read once more, for its result.
  const unread = task && task.status !== 'starting' && (isOpen(task) || (task.mine && task.result === undefined));
  const waiting = unread || (task?.status === 'starting' && !task.mine);

  useEffect(() => {
    if (!waiting || screen) return undefined;
    let stopped = false;
    let timer;
    const read = async () => {
      let next = task.mine ? MINE_EVERY_MS : OTHERS_EVERY_MS;
      try {
        const fresh = await call('read');
        if (stopped) return;
        setProblem(null);
        setState((now) => ({ ...now, task: fresh }));
      } catch (error) {
        if (stopped) return;
        setProblem(error);
        if (error.connect) {
          setScreen('connect');
          return;
        }
        next = OTHERS_EVERY_MS;
      }
      timer = setTimeout(read, next);
    };
    read();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [waiting, screen, task?.mine, task?.startedAt]);

  if (!state) return problem ? <Problem problem={problem} /> : <Spinner label="Loading" />;

  if (screen === 'connect' || (!state.connected && (!task || screen))) {
    return (
      <Stack space="space.100">
        <Problem problem={problem} />
        <Connect onDone={open} />
      </Stack>
    );
  }

  const toConnect = (error) => {
    setProblem(error);
    setScreen('connect');
  };

  return (
    <Stack space="space.200">
      {task && !screen ? (
        <Task
          key={task.startedAt}
          task={task}
          problem={problem}
          onRetry={async () => {
            const fresh = await call('retry');
            setState((now) => ({ ...now, task: fresh }));
          }}
          onNew={() => setScreen('new')}
          onFollowUp={() => setScreen('more')}
          onCommented={setTask}
        />
      ) : (
        <NewTask
          key={screen}
          draft={screen === 'more' ? '' : state.draft}
          followUp={screen === 'more'}
          warning={isOpen(task) && 'A task is still open on this work item. A new one takes its place here; the first keeps running in Automatio.'}
          onStarted={(started) => {
            setState((now) => ({ ...now, task: started }));
            setProblem(null);
            setScreen('');
          }}
          onConnect={toConnect}
          onCancel={task ? () => setScreen('') : undefined}
        />
      )}
      {state.connected && (
        <Inline>
          <Button
            appearance="subtle"
            spacing="compact"
            onClick={async () => {
              try {
                await call('disconnect');
                await open();
              } catch (error) {
                setProblem(error);
              }
            }}
          >
            Disconnect Automatio
          </Button>
        </Inline>
      )}
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
