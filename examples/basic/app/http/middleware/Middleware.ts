import { Passport } from "@laratype/auth";
import { Middleware, response, type MiddlewareHandler } from "@laratype/http";
import { browserCookie, clearedBrowserCookie, randomToken } from "../../services/google/loginAttempts";
import { googleConfigured } from "../../services/google/settings";

/**
 * Passport.authenticate() answers every failed strategy with its `{ challenge, status }` record; a success continues
 * to the handler and returns its response, and a redirect returns the redirect response.
 */
const isStrategyFailure = (result: unknown): result is { challenge: unknown; status: unknown } => {
  if (typeof result !== "object" || result === null || Object.getPrototypeOf(result) !== Object.prototype) return false;
  const keys = Object.keys(result);
  return keys.length === 2 && Object.hasOwn(result, "challenge") && Object.hasOwn(result, "status");
};

/** The one answer of every refused Google sign-in. */
const refusal = () => response({ code: "UNAUTHORIZED", message: "Unauthenticated." }, 401);

const notConfigured = () =>
  response({ code: "GOOGLE_NOT_CONFIGURED", message: "Google sign-in is not configured." }, 503);

type Request = Parameters<MiddlewareHandler>[0];
type Response = Parameters<MiddlewareHandler>[1];
type Next = Parameters<MiddlewareHandler>[2];

/** A `GET` route also gets `HEAD` requests, and both of these change state, so `HEAD` is refused before anything. */
const isHead = (request: Request) => request.method() === "HEAD";

const getOnly = (res: Response) => {
  res.headers.set("Allow", "GET");
  return response({ code: "METHOD_NOT_ALLOWED", message: "Method Not Allowed." }, 405);
};

/** Every value of a query parameter, repeats included. */
const queryValues = (request: Request, name: string) => new URL(request.url()).searchParams.getAll(name);

/** Whether the request carries the parameter at all, as the URL or as the strategy reads it. */
const carries = (request: Request, name: string) =>
  queryValues(request, name).length > 0 || request.query(name) !== undefined;

/** Whether the parameter is exactly one non-empty string, the same one the strategy reads. */
const isSingle = (request: Request, name: string) => {
  const values = queryValues(request, name);
  return values.length === 1 && values[0] !== "" && request.query(name) === values[0];
};

/**
 * Runs the `google` strategy of GoogleAuthServiceProvider and passes its completion through: success continues to the
 * handler, a redirect is answered, an error takes the error path, and a failure (no user) is the refusal.
 */
const authenticate = async (options: { state?: string }, res: Response, next: Next) => {
  let continued = false;
  const run = await Passport.authenticate("google", options);
  const result = await run(res, (value) => {
    continued = true;
    return next(value);
  });
  return !continued && isStrategyFailure(result) ? refusal() : result;
};

/**
 * The start of a Google sign-in: v1 has no OAuth-login API, so this keeps the passport strategy and is mounted through
 * `r.contract(..., { endpoints: { ...: (r) => r.middleware(GoogleLogin) } })`.
 */
export class GoogleLogin extends Middleware {
  handle: MiddlewareHandler = async (request, res, next) => {
    if (isHead(request)) return getOnly(res);
    if (!googleConfigured()) return notConfigured();
    // The strategy reads these as a callback from Google
    if (["code", "state", "error"].some((name) => carries(request, name))) return refusal();
    const browser = randomToken();
    res.headers.append("Set-Cookie", browserCookie(browser));
    res.headers.set("Cache-Control", "no-store");
    return authenticate({ state: browser }, res, next);
  };
}

/** The callback of a Google sign-in. The browser cookie is cleared on every outcome of a `GET`. */
export class GoogleAuthentication extends Middleware {
  handle: MiddlewareHandler = async (request, res, next) => {
    // Before the cookie is cleared: the GET that follows needs it
    if (isHead(request)) return getOnly(res);
    res.headers.append("Set-Cookie", clearedBrowserCookie);
    res.headers.set("Cache-Control", "no-store");
    if (!googleConfigured()) return notConfigured();
    // Without a code the strategy would start a login; an error from Google is never passed to it or repeated
    if (carries(request, "error") || !isSingle(request, "code") || !isSingle(request, "state")) return refusal();
    return authenticate({}, res, next);
  };
}
