/** The Automatio API: https://automatio.ai/api-docs */
/** This address goes straight to our servers and meets Atlassian's server rules (P-384 certificate, no TLS 1.0 or 1.1). */
const BASE = 'https://api.automatio.ai/api/v1';

/** Forge ends a call from the panel after 25 seconds; this leaves time to write down what happened. */
const TIMEOUT_MS = 15_000;

/** Automatio answered and said no. Nothing was started. */
export class Refused extends Error {
  constructor(status, message, url) {
    super(message);
    this.status = status;
    this.url = url;
  }
}

/** No answer, or a server error: a task may or may not have started. */
export class NoAnswer extends Error {
  constructor() {
    super('Automatio did not answer.');
  }
}

function refusal(status, body) {
  const words = [body?.error, body?.remedy?.action].filter((part) => typeof part === 'string' && part);
  const url = typeof body?.remedy?.url === 'string' && body.remedy.url.startsWith('https://') ? body.remedy.url : undefined;
  return new Refused(status, words.join(' ') || `Automatio answered with status ${status}.`, url);
}

export function createAutomatio(fetchFn, { timeoutMs = TIMEOUT_MS } = {}) {
  async function call(key, path, body) {
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new NoAnswer()), timeoutMs);
    });
    const ask = async () => {
      const response = await fetchFn(`${BASE}${path}`, {
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: `Bearer ${key}`,
          Accept: 'application/json',
          ...(body && { 'Content-Type': 'application/json' }),
        },
        ...(body && { body: JSON.stringify(body) }),
      });
      const json = await response.json().catch(() => undefined);
      if (response.status >= 500 || (response.ok && !json)) throw new NoAnswer();
      if (!response.ok) throw refusal(response.status, json);
      return json;
    };
    try {
      return await Promise.race([ask(), late]);
    } catch (error) {
      if (error instanceof Refused) throw error;
      throw new NoAnswer();
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    /** Free: what the key is and what it may do. */
    checkKey: (key) => call(key, '/me'),
    startTask: (key, { goal, idempotencyKey, conversationId }) =>
      call(key, '/agent', { goal, idempotencyKey, ...(conversationId && { conversationId }) }),
    readTask: (key, jobId) => call(key, `/agent/${encodeURIComponent(jobId)}`),
  };
}
