import { Passport } from "@laratype/auth";
import { Middleware, response, type MiddlewareHandler } from "@laratype/http";

/**
 * Passport.authenticate() answers every failed strategy with its `{ challenge, status }` record; a success continues
 * to the handler and returns its response, and a redirect returns the redirect response.
 */
const isStrategyFailure = (result: unknown): result is { challenge: unknown; status: unknown } => {
  if (typeof result !== "object" || result === null || Object.getPrototypeOf(result) !== Object.prototype) return false;
  const keys = Object.keys(result);
  return keys.length === 2 && Object.hasOwn(result, "challenge") && Object.hasOwn(result, "status");
};

/**
 * The Google callback middleware: v1 has no OAuth-login API, so this keeps the 0.5 passport strategy and is mounted
 * through `r.contract(..., { endpoints: { ...: (r) => r.middleware(GoogleAuthentication) } })`. Passport's completion
 * is passed through: success continues to the handler, a redirect is answered, an error takes the error path, and a
 * failure (no user) answers an explicit 401.
 */
export class GoogleAuthentication extends Middleware {
  handle: MiddlewareHandler = async (_request, res, next) => {
    // The api guard in app/config/auth.ts carries the google strategy; strategies register under the guard's name
    const result = await (await Passport.authenticate("api"))(res, next);
    if (isStrategyFailure(result)) {
      return response({ code: "UNAUTHORIZED", message: "Unauthenticated." }, 401);
    }
    return result;
  };
}
