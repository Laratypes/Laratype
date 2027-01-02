import { createHash, randomBytes } from "node:crypto";
import type { Container } from "@laratype/core";
import { DataSource } from "@laratype/database";
import GoogleLoginAttempt from "../../models/GoogleLoginAttempt";

const COOKIE = "__Host-google_login";
const LIFETIME_SECONDS = 600;
/** 32 random bytes in base64url. */
const TOKEN = /^[\w-]{43}$/;

const cookieHeader = (value: string, maxAge: number) =>
  `${COOKIE}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; Secure; SameSite=Lax`;

export const browserCookie = (value: string) => cookieHeader(value, LIFETIME_SECONDS);

export const clearedBrowserCookie = cookieHeader("", 0);

export const randomToken = () => randomBytes(32).toString("base64url");

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

/** The one value of the browser cookie: a request carrying it twice has none. */
const browserValue = (header: unknown): string | undefined => {
  if (typeof header !== "string") return undefined;
  const values = header.split(";")
    .map((pair) => pair.trim())
    .filter((pair) => pair.startsWith(`${COOKIE}=`))
    .map((pair) => pair.slice(COOKIE.length + 1));
  return values.length === 1 ? values[0] : undefined;
};

interface StrategyRequest {
  readonly headers: Record<string, string | undefined>;
}

interface Context {
  readonly nonce?: string;
}

/**
 * The state store of the Google strategy (docs of passport-openidconnect, `store` option). A state is valid once, for 10
 * minutes, and only together with the cookie of the browser that started the login. `store()` and `verify()` each call
 * their callback exactly once, for a result and for an error.
 */
export default class LoginAttemptStore {

  constructor(private readonly app: Container) {}

  private attempts() {
    return this.app.make(DataSource).getRepository(GoogleLoginAttempt);
  }

  /** `browser` is the `state` option the middleware passes to `authenticate()`: the library hands it on as is. */
  store(_request: StrategyRequest, context: Context, browser: string, _meta: unknown, done: (error: unknown, state?: string) => void) {
    this.create(context, browser).then(
      (state) => done(null, state),
      (error) => done(error),
    );
  }

  verify(request: StrategyRequest, state: unknown, done: (error: unknown, context?: Context | false) => void) {
    this.consume(request, state).then(
      (nonce) => done(null, nonce ? { nonce } : false),
      (error) => done(error),
    );
  }

  private async create(context: Context, browser: string) {
    const state = randomToken();
    const now = Date.now();
    const attempts = this.attempts();
    await attempts.createQueryBuilder().delete().where("expires_at <= :now", { now }).execute();
    await attempts.insert({
      state_hash: hash(state),
      browser_hash: hash(browser),
      nonce: context.nonce,
      expires_at: now + LIFETIME_SECONDS * 1000,
    });
    return state;
  }

  /** The nonce of the attempt this request consumed, or `undefined` when it consumed none. */
  private async consume(request: StrategyRequest, state: unknown): Promise<string | undefined> {
    const browser = browserValue(request.headers.cookie);
    if (typeof state !== "string" || !TOKEN.test(state) || !browser || !TOKEN.test(browser)) return undefined;
    const attempts = this.attempts();
    const state_hash = hash(state);
    const attempt = await attempts.findOneBy({ state_hash });
    if (!attempt) return undefined;
    // The delete decides: of two callbacks with one state, only one removes the row
    const { affected } = await attempts.createQueryBuilder()
      .delete()
      .where("state_hash = :state_hash AND browser_hash = :browser_hash AND expires_at > :now", {
        state_hash,
        browser_hash: hash(browser),
        now: Date.now(),
      })
      .execute();
    return affected === 1 ? attempt.nonce : undefined;
  }
}
