import type { NextHandler, Request, Response } from "@laratype/http";
import passport from "passport";
import { ContextApi } from "@laratype/support";
import { peekAppContainer } from "@laratype/core";
import { PASSPORT } from "./tokens";
import { authenticate } from "./middleware";

export default class Passport {
  /**
   * The module-global `passport` of 0.5, kept as it is. App guard strategies register on the app's own instance
   * (`PASSPORT`) instead, since A7 #338: two apps in one process would overwrite each other's here. A 0.5 strategy
   * registered here still runs through `Passport.authenticate()` when the app has none under that name (round 1).
   */
  static passport: passport.PassportStatic = passport;

  /** The app container's passport instance, or undefined when no booted app bound one. */
  private static appPassport(): passport.Authenticator | undefined {
    const container = ContextApi.getRequestStore().getStore()?.container ?? peekAppContainer();
    return container?.has(PASSPORT) ? container.make(PASSPORT) : undefined;
  }

  /**
   * The passport instance of the app serving this call: the request container's `PASSPORT`, else the facade app
   * container's, else the module-global (A7 #338). An app instance is an `Authenticator`, not the module singleton, so
   * the declared type stays the singleton's: the passport constructors stay on `Passport.passport`.
   */
  static getPassport(): passport.PassportStatic {
    return (this.appPassport() ?? this.passport) as unknown as passport.PassportStatic;
  }

  /** Whether `instance` has a strategy registered under `name`; passport keeps that store private. */
  private static hasStrategy(instance: passport.Authenticator, name: string): boolean {
    return Boolean((instance as unknown as { _strategy(name: string): unknown })._strategy(name));
  }

  /**
   * The instance one strategy name resolves on (A7 #338 round 1): the app's own when it has the strategy, so a guard
   * strategy always wins over a same-named module-global one and two apps keep their guards apart; the module-global
   * when only it has the name (a 0.5 strategy); else the app's, where an unknown name fails the request. A name list
   * resolves each name on its own instance (A7 #338 round 2).
   */
  private static instanceFor(name: string): passport.Authenticator {
    const app = this.appPassport();
    if (!app) return this.passport;
    if (this.hasStrategy(app, name)) return app;
    if (this.hasStrategy(this.passport, name)) return this.passport;
    return app;
  }

  // Convert to express request, make it compatibility with express.js
  static getHttpRequest(req: Request) {
    const newRequest: Record<string, any> = {
      method: req.method(),
      headers: req.headers(),
      query: req.query(),
      body: req.all(),
    }
    
    newRequest.connection = {
      encrypted: req.protocol() === "https:"
    }

    return newRequest;
  }

  static authenticate: passport.Authenticator['authorize'] = async (
    strategy: string | string[] | passport.Strategy,
    options?: passport.AuthenticateOptions | passport.AuthenticateCallback | ((...args: any[]) => any),
    callback?: passport.AuthenticateCallback | ((...args: any[]) => any),
  ) => {
    // passport's authenticate() takes a callback in the options slot: normalize it here, so the chosen instance gets
    // both forms exactly as the module-global did (A7 #338 changed the instance, not the arguments)
    if (typeof options === 'function') {
      callback = options;
      options = {};
    }
    const currentRequest = ContextApi.getRequest();
    const expressRequest = this.getHttpRequest(currentRequest);
    // Each name runs on the instance that has it — the app's for a guard strategy, the module-global for a 0.5 strategy
    // the app lacks (A7 #338 round 1) — and a name list is tried in order by the adapter (round 2). The adapter runs on
    // the chosen instance, so the module-global's own framework is never replaced.
    const instance = this.getPassport();
    const lookup = (name: string) => this.instanceFor(name);
    return (res: Response, next: NextHandler) => {
      return authenticate(instance, strategy, options ?? {}, callback, lookup)(expressRequest, res, next);
    }
  }
}
