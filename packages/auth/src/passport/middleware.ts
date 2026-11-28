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

/**
 * The Hono adapter of `passport.authenticate()` (A7 #338). `Passport.authenticate()` calls it for the instance that has
 * each name, so both a guard strategy and a 0.5 strategy registered on the module-global run the same middleware
 * without either instance's framework being replaced. A registered name is looked up on its instance; a `Strategy`
 * object runs as it is, and a name list is tried in order (passport's rule).
 *
 * Every request runs its own strategy object (`Object.create` of the registered one), so overlapping requests never
 * overwrite each other's `success`/`fail`/`error`/`redirect`/`pass` callbacks. Each layer settles once, a synchronous
 * throw reaches `next(err)` (or the callback), and `pass()` continues without logging a user in (A7 #338 round 2).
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
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value: unknown) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      // The error path (`next(err)` or the callback), shared by an unknown name and a synchronous throw
      const reject = (error: any) => {
        if (settled) return;
        if (callback) {
          try { return finish(callback(error)); } catch (thrown) { return finish(next(thrown as any)); }
        }
        finish(next(error));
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
          action();
        };
        // Auth.user()/login() then sign for the guard that succeeded, not the default one (A6 #335)
        const login = (user: unknown) => setAuthenticatedUser(user, typeof layer === 'string' ? layer : undefined);

        strategy.success = (user: any, info: any) => decide(() => {
          login(user);
          if (!callback) {
            finish(next(req));
            return;
          }
          try { finish(callback(user, info)); } catch (error) { finish(next(error as any)); }
        });

        strategy.fail = (challenge: any, status: any) => decide(() => {
          if (typeof challenge == 'number') {
            status = challenge;
            challenge = undefined;
          }
          lastFailure = { challenge, status };
          attempt(index + 1);
        });

        strategy.error = (error: any) => decide(() => {
          if (!callback) {
            finish(next(error));
            return;
          }
          try { finish(callback(error)); } catch (thrown) { finish(next(thrown as any)); }
        });

        strategy.redirect = (url: string, status: RedirectStatusCode) => decide(() => finish(redirect(url, status)));

        // passport calls this for an anonymous or session strategy: continue, without logging a user in
        strategy.pass = () => decide(() => finish(next(req)));

        try {
          strategy.authenticate(req, options);
        } catch (error) {
          // A synchronous throw must fail the request, never hang it (A7 #338 round 2)
          reject(error);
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
