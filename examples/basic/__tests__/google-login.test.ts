import { PASSPORT } from "@laratype/auth";
import type { DataSource } from "@laratype/database";
import { Hash } from "@laratype/support";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import GoogleAccount from "../app/models/GoogleAccount";
import GoogleLoginAttempt from "../app/models/GoogleLoginAttempt";
import PersonalAccessToken from "../app/models/PersonalAccessToken";
import User from "../app/models/User";
import { bootExample, type BootedExample } from "./support/boot";
import { useSqlite } from "./support/googleDb";
import { fakeTokenEndpoint, TOKEN_URL, type IdClaims } from "./support/googleProvider";

const CALLBACK_URL = "https://app.example.test/api/google/callback";
const CLEARED = "__Host-google_login=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax";
const REFUSAL = { code: "UNAUTHORIZED", message: "Unauthenticated." };

let example: BootedExample;
let db: DataSource;
let google: ReturnType<typeof fakeTokenEndpoint>;

beforeAll(async () => {
  vi.stubGlobal("__PROD__", false);
  vi.stubEnv("AUTH_GOOGLE_CLIENT_ID", "stub-client-id");
  vi.stubEnv("AUTH_GOOGLE_CLIENT_SECRET", "stub-client-secret");
  vi.stubEnv("AUTH_GOOGLE_CALLBACK_URL", CALLBACK_URL);
  example = await bootExample();
  db = await useSqlite(example.container);
  google = fakeTokenEndpoint(example.container);
});

