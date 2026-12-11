/**
 * Calls the Claude Messages API from main (the key never reaches the renderer). Errors are
 * described in plain words and never include the key or the request.
 */
import { appError } from '../../shared/errors';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';

export interface ClaudeClient {
  /** Sends a Messages API request body; resolves with the parsed JSON reply. */
  readonly messages: (body: unknown, signal: AbortSignal) => Promise<Result<unknown>>;
}

const ENDPOINT = 'https://api.anthropic.com/v1/messages';
const API_VERSION = '2023-06-01';

/** What went wrong, from the HTTP status (the body is not shown: it can echo the request). */
export function describeFailure(status: number): string {
  if (status === 401 || status === 403) {
    return 'Claude didn’t accept the API key — check it in Settings';
  }
  if (status === 429) {
    return 'Claude is rate-limiting requests — try again in a minute';
  }
  if (status === 400 || status === 413) {
    return 'Claude couldn’t use this request';
  }
  if (status === 529 || status >= 500) {
    return 'Claude is busy or unavailable — try again later';
  }
  return `Claude returned an error (${String(status)})`;
}

export function httpClaudeClient(
  key: () => Promise<Result<string | null>>,
  send: typeof fetch = fetch,
): ClaudeClient {
  return {
    messages: async (body, signal) => {
      const apiKey = await key();
      if (!apiKey.ok) {
        return apiKey;
      }
      if (apiKey.value === null) {
        return err(appError('VALIDATION', 'Add your Claude API key in Settings first'));
      }
      let response: Response;
      try {
        response = await send(ENDPOINT, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': apiKey.value,
            'anthropic-version': API_VERSION,
          },
          body: JSON.stringify(body),
          signal,
        });
      } catch {
        return signal.aborted
          ? err(appError('CANCELLED', 'Cancelled'))
          : err(appError('INTERNAL', 'Couldn’t reach Claude — check your internet connection'));
      }
      if (!response.ok) {
        return err(appError('INTERNAL', describeFailure(response.status)));
      }
      try {
        const reply: unknown = await response.json();
        return ok(reply);
      } catch {
        return err(appError('INTERNAL', 'Claude’s reply couldn’t be read'));
      }
    },
  };
}

/**
 * A stand-in for automated tests (the app uses it when started with AVE_TEST_CLAUDE=fake): it
 * answers a describe request with "test description" lines for the shots it was sent.
 */
export function fakeClaudeClient(): ClaudeClient {
  return {
    messages: (body) => {
      const json = JSON.stringify(body);
      const shots = [...json.matchAll(/Shot (\d+) \(/g)].map((match) => Number(match[1]));
      const text = JSON.stringify({
        shots: shots.map((shot) => ({
          shot,
          description: `test description of shot ${String(shot)}`,
        })),
      });
      return Promise.resolve(ok({ stop_reason: 'end_turn', content: [{ type: 'text', text }] }));
    },
  };
}
