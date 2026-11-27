import type { NextHandler, Request, Response } from "@laratype/http";
import passport from "passport";
import { ContextApi } from "@laratype/support";
import { peekAppContainer } from "@laratype/core";
import { PASSPORT } from "./tokens";

export default class Passport {
  /**
   * The module-global `passport` of 0.5, kept as it is. Strategies of the app's guards register on the app's own
   * instance (`PASSPORT`) instead, since A7 #338: two apps in one process would overwrite each other's here.
   */
  static passport: passport.PassportStatic = passport;

  /**
   * The passport instance of the app serving this call: the request container's `PASSPORT`, else the facade app
   * container's, else the module-global (A7 #338). An app instance is an `Authenticator`, not the module singleton, so
   * the declared type stays the singleton's: the passport constructors stay on `Passport.passport`.
   */
  static getPassport(): passport.PassportStatic {
    const container = ContextApi.getRequestStore().getStore()?.container ?? peekAppContainer();
    if (container?.has(PASSPORT)) return container.make(PASSPORT) as unknown as passport.PassportStatic;
    return this.passport;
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
    // passport's authenticate() takes a callback in the options slot: normalize it here, so the app instance gets both
    // forms exactly as the module-global did (A7 #338 changed the instance, not the arguments)
    if (typeof options === 'function') {
      callback = options;
      options = {};
    }
    const currentRequest = ContextApi.getRequest();
    const expressRequest = this.getHttpRequest(currentRequest);
    // This app's instance, not the module-global: two apps in one process keep their strategies apart (A7 #338)
    const instance = this.getPassport();
    return (res: Response, next: NextHandler) => {
      return instance.authenticate(strategy, options ?? {}, callback)(expressRequest, res, next);
    }
  }
}