beforeEach(async () => {
  await db.synchronize(true);
  google.calls.length = 0;
  google.claimsByCode.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await example.stop();
  await db.destroy();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const get = (path: string, cookie?: string, env?: { address: string }) =>
  example.app.request(path, cookie === undefined ? undefined : { headers: { cookie } }, env);

/** One started login: the values the browser and Google hold. */
const start = async () => {
  const response = await get("/api/google/login");
  expect(response.status).toBe(302);
  const location = new URL(response.headers.get("location")!);
  return {
    response,
    location,
    state: location.searchParams.get("state")!,
    nonce: location.searchParams.get("nonce")!,
    cookie: response.headers.getSetCookie()[0]!.split(";")[0]!,
  };
};

/** Registers the ID token Google would issue for `code`. */
const grant = (code: string, nonce: string, claims: IdClaims = {}) => {
  const now = Math.floor(Date.now() / 1000);
  google.claimsByCode.set(code, {
    iss: "https://accounts.google.com",
    aud: "stub-client-id",
    sub: "subject-1",
    exp: now + 300,
    iat: now,
    email: "person@example.com",
    email_verified: true,
    given_name: "Ada",
    family_name: "Lovelace",
    nonce,
    ...claims,
  });
};

const callback = (query: string, cookie?: string) => get(`/api/google/callback${query}`, cookie);

const signIn = async (claims: IdClaims = {}, code = "code-1") => {
  const login = await start();
  grant(code, login.nonce, claims);
  return callback(`?code=${code}&state=${login.state}`, login.cookie);
};

const counts = async () => ({
  users: await db.getRepository(User).count(),
  links: await db.getRepository(GoogleAccount).count(),
  tokens: await db.getRepository(PersonalAccessToken).count(),
});

const attempts = () => db.getRepository(GoogleLoginAttempt).count();

const expectRefused = async (response: Response) => {
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual(REFUSAL);
  expect(response.headers.getSetCookie()).toEqual([CLEARED]);
};

const expectNothingHappened = async () => {
  expect(google.calls).toEqual([]);
  expect(await counts()).toEqual({ users: 0, links: 0, tokens: 0 });
};

describe("the callback refuses without a valid, unused, unexpired state from the same browser", () => {
  const long = "a".repeat(43);

  it.each([
    ["missing state", () => "?code=code-1"],
    ["empty state", () => "?code=code-1&state="],
    ["repeated state", (state: string) => `?code=code-1&state=${state}&state=${state}`],
    ["array state", (state: string) => `?code=code-1&state[]=${state}`],
    ["object state", (state: string) => `?code=code-1&state[a]=${state}`],
    ["short state", () => "?code=code-1&state=abc"],
    ["unknown state", () => `?code=code-1&state=${long}`],
    ["missing code", (state: string) => `?state=${state}`],
    ["empty code", (state: string) => `?code=&state=${state}`],
    ["repeated code", (state: string) => `?code=code-1&code=code-1&state=${state}`],
    ["no query at all", () => ""],
  ])("%s", async (_name, query) => {
    const login = await start();
    grant("code-1", login.nonce);
    const before = await attempts();

    const response = await callback(query(login.state), login.cookie);

    expect(response.headers.get("location")).toBeNull();
    await expectRefused(response);
    await expectNothingHappened();
    expect(await attempts()).toBe(before);
  });

  it.each([
    ["no cookie", () => undefined],
    ["an empty cookie", () => "__Host-google_login="],
    ["a repeated cookie", (cookie: string) => `${cookie}; ${cookie}`],
    ["the cookie of another browser", () => `__Host-google_login=${long}`],
  ])("%s, and the row stays usable by its own browser", async (_name, cookie) => {
    const login = await start();
    grant("code-1", login.nonce);
    const query = `?code=code-1&state=${login.state}`;

    await expectRefused(await callback(query, cookie(login.cookie)));
    await expectNothingHappened();

    expect((await callback(query, login.cookie)).status).toBe(200);
  });

  it("an expired state", async () => {
    const login = await start();
    grant("code-1", login.nonce);
    await db.getRepository(GoogleLoginAttempt).createQueryBuilder().update().set({ expires_at: Date.now() - 1 }).execute();

    await expectRefused(await callback(`?code=code-1&state=${login.state}`, login.cookie));
    await expectNothingHappened();
  });

  it("a reused state", async () => {
    const login = await start();
    grant("code-1", login.nonce);
    const query = `?code=code-1&state=${login.state}`;
    expect((await callback(query, login.cookie)).status).toBe(200);
    google.calls.length = 0;
    const before = await counts();

    await expectRefused(await callback(query, login.cookie));
    expect(google.calls).toEqual([]);
    expect(await counts()).toEqual(before);
  });

  it("two parallel callbacks with one state make exactly one exchange", async () => {
    const login = await start();
    grant("code-1", login.nonce);
    const query = `?code=code-1&state=${login.state}`;

    const responses = await Promise.all([callback(query, login.cookie), callback(query, login.cookie)]);

    expect(responses.map((response) => response.status).sort()).toEqual([200, 401]);
    expect(google.calls).toEqual([TOKEN_URL]);
    expect(await counts()).toEqual({ users: 1, links: 1, tokens: 1 });
  });

  it("the earlier of two started logins in one browser", async () => {
    const first = await start();
    const second = await start();
    grant("code-1", first.nonce);

    await expectRefused(await callback(`?code=code-1&state=${first.state}`, second.cookie));
    await expectNothingHappened();
  });

  it("a user who cancels at Google, without repeating the provider's text", async () => {
    const login = await start();

    const response = await callback(
      `?error=access_denied&error_description=provider-secret-text&state=${login.state}`,
      login.cookie,
    );

    await expectRefused(response);
    await expectNothingHappened();
  });

  it("an error next to a code and state", async () => {
    const login = await start();
    grant("code-1", login.nonce);

    await expectRefused(await callback(`?code=code-1&state=${login.state}&error=`, login.cookie));
    await expectNothingHappened();
  });
});

describe("the start route", () => {
  it("redirects with a state and a nonce and keeps only hashes", async () => {
    const { response, location, state, nonce, cookie } = await start();
    const value = cookie.split("=")[1]!;

    expect(location.origin).toBe("https://accounts.google.com");
    expect(location.searchParams.get("redirect_uri")).toBe(CALLBACK_URL);
    expect(state).toMatch(/^[\w-]{43}$/);
    expect(value).toMatch(/^[\w-]{43}$/);
    expect(nonce).not.toBe("");
    expect(location.href).not.toContain(value);
    expect(response.headers.getSetCookie()).toEqual([
      `__Host-google_login=${value}; Max-Age=600; Path=/; HttpOnly; Secure; SameSite=Lax`,
    ]);
    const [row] = await db.getRepository(GoogleLoginAttempt).find();
    expect(JSON.stringify(row)).not.toContain(state);
    expect(JSON.stringify(row)).not.toContain(value);
    expect(row!.nonce).toBe(nonce);
    expect(Number(row!.expires_at) - Date.now()).toBeGreaterThan(590_000);
    expect(Number(row!.expires_at) - Date.now()).toBeLessThanOrEqual(600_000);
  });

  it("deletes expired rows", async () => {
    await start();
    await db.getRepository(GoogleLoginAttempt).createQueryBuilder().update().set({ expires_at: 1 }).execute();

    await start();

    expect(await attempts()).toBe(1);
  });

  it.each(["?code=x", "?state=x", "?error=x", "?code=", "?code=x&state=y"])("refuses %s", async (query) => {
    const response = await get(`/api/google/login${query}`);

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(REFUSAL);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await attempts()).toBe(0);
    expect(google.calls).toEqual([]);
  });

  it("is limited to 5 requests a minute per client, like the callback", async () => {
    for (const path of ["/api/google/login", "/api/google/callback"]) {
      const statuses: number[] = [];
      for (let i = 0; i < 6; i++) statuses.push((await get(path, undefined, { address: "192.0.2.7" })).status);
      expect(statuses.slice(0, 5)).not.toContain(429);
      expect(statuses[5]).toBe(429);
    }
  });
});

describe("a HEAD request", () => {
  const head = (path: string, cookie?: string) =>
    example.app.request(path, { method: "HEAD", headers: cookie === undefined ? {} : { cookie } });

  const expectNotAllowed = (response: Response) => {
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.getSetCookie()).toEqual([]);
  };

  it("starts no login", async () => {
    expectNotAllowed(await head("/api/google/login"));
    expect(await attempts()).toBe(0);
    await expectNothingHappened();
  });

  it("leaves a state and its cookie to the GET that follows", async () => {
    const login = await start();
    grant("code-1", login.nonce);
    const query = `?code=code-1&state=${login.state}`;

    expectNotAllowed(await head(`/api/google/callback${query}`, login.cookie));
    expect(await attempts()).toBe(1);
    await expectNothingHappened();

    expect((await callback(query, login.cookie)).status).toBe(200);
  });
});

