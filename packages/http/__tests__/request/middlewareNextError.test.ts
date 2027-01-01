// H59 #507: every error passed to next() is answered (docs/v1/http.md › Typed middleware)
import "reflect-metadata";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { Container, depsRegistry } from "@laratype/core";
import { defineApi, defineContract, endpoint } from "@laratype/contract";
import { HTTP_APP } from "@laratype/support";
import {
  Controller,
  Middleware,
  RequestKernel,
  ResponseKernel,
  Route,
  defineInterceptor,
  defineMiddleware,
  redirect,
  response,
} from "../../src/index";
import type { AnyInterceptor, MiddlewareItem, Request } from "../../src/index";
import { isError } from "../../src/supports/isError";

type Next = (value?: unknown) => Promise<unknown>;

const SECRET = "secret detail";
const HANDLER_DATA = "handler-data";
let handled = 0;
let seen: unknown;

class Reads extends Controller {
  index(arg: unknown) {
    handled++;
    seen = arg;
    return { secret: HANDLER_DATA };
  }
}

const anything = { "~standard": { version: 1, vendor: "test", validate: (value: unknown) => ({ value }) } } as const;
const plain = defineContract()({ index: endpoint.post("/").response(anything) });
const plainApi = defineApi({ plain: { contract: plain, path: "/api/plain", scopes: [] } });

const boot = () => {
  const container = new Container({ deps: depsRegistry });
  const app = new Hono();
  container.instance(HTTP_APP, app);
  new RequestKernel(container).boot();
  new ResponseKernel(container).boot();
  return app;
};

type Mount = (...middleware: MiddlewareItem[]) => Hono;

const legacy: Mount = (...middleware) => {
  const app = boot();
  app.post(
    "/it",
    RequestKernel.handle({ method: "post", path: "/it", controller: [Reads, "index"], middleware: middleware as never }),
  );
  return app;
};

const contract: Mount = (...middleware) => {
  const app = boot();
  Route.api(plainApi, (r) => [
    (middleware.length ? r.middleware(...(middleware as never[])) : r).contract(plain, Reads),
  ]).mount(app);
  return app;
};

const routes: ReadonlyArray<[string, Mount, string]> = [
  ["0.5", legacy, "/it"],
  ["contract", contract, "/api/plain"],
];

const send = async (app: Hono, path: string) => {
  const answer = await app.request(path, { method: "POST" });
  return { status: answer.status, text: await answer.text() };
};

/** A class middleware that runs `use` as its handle. */
const classOf = (use: (request: Request, next: Next) => unknown) =>
  class Probe extends Middleware {
    async handle(request: Request, _res: globalThis.Response, next: Next) {
      return use(request, next);
    }
  };

const typedOf = (use: (request: Request, next: Next) => unknown) =>
  defineMiddleware(function Probe(request, next) {
    return use(request, next as Next);
  });

/** A guard that fails, and hands what it caught to next() in one of the three ways. */
const forms: ReadonlyArray<[string, (value: unknown, next: Next) => unknown]> = [
  ["next(e)", async (value, next) => {
    try {
      throw value;
    } catch (error) {
      next(error);
    }
  }],
  ["return next(e)", async (value, next) => {
    try {
      throw value;
    } catch (error) {
      return next(error);
    }
  }],
  ["await next(e)", async (value, next) => {
    try {
      throw value;
    } catch (error) {
      await next(error);
    }
  }],
];

class StatusError extends Error {
  readonly status = 401;
}

const errorValues: ReadonlyArray<[string, () => unknown]> = [
  ["an Error", () => new Error(SECRET)],
  ["an Error subclass with a status", () => new StatusError(SECRET)],
  ["an Error of another realm", () => runInNewContext(`new Error(${JSON.stringify(SECRET)})`)],
  ["a DOMException", () => new DOMException(SECRET, "AbortError")],
];

/** What another realm's `Response` looks like: the brand tag and the members. */
const otherRealmResponse = () => ({
  [Symbol.toStringTag]: "Response",
  status: 401,
  headers: new Headers(),
  bodyUsed: false,
  clone() { return this; },
});

const responseValues: ReadonlyArray<[string, () => unknown]> = [
  ["a Response", () => new globalThis.Response(SECRET, { status: 401 })],
  ["a Response of another realm", otherRealmResponse],
  ["response()", () => response({ denied: SECRET }, 401)],
  ["redirect()", () => redirect(`/login?${SECRET}`)],
];

