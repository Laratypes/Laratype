import { Auth } from "@laratype/auth";
import { ContextApi } from "@laratype/support";
import { Response as HttpResponse } from "@laratype/http";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { GoogleAuthentication } from "../app/http/middleware/Middleware";
import LoginController from "../app/http/controllers/LoginController";
import { bootExample, type BootedExample } from "./support/boot";
import { installGoogleStub, type GoogleStub, type GoogleStubAction } from "./support/googleCallback";

// E3 #135: GoogleAuthentication used to pass a callback that discarded Passport's result, so success never reached
// handleGoogleCallback, failure answered no 401, and a strategy error was swallowed. The tests use a stub `google`
// strategy on the app's passport instance: no network, no real Google credentials. The sign-in flow with the real
// strategy is google-login.test.ts.

const stubCredentials = () => {
  vi.stubGlobal("__PROD__", false);
  vi.stubEnv("AUTH_GOOGLE_CLIENT_ID", "stub-client-id");
  vi.stubEnv("AUTH_GOOGLE_CLIENT_SECRET", "stub-client-secret");
  vi.stubEnv("AUTH_GOOGLE_CALLBACK_URL", "https://app.example.test/api/google/callback");
};

const within = <T>(promise: Promise<T>, ms = 2_000): Promise<T> => new Promise<T>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`did not settle within ${ms} ms`)), ms);
  promise.then(
    (value) => { clearTimeout(timer); resolve(value); },
    (error) => { clearTimeout(timer); reject(error); },
  );
});

const CALLBACK = "/api/google/callback?code=c&state=s";

const fakeRequest = () => {
  const query: Record<string, string> = { code: "c", state: "s" };
  return {
    method: () => "GET",
    headers: () => ({}),
    url: () => `http://localhost${CALLBACK}`,
    query: (key?: string) => (key === undefined ? query : query[key]),
    all: () => ({}),
    protocol: () => "http:",
  };
};

let example: BootedExample;
let google: GoogleStub;