describe("the ID token", () => {
  it.each([
    ["a wrong nonce", { nonce: "another" }],
    ["no nonce", { nonce: undefined }],
    ["an unverified email", { email_verified: false }],
    ["a string email_verified", { email_verified: "true" }],
    ["no email_verified", { email_verified: undefined }],
    ["no email", { email: undefined }],
    ["another audience", { aud: "another-client" }],
    ["another issuer", { iss: "https://issuer.example.test" }],
    ["an expired token", { exp: 1 }],
  ] satisfies Array<[string, IdClaims]>)("with %s is refused", async (_name, claims) => {
    await expectRefused(await signIn(claims));
    expect(google.calls).toEqual([TOKEN_URL]);
    expect(await counts()).toEqual({ users: 0, links: 0, tokens: 0 });
  });

  it("is refused when the stored attempt has no nonce", async () => {
    const login = await start();
    grant("code-1", login.nonce);
    await db.getRepository(GoogleLoginAttempt).createQueryBuilder().update().set({ nonce: "" }).execute();

    await expectRefused(await callback(`?code=code-1&state=${login.state}`, login.cookie));
    await expectNothingHappened();
  });

  it("is read by a verify function with exactly five parameters", () => {
    const passport = example.container.make(PASSPORT) as unknown as { _strategy(name: string): { _verify: Function } };

    expect(passport._strategy("google")._verify.length).toBe(5);
  });
});

