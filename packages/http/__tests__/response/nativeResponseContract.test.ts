// A contract route keeps its endpoint contract: a native Response returned by its handler is refused with a logged
// 500 before output validation, serialization or resource handling; a middleware answering before the handler is
// sent as it is.
import "reflect-metadata";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { z } from "zod";
import { Container, depsRegistry } from "@laratype/core";
import { HTTP_APP } from "@laratype/support";
import { defineApi, defineContract, endpoint } from "@laratype/contract";
import type { AnyContract } from "@laratype/contract";
import {
  Controller, Middleware, RequestKernel, ResponseKernel, Route,
  defineInterceptor, defineMiddleware, registerContractAuth, registerContractPolicies,
} from "../../src/index";
import { contractAuth } from "../../src/routing/api/contractAuth";
import { contractPolicies } from "../../src/routing/api/contractPolicies";
import type { ContractPolicyChecks } from "../../src/index";

const anything = { "~standard": { version: 1, vendor: "test", validate: (value: unknown) => ({ value }) } } as const;

const bootApp = () => {
  const container = new Container({ deps: depsRegistry });
  const app = new Hono();
  container.instance(HTTP_APP, app);
  new RequestKernel(container).boot();
  new ResponseKernel(container).boot();
  return app;
};

const mountContract = (app: Hono, contract: AnyContract, controller: new () => Controller, path = "/api/things") => {
  const api = defineApi({ things: { contract, path, scopes: [] } } as never);
  (Route.api as any)(api, (r: any) => [r.contract(contract, controller)]).mount(app);
};

const User = z.object({ id: z.number(), name: z.string() });

let result: any;
let asyncMode = false;

const returnResult = () => (asyncMode ? Promise.resolve(result) : result);

class ResultController extends Controller {
  object() { return returnResult(); }
  noSchema() { return returnResult(); }
  empty() { return returnResult(); }
  explicit204() { return returnResult(); }
  check() { return returnResult(); }
}

const contract = defineContract()({
  object: endpoint.get("/object").response(User),
  noSchema: endpoint.get("/no-schema"),
  empty: endpoint.get("/empty").status(202),
  explicit204: endpoint.get("/explicit-204").status(204),
});

const GUIDANCE = [
  "return the data that the endpoint declares",
  "throw a contract error for an error answer",
  "use the 0.5 Response helper for extra headers or a redirect",
  "use an ad-hoc route to send a native Response",
];