beforeAll(async () => {
  stubCredentials();
  example = await bootExample();
  google = installGoogleStub(example.container);
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await example.stop();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type HandledRequest = Parameters<GoogleAuthentication["handle"]>[0];

const runMiddleware = async (action: GoogleStubAction, nextResult: () => unknown = () => ({ reached: true })) => {
  google.install(action);
  const nextCalls: unknown[] = [];
  let seenUser: unknown;
  const request = fakeRequest();
  const store = { request, user: undefined, modelBindings: {}, container: example.container };
  const result = await (ContextApi.run(
    store as unknown as Parameters<typeof ContextApi.run>[0],
    async () => new GoogleAuthentication().handle(request as unknown as HandledRequest, new Response(), async (value) => {
      nextCalls.push(value);
      seenUser = ContextApi.getUser();
      // The pipeline's next(): an Error is the error path and comes back as the pipeline result
      return value instanceof Error ? value : nextResult();
    }),
  ) as unknown as Promise<unknown>);
  return { result, nextCalls, seenUser };
};

const spyOnHandler = (name: "handleGoogleLogin" | "handleGoogleCallback") => {
  const original = LoginController.prototype[name];
  const seen: unknown[] = [];
  const spy = vi.spyOn(LoginController.prototype, name).mockImplementation(function (this: LoginController, ctx) {
    seen.push(Auth.user()?.getUser());
    return original.call(this, ctx);
  });
  return { spy, seen };
};

describe("GoogleAuthentication middleware", () => {
  it("calls next exactly once on success and sets the authenticated user", async () => {
    const user = { id: 7, email: "google-user@example.com" };
    const { result, nextCalls, seenUser } = await runMiddleware({ kind: "success", user, info: { message: "ok" } });

    expect(nextCalls).toHaveLength(1);
    expect(seenUser).toEqual(user);
    expect(result).toEqual({ reached: true });
  });

  it("answers an explicit 401 on failure without calling next", async () => {
    const { result, nextCalls } = await runMiddleware({ kind: "fail", challenge: { message: "No user" } });

    expect(nextCalls).toHaveLength(0);
    expect(result).toBeInstanceOf(HttpResponse);
    expect((result as HttpResponse).getHttpStatus()).toBe(401);
  });

  it("sends a strategy error to next as an Error without calling the handler", async () => {
    const error = new Error("strategy boom");
    const { result, nextCalls } = await runMiddleware({ kind: "error", error });

    expect(nextCalls).toHaveLength(1);
    expect(nextCalls[0]).toBeInstanceOf(Error);
    expect((nextCalls[0] as Error).message).toBe("strategy boom");
    expect(result).toBe(nextCalls[0]);
  });

  it("passes every non-failure next result through unchanged", async () => {
    const nonEnumerable = Object.defineProperties({}, {
      challenge: { value: "not the adapter failure" },
      status: { value: 302 },
    });
    const inherited = Object.create({ challenge: "inherited", status: 302 });
    const instance = Object.assign(new (class Result {})(), { challenge: "class", status: 302 });
    const protoKey = JSON.parse('{"__proto__":{"challenge":true,"status":302}}');
    const values = [
      { challenge: "from the handler", status: 401 },
      undefined, null, 0, 42, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY,
      "x".repeat(10_000), "\uD800\u0007", { length: 1e9 }, [], Object.create(null),
      nonEnumerable, inherited, instance, protoKey,
    ];
    for (const value of values) {
      const { result, nextCalls } = await runMiddleware({ kind: "success", user: { id: 1 } }, () => value);
      expect(nextCalls).toHaveLength(1);
      expect(Object.is(result, value)).toBe(true);
    }
  });

  it("returns the strategy redirect without calling next", async () => {
    const url = "https://accounts.google.com/o/oauth2/v2/auth?state=stub-state";
    const { result, nextCalls } = await runMiddleware({ kind: "redirect", url, status: 302 });

    expect(nextCalls).toHaveLength(0);
    expect(result).toBeInstanceOf(HttpResponse);
    expect((result as HttpResponse).getRedirectUrl()).toBe(url);
    expect((result as HttpResponse).getRedirectStatusCode()).toBe(302);
  });
});

describe("GET /api/google/callback through the chain", () => {
  it("runs handleGoogleCallback exactly once with the authenticated user and returns its response", async () => {
    const user = { id: 11, email: "callback-user@example.com" };
    google.install({ kind: "success", user });
    const seen: unknown[] = [];
    const spy = vi.spyOn(LoginController.prototype, "handleGoogleCallback").mockImplementation(async () => {
      // The strategy's name is the recorded guard, which is no guard of the app: the web guard reads the user
      seen.push(Auth.guard("web").user()?.getUser());
      return { user: { ...user, firstName: null, lastName: null, age: null, isActive: true }, token: "stub" };
    });

    const response = await example.app.request(CALLBACK);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ token: "stub" });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([user]);
  });

  it("answers 401 on failure and never runs the handler", async () => {
    google.install({ kind: "fail", challenge: { message: "No user" } });
    const { spy } = spyOnHandler("handleGoogleCallback");

    const response = await example.app.request(CALLBACK);

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ code: "UNAUTHORIZED", message: "Unauthenticated." });
    expect(spy).not.toHaveBeenCalled();
  });

  it("routes a strategy error through normal error handling as a 500, never a success or a hang", async () => {
    const error = new Error("strategy boom");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    google.install({ kind: "error", error });
    const { spy } = spyOnHandler("handleGoogleCallback");

    const response = await within(example.app.request(CALLBACK));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: "Server Error" });
    expect(spy).not.toHaveBeenCalled();
    expect(logged.mock.calls.some((call) => call.includes(error))).toBe(true);
  });
});

describe("GET /api/google/login (the first login step)", () => {
  it("passes the strategy redirect through as a 302", async () => {
    const url = "https://accounts.google.com/o/oauth2/v2/auth?state=stub-state";
    google.install({ kind: "redirect", url, status: 302 });
    const { spy } = spyOnHandler("handleGoogleLogin");

    const response = await example.app.request("/api/google/login");

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(url);
    expect(spy).not.toHaveBeenCalled();
  });
});
