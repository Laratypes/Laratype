// H58 #502: a middleware may call next() once; a second call is a TypeError (docs/v1/http.md › Typed middleware)
import "reflect-metadata";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { z } from "zod";
import { Container, depsRegistry, setConfigs } from "@laratype/core";
import { defineApi, defineContract, defineScope, endpoint, errors } from "@laratype/contract";
import { HTTP_APP, MetaDataKey } from "@laratype/support";
import {
  Controller,
  Middleware,
  Request as BaseRequest,
  RequestKernel,
  ResponseKernel,
  Route,
  defineInterceptor,
  defineMiddleware,
  registerContractAuth,
  registerContractPolicies,
  response,
} from "../../src/index";
import { contractAuth } from "../../src/routing/api/contractAuth";
import { contractPolicies } from "../../src/routing/api/contractPolicies";
import type { AnyTypedMiddleware, ApiRoutes, ContractPolicyChecks, MiddlewareItem, Request } from "../../src/index";

type Next = (request: unknown) => Promise<unknown>;

const HANDLER_DATA = "handler-data";
let handled = 0;
let handlerFails = false;
/** What the retrying middleware got from its second call. */
let refused: unknown[] = [];
let denyContractAuth = false;
let scopeDenies = false;
let policyDenies = false;

const user = { id: 1 };
if (!contractAuth()) {
  registerContractAuth(() =>
    defineMiddleware(async (_request, next) => {
      if (denyContractAuth) throw errors.unauthorized();
      return next({ user });
    }),
  );
}
const checks: ContractPolicyChecks = {
  async check() {
    return scopeDenies ? { by: "before", answer: false } : null;
  },
  async authorize() {
    if (policyDenies) throw errors.forbidden();
  },
};
if (!contractPolicies()) registerContractPolicies(checks);

/** Calls next(), swallows its failure, and calls it again: the second call's TypeError goes out. */
class Retry extends Middleware {
  async handle(request: Request, _res: globalThis.Response, next: Next) {
    await next(request).catch(() => {});
    return next(request).catch((error: unknown) => {
      refused.push(error);
      throw error;
    });
  }
}

/** Calls next() again after the first outcome, catches the TypeError and answers with what the first call gave. */
class RetryAndKeep extends Middleware {
  async handle(request: Request, _res: globalThis.Response, next: Next) {
    const first = next(request);
    await first.catch(() => {});
    for (let attempt = 0; attempt < 2; attempt++) {
      await next(request).catch((error: unknown) => refused.push(error));
    }
    return first;
  }
}

class Reads extends Controller {
  index() {
    handled++;
    if (handlerFails) throw errors.unauthorized();
    return { secret: HANDLER_DATA };
  }
}

/** 0.5 denials */
class Throws extends Middleware {
  async handle(): Promise<never> {
    throw errors.unauthorized();
  }
}
class Answers401 extends Middleware {
  async handle() {
    return response({ denied: true }, 401);
  }
}
class NameRequired extends BaseRequest {
  rules() {
    return z.object({ name: z.string() });
  }
}
class Article {}
class ArticlePolicy {}
Reflect.defineMetadata(MetaDataKey.POLICY, ArticlePolicy, Article);
const cannot = { args: [], ability: "view", modelPolicy: Article, handle: async () => false };

/** Contract routes */
const requiresName = z.object({ name: z.string() });
const root = defineScope()({ auth: true, authorize: true });
const plain = defineContract()({ index: endpoint.post("/").auth().body(requiresName).response(z.unknown(), 200) });
const posts = defineContract()({ index: endpoint.post("/:post").auth().response(z.unknown(), 200) });
const scoped = defineContract<import("@laratype/contract").ContractPrefix<"/api/scoped", [typeof root]>>()({
  index: endpoint.post("/").response(z.unknown(), 200),
});
const plainApi = defineApi({ plain: { contract: plain, path: "/api/plain", scopes: [] } });
const postsApi = defineApi({ posts: { contract: posts, path: "/api/posts", scopes: [] } });
const scopedApi = defineApi({ scoped: { contract: scoped, path: "/api/scoped", scopes: [{ scope: root, dir: "" }] } });

class Post {
  static readonly primaryKey = "id";
  static async findByRouteKey(key: string) {
    return key === "missing" ? null : new Post();
  }
}
class RootPolicy {}
class PostPolicy {}