let errors: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  result = undefined;
  asyncMode = false;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a native Response from a contract handler is refused", () => {
  it.each([
    ["sync", false],
    ["async", true],
  ])("answers the generic 500 for 200, 302, 404 and 503 and logs the route and guidance once (%s)", async (_label, isAsync) => {
    asyncMode = isAsync;
    for (const [status, body] of [[200, "secret body"], [302, "secret redirect"], [404, "secret missing"], [503, "secret down"]] as const) {
      errors.mockClear();
      const headers = new Headers({ "X-Refused": "secret header", "Content-Type": "text/plain" });
      headers.append("Set-Cookie", "sid=secret");
      if (status === 302) headers.set("Location", "/somewhere");
      result = new Response(body, { status, headers });

      const app = bootApp();
      mountContract(app, contract, ResultController);
      const response = await app.request("/api/things/object");

      expect(response.status, String(status)).toBe(500);
      expect(await response.json(), String(status)).toEqual({ message: "Server Error" });
      expect(response.headers.get("x-refused"), String(status)).toBeNull();
      expect(response.headers.get("location"), String(status)).toBeNull();
      expect(response.headers.getSetCookie(), String(status)).toEqual([]);
      expect(response.headers.get("cache-control"), String(status)).toBe("no-store");

      expect(errors).toHaveBeenCalledTimes(1);
      const logged = errors.mock.calls[0]![0] as Error;
      expect(logged.message).toContain("[@laratype/http] things.object: a contract route cannot answer with a native Response once the handler step has completed");
      for (const phrase of GUIDANCE) expect(logged.message).toContain(phrase);
      expect(logged.message).not.toContain("secret");
    }
  });

  it.each([
    ["an endpoint without a response schema", "/api/things/no-schema", "things.noSchema"],
    ["an endpoint without a schema and status 202", "/api/things/empty", "things.empty"],
    ["an endpoint with status 204", "/api/things/explicit-204", "things.explicit204"],
  ])("refuses a native Response on %s too", async (_label, path, route) => {
    result = new Response("secret body", { status: 200, headers: { "X-Refused": "1" } });
    const app = bootApp();
    mountContract(app, contract, ResultController);
    const response = await app.request(path);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: "Server Error" });
    expect(response.headers.get("x-refused")).toBeNull();
    expect(errors).toHaveBeenCalledTimes(1);
    expect((errors.mock.calls[0]![0] as Error).message).toContain(`[@laratype/http] ${route}: a contract route cannot answer with a native Response once the handler step has completed`);
  });

  it("is checked before output validation and serialization", async () => {
    let schemaCalls = 0;
    const spied = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: (value: unknown) => {
          schemaCalls += 1;
          return { value };
        },
      },
    } as const;
    const spiedContract = defineContract()({ check: endpoint.get("/").response(spied) });
    result = new Response("body", { status: 200 });
    const app = bootApp();
    mountContract(app, spiedContract, ResultController);
    const response = await app.request("/api/things");
    expect(response.status).toBe(500);
    expect(schemaCalls).toBe(0);
    expect(errors).toHaveBeenCalledTimes(1);
    expect((errors.mock.calls[0]![0] as Error).message).toContain("cannot answer with a native Response once the handler step has completed");
    expect((errors.mock.calls[0]![0] as Error).message).not.toContain("response schema");
  });

  it("refuses in production too, logged once per request", async () => {
    vi.stubGlobal("__PROD__", true);
    result = new Response("body", { status: 200 });
    const app = bootApp();
    mountContract(app, contract, ResultController);
    const response = await app.request("/api/things/object");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: "Server Error" });
    expect(errors).toHaveBeenCalledTimes(1);
    expect((errors.mock.calls[0]![0] as Error).message).toContain("things.object: a contract route cannot answer with a native Response once the handler step has completed");
  });

  it("cancels the refused Response's stream body, without reading it", async () => {
    const calls = { pulled: 0, cancelled: 0 };
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        calls.pulled += 1;
        controller.enqueue(new TextEncoder().encode("secret body"));
        controller.close();
      },
      cancel() {
        calls.cancelled += 1;
      },
    }, { highWaterMark: 0 });
    result = new Response(stream, { status: 200, headers: { "X-Refused": "1" } });
    const app = bootApp();
    mountContract(app, contract, ResultController);
    const response = await app.request("/api/things/object");
    expect(response.status).toBe(500);
    expect(calls.cancelled).toBe(1);
    expect(calls.pulled).toBe(0);
    expect(errors).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["already read", async () => {
      const response = new Response("secret body", { status: 200 });
      await response.text();
      return response;
    }],
    ["locked", () => {
      const response = new Response(new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(new Uint8Array([1])); controller.close(); },
      }), { status: 200 });
      response.body!.getReader();
      return response;
    }],
  ])("cancels a %s body without a second error", async (_label, make) => {
    result = await make();
    const app = bootApp();
    mountContract(app, contract, ResultController);
    const response = await app.request("/api/things/object");
    await Promise.resolve();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: "Server Error" });
    expect(errors).toHaveBeenCalledTimes(1);
    expect((errors.mock.calls[0]![0] as Error).message).toContain("cannot answer with a native Response once the handler step has completed");
  });

  it("names the route when a contract middleware returns an already read Response", async () => {
    class Read extends Middleware {
      async handle() {
        const response = new Response("already read");
        await response.text();
        return response;
      }
    }
    const app = bootApp();
    const api = defineApi({ things: { contract, path: "/api/things", scopes: [] } });
    (Route.api as any)(api, (r: any) => [r.middleware(Read).contract(contract, ResultController)]).mount(app);
    const response = await app.request("/api/things/object");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: "Server Error" });
    expect(errors).toHaveBeenCalledTimes(1);
    expect((errors.mock.calls[0]![0] as Error).message).toContain(
      "[@laratype/http] things.object: a native Response whose body has already been read cannot be sent: return an unread Response",
    );
  });

  it("checks only the returned value: a Response nested inside returned data stays as it is today", async () => {
    const nestedContract = defineContract()({ index: endpoint.get("/").response(z.unknown()) });
    class NestedController extends Controller {
      index() {
        return { nested: new Response("nested body", { status: 201, headers: { "X-Nested": "1" } }), list: [new Response("x")] };
      }
    }
    const app = bootApp();
    mountContract(app, nestedContract, NestedController);
    const response = await app.request("/api/things");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ nested: {}, list: [{}] });
    expect(response.headers.get("x-nested")).toBeNull();
    expect(errors).not.toHaveBeenCalled();
  });

  it("refuses a Response from another realm shape (brand tag, not instanceof) too", async () => {
    const inner = new Response("foreign", { status: 200 });
    const foreign = Object.create(null) as Record<string | symbol, unknown>;
    Object.defineProperties(foreign, {
      [Symbol.toStringTag]: { value: "Response" },
      status: { get: () => inner.status },
      statusText: { get: () => inner.statusText },
      headers: { get: () => inner.headers },
      body: { get: () => inner.body },
      bodyUsed: { get: () => inner.bodyUsed },
      clone: { value: () => inner.clone() },
    });
    result = foreign;
    const app = bootApp();
    mountContract(app, contract, ResultController);
    const response = await app.request("/api/things/object");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: "Server Error" });
    expect(errors).toHaveBeenCalledTimes(1);
    expect((errors.mock.calls[0]![0] as Error).message).toContain("things.object: a contract route cannot answer with a native Response once the handler step has completed");
  });

  it("sends a native Response from a middleware on a contract route as it is, without running the handler", async () => {
    let handlerCalls = 0;
    class Guard extends Middleware {
      handle(): Promise<unknown> {
        return new Response("blocked", {
          status: 401,
          headers: { "WWW-Authenticate": "Bearer", "X-Guard": "1" },
        }) as unknown as Promise<unknown>;
      }
    }
    class GuardedController extends Controller {
      object() { handlerCalls += 1; return { id: 1, name: "Ada" }; }
      noSchema() { handlerCalls += 1; }
      empty() { handlerCalls += 1; }
      explicit204() { handlerCalls += 1; }
    }
    const app = bootApp();
    const api = defineApi({ things: { contract, path: "/api/things", scopes: [] } });
    Route.api(api, (r) => [r.middleware(Guard).contract(contract, GuardedController as never)]).mount(app);
    const response = await app.request("/api/things/object");
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
    expect(response.headers.get("x-guard")).toBe("1");
    expect(await response.text()).toBe("blocked");
    expect(handlerCalls).toBe(0);
  });
});