let logged: ReturnType<typeof vi.spyOn>;
const loggedLines = (message: string) =>
  logged.mock.calls.filter((call: unknown[]) => call.some((value) => String(value).includes(message))).length;
const unhandled = vi.fn();

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
  handled = 0;
  seen = undefined;
  unhandled.mockClear();
  process.on("unhandledRejection", unhandled);
});

afterEach(async () => {
  // A rejection with no handler is reported once the microtask queue has drained
  await new Promise((resolve) => setImmediate(resolve));
  process.off("unhandledRejection", unhandled);
  expect(unhandled).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

describe.each(routes)("next(error) on a %s route", (_route, mount, path) => {
  describe.each(forms)("as `%s`", (_form, guard) => {
    it.each(errorValues)("of a class middleware answers %s as throwing it does", async (_label, value) => {
      const thrown = await send(mount(classOf(async () => { throw value(); })), path);
      const passed = await send(mount(classOf((_request, next) => guard(value(), next))), path);
      expect(passed).toEqual(thrown);
      expect(passed.status).toBeGreaterThanOrEqual(400);
      expect(passed.text).not.toContain(SECRET);
      expect(handled).toBe(0);
    });

    it.each(errorValues)("of a typed middleware refuses %s", async (_label, value) => {
      const passed = await send(mount(typedOf((_request, next) => guard(value(), next))), path);
      expect(passed.status).toBe(500);
      expect(passed.text).not.toContain(SECRET);
      expect(handled).toBe(0);
      expect(loggedLines("[@laratype/http] typed middleware Probe passed an Error to next()")).toBe(1);
    });

    describe.each([
      ["typed middleware", typedOf],
      ["middleware", classOf],
    ] as const)("of a %s", (kind, of) => {
      it.each(responseValues)("refuses %s", async (_label, value) => {
        const passed = await send(mount(of((_request, next) => guard(value(), next))), path);
        expect(passed.status).toBe(500);
        expect(passed.text).not.toContain(SECRET);
        expect(handled).toBe(0);
        expect(loggedLines(`[@laratype/http] ${kind} Probe passed a Response to next()`)).toBe(1);
      });
    });

    it("of a typed middleware refuses an object with a throwing getter", async () => {
      const value = { get detail(): string { throw new Error(SECRET); } };
      const passed = await send(mount(typedOf((_request, next) => guard(value, next))), path);
      expect(passed.status).toBe(500);
      expect(passed.text).not.toContain(SECRET);
      expect(handled).toBe(0);
    });

    it("of a typed middleware answers 500 when it passes no object", async () => {
      const passed = await send(mount(typedOf((_request, next) => guard(SECRET, next))), path);
      expect(passed.status).toBe(500);
      expect(passed.text).not.toContain(SECRET);
      expect(handled).toBe(0);
    });
  });

  it("of a typed middleware keeps the passed error as the cause", async () => {
    const error = new Error(SECRET);
    let refusal: unknown;
    await send(mount(typedOf(async (_request, next) => {
      refusal = await next(error).catch((failure: unknown) => failure);
      return response({ own: true }, 202);
    })), path);
    expect(refusal).toBeInstanceOf(TypeError);
    expect((refusal as TypeError).cause).toBe(error);
  });
});

describe("a contract route refuses a reserved key of a typed middleware", () => {
  it.each(forms)("passed as `%s`", async (_form, guard) => {
    const passed = await send(contract(typedOf((_request, next) => guard(Object.freeze({ body: SECRET }), next))), "/api/plain");
    expect(passed.status).toBe(500);
    expect(passed.text).not.toContain(SECRET);
    expect(handled).toBe(0);
  });
});

describe("a middleware that returns an answer after a refused Response", () => {
  it.each([["typed", typedOf], ["class", classOf]] as const)("keeps it: %s", async (_kind, of) => {
    const answer = await send(legacy(of(async (_request, next) => {
      await next(response({ denied: true }, 401)).catch(() => {});
      return response({ own: true }, 202);
    })), "/it");
    expect(answer).toEqual({ status: 202, text: JSON.stringify({ own: true }) });
    expect(handled).toBe(0);
  });
});

describe("values next() still takes", () => {
  class Tenant {
    readonly tenant = "acme";
  }

  it.each([
    ["a plain object", { tag: "plain" }],
    ["a null-prototype object", Object.assign(Object.create(null) as object, { tag: "bare" })],
    ["a frozen object", Object.freeze({ tag: "frozen" })],
    ["keys named message, name and cause", { message: "m", name: "n", cause: "c" }],
    ["a class instance", new Tenant()],
  ])("a typed middleware passes %s to the handler", async (_label, extension) => {
    const answer = await send(contract(typedOf((_request, next) => next(extension))), "/api/plain");
    expect(answer.status).toBe(200);
    expect(seen).toMatchObject({ ...extension });
  });

  it("a typed middleware calls next() with undefined", async () => {
    expect((await send(contract(typedOf((_request, next) => next(undefined))), "/api/plain")).status).toBe(200);
    expect(handled).toBe(1);
  });

  it.each([["a string", "tenant"], ["an object", { tenant: "acme" }], ["null", null]])(
    "a class middleware passes %s as the previous result",
    async (_label, value) => {
      let previous: unknown = "unset";
      class Reader extends Middleware {
        async handle(request: Request, _res: globalThis.Response, next: Next) {
          previous = this.getPreviousResult();
          return next(request);
        }
      }
      const answer = await send(legacy(classOf((_request, next) => next(value)), Reader), "/it");
      expect(answer.status).toBe(200);
      expect(previous).toBe(value);
    },
  );
});

/** Each kind that gets a next(), as a route whose step runs `use`. */
const kinds: ReadonlyArray<[string, string, string, (use: (next: Next) => unknown) => Hono]> = [
  ["a class middleware", "middleware Probe", "/it", (use) => legacy(classOf((_request, next) => use(next)))],
  ["a typed middleware", "typed middleware Probe", "/it", (use) => legacy(typedOf((_request, next) => use(next)))],
  ["an interceptor", "interceptor Probe", "/api/plain", (use) => {
    const app = boot();
    const interceptor = defineInterceptor(function Probe(_ctx, next) {
      return use(next as Next) as never;
    }) as AnyInterceptor;
    Route.api(plainApi, (r) => [r.interceptor(interceptor as never).contract(plain, Reads)]).mount(app);
    return app;
  }],
];

describe.each(kinds)("%s after a refused next()", (_kind, name, path, mount) => {
  const message = `[@laratype/http] ${name} called next() more than once`;

  it.each([
    ["returns undefined", (next: Next) => { next(); next(); }],
    ["returns undefined after awaiting the first call", async (next: Next) => { await next(); next(); }],
    ["catches it and returns undefined", async (next: Next) => { await next(); await next().catch(() => {}); }],
  ])("answers the TypeError when it %s", async (_label, use) => {
    const answer = await send(mount(use), path);
    expect(answer.status).toBe(500);
    expect(answer.text).not.toContain(HANDLER_DATA);
    expect(loggedLines(message)).toBe(1);
  });

  it("keeps an answer of its own", async () => {
    const answer = await send(mount(async (next) => {
      const first = await next();
      next();
      return first;
    }), path);
    expect(answer).toEqual({ status: 200, text: JSON.stringify({ secret: HANDLER_DATA }) });
    expect(loggedLines(message)).toBe(0);
  });

  it("changes nothing without a refused call", async () => {
    const answer = await send(mount(async (next) => { await next(); }), path);
    expect(answer.status).toBeLessThan(300);
    // No body: a contract route writes it as `null`
    expect(["", "null"]).toContain(answer.text);
    expect(handled).toBe(1);
  });
});

describe("a recorded error", () => {
  /** Runs the rest of the pipeline and records an error while it runs. */
  const records = classOf(async (_request, next) => {
    const rest = next(undefined);
    next(new StatusError(SECRET));
    await rest;
  });
  const twice = (next: Next) => { next(); next(); };

  it.each([
    ["class middleware", () => legacy(records, classOf((_request, next) => twice(next))), "/it"],
    ["typed middleware", () => legacy(records, typedOf((_request, next) => twice(next))), "/it"],
    ["interceptor", () => {
      const app = boot();
      const interceptor = defineInterceptor((_ctx, next) => twice(next as Next) as never) as AnyInterceptor;
      Route.api(plainApi, (r) => [r.middleware(records).interceptor(interceptor as never).contract(plain, Reads)]).mount(app);
      return app;
    }, "/api/plain"],
  ] as const)("wins over the TypeError of a %s", async (_label, build, path) => {
    const thrown = await send(legacy(classOf(async () => { throw new StatusError(SECRET); })), "/it");
    expect(await send(build(), path)).toEqual(thrown);
  });
});

describe.each(kinds)("%s that calls next() after it returned", (_kind, name, path, mount) => {
  it("is refused and runs nothing", async () => {
    let later!: () => Promise<unknown>;
    const app = mount((next) => {
      later = next;
      return { own: true };
    });
    expect(await send(app, path)).toEqual({ status: 200, text: JSON.stringify({ own: true }) });
    await expect(later()).rejects.toThrow(new TypeError(`[@laratype/http] ${name} called next() after it returned`));
    expect(handled).toBe(0);
  });

  it("leaves the process alone when nobody awaits the call", async () => {
    let later!: () => void;
    const app = mount((next) => {
      later = () => { next(); };
    });
    await send(app, path);
    later();
    expect(handled).toBe(0);
  });
});

describe("next() in a handle that returns its promise", () => {
  it.each(routes)("runs the pipeline on a %s route", async (_route, mount, path) => {
    class Passes extends Middleware {
      handle(request: Request, _res: globalThis.Response, next: Next) {
        return next(request) as Promise<unknown>;
      }
    }
    expect((await send(mount(Passes, defineMiddleware((_request, next) => next())), path)).status).toBe(200);
    expect(handled).toBe(1);
  });

  it("is refused after it returned on an ad-hoc route too", async () => {
    let later!: () => Promise<unknown>;
    let ran = 0;
    const app = boot();
    Route.api(plainApi, (r) => [
      r.middleware(classOf((_request, next) => {
        later = () => next();
        return response({ own: true }, 202);
      })).get("/ad-hoc", () => { ran++; return { ok: true }; }),
      r.contract(plain, Reads),
    ]).mount(app);
    expect((await app.request("/ad-hoc")).status).toBe(202);
    await expect(later()).rejects.toThrow("[@laratype/http] middleware Probe called next() after it returned");
    expect(ran).toBe(0);
  });
});

describe.each([
  ["a class middleware", "middleware Probe", "/it", (use: (next: Next) => unknown) => {
    class Probe extends Middleware {
      // Not async: what it returns is its answer, not a promise of one
      handle(_request: Request, _res: globalThis.Response, next: Next) {
        return use(next) as Promise<unknown>;
      }
    }
    return legacy(Probe);
  }],
  ["a typed middleware", "typed middleware Probe", "/it", kinds[1]![3]],
  ["an interceptor", "interceptor Probe", "/api/plain", kinds[2]![3]],
] as const)("%s whose handle is not async", (_kind, name, path, mount) => {
  let later: Promise<unknown>;
  /** Calls next() from a microtask queued before `handle` ends. */
  const queue = (next: Next) => {
    later = Promise.resolve().then(() => next()).catch((failure: unknown) => failure);
  };
  const refusal = new TypeError(`[@laratype/http] ${name} called next() after it returned`);

  it.each([
    ["a value", "denied"],
    ["undefined", undefined],
    ["null", null],
  ])("has answered once it returns %s", async (_label, value) => {
    const answer = await send(mount((next) => {
      queue(next);
      return value;
    }), path);
    expect(answer.status).toBeLessThan(300);
    expect(await later).toEqual(refusal);
    expect(handled).toBe(0);
  });

  it("has ended once it throws", async () => {
    const answer = await send(mount((next) => {
      queue(next);
      throw new StatusError(SECRET);
    }), path);
    expect(answer.status).toBeGreaterThanOrEqual(400);
    expect(await later).toEqual(refusal);
    expect(handled).toBe(0);
  });
});

describe("an answer of its own after a refused next()", () => {
  it.each([["null", null], ["false", false], ["0", 0], ["an empty string", ""]])("can be %s", async (_label, value) => {
    const answer = await send(legacy(typedOf((_request, next) => {
      next("no object").catch(() => {});
      return value;
    })), "/it");
    expect(answer.status).toBeLessThan(300);
  });
});

/** Let every queued rejection be reported. */
const drain = () => new Promise((resolve) => setImmediate(resolve));

type Use = (next: Next) => unknown;

const syncClass = (name: string, use: Use) => {
  const Probe = class extends Middleware {
    handle(_request: Request, _res: globalThis.Response, next: Next) {
      return use(next) as Promise<unknown>;
    }
  };
  return Object.defineProperty(Probe, "name", { value: name });
};
const namedTyped = (name: string, use: Use) =>
  defineMiddleware({ [name]: (_request: unknown, next: unknown) => use(next as Next) }[name] as never);
const namedInterceptor = (name: string, use: Use) =>
  defineInterceptor({ [name]: (_ctx: unknown, next: unknown) => use(next as Next) }[name] as never) as AnyInterceptor;

const intercepted = (...interceptors: AnyInterceptor[]) => {
  const app = boot();
  Route.api(plainApi, (r) => [r.interceptor(...(interceptors as never[])).contract(plain, Reads)]).mount(app);
  return app;
};

const inners: ReadonlyArray<[string, Use]> = [
  ["a sync handle", (next) => { next(); next(); }],
  ["an async handle", async (next) => { next(); next(); }],
  ["a sync handle that returns the refused call", (next) => { next(); return next(); }],
  ["an async handle that awaits the refused call", async (next) => { next(); await next(); }],
];

const twiceUnawaited: Use = (next) => { next(); next(); };
const twiceUnawaitedAsync: Use = async (next) => { next(); next(); };

describe.each(inners)("nested refused calls, the inner one from %s", (_label, inner) => {
  it.each([
    ["typed in typed", "typed middleware Outer", "/it", (outer: Use) => legacy(namedTyped("Outer", outer), namedTyped("Inner", inner))],
    ["0.5 in 0.5", "middleware Outer", "/it", (outer: Use) => legacy(syncClass("Outer", outer), syncClass("Inner", inner))],
    ["0.5 in typed", "typed middleware Outer", "/it", (outer: Use) => legacy(namedTyped("Outer", outer), syncClass("Inner", inner))],
    ["typed in 0.5", "middleware Outer", "/it", (outer: Use) => legacy(syncClass("Outer", outer), namedTyped("Inner", inner))],
    ["interceptor in interceptor", "interceptor Outer", "/api/plain", (outer: Use) => intercepted(namedInterceptor("Outer", outer), namedInterceptor("Inner", inner))],
    ["three levels", "typed middleware Outer", "/it", (outer: Use) => legacy(namedTyped("Outer", outer), syncClass("Middle", outer), namedTyped("Inner", inner))],
  ] as const)("%s leaves no rejection unhandled", async (_kinds, name, path, build) => {
    for (const outer of [twiceUnawaited, twiceUnawaitedAsync]) {
      logged.mockClear();
      const answer = await send(build(outer), path);
      await drain();
      expect(answer.status).toBe(500);
      expect(loggedLines(`[@laratype/http] ${name} called next() more than once`)).toBe(1);
      expect(unhandled).not.toHaveBeenCalled();
    }
  });
});

describe("a handler that throws behind a single next()", () => {
  class Failing extends Controller {
    index(): never {
      throw new Error(SECRET);
    }
  }

  const run = async (use: Use) => {
    const app = boot();
    app.post("/it", RequestKernel.handle({ method: "post", path: "/it", controller: [Failing, "index"], middleware: [namedTyped("Outer", use)] as never }));
    // The test runner's own listeners would fail the run on the rejection this test expects
    const others = process.listeners("unhandledRejection");
    process.removeAllListeners("unhandledRejection");
    const reported = vi.fn();
    process.on("unhandledRejection", reported);
    try {
      const answer = await send(app, "/it");
      await drain();
      return { answer, reported: reported.mock.calls.length };
    } finally {
      process.removeAllListeners("unhandledRejection");
      for (const listener of others) process.on("unhandledRejection", listener);
    }
  };

  it("is reported once when nobody awaits the call", async () => {
    const { answer, reported } = await run((next) => { next(); return { own: true }; });
    expect(answer).toEqual({ status: 200, text: JSON.stringify({ own: true }) });
    expect(reported).toBe(1);
  });

  it("is not reported when the call is awaited", async () => {
    const { answer, reported } = await run(async (next) => { await next(); });
    expect(answer.status).toBe(500);
    expect(reported).toBe(0);
  });
});

describe("a native Response returned while the handler runs", () => {
  let started!: () => void;
  let waiting: Promise<void>;

  class Slow extends Controller {
    async index() {
      started();
      await 0;
      return { secret: HANDLER_DATA };
    }
  }

  const early = async (next: Next) => {
    next();
    await waiting;
    return new globalThis.Response("denied", { status: 401 });
  };

  it.each([["typed", () => namedTyped("Early", early)], ["0.5", () => syncClass("Early", early)]] as const)(
    "is the answer of a %s middleware on a contract route",
    async (_kind, build) => {
      waiting = new Promise((resolve) => { started = resolve; });
      const app = boot();
      Route.api(plainApi, (r) => [r.middleware(build() as never).contract(plain, Slow)]).mount(app);
      expect(await send(app, "/api/plain")).toEqual({ status: 401, text: "denied" });
    },
  );
});

describe("isError", () => {
  it("is false for a value whose prototype cannot be read", () => {
    const value = new Proxy({}, { getPrototypeOf() { throw new Error(SECRET); } });
    expect(isError(value)).toBe(false);
  });
});