const boot = () => {
  const container = new Container({ deps: depsRegistry });
  const app = new Hono();
  container.instance(HTTP_APP, app);
  new RequestKernel(container).boot();
  new ResponseKernel(container).boot();
  return { app, container };
};

const json = (body: string) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body });
const valid = JSON.stringify({ name: "Ada" });

interface Denial {
  readonly label: string;
  readonly status: number;
  readonly arrange?: () => void;
  readonly body?: string;
  readonly app: (middleware: MiddlewareItem[]) => Hono;
  readonly path: string;
}

const legacy =
  (inner: MiddlewareItem[], options: { request?: typeof BaseRequest; can?: unknown } = {}) =>
  (middleware: MiddlewareItem[]) => {
    const { app } = boot();
    app.post(
      "/legacy",
      RequestKernel.handle({
        method: "post",
        path: "/legacy",
        controller: [Reads, "index"],
        middleware: [...middleware, ...inner] as never,
        ...(options.request ? { request: options.request } : {}),
        ...(options.can ? { can: [options.can as never] } : {}),
      }),
    );
    return app;
  };

type Routes = "plain" | "posts" | "scoped";
const contract =
  (which: Routes, inner: AnyTypedMiddleware | typeof Middleware | undefined = undefined, raised = false) =>
  (middleware: MiddlewareItem[]) => {
    const all = (inner ? [...middleware, inner] : middleware) as never[];
    const stacked = <T extends { middleware: (...args: never[]) => unknown }>(r: T): T =>
      all.length ? (r.middleware(...all) as T) : r;
    const routes: ApiRoutes =
      which === "posts"
        ? Route.api(postsApi, (r) => [stacked(r).bind({ post: Post }).contract(posts, Reads)])
        : which === "scoped"
          ? Route.api(scopedApi, (r) => [
              r.scope("", { policy: RootPolicy }),
              stacked(r).contract(scoped, Reads, { policy: PostPolicy }),
            ])
          : Route.api(plainApi, (r) => [stacked(r).contract(plain, Reads, raised ? { bodyLimit: { json: 200 } } : {})]);
    setConfigs(raised ? { http: { bodyLimit: { json: 50 } } } : {});
    const { app } = boot();
    routes.mount(app);
    return app;
  };

const denyingTyped = defineMiddleware(async () => {
  throw errors.unauthorized();
});

const denials: Denial[] = [
  { label: "0.5: an inner middleware throws", status: 401, path: "/legacy", app: legacy([Throws]) },
  { label: "0.5: an inner middleware answers 401 without next()", status: 401, path: "/legacy", app: legacy([Answers401]) },
  { label: "0.5: a .can() policy denies", status: 401, path: "/legacy", app: legacy([], { can: cannot }) },
  { label: "0.5: the request rules refuse (422)", status: 422, path: "/legacy", body: "{}", app: legacy([], { request: NameRequired }) },
  { label: "contract: an inner class middleware throws", status: 401, path: "/api/plain", app: contract("plain", Throws) },
  { label: "contract: an inner middleware answers 401 without next()", status: 401, path: "/api/plain", app: contract("plain", Answers401) },
  { label: "contract: an inner auth middleware denies", status: 401, path: "/api/plain", app: contract("plain", denyingTyped) },
  { label: "contract: a scope policy denies", status: 403, path: "/api/scoped", arrange: () => { scopeDenies = true; }, app: contract("scoped") },
  { label: "contract: the endpoint policy denies", status: 403, path: "/api/scoped", arrange: () => { policyDenies = true; }, app: contract("scoped") },
  { label: "contract: a binding miss", status: 404, path: "/api/posts/missing", app: contract("posts") },
  { label: "contract: the body schema refuses (422)", status: 422, path: "/api/plain", body: "{}", app: contract("plain") },
  { label: "contract: a malformed body", status: 400, path: "/api/plain", body: "{", app: contract("plain", undefined, true) },
  { label: "contract: a per-route body limit", status: 413, path: "/api/plain", body: JSON.stringify({ name: "a".repeat(400) }), app: contract("plain", undefined, true) },
];

let logged: ReturnType<typeof vi.spyOn>;
const loggedText = () => logged.mock.calls.flat().map(String).join(" ");

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
  handled = 0;
  handlerFails = false;
  refused = [];
  denyContractAuth = false;
  scopeDenies = false;
  policyDenies = false;
});

afterEach(() => {
  setConfigs({});
  vi.restoreAllMocks();
});

const send = async (app: Hono, path: string, body = valid) => {
  const answer = await app.request(path, json(body));
  return { status: answer.status, text: await answer.text() };
};