describe("signing in", () => {
  it("creates the user and the link, and the token works on /api/me", async () => {
    const response = await signIn();
    const body = await response.json() as { user: Record<string, unknown>; token: string };

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.getSetCookie()).toEqual([CLEARED]);
    expect(Object.keys(body).sort()).toEqual(["token", "user"]);
    expect(body.user).toEqual({
      id: expect.any(Number),
      email: "person@example.com",
      firstName: "Ada",
      lastName: "Lovelace",
      age: null,
      isActive: true,
    });
    expect(google.calls).toEqual([TOKEN_URL]);
    expect(await counts()).toEqual({ users: 1, links: 1, tokens: 1 });

    const me = await example.app.request("/api/me", { headers: { authorization: `Bearer ${body.token}` } });
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual(body.user);
  });

  it("signs the token for the web guard only: the admin routes refuse it", async () => {
    const { token } = await (await signIn()).json() as { token: string };
    const claims = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()) as { guard: string };

    expect(claims.guard).toBe("web");
    const [record] = await db.getRepository(PersonalAccessToken).find();
    expect(record).toMatchObject({ tokenable_type: "User", token });
    const headers = { authorization: `Bearer ${token}` };
    expect((await example.app.request("/api/admin/me", { headers })).status).toBe(401);
    expect((await example.app.request("/api/admin/admins/1", { headers })).status).toBe(401);
  });

  it("signs in the linked user again, also after the email changed at Google", async () => {
    const first = await (await signIn()).json() as { user: { id: number } };

    const second = await (await signIn({ email: "renamed@example.com", email_verified: false }, "code-2")).json() as {
      user: { id: number };
    };

    expect(second.user.id).toBe(first.user.id);
    expect(await counts()).toEqual({ users: 1, links: 1, tokens: 2 });
  });

  it("stores no name Google did not send", async () => {
    const response = await signIn({ given_name: undefined, family_name: undefined });

    expect(await response.json()).toMatchObject({ user: { firstName: null, lastName: null, age: null } });
  });

  it("never links by email: a local user with that email is refused", async () => {
    await db.getRepository(User).insert({ email: "person@example.com", password: "hash", isActive: true });

    await expectRefused(await signIn());
    expect(await counts()).toEqual({ users: 1, links: 0, tokens: 0 });
  });

  it("refuses the same email with another subject", async () => {
    expect((await signIn()).status).toBe(200);

    await expectRefused(await signIn({ sub: "subject-2" }, "code-2"));
    expect(await counts()).toEqual({ users: 1, links: 1, tokens: 1 });
  });

  it("compares the subject case-sensitively, whatever the column's collation", async () => {
    // The table as a case-insensitive database would compare it
    await db.query("DROP TABLE google_accounts");
    await db.query(
      "CREATE TABLE google_accounts (id integer PRIMARY KEY AUTOINCREMENT, issuer varchar(255) COLLATE NOCASE NOT NULL, "
      + "subject varchar(255) COLLATE NOCASE NOT NULL, user_id integer NOT NULL, UNIQUE (issuer, subject))",
    );
    expect((await signIn({ sub: "Subject" })).status).toBe(200);

    await expectRefused(await signIn({ sub: "subject", email: "other@example.com" }, "code-2"));
    expect(await counts()).toEqual({ users: 1, links: 1, tokens: 1 });
  });

  it("uses the link a parallel sign-in of the same identity wrote after the first read", async () => {
    let userId: number | undefined;
    const hashing = vi.spyOn(Hash, "makeAsync").mockImplementationOnce(async () => {
      // Between the lookup of the link and the insert, the other sign-in completes
      const user = { email: "person@example.com", password: "hash", isActive: true };
      userId = (await db.getRepository(User).insert(user)).identifiers[0]!.id as number;
      await db.getRepository(GoogleAccount).insert({
        issuer: "https://accounts.google.com",
        subject: "subject-1",
        user_id: userId,
      });
      return "hash";
    });

    const response = await signIn();

    expect(hashing).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ user: { id: userId } });
    expect(await counts()).toEqual({ users: 1, links: 1, tokens: 1 });
  });

  // SQLite enforces foreign keys per connection. TypeORM's better-sqlite3 driver sends `PRAGMA foreign_keys = ON` when
  // it connects, and the first of these tests reads the pragma back.
  it("deletes the link with its user, and the same identity then signs in as a new user", async () => {
    expect(await db.query("PRAGMA foreign_keys")).toEqual([{ foreign_keys: 1 }]);
    const first = await (await signIn()).json() as { user: { id: number } };

    await db.getRepository(User).delete(first.user.id);
    expect(await db.getRepository(GoogleAccount).count()).toBe(0);

    const response = await signIn({}, "code-2");
    expect(response.status).toBe(200);
    const second = await response.json() as { user: { id: number } };
    expect(second.user.id).not.toBe(first.user.id);
    expect(await counts()).toMatchObject({ users: 1, links: 1 });
  });

  it("refuses a link to a user that does not exist", async () => {
    const link = { issuer: "https://accounts.google.com", subject: "subject-1", user_id: 999 };

    await expect(db.getRepository(GoogleAccount).insert(link)).rejects.toThrow("FOREIGN KEY constraint failed");
    expect(await db.getRepository(GoogleAccount).count()).toBe(0);
  });

  it("creates one user for a parallel first sign-in", async () => {
    const first = await start();
    const second = await start();
    grant("code-1", first.nonce);
    grant("code-2", second.nonce);

    const responses = await Promise.all([
      callback(`?code=code-1&state=${first.state}`, first.cookie),
      callback(`?code=code-2&state=${second.state}`, second.cookie),
    ]);

    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect(await counts()).toEqual({ users: 1, links: 1, tokens: 2 });
  });
});