describe("a native Response after the handler step is refused whoever built it", () => {
  const one = defineContract()({ index: endpoint.get("/").response(anything) });
  const mountOne = (app: Hono, middleware: unknown, controller: new () => Controller) => {
    const api = defineApi({ things: { contract: one, path: "/api/things", scopes: [] } } as never);
    (Route.api as any)(api, (r: any) => [r.middleware(middleware).contract(one, controller)]).mount(app);
  };

  it.each([
    ["body", false, "0.5"],
    ["clone", false, "0.5"],
    ["json", false, "0.5"],
    ["body", true, "typed"],
    ["clone", true, "typed"],
    ["json", true, "typed"],
  ] as const)("%s pattern from %s middleware", async (pattern, typed, _label) => {
    let handlerCalls = 0;
    let value: unknown = pattern === "json"
      ? { ok: true }
      : new Response("handler body", { status: 201, headers: { "X-Handler": "1" } });
    class WrappedController extends Controller {
      index() { handlerCalls += 1; return value; }
    }
    const wrap = (r: unknown) => pattern === "body"
      ? new Response((r as Response).body, r as Response)
      : pattern === "clone"
        ? (r as Response).clone()
        : Response.json(r);
    const middleware = typed
      ? defineMiddleware(async (_request, next) => wrap(await next()))
      : class Wrap extends Middleware {
        async handle(request: any, _res: any, next: any) {
          return wrap(await next(request));
        }
      };
    const app = bootApp();
    mountOne(app, middleware, WrappedController as never);
    const response = await app.request("/api/things");
    expect(response.status, `${pattern}/${_label}`).toBe(500);
    expect(await response.json()).toEqual({ message: "Server Error" });
    expect(handlerCalls, `${pattern}/${_label}`).toBe(1);
    expect(errors).toHaveBeenCalledTimes(1);
    expect((errors.mock.calls[0]![0] as Error).message).toContain(
      "[@laratype/http] things.index: a contract route cannot answer with a native Response once the handler step has completed",
    );
    expect((errors.mock.calls[0]![0] as Error).message).not.toContain("X-Handler");
  });

  it.each([
    ["0.5", false],
    ["typed", true],
  ] as const)("sends a native Response from a %s middleware when next() throws", async (_label, typed) => {
    let handlerCalls = 0;
    class ThrowingController extends Controller {
      index(): unknown { handlerCalls += 1; throw new Error("handler failed"); }
    }
    const answer = () => new Response("caught", { status: 429, headers: { "X-Caught": "1" } });
    const middleware = typed
      ? defineMiddleware(async (_request, next) => {
        try {
          return await next();
        } catch {
          return answer();
        }
      })
      : class Catch extends Middleware {
        async handle(request: any, _res: any, next: any) {
          try {
            return await next(request);
          } catch {
            return answer();
          }
        }
      };
    const app = bootApp();
    mountOne(app, middleware, ThrowingController as never);
    const response = await app.request("/api/things");
    expect(response.status).toBe(429);
    expect(response.headers.get("x-caught")).toBe("1");
    expect(await response.text()).toBe("caught");
    expect(handlerCalls).toBe(1);
    expect(errors).not.toHaveBeenCalled();
  });

  it("refuses a native Response returned by an interceptor", async () => {
    let handlerCalls = 0;
    class InterceptedController extends Controller {
      index() { handlerCalls += 1; return { ok: true }; }
    }
    const interceptor = defineInterceptor(() => new Response("intercepted", {
      status: 200,
      headers: { "X-Interceptor": "1" },
    }) as never);
    const app = bootApp();
    const api = defineApi({ things: { contract: one, path: "/api/things", scopes: [] } } as never);
    (Route.api as any)(api, (r: any) => [
      r.contract(one, InterceptedController, { endpoints: { index: (e: any) => e.interceptor(interceptor) } }),
    ]).mount(app);
    const response = await app.request("/api/things");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: "Server Error" });
    expect(handlerCalls).toBe(0);
    expect(errors).toHaveBeenCalledTimes(1);
    expect((errors.mock.calls[0]![0] as Error).message).toContain(
      "[@laratype/http] things.index: a contract route cannot answer with a native Response once the handler step has completed",
    );
  });

  it("sends a middleware's native 504 when an interceptor rejects before a late handler finishes", async () => {
    let handlerDone!: Promise<unknown>;
    let finishHandler!: () => void;
    let rejectRace!: () => void;
    class LateController extends Controller {
      index() {
        handlerDone = new Promise((resolve) => {
          finishHandler = () => resolve({ ok: true });
        });
        return handlerDone;
      }
    }
    const interceptor = defineInterceptor<typeof one.index>(async (_ctx, next) => {
      const handler = next();
      const timer = new Promise<never>((_, reject) => {
        rejectRace = () => reject(new Error("interceptor timeout"));
      });
      return await Promise.race([handler, timer]);
    });
    class CatchTimeout extends Middleware {
      async handle(request: any, _res: any, next: any) {
        try {
          return await next(request);
        } catch {
          await handlerDone.catch(() => {});
          // Let the late handler's own continuation run after its promise settles
          await new Promise((resolve) => setTimeout(resolve, 0));
          return new Response("gateway timeout", {
            status: 504,
            headers: { "Content-Type": "text/plain" },
          });
        }
      }
    }
    const app = bootApp();
    const api = defineApi({ things: { contract: one, path: "/api/things", scopes: [] } } as never);
    (Route.api as any)(api, (r: any) => [
      r.middleware(CatchTimeout).contract(one, LateController, {
        endpoints: { index: (e: any) => e.interceptor(interceptor) },
      }),
    ]).mount(app);
    const pending = app.request("/api/things");
    await new Promise((resolve) => setTimeout(resolve, 10));
    rejectRace();
    await new Promise((resolve) => setTimeout(resolve, 10));
    finishHandler();
    const response = await pending;
    expect(response.status).toBe(504);
    expect(await response.text()).toBe("gateway timeout");
    expect(errors).not.toHaveBeenCalled();
  });
});