const expectRefusals = (name: string, count: number) => {
  expect(refused).toHaveLength(count);
  for (const error of refused) {
    expect(error).toBeInstanceOf(TypeError);
    expect((error as TypeError).message).toBe(`[@laratype/http] middleware ${name} called next() more than once`);
  }
};

describe("a second next() is a TypeError", () => {
  it.each(denials)("$label: the second call is a TypeError, the generic 500", async (denial) => {
    denial.arrange?.();
    const original = await send(denial.app([]), denial.path, denial.body);
    expect(original.status).toBe(denial.status);

    const retried = await send(denial.app([Retry]), denial.path, denial.body);
    expect(retried.status).toBe(500);
    expect(retried.text).not.toContain(HANDLER_DATA);
    expect(handled).toBe(0);
    expectRefusals("Retry", 1);
  });

  it.each(denials)("$label: a middleware that catches the TypeError keeps the first answer", async (denial) => {
    denial.arrange?.();
    const original = await send(denial.app([]), denial.path, denial.body);

    const kept = await send(denial.app([RetryAndKeep]), denial.path, denial.body);
    expect(kept).toEqual(original);
    expect(kept.text).not.toContain(HANDLER_DATA);
    expect(handled).toBe(0);
    expectRefusals("RetryAndKeep", 2);
  });

  it("the contract auth denial runs no route middleware", async () => {
    denyContractAuth = true;
    const answer = await send(contract("plain")([Retry]), "/api/plain");
    expect(answer.status).toBe(401);
    expect(handled).toBe(0);
    expect(refused).toEqual([]);
  });
});

/** A 0.5 route with these middleware in front of the handler. */
const route = (...middleware: MiddlewareItem[]) => legacy([])(middleware);

/** A class middleware that runs `use` as its handle. */
const using = (use: (request: unknown, next: Next) => unknown) =>
  class Probe extends Middleware {
    async handle(request: Request, _res: globalThis.Response, next: Next) {
      return use(request, next);
    }
  };

const MESSAGE = "[@laratype/http] middleware Probe called next() more than once";

describe("a second next() otherwise", () => {
  it("after a success runs the handler once", async () => {
    const app = route(using(async (request, next) => {
      await next(request);
      return next(request);
    }));
    expect((await send(app, "/legacy")).status).toBe(500);
    expect(handled).toBe(1);
    expect(loggedText()).toContain(MESSAGE);
  });

  it("without await, in parallel, runs the handler once", async () => {
    const app = route(using((request, next) => Promise.all([next(request), next(request)])));
    expect((await send(app, "/legacy")).status).toBe(500);
    expect(handled).toBe(1);
    expect(loggedText()).toContain(MESSAGE);
  });

  it("after the middleware returned is refused", async () => {
    let later!: () => Promise<unknown>;
    const app = route(using((request, next) => {
      later = () => next(request);
      return next(request);
    }));
    expect((await send(app, "/legacy")).status).toBe(200);
    await expect(later()).rejects.toThrow(new TypeError(MESSAGE));
    expect(handled).toBe(1);
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["a string", "again"],
  ])("is refused whatever it passes: %s", async (_label, value) => {
    let second: unknown;
    const app = route(using(async (request, next) => {
      const first = await next(request);
      second = await next(value).catch((error: unknown) => error);
      return first;
    }));
    // The answer the middleware returns after catching is sent
    expect(await send(app, "/legacy")).toEqual({ status: 200, text: JSON.stringify({ secret: HANDLER_DATA }) });
    expect(second).toEqual(new TypeError(MESSAGE));
    expect(handled).toBe(1);
  });

  it("after next(error) is refused, and the error stays the answer", async () => {
    let second: unknown;
    const app = route(using(async (_request, next) => {
      await next(errors.unauthorized());
      second = await next(undefined).catch((error: unknown) => error);
      return { own: true };
    }));
    expect((await send(app, "/legacy")).status).toBe(401);
    expect(second).toEqual(new TypeError(MESSAGE));
    expect(handled).toBe(0);
  });

  it("sends the answer of a middleware that catches it", async () => {
    const app = route(using(async (request, next) => {
      await next(request);
      await next(request).catch(() => {});
      return response({ own: true }, 202);
    }));
    expect(await send(app, "/legacy")).toEqual({ status: 202, text: JSON.stringify({ own: true }) });
    expect(handled).toBe(1);
  });

  it("names an anonymous class", async () => {
    const app = route(class extends Middleware {
      async handle(request: Request, _res: globalThis.Response, next: Next) {
        await next(request);
        return next(request);
      }
    });
    expect((await send(app, "/legacy")).status).toBe(500);
    expect(loggedText()).toContain("[@laratype/http] middleware (anonymous) called next() more than once");
  });
});

