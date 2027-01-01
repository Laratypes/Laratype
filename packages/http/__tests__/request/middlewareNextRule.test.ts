// H61 #514: one next() rule and diagnostic for the three kinds (docs/v1/http.md › What next() takes)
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
  response,
} from "../../src/index";
import type { AnyInterceptor, Request } from "../../src/index";
import { isError } from "../../src/supports/isError";

type Next = (value?: unknown) => Promise<unknown>;
type Use = (next: Next) => unknown;
type Kind = "class" | "typed" | "interceptor";

const SECRET = "secret-detail";
let handled = 0;

class Reads extends Controller {
  index() {
    handled++;
    return { ok: true };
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

interface Step {
  readonly kind: Kind;
  readonly name: string;
  readonly use: Use;
}

const classStep = ({ name, use }: Step) => {
  const Probe = class extends Middleware {
    handle(_request: Request, _res: globalThis.Response, next: Next) {
      return use(next) as Promise<unknown>;
    }
  };
  return Object.defineProperty(Probe, "name", { value: name });
};
const typedStep = ({ name, use }: Step) =>
  defineMiddleware({ [name]: (_request: unknown, next: unknown) => use(next as Next) }[name] as never);
const interceptorStep = ({ name, use }: Step) =>
  defineInterceptor({ [name]: (_ctx: unknown, next: unknown) => use(next as Next) }[name] as never) as AnyInterceptor;

/** A contract route with the steps in order: the middleware first, then the interceptors. */
const mount = (...steps: Step[]) => {
  const app = boot();
  const middleware = steps.filter((step) => step.kind !== "interceptor")
    .map((step) => (step.kind === "class" ? classStep(step) : typedStep(step)));
  const interceptors = steps.filter((step) => step.kind === "interceptor").map(interceptorStep);
  Route.api(plainApi, (r) => {
    let builder: any = r;
    if (middleware.length) builder = builder.middleware(...middleware);
    if (interceptors.length) builder = builder.interceptor(...interceptors);
    return [builder.contract(plain, Reads)];
  }).mount(app);
  return app;
};

const send = async (app: Hono) => {
  const answer = await app.request("/api/plain", { method: "POST" });
  return { status: answer.status, text: await answer.text() };
};

const drain = () => new Promise((resolve) => setImmediate(resolve));

let warned: ReturnType<typeof vi.spyOn>;
let logged: ReturnType<typeof vi.spyOn>;
const warnings = () => warned.mock.calls.map((call: unknown[]) => call);
const errorLines = (text: string) =>
  logged.mock.calls.filter((call: unknown[]) => call.some((value) => String(value).includes(text))).length;
const unhandled = vi.fn();

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
  handled = 0;
  unhandled.mockClear();
  process.on("unhandledRejection", unhandled);
});