describe("a middleware's 401 short-circuits the contract route steps", () => {
  const slot = Symbol.for("laratype.http.contractPolicies");
  const policyCalls: string[] = [];
  const checks: ContractPolicyChecks = {
    async check() {
      policyCalls.push("check");
      return { by: "ability", answer: true };
    },
    async authorize() {
      policyCalls.push("authorize");
    },
  };
  if (!contractAuth()) {
    registerContractAuth(() => defineMiddleware<{ user?: unknown }>((_request, next) => next()));
  }
  const authMiddleware = defineMiddleware<{ user?: unknown }>((_request, next) => next());

  const bindingCalls: string[] = [];
  class BoundThing {
    static readonly primaryKey = "id";
    static async findByRouteKey(key: string) {
      bindingCalls.push(key);
      return new BoundThing(key);
    }
    constructor(readonly id: string) {}
  }
  class AnyPolicy {
    before() { return null; }
    show() { return true; }
  }
  const guarded = defineContract()({
    show: endpoint.get("/:id").auth().authorize().response(anything),
  });

  beforeEach(() => {
    policyCalls.length = 0;
    bindingCalls.length = 0;
    delete (globalThis as Record<symbol, unknown>)[slot];
    registerContractPolicies(checks);
  });

  afterEach(() => {
    delete (globalThis as Record<symbol, unknown>)[slot];
    expect(contractPolicies()).toBeUndefined();
  });

  it("does not run the controller, the policy or the binding", async () => {
    let controllerCalls = 0;
    let middlewareCalls = 0;
    class Deny extends Middleware {
      handle(): Promise<unknown> {
        middlewareCalls += 1;
        return new Response("unauthorized", { status: 401, headers: { "WWW-Authenticate": "Bearer" } }) as unknown as Promise<unknown>;
      }
    }
    class ShowController extends Controller {
      show() { controllerCalls += 1; return { ok: true }; }
    }
    const app = bootApp();
    const api = defineApi({ things: { contract: guarded, path: "/api/things", scopes: [] } });
    Route.api(api, (r) => [
      r.bind({ id: BoundThing }).middleware(authMiddleware).middleware(Deny).contract(guarded, ShowController as never, { policy: AnyPolicy as never }),
    ]).mount(app);
    const response = await app.request("/api/things/42");
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
    expect(await response.text()).toBe("unauthorized");
    expect(middlewareCalls).toBe(1);
    expect(controllerCalls).toBe(0);
    expect(policyCalls).toEqual([]);
    expect(bindingCalls).toEqual([]);
  });
});