describe("failures answer a 5xx, settle, and repeat no provider text", () => {
  const expectServerError = async (response: Response) => {
    expect(response.status).toBe(500);
    expect(await response.text()).toBe('{"message":"Server Error"}');
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await db.getRepository(PersonalAccessToken).count()).toBe(0);
  };

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("when the state cannot be stored", async () => {
    await db.query("DROP TABLE google_login_attempts");

    const response = await get("/api/google/login");

    await expectServerError(response);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(response.headers.get("location")).toBeNull();
  });

  it("when the state cannot be verified", async () => {
    const login = await start();
    await db.query("DROP TABLE google_login_attempts");

    const response = await callback(`?code=code-1&state=${login.state}`, login.cookie);

    await expectServerError(response);
    expect(response.headers.getSetCookie()).toEqual([CLEARED]);
    expect(google.calls).toEqual([]);
  });

  it("when the user cannot be read", async () => {
    await db.query("DROP TABLE google_accounts");

    const response = await signIn();

    await expectServerError(response);
    expect(response.headers.getSetCookie()).toEqual([CLEARED]);
    expect(await db.getRepository(User).count()).toBe(0);
  });

  it("when the link cannot be written, leaving no user behind", async () => {
    await db.query("CREATE TRIGGER fail_link BEFORE INSERT ON google_accounts BEGIN SELECT RAISE(ABORT, 'disk'); END");

    await expectServerError(await signIn());
    expect(await db.getRepository(User).count()).toBe(0);
  });

  it("when Google rejects the code", async () => {
    const login = await start();

    const response = await callback(`?code=rejected&state=${login.state}`, login.cookie);

    await expectServerError(response);
    expect(response.headers.getSetCookie()).toEqual([CLEARED]);
  });
});
