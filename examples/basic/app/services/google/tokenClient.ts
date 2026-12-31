import type { ClientRequest } from "node:http";

const TIMEOUT_MS = 10_000;

type Done = (error: unknown, data?: string, response?: unknown) => void;

/** The request method of the `oauth` client (0.10) the strategy exchanges a code with. */
export interface TokenClient {
  _executeRequest(library: { request(options: object): ClientRequest }, options: object, body: string | null, done: Done): void;
}

/**
 * Makes every request of the client settle: it fails after 10 seconds, and an answer the library throws on fails it too.
 * The library reads the answer outside its own `try`, in an event listener, where a throw would reach no one.
 */
export const settleTokenRequests = (client: TokenClient) => {
  const execute = client._executeRequest;

  client._executeRequest = function (library, options, body, done) {
    let request: ClientRequest | undefined;
    let settled = false;
    const settle: Done = (...result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        done(...result);
      } catch (error) {
        done(new Error("The token answer could not be handled", { cause: error }));
      }
    };
    const timer = setTimeout(() => {
      settle(new Error("The token request timed out"));
      request?.destroy();
    }, TIMEOUT_MS);

    execute.call(this, { request: (target) => (request = library.request(target)) }, options, body, settle);
  };
};
