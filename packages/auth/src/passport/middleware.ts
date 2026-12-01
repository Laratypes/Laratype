import { randomUUID } from "crypto";
import { type NextHandler, redirect, type Request, type Response } from "@laratype/http";
import type { RedirectStatusCode } from "@laratype/support";
import type { Strategy } from "passport";
import { setAuthenticatedUser } from "../support/guardContext";

class StoreManagement {
  public store(req: Request, ctx: any, appState: any, meta: any, cb: (err: any, id: string) => void) {
    cb(null, randomUUID());
  }
}

/** The store every strategy this adapter builds receives; `initialize()` also installs one as `passport._sm`. */
export const storeManagement = new StoreManagement();

/** The instance a strategy name resolves on: the app's, else the module-global (A7 #338 round 1). */
type StrategyLookup = (name: string) => any;

/** A strategy failure reaches `next()` as an `Error`: the pipeline's error path takes `Error` instances. */
const toError = (value: unknown): Error => value instanceof Error
  ? value
  : new Error(
      typeof value === 'string' && value !== '' ? value : 'Authentication strategy failed',
      { cause: value },
    );

/**
 * The Hono adapter of `passport.authenticate()` (A7 #338). `Passport.authenticate()` calls it for the instance that has
 * each name, so both a guard strategy and a 0.5 strategy registered on the module-global run the same middleware
 * without either instance's framework being replaced. A registered name is looked up on its instance; a `Strategy`
 * object runs as it is, and a name list is tried in order (passport's rule).
 *
 * Every request runs its own strategy object (`Object.create` of the registered one), so overlapping requests never
 * overwrite each other's `success`/`fail`/`error`/`redirect`/`pass` callbacks. Each layer settles once, a synchronous
 * throw or an async strategy's rejection reaches `next(err)` (or the callback), and `pass()` continues without logging
 * a user in (A7 #338 round 2). A non-`Error` strategy failure is normalized to an `Error` before `next()` (A7 #338).
 */
export const authenticate = (
  passport: any,
  name: string | string[] | Strategy,
  _options?: any,
  _callback?: (...args: any[]) => any,
  lookup?: StrategyLookup,
) => {
  let callback = _callback;
  let options = _options || {};
  if (typeof _options === 'function') {
    callback = _options;
    options = {};
  }
  // A list is tried in order: the first success, error or redirect stops the chain and a fail moves to the next name
  const layers: Array<string | Strategy> = Array.isArray(name) ? name : [name];

  return (req: any, res: Response, next: NextHandler) => {
    return new Promise((resolve, rejectPromise) => {
      let settled = false;
      const finish = (value: unknown) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      // The error path's `next(err)` always gets an `Error`. A `next` that throws settles the request as a rejection; it
      // never resolves `undefined` silently.
      const sendError = (error: unknown) => {
        if (settled) return;
        try {
          finish(next(toError(error) as any));
        } catch (thrown) {
          settled = true;
          rejectPromise(thrown);
        }
      };
      // The callback decides for itself, so it gets the raw value. When it throws, the request takes the error path and
      // the callback is not called again.
      const reject = (error: any) => {
        if (settled) return;
        if (callback) {
          try {
            return finish(callback(error));
          } catch (thrown) {
            return sendError(thrown);
          }
        }
        sendError(error);
      };
      let lastFailure: { challenge?: any; status?: any } = {};

      const attempt = (index: number): void => {
        if (settled) return;
        const layer = layers[index];
        // Every name failed: the last failure is the answer (A7 #338 round 2)
        if (layer === undefined) {
          finish(lastFailure);
          return;
        }
        let base: any;
        if (typeof layer === 'string') {
          const instance = lookup?.(layer) ?? passport;
          base = instance._strategy(layer);
          if (!base) {
            reject(new Error(`Unknown authentication strategy "${layer}"`));
            return;
          }
        } else {
          base = layer;
        }

        // passport builds one strategy object per request from the registered instance: callbacks set on the shared
        // instance would let overlapping requests overwrite each other (A7 #338 round 2)
        const strategy = Object.create(base) as any;
        let decided = false;
        const decide = (action: () => void) => {
          if (decided || settled) return;
          decided = true;
          try {
            action();
          } catch (error) {
            // The request settles through the error path; when it already settled, reject() leaves it alone
            reject(error);
          }
        };
        // Auth.user()/login() then sign for the guard that succeeded, not the default one (A6 #335)
        const login = (user: unknown) => setAuthenticatedUser(user, typeof layer === 'string' ? layer : undefined);

        strategy.success = (user: any, info: any) => decide(() => {
          login(user);
          if (callback) {
            try {
              finish(callback(user, info));
            } catch (thrown) {
              sendError(thrown);
            }
            return;
          }
          finish(next(req));
        });

        strategy.fail = (challenge: any, status: any) => decide(() => {
          if (typeof challenge == 'number') {
            status = challenge;
            challenge = undefined;
          }
          lastFailure = { challenge, status };
          attempt(index + 1);
        });

        // A strategy's error() takes the callback/next error path, with the raw value for a callback
        strategy.error = (error: any) => decide(() => reject(error));

        strategy.redirect = (url: string, status: RedirectStatusCode) => decide(() => finish(redirect(url, status)));

        // passport calls this for an anonymous or session strategy: continue, without logging a user in
        strategy.pass = () => decide(() => finish(next(req)));

        try {
          const result = strategy.authenticate(req, options);
          // An async strategy's rejection takes the same error path as a throw: leaving it unobserved hangs the request.
          // A rejection once this layer already decided is ignored, so a later name's result stands.
          if (result && typeof result.then === 'function') {
            result.then(undefined, (error: unknown) => {
              if (!decided) reject(error);
            });
          }
        } catch (error) {
          // A synchronous throw takes the error path only while this layer has not decided: after fail() the next name
          // owns the request, as for a rejection
          if (!decided) reject(error);
        }
      };

      attempt(0);
    });
  };
};

/** passport's `initialize()` middleware: puts a fresh store on `passport._sm` and answers the instance. */
export const initialize = (passport: any, options: any) => {
  passport._sm = new StoreManagement();

  return (...args: any) => passport;
}
