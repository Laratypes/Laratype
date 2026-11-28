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

/**
 * The Hono adapter of `passport.authenticate()` (A7 #338). `Passport.authenticate()` calls it for the app's instance and
 * for the module-global a 0.5 strategy lives on, so both run the same middleware without either instance's framework
 * being replaced. A registered name is looked up on `passport`; a `Strategy` object runs as it is (passport's own rule).
 */export const authenticate = (
  passport: any,
  name: string | string[] | Strategy, _options?: any, _callback?: (...args: any[]) => any
) => {
  let callback = _callback;
  let options = _options || {};
  if (typeof _options === 'function') {
    callback = _options;
    options = {};
  }
  return (req: any, res: Response, next: NextHandler) => {
    return new Promise((resolve) => {
      const strategy = typeof name === 'string' ? passport._strategy(name) : name;
      // Auth.user()/login() then sign for the guard that succeeded, not the default one (A6 #335)
      const login = (user: unknown) => setAuthenticatedUser(user, typeof name === 'string' ? name : undefined);

      strategy.success = function (user: any, info: any) {
        login(user);
        if (callback) {
          return resolve(callback(user, info));
        }
        resolve(next(req));
      }

      strategy.error = function (err: any) {
        if (callback) {
          return resolve(callback(err));
        }

        resolve(next(err));
      }

      strategy.fail = function(challenge: any, status: any) {
        if (typeof challenge == 'number') {
          status = challenge;
          challenge = undefined;
        }
        resolve({ challenge: challenge, status: status });
      };

      strategy.redirect = function(url: string, status: RedirectStatusCode) {
        resolve(redirect(url, status));
      };

      strategy.authenticate(req, options);

    })
  }
};

/** passport's `initialize()` middleware: puts a fresh store on `passport._sm` and answers the instance. */
export const initialize = (passport: any, options: any) => {
  passport._sm = new StoreManagement();

  return (...args: any) => passport;
}