describe("one call of next() each", () => {
  it("overlapping requests on one singleton do not share the guard", async () => {
    let waiting = 0;
    let release!: () => void;
    const both = new Promise<void>((resolve) => { release = resolve; });
    class Waits extends Middleware {
      async handle(request: Request, _res: globalThis.Response, next: Next) {
        if (++waiting === 2) release();
        await both;
        return next(request);
      }
    }
    const { app, container } = boot();
    container.singleton(Waits);
    app.post("/legacy", RequestKernel.handle({ method: "post", path: "/legacy", controller: [Reads, "index"], middleware: [Waits] }));
    const answers = await Promise.all([send(app, "/legacy"), send(app, "/legacy")]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    expect(handled).toBe(2);
  });

  it("a chain of three keeps its order and previous results", async () => {
    const seen: unknown[] = [];
    const step = (name: string) =>
      class extends Middleware {
        async handle(_request: Request, _res: globalThis.Response, next: Next) {
          seen.push([name, this.getPreviousResult()]);
          const result = await next(name);
          seen.push([`${name} after`, this.getPreviousResult()]);
          return result;
        }
      };
    const app = route(step("a"), step("b"), step("c"));
    expect((await send(app, "/legacy")).status).toBe(200);
    expect(seen).toEqual([
      ["a", undefined], ["b", "a"], ["c", "b"],
      ["c after", "b"], ["b after", "a"], ["a after", undefined],
    ]);
  });

  const typed = defineMiddleware((_request, next) => next());

  it.each([
    ["class, typed", [using((request, next) => next(request)), typed]],
    ["typed, class", [typed, using((request, next) => next(request))]],
  ])("mixed middleware reach the handler: %s", async (_label, middleware) => {
    expect((await send(route(...middleware), "/legacy")).status).toBe(200);
    expect(handled).toBe(1);
  });

  it.each([
    ["inside a typed one", [typed, Retry, Throws]],
    ["outside a typed one", [Retry, typed, Throws]],
  ])("a class middleware %s gets a TypeError on its second call", async (_label, middleware) => {
    expect((await send(route(...middleware), "/legacy")).status).toBe(500);
    expect(handled).toBe(0);
    expectRefusals("Retry", 1);
  });
});

describe("a second next() nobody awaits", () => {
  /** The first call's promise is the answer; the second one is kept for the assertion and left alone. */
  let second: Promise<unknown> | undefined;
  const twice = <T>(next: () => Promise<T>): Promise<T> => {
    const first = next();
    second = next();
    return first;
  };

  const intercepted = () => {
    const interceptor = defineInterceptor(function Probe(_ctx, next) {
      return twice(next);
    });
    const routes = Route.api(plainApi, (r) => [r.interceptor(interceptor).contract(plain, Reads)]);
    const { app } = boot();
    routes.mount(app);
    return app;
  };

  it.each([
    ["class middleware", "middleware Probe", "/legacy", () => route(using((request, next) => twice(() => next(request))))],
    ["typed middleware", "typed middleware Probe", "/legacy", () => route(defineMiddleware(function Probe(_request, next) {
      return twice(() => next());
    }))],
    ["an interceptor", "interceptor Probe", "/api/plain", intercepted],
  ])("in %s leaves the process alone and still rejects when awaited", async (_label, name, path, build) => {
    second = undefined;
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      expect(await send(build(), path)).toEqual({ status: 200, text: JSON.stringify({ secret: HANDLER_DATA }) });
      // A rejection with no handler is reported once the microtask queue has drained
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
      await expect(second).rejects.toThrow(new TypeError(`[@laratype/http] ${name} called next() more than once`));
      expect(handled).toBe(1);
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});

describe("an Error passed to a refused next(error)", () => {
  const forbidding = { args: [], ability: "view", modelPolicy: Article, handle: async () => { throw errors.forbidden(); } };

  interface Failure {
    readonly label: string;
    readonly status: number;
    readonly calls: number;
    readonly path: string;
    readonly body?: string;
    readonly arrange?: () => void;
    readonly app: (middleware: MiddlewareItem[]) => Hono;
  }

  const failures: Failure[] = [
    { label: "0.5: auth 401", status: 401, calls: 0, path: "/legacy", app: legacy([Throws]) },
    { label: "0.5: policy 403", status: 403, calls: 0, path: "/legacy", app: legacy([], { can: forbidding }) },
    { label: "0.5: 422", status: 422, calls: 0, path: "/legacy", body: "{}", app: legacy([], { request: NameRequired }) },
    { label: "0.5: a handler error", status: 401, calls: 1, path: "/legacy", arrange: () => { handlerFails = true; }, app: legacy([]) },
    { label: "contract: auth 401", status: 401, calls: 0, path: "/api/plain", app: contract("plain", denyingTyped) },
    { label: "contract: policy 403", status: 403, calls: 0, path: "/api/scoped", arrange: () => { policyDenies = true; }, app: contract("scoped") },
    { label: "contract: 422", status: 422, calls: 0, path: "/api/plain", body: "{}", app: contract("plain") },
    { label: "contract: a handler error", status: 401, calls: 1, path: "/api/plain", arrange: () => { handlerFails = true; }, app: contract("plain") },
  ];

  class Forwards extends Middleware {
    async handle(request: Request, _res: globalThis.Response, next: Next) {
      try {
        return await next(request);
      } catch (error) {
        next(error);
      }
    }
  }

  class ReturnsForward extends Middleware {
    async handle(request: Request, _res: globalThis.Response, next: Next) {
      try {
        return await next(request);
      } catch (error) {
        return next(error);
      }
    }
  }

  class AwaitsForward extends Middleware {
    async handle(request: Request, _res: globalThis.Response, next: Next) {
      try {
        return await next(request);
      } catch (error) {
        await next(error);
      }
    }
  }

  it.each(failures)("$label: a catch that neither returns nor awaits next(error) answers the error", async (failure) => {
    failure.arrange?.();
    const original = await send(failure.app([]), failure.path, failure.body);
    expect(original.status).toBe(failure.status);
    handled = 0;

    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      expect(await send(failure.app([Forwards]), failure.path, failure.body)).toEqual(original);
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
      expect(handled).toBe(failure.calls);
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  describe.each([
    ["return next(error)", ReturnsForward],
    ["await next(error)", AwaitsForward],
  ])("`%s` in the catch", (_label, middleware) => {
    it.each(failures)("$label: answers the TypeError, the generic 500", async (failure) => {
      failure.arrange?.();
      const answer = await send(failure.app([middleware]), failure.path, failure.body);
      expect(answer.status).toBe(500);
      expect(answer.text).not.toContain(HANDLER_DATA);
      expect(handled).toBe(failure.calls);
      expect(loggedText()).toContain(`[@laratype/http] middleware ${middleware.name} called next() more than once`);
    });
  });

  it("is the answer when a middleware around catches the TypeError of `return next(error)`", async () => {
    const around = using((request, next) => next(request).catch(() => response({ own: true }, 202)));
    const inner = using(async (request, next) => {
      await next(request);
      return next(errors.forbidden());
    });
    expect((await send(route(around, inner), "/legacy")).status).toBe(403);
    expect(handled).toBe(1);
  });

  it("is kept when a later one passes another", async () => {
    const app = route(using(async (_request, next) => {
      await next(errors.unauthorized());
      next(errors.forbidden());
      next(errors.forbidden());
    }));
    expect((await send(app, "/legacy")).status).toBe(401);
  });

  it("is the first of two refused ones", async () => {
    const app = route(using(async (request, next) => {
      await next(request);
      next(errors.unauthorized());
      next(errors.forbidden());
    }));
    expect((await send(app, "/legacy")).status).toBe(401);
    expect(handled).toBe(1);
  });

  it("is the answer after a success", async () => {
    const app = route(using(async (request, next) => {
      const result = await next(request);
      next(errors.forbidden());
      return result;
    }));
    const answer = await send(app, "/legacy");
    expect(answer.status).toBe(403);
    expect(answer.text).not.toContain(HANDLER_DATA);
    expect(handled).toBe(1);
  });

  it("is the answer of a middleware that catches the TypeError and returns its own", async () => {
    let second: unknown;
    const app = route(using(async (request, next) => {
      await next(request);
      second = await next(errors.forbidden()).catch((error: unknown) => error);
      return response({ own: true }, 202);
    }));
    expect((await send(app, "/legacy")).status).toBe(403);
    expect(second).toEqual(new TypeError(MESSAGE));
    expect(handled).toBe(1);
  });
});