afterEach(async () => {
  await drain();
  process.off("unhandledRejection", unhandled);
  expect(unhandled).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

const kinds: readonly Kind[] = ["class", "typed", "interceptor"];
const callers: Record<Kind, string> = {
  class: "middleware Probe",
  typed: "typed middleware Probe",
  interceptor: "interceptor Probe",
};
const advice: Record<Kind, Record<"error" | "response" | "thenable" | "unreadable", string>> = {
  class: {
    error: "",
    response: "return it instead",
    thenable: "await it first",
    unreadable: "pass a value that can be read",
  },
  typed: {
    error: "pass an object of context keys, or call next()",
    response: "pass an object of context keys, or call next()",
    thenable: "pass an object of context keys, or call next()",
    unreadable: "pass an object of context keys, or call next()",
  },
  interceptor: {
    error: "call next() without it, and throw an error",
    response: "return it instead",
    thenable: "await it first",
    unreadable: "call next() without an argument",
  },
};
const refusalOf = (kind: Kind, what: keyof (typeof advice)["class"]) => {
  const passed = { error: "an Error", response: "a Response", thenable: "a thenable", unreadable: "an unreadable value" };
  return `[@laratype/http] ${callers[kind]} passed ${passed[what]} to next(): ${advice[kind][what]}`;
};

const revoked = (target: object) => {
  const { proxy, revoke } = Proxy.revocable(target, {});
  revoke();
  return proxy;
};
const fail = () => {
  throw new Error(SECRET);
};

const values: Record<"error" | "response" | "thenable" | "unreadable", ReadonlyArray<[string, () => unknown]>> = {
  error: [
    ["an Error", () => new Error(SECRET)],
    ["an Error of another realm", () => runInNewContext(`new Error("${SECRET}")`)],
  ],
  response: [
    ["a Response", () => new globalThis.Response(SECRET, { status: 401 })],
    ["response()", () => response({ denied: SECRET }, 401)],
  ],
  thenable: [
    ["a resolved promise", () => Promise.resolve(SECRET)],
    ["a rejected promise", () => Promise.reject(new Error(SECRET))],
    ["a promise of another realm", () => runInNewContext(`Promise.reject(new Error("${SECRET}"))`)],
    ["a thenable object", () => ({ then: () => {} })],
    ["a thenable function", () => Object.assign(() => {}, { then: () => {} })],
    ["an inherited then", () => Object.create({ then: () => {} }) as object],
  ],
  unreadable: [
    ["a revoked Proxy", () => revoked({})],
    ["a revoked function Proxy", () => revoked(() => {})],
    ["a throwing getPrototypeOf trap", () => new Proxy({}, { getPrototypeOf: fail })],
    ["a throwing get trap", () => new Proxy({}, { get: fail })],
    ["a throwing then getter", () => ({ get then(): unknown { return fail(); } })],
  ],
};

const rules: ReadonlyArray<[keyof typeof values, readonly Kind[]]> = [
  ["error", ["typed", "interceptor"]],
  ["response", kinds],
  ["thenable", kinds],
  ["unreadable", kinds],
];

describe.each(rules)("next() refuses %s", (what, refusing) => {
  describe.each(refusing)("of a %s", (kind) => {
    it.each(values[what])("for %s, and the TypeError is the outcome", async (_label, value) => {
      let refusal: unknown;
      const app = mount({
        kind,
        name: "Probe",
        use: async (next) => {
          try {
            await next(value());
          } catch (failure) {
            refusal = failure;
            throw failure;
          }
        },
      });
      const answer = await send(app);
      await drain();
      expect(refusal).toBeInstanceOf(TypeError);
      expect((refusal as TypeError).message).toBe(refusalOf(kind, what));
      expect(answer.status).toBe(500);
      expect(answer.text).not.toContain(SECRET);
      expect(handled).toBe(0);
      expect(errorLines(refusalOf(kind, what))).toBe(1);
      expect(warnings()).toEqual([]);
    });

    it.each(values[what])("for %s that nobody awaits", async (_label, value) => {
      const app = mount({ kind, name: "Probe", use: (next) => { next(value()); } });
      expect((await send(app)).status).toBe(500);
      expect(handled).toBe(0);
      expect(warnings()).toEqual([]);
    });
  });
});

describe("the Error an interceptor passed", () => {
  it.each(["typed", "interceptor"] as const)("is the cause of the TypeError of a %s", async (kind) => {
    const error = new Error(SECRET);
    let refusal: unknown;
    await send(mount({
      kind,
      name: "Probe",
      use: async (next) => {
        refusal = await next(error).catch((failure: unknown) => failure);
        return { own: true };
      },
    }));
    expect((refusal as TypeError).cause).toBe(error);
  });
});

const ignoredByAll: ReadonlyArray<[string, unknown]> = [
  ["undefined", undefined],
  ["null", null],
  ["a string", "tenant"],
  ["a number", 0],
  ["a boolean", false],
];
const objects: ReadonlyArray<[string, unknown]> = [
  ["an empty object", {}],
  ["a plain object", { tag: "plain" }],
  ["a null-prototype object", Object.create(null)],
  ["an own __proto__ key", JSON.parse('{"__proto__": {"then": 1}}')],
  ["a constructor key", { constructor: "x" }],
  ["a then that is no function", { then: 1 }],
  ["an object of another realm", runInNewContext("({ tag: 'other' })")],
];

describe("next() takes", () => {
  it.each([...ignoredByAll, ...objects])("a class middleware: %s, as the previous result", async (_label, value) => {
    let previous: unknown = "unset";
    const app = boot();
    class Reader extends Middleware {
      handle(request: Request, _res: globalThis.Response, next: Next) {
        previous = this.getPreviousResult();
        return next(request);
      }
    }
    const first = classStep({ kind: "class", name: "Probe", use: (next) => next(value) });
    Route.api(plainApi, (r) => [r.middleware(first as never, Reader as never).contract(plain, Reads)]).mount(app);
    expect((await send(app)).status).toBe(200);
    expect(previous).toBe(value);
    expect(warnings()).toEqual([]);
  });

  it.each([["undefined", undefined] as [string, unknown], ...objects])(
    "a typed middleware: %s",
    async (_label, value) => {
      const app = mount({ kind: "typed", name: "Probe", use: (next) => next(value) });
      expect((await send(app)).status).toBe(200);
      expect(warnings()).toEqual([]);
    },
  );

  it.each([
    ...ignoredByAll,
    ...objects,
    ["a function", () => {}],
  ] as Array<[string, unknown]>)("an interceptor ignores %s", async (_label, value) => {
    const app = mount({ kind: "interceptor", name: "Probe", use: (next) => next(value) });
    expect(await send(app)).toEqual({ status: 200, text: JSON.stringify({ ok: true }) });
    expect(warnings()).toEqual([]);
  });

  it("an interceptor ignores the value a promise hands to next as a callback", async () => {
    const app = mount({ kind: "interceptor", name: "Probe", use: (next) => Promise.resolve("tenant").then(next) });
    expect(await send(app)).toEqual({ status: 200, text: JSON.stringify({ ok: true }) });
    expect(warnings()).toEqual([]);
  });

  it("a class middleware next(error) as the recorded error", async () => {
    const app = mount({ kind: "class", name: "Probe", use: (next) => next(new Error(SECRET)) });
    expect((await send(app)).status).toBe(500);
    expect(handled).toBe(0);
    expect(warnings()).toEqual([]);
  });
});

describe.each(kinds)("a refused next() of a %s that is not the outcome warns once", (kind) => {
  const twice = `[@laratype/http] ${callers[kind]} called next() more than once`;
  const late = `[@laratype/http] ${callers[kind]} called next() after it returned`;
  const probe = (use: Use): Step => ({ kind, name: "Probe", use });
  /** An outer step of a kind that wraps `kind`: interceptors run inside every middleware. */
  const outer = (use: Use): Step => ({ kind: kind === "interceptor" ? "interceptor" : "typed", name: "Outer", use });

  it("when the middleware answers itself", async () => {
    const app = mount(probe(async (next) => {
      const first = await next();
      await next(SECRET).catch(() => {});
      return first;
    }));
    expect((await send(app)).status).toBe(200);
    expect(warnings()).toEqual([[twice]]);
  });

  it("when the call comes after the request was answered", async () => {
    let later!: Next;
    const app = mount(probe((next) => {
      later = next;
      return { own: true };
    }));
    await send(app);
    expect(warnings()).toEqual([]);
    await expect(later(SECRET)).rejects.toThrow(late);
    expect(warnings()).toEqual([[late]]);
  });

  it("when the call comes after the middleware returned, before the request ends", async () => {
    const app = mount(
      outer(async (next) => {
        const result = await next();
        await drain();
        return result;
      }),
      probe((next) => {
        void Promise.resolve().then(() => next()).catch(() => {});
        return { own: true };
      }),
    );
    expect((await send(app)).status).toBe(200);
    expect(warnings()).toEqual([[late]]);
  });

  it("when an outer middleware drops it by answering itself", async () => {
    const app = mount(
      outer(async (next) => {
        await next().catch(() => {});
        return { own: true };
      }),
      probe((next) => { next(); next(); }),
    );
    expect(await send(app)).toEqual({ status: 200, text: JSON.stringify({ own: true }) });
    expect(warnings()).toEqual([[twice]]);
    expect(errorLines(twice)).toBe(0);
  });

  it("when a middleware in between replaces it with its own error", async () => {
    const app = mount(
      outer(async (next) => {
        await next().catch(() => {
          throw new Error("replaced");
        });
      }),
      probe((next) => { next(); next(); }),
    );
    expect((await send(app)).status).toBe(500);
    expect(warnings()).toEqual([[twice]]);
    expect(errorLines(twice)).toBe(0);
  });

  it("for each call after the one that is the outcome", async () => {
    const app = mount(probe((next) => { next(); next(); next(); }));
    expect((await send(app)).status).toBe(500);
    expect(errorLines(twice)).toBe(1);
    expect(warnings()).toEqual([[twice]]);
  });

  it("for a rejected promise passed in a second call", async () => {
    const app = mount(probe(async (next) => {
      const first = await next();
      next(Promise.reject(new Error(SECRET)));
      return first;
    }));
    expect((await send(app)).status).toBe(200);
    expect(warnings()).toEqual([[twice]]);
  });

  it("not when the TypeError travels through an outer middleware", async () => {
    const app = mount(
      outer(async (next) => { await next(); }),
      probe((next) => { next(); next(); }),
    );
    expect((await send(app)).status).toBe(500);
    expect(errorLines(twice)).toBe(1);
    expect(warnings()).toEqual([]);
  });
});

describe("a then that a typed extension has only at the snapshot", () => {
  it("is refused as a thenable", async () => {
    let reads = 0;
    let refusal: unknown;
    const app = mount({
      kind: "typed",
      name: "Probe",
      use: async (next) => {
        await next({ get then() { return reads++ ? () => {} : 1; } }).catch((failure: unknown) => {
          refusal = failure;
          throw failure;
        });
      },
    });
    expect((await send(app)).status).toBe(500);
    expect((refusal as TypeError).message).toBe(refusalOf("typed", "thenable"));
    expect(handled).toBe(0);
    expect(warnings()).toEqual([]);
  });
});

describe("the warning of a typed middleware", () => {
  it("does not carry what reading the extension threw", async () => {
    const app = mount({
      kind: "typed",
      name: "Probe",
      use: async (next) => {
        await next({ get detail(): string { return fail(); } }).catch(() => {});
        return { own: true };
      },
    });
    expect((await send(app)).status).toBe(200);
    expect(warnings()).toEqual([["[@laratype/http] typed middleware Probe: reading what it passed to next() threw"]]);
  });
});

describe("a refused next(error) of a class middleware whose error is the answer", () => {
  it("warns with the TypeError and no error of the request", async () => {
    const app = mount({
      kind: "class",
      name: "Probe",
      use: async (next) => {
        next();
        next(new Error(SECRET));
      },
    });
    expect((await send(app)).status).toBe(500);
    expect(warnings()).toEqual([["[@laratype/http] middleware Probe called next() more than once"]]);
  });
});

describe("a refused next(error) of a class middleware with an Error no first call takes", () => {
  const thenableError = () => Object.assign(new Error(SECRET), { then: () => {} });
  const unreadableError = () => Object.defineProperty(new Error(SECRET), "then", { get: fail });
  const errors = [["its own then()", thenableError], ["a then that throws", unreadableError]] as const;
  const twice = "[@laratype/http] middleware Probe called next() more than once";

  it.each(errors)("counts as the refusal only, in a second call: %s", async (_label, error) => {
    const app = mount({
      kind: "class",
      name: "Probe",
      use: async (next) => {
        await next();
        next(error());
      },
    });
    const answer = await send(app);
    expect(answer.status).toBe(500);
    expect(answer.text).not.toContain(SECRET);
    expect(errorLines(twice)).toBe(1);
    expect(warnings()).toEqual([]);
  });

  it.each(errors)("leaves the answer of the middleware: %s", async (_label, error) => {
    const app = mount({
      kind: "class",
      name: "Probe",
      use: async (next) => {
        const first = await next();
        next(error());
        return first;
      },
    });
    expect(await send(app)).toEqual({ status: 200, text: JSON.stringify({ ok: true }) });
    expect(warnings()).toEqual([[twice]]);
  });
});

describe("isError", () => {
  it.each(values.unreadable)("does not throw for %s", (_label, value) => {
    expect(() => isError(value())).not.toThrow();
  });
});
