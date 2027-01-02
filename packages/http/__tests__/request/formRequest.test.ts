// H10 #137: a contract route runs its FormRequest after the schemas passed and answers the contract's 422
import "reflect-metadata";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import * as v from "valibot";
import { Container, Facade, depsRegistry } from "@laratype/core";
import { ContextApi, HTTP_APP, NotFoundException } from "@laratype/support";
import { defineApi, defineContract, endpoint, errors } from "@laratype/contract";
import { Locale, LocaleMiddleware, Translator, trans } from "@laratype/i18n";
import { FormRequest } from "@laratype/validation";
import {
  Controller,
  Request as LaratypeRequest,
  RequestKernel,
  ResponseKernel,
  Route,
  defineInterceptor,
  defineMiddleware,
  registerContractAuth,
  registerContractPolicies,
} from "../../src/index";
import { contractAuth } from "../../src/routing/api/contractAuth";
import { contractPolicies } from "../../src/routing/api/contractPolicies";
import type { ContractPolicyChecks } from "../../src/index";

const Item = z.object({ name: z.string(), qty: z.number().default(1) });
const Body = z.object({
  email: z.string().email(),
  age: z.string().transform(Number).optional(),
  code: z.string().min(3).optional(),
  nickname: z.string().nullable().optional(),
  tags: z.array(z.string().min(2)).optional(),
  items: z.array(Item).optional(),
  meta: z.record(z.string(), z.string().min(2)).optional(),
});
const users = defineContract()({
  store: endpoint.post("/").query(z.object({ page: z.coerce.number().optional() })).body(Body).response(z.unknown()),
});
const appApi = defineApi({ users: { contract: users, path: "/api/users", scopes: [] } });

class Box {
  get value() { return "reached"; }
}

const seen: unknown[] = [];
class UserController extends Controller {
  store(ctx: { body: unknown }) {
    seen.push(ctx.body);
    return { ok: true };
  }
}

const json = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json", ...headers },
  body: typeof body === "string" ? body : JSON.stringify(body),
});

let errorLog: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  seen.length = 0;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  Facade.setFacadeApplication(undefined);
});

type Build = (r: any) => any;

const boot = (request: unknown, build: Build = (r) => r, controller: any = UserController, setup?: (container: Container) => void) => {
  const container = new Container({ deps: depsRegistry });
  const app = new Hono();
  container.instance(HTTP_APP, app);
  new RequestKernel(container).boot();
  new ResponseKernel(container).boot();
  setup?.(container);
  Route.api(appApi, (r) => [
    build(r).contract(users, controller, { endpoints: { store: (e: any) => e.request(request) } }),
  ]).mount(app);
  return app;
};

const send = async (app: Hono, body: unknown, headers: Record<string, string> = {}, path = "/api/users") => {
  const response = await app.request(path, json(body, headers));
  return { status: response.status, body: (await response.json()) as any };
};

const invalid = (errors: Record<string, string[]>) => ({ code: "VALIDATION_ERROR", message: "The given data was invalid.", errors });

const ok = { email: "ada@example.com" };

/** The logged error of a generic 500: the filter logs it once, with its cause. */
const logged = () => errorLog.mock.calls.flat().find((arg: unknown) => arg instanceof Error) as Error & { cause?: unknown };

/** A FormRequest with the given maps, typed loosely: the runtime is what is tested here. */
const formRequest = (parts: { messages?: unknown; asyncRules?: unknown }): typeof FormRequest => {
  class Mounted extends FormRequest {}
  for (const [name, value] of Object.entries(parts)) {
    Object.defineProperty(Mounted.prototype, name, { value, configurable: true, writable: true });
  }
  return Mounted;
};
const rules = (map: () => unknown) => formRequest({ asyncRules: map });
const messages = (map: () => unknown) => formRequest({ messages: map });

describe("asyncRules()", () => {
  it("runs one after the other in key order, reports every message and keeps the 422 shape", async () => {
    const order: string[] = [];
    const app = boot(rules(() => ({
      email: async () => { order.push("email start"); await new Promise((r) => setTimeout(r, 5)); order.push("email end"); return "taken"; },
      code: () => { order.push("code"); return "bad code"; },
      nickname: () => undefined,
    })));
    const { status, body } = await send(app, { ...ok, code: "abc", nickname: "ada" });
    expect(status).toBe(422);
    expect(body).toEqual(invalid({ email: ["taken"], code: ["bad code"] }));
    expect(order).toEqual(["email start", "email end", "code"]);
    expect(seen).toEqual([]);
  });

  it("gets the output value and the body the schema returned, which the handler gets too", async () => {
    const calls: Array<[unknown, unknown]> = [];
    const app = boot(rules(() => ({ age: (value: unknown, body: unknown) => { calls.push([value, body]); return undefined; } })));
    expect((await send(app, { ...ok, age: "42" })).status).toBe(200);
    expect(calls[0]![0]).toBe(42);
    expect(calls[0]![1]).toBe(seen[0]);
  });

  it("skips an absent path and a default fills it; null is a value", async () => {
    const values: unknown[] = [];
    const record = (value: unknown) => { values.push(value); return undefined; };
    const app = boot(rules(() => ({
      nickname: record,
      age: record,
      "items.0.qty": record,
      "items.1.qty": record,
      "meta.a": record,
    })));
    expect((await send(app, { ...ok, nickname: null, items: [{ name: "x" }] })).status).toBe(200);
    expect(values).toEqual([null, 1]);
  });

  it("never follows Object.prototype members as rule keys", async () => {
    const rule = vi.fn();
    const app = boot(rules(() => ({ ["__proto__"]: rule, constructor: rule, toString: rule, "meta.constructor": rule, "meta.__proto__": rule })));
    expect((await send(app, { ...ok, meta: {} })).status).toBe(200);
    expect(rule).not.toHaveBeenCalled();
  });

  it("follows an own key named like an Object.prototype member", async () => {
    const Loose = z.object({ email: z.string() }).catchall(z.string());
    const loose = defineContract()({ store: endpoint.post("/").body(Loose).response(z.unknown()) });
    const api = defineApi({ users: { contract: loose, path: "/api/users", scopes: [] } });
    const container = new Container({ deps: depsRegistry });
    const app = new Hono();
    container.instance(HTTP_APP, app);
    new RequestKernel(container).boot();
    new ResponseKernel(container).boot();
    const Keys = rules(() => ({ constructor: () => "c", toString: () => "t" }));
    Route.api(api, (r) => [r.contract(loose, UserController, { endpoints: { store: (e) => e.request(Keys as never) } })]).mount(app);
    const { status, body } = await send(app, { ...ok, constructor: "x", toString: "y" });
    expect(status).toBe(422);
    expect(body.errors).toEqual({ constructor: ["c"], toString: ["t"] });
  });

  it("scrubs a submitted value out of a rule's message, the raw and the output one", async () => {
    const app = boot(rules(() => ({
      email: (value: string) => `${value} is taken`,
      age: (value: number) => `age ${value} is odd`,
      code: () => "the code 00042 is wrong",
    })));
    const raw = await send(app, { email: "secret@example.com", age: "00042", code: "abcd" });
    expect(raw.body.errors).toEqual({ email: ["Invalid value"], age: ["age 42 is odd"], code: ["the code 00042 is wrong"] });
    const both = await send(app, { ...ok, code: "00042" });
    expect(both.body.errors.code).toEqual(["Invalid value"]);
  });

  it("scrubs a value the rule itself changes afterwards", async () => {
    const app = boot(rules(() => ({
      tags: (value: string[]) => { const first = value[0]; value.length = 0; return `${first} is not allowed`; },
    })));
    const { body } = await send(app, { ...ok, tags: ["forbidden"] });
    expect(body.errors).toEqual({ tags: ["Invalid value"] });
  });

  it("reads every value before the first rule runs", async () => {
    const app = boot(rules(() => ({
      nickname: (_: unknown, body: any) => { delete body.code; return undefined; },
      code: (value: string) => `${value} is taken`,
    })));
    expect((await send(app, { ...ok, nickname: "ada", code: "abcdef" })).body.errors).toEqual({ code: ["Invalid value"] });
  });

  it("keeps a message next to an array with more items than it searches as Invalid value", async () => {
    const app = boot(rules(() => ({ tags: () => "too many" })));
    expect((await send(app, { ...ok, tags: ["ab", "cd"] })).body.errors).toEqual({ tags: ["too many"] });
    expect((await send(app, { ...ok, tags: Array.from({ length: 60 }, () => "ab") })).body.errors).toEqual({ tags: ["Invalid value"] });
  });

  it("runs no rule when the schema of the query or the body refused the input", async () => {
    const rule = vi.fn();
    const app = boot(rules(() => ({ email: rule })));
    expect((await send(app, { email: "no" })).status).toBe(422);
    expect((await send(app, ok, {}, "/api/users?page=x")).status).toBe(422);
    expect(rule).not.toHaveBeenCalled();
  });

  it("does not wait for a promise the rule never awaits: the request passes", async () => {
    let done = false;
    const app = boot(rules(() => ({
      email: async () => { void new Promise((r) => setTimeout(r, 20)).then(() => { done = true; }); },
    })));
    expect((await send(app, ok)).status).toBe(200);
    expect(done).toBe(false);
  });

  it("runs the rules before the interceptors, a cache hit too", async () => {
    let calls = 0;
    let taken = false;
    const cache = new Map<string, unknown>();
    const cached = defineInterceptor(async <R>(_ctx: unknown, next: () => Promise<R>): Promise<R> => {
      if (cache.has("k")) return cache.get("k") as R;
      const value = await next();
      cache.set("k", value);
      return value;
    });
    const app = boot(rules(() => ({ email: () => { calls++; return taken ? "taken" : undefined; } })), (r) => r.interceptor(cached));
    expect((await send(app, ok)).status).toBe(200);
    expect((await send(app, ok)).status).toBe(200);
    taken = true;
    expect((await send(app, ok)).status).toBe(422);
    expect(calls).toBe(3);
    expect(seen).toHaveLength(1);
  });

  it.each([
    ["true", true, "boolean"],
    ["false", false, "boolean"],
    ["null", null, "null"],
    ["a number", 0, "number"],
    ["an array", ["x"], "array"],
    ["an object", { secret: "hidden" }, "object"],
    ["an Error", new Error("hidden"), "Error"],
    ["an Error of another realm", runInNewContext("new Error('hidden')"), "Error"],
    ["a String object", new String("hidden"), "object"],
  ])("answers 500 for a rule that returns %s, naming class, key and type only", async (_, value, type) => {
    const app = boot(rules(() => ({ email: async () => value })));
    const { status, body } = await send(app, ok);
    expect([status, body]).toEqual([500, { message: "Server Error" }]);
    expect(logged()).toBeInstanceOf(TypeError);
    expect(logged().message).toMatch(new RegExp(`Mounted.*"email".*got ${type}$`));
    expect(logged().message).not.toContain("hidden");
    expect(seen).toEqual([]);
  });

  const thrown: Array<[string, unknown]> = [
    ["an Error", new Error("boom")],
    ["a not-found exception", new NotFoundException()],
    ["a contract error", errors.notFound()],
    ["a validation error", errors.validation({ email: ["x"] })],
    ["an HTTPException", new HTTPException(404)],
    ["a Response", new Response("no", { status: 401 })],
    ["null", null],
    ["undefined", undefined],
    ["a string", "boom"],
  ];
  it.each(thrown)("answers 500 for %s thrown by a rule, by asyncRules() and by messages()", async (_, error) => {
    const sources = [
      rules(() => ({ email: () => { throw error; } })),
      rules(() => ({ email: async () => { throw error; } })),
      rules(() => ({ email: () => ({ then: (_: unknown, reject: (e: unknown) => void) => reject(error) }) })),
      rules(() => { throw error; }),
      messages(() => { throw error; }),
      class extends FormRequest {
        constructor() { super(); throw error; }
      },
    ];
    for (const source of sources) {
      errorLog.mockClear();
      const { status, body } = await send(boot(source), source === sources[4] ? { email: "no" } : ok);
      expect([status, body]).toEqual([500, { message: "Server Error" }]);
      expect(logged().cause).toBe(error);
      expect(logged().message).toContain("FormRequest ");
    }
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["a promise", Promise.resolve({})],
    ["a rejecting promise", "reject"],
    ["an array", []],
    ["a Map", new Map()],
    ["a class instance", new Box()],
    ["a string", "email"],
  ])("answers 500 when asyncRules() or messages() returns %s", async (_, value) => {
    const result = () => (value === "reject" ? Promise.reject(new Error("later")) : value);
    for (const [source, body] of [[rules(result), ok], [messages(result), { email: "no" }]] as const) {
      errorLog.mockClear();
      expect((await send(boot(source), body)).status).toBe(500);
      expect(logged()).toBeInstanceOf(TypeError);
      expect(logged().message).toMatch(/Mounted\.(asyncRules|messages)\(\) must return a plain object/);
    }
    expect(seen).toEqual([]);
  });

  it("takes a map of another realm", async () => {
    const app = boot(rules(() => runInNewContext("({ email: () => 'no' })")));
    expect((await send(app, ok)).body.errors).toEqual({ email: ["no"] });
  });

  it.each([
    ["a symbol key", { [Symbol("x")]: () => undefined }],
    ["a value that is no function", { email: "taken" }],
    ["an undefined value", { email: undefined }],
    ["a key with *", { "tags.*": () => undefined }],
    ["a getter that throws", Object.defineProperty({}, "email", { enumerable: true, get() { throw new Error("get"); } })],
  ])("answers 500 for %s in asyncRules()", async (_, map) => {
    expect((await send(boot(rules(() => map)), { ...ok, tags: ["ab"] })).status).toBe(500);
    expect(seen).toEqual([]);
  });

  it("reads a non-enumerable key as a rule", async () => {
    const map = Object.defineProperty({}, "email", { value: () => "hidden rule" });
    expect((await send(boot(rules(() => map)), ok)).body.errors).toEqual({ email: ["hidden rule"] });
  });

  it("answers 500 for a member that is no method, an undefined class field too", async () => {
    class Undefined extends FormRequest {
      constructor() { super(); Object.defineProperty(this, "asyncRules", { value: undefined }); }
    }
    expect((await send(boot(Undefined), ok)).status).toBe(500);
    expect((await send(boot(formRequest({ asyncRules: { email: () => undefined } })), ok)).status).toBe(500);
    expect((await send(boot(formRequest({ messages: null })), { email: "no" })).status).toBe(500);
    expect(seen).toEqual([]);
  });

  it("answers 500 for a value reached through a prototype or a getter, not a skip", async () => {
    const Wrapped = z.object({ box: z.string().transform(() => new Box()) });
    const wrapped = defineContract()({ store: endpoint.post("/").body(Wrapped).response(z.unknown()) });
    const api = defineApi({ users: { contract: wrapped, path: "/api/users", scopes: [] } });
    for (const key of ["box.value", "box.constructor"]) {
      const container = new Container({ deps: depsRegistry });
      const app = new Hono();
      container.instance(HTTP_APP, app);
      new RequestKernel(container).boot();
      new ResponseKernel(container).boot();
      const rule = vi.fn();
      const Through = rules(() => ({ [key]: rule }));
      Route.api(api, (r) => [r.contract(wrapped, UserController, { endpoints: { store: (e) => e.request(Through as never) } })]).mount(app);
      expect((await send(app, { box: "x" })).status).toBe(500);
      expect(rule).not.toHaveBeenCalled();
    }
  });
});

describe("messages()", () => {
  it("replaces every message at a path, the most specific key winning, arrays only for *", async () => {
    const app = boot(messages(() => ({
      email: "bad email",
      "tags.*": "bad tag",
      "tags.1": "bad second tag",
      "meta.*": "never a record key",
      "items.*.name": "name",
      "items.0.name": "first name",
    })));
    const { body } = await send(app, {
      email: "no",
      tags: ["a", "b", "ab", "c"],
      meta: { 0: "x", k: "y" },
      items: [{}, {}],
    });
    expect(body.errors).toEqual({
      email: ["bad email"],
      "tags.0": ["bad tag"],
      "tags.1": ["bad second tag"],
      "tags.3": ["bad tag"],
      "meta.0": [expect.not.stringContaining("never")],
      "meta.k": [expect.not.stringContaining("never")],
      "items.0.name": ["first name"],
      "items.1.name": ["name"],
    });
  });

  it("matches * for the array indices of a valibot schema", async () => {
    const Tags = v.object({ tags: v.array(v.pipe(v.string(), v.minLength(2))) });
    const tagged = defineContract()({ store: endpoint.post("/").body(Tags).response(z.unknown()) });
    const api = defineApi({ users: { contract: tagged, path: "/api/users", scopes: [] } });
    const container = new Container({ deps: depsRegistry });
    const app = new Hono();
    container.instance(HTTP_APP, app);
    new RequestKernel(container).boot();
    new ResponseKernel(container).boot();
    const Tag = messages(() => ({ "tags.*": "short" }));
    Route.api(api, (r) => [r.contract(tagged, UserController, { endpoints: { store: (e) => e.request(Tag as never) } })]).mount(app);
    expect((await send(app, { tags: ["a"] })).body.errors).toEqual({ "tags.0": ["short"] });
  });

  it("applies to the body only and scrubs a message that repeats the value", async () => {
    const app = boot(messages(() => ({ page: "never", email: "secret-value is not an email" })));
    const { body } = await send(app, { email: "secret-value" }, {}, "/api/users?page=x");
    expect(body.errors.email).toEqual(["Invalid value"]);
    expect(body.errors.page).not.toEqual(["never"]);
  });

  it("is called once per request and only when the body schema failed", async () => {
    const calls = vi.fn(() => ({ email: "bad" }));
    const app = boot(messages(calls));
    await send(app, ok);
    await send(app, ok, {}, "/api/users?page=x");
    expect(calls).not.toHaveBeenCalled();
    await send(app, { email: "no", code: "a" });
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it("ignores inherited names as keys unless they are own keys", async () => {
    const app = boot(messages(() => ({})));
    const { body } = await send(app, { email: "no", meta: { constructor: "x", toString: "y" } });
    expect(Object.keys(body.errors).sort()).toEqual(["email", "meta.constructor", "meta.toString"]);
    const own = boot(messages(() => ({ "meta.constructor": "c", "meta.toString": "t" })));
    expect((await send(own, { ...ok, meta: { constructor: "x", toString: "y" } })).body.errors)
      .toEqual({ "meta.constructor": ["c"], "meta.toString": ["t"] });
  });

  it.each([
    ["a number", () => 1],
    ["undefined", () => undefined],
    ["an array", () => []],
    ["a promise", () => Promise.reject(new Error("later"))],
  ])("answers 500 for %s as a message", async (_, value) => {
    const app = boot(messages(() => ({ code: value() })));
    expect((await send(app, { email: "no" })).status).toBe(500);
    expect(logged()).toBeInstanceOf(TypeError);
    expect(logged().message).toMatch(/Mounted\.messages\(\).*"code".*string/);
  });
});

describe("the class", () => {
  it("is resolved from the request's container for each request, with its dependencies", async () => {
    let made = 0;
    class Repository {
      taken(email: string) { return email === "taken@example.com"; }
    }
    class Store extends FormRequest {
      constructor(private readonly repository: Repository) { super(); made++; }
      asyncRules() {
        return { email: (value: string) => (this.repository.taken(value) ? "taken" : undefined) };
      }
    }
    const app = boot(Store, undefined, undefined, (container) => {
      container.bind(Store, () => new Store(container.make(Repository)));
    });
    expect((await send(app, ok)).status).toBe(200);
    expect((await send(app, { email: "taken@example.com" })).body.errors).toEqual({ email: ["taken"] });
    expect(made).toBe(2);
  });

  it("stays safe as a singleton with overlapping requests", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let waiting = 0;
    class Store extends FormRequest {
      asyncRules() {
        return {
          email: async (value: string) => {
            if (++waiting === 2) release();
            await gate;
            return value.startsWith("bad") ? "bad" : undefined;
          },
        };
      }
    }
    const app = boot(Store, undefined, undefined, (container) => { container.singleton(Store); });
    const [good, bad] = await Promise.all([send(app, ok), send(app, { email: "bad@example.com" })]);
    expect([good.status, bad.status]).toEqual([200, 422]);
  });

  it("gets the request's locale in overlapping requests", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let waiting = 0;
    class Store extends FormRequest {
      messages() { return { email: trans("messages.email" as never) }; }
      asyncRules() {
        return {
          email: async () => {
            if (++waiting === 2) release();
            await gate;
            return trans("messages.taken" as never) as string;
          },
        };
      }
    }
    const app = boot(Store, (r) => r.middleware(LocaleMiddleware), undefined, (container) => {
      container.scoped(Locale);
      container.instance(Translator, new Translator(
        { en: { messages: { taken: "taken", email: "bad email" } }, vi: { messages: { taken: "đã dùng", email: "email sai" } } },
        { locale: "en", fallbackLocale: "en" },
      ));
      Facade.setFacadeApplication(container);
    });
    const [en, vi_] = await Promise.all([send(app, ok, { "Accept-Language": "en" }), send(app, ok, { "Accept-Language": "vi" })]);
    expect([en.body.errors.email, vi_.body.errors.email]).toEqual([["taken"], ["đã dùng"]]);
    expect((await send(app, { email: "no" }, { "Accept-Language": "vi" })).body.errors.email).toEqual(["email sai"]);
  });

  it("refuses authorize and rules as class fields when the instance is made", async () => {
    for (const member of ["authorize", "rules"]) {
      errorLog.mockClear();
      class Field extends FormRequest {
        constructor() { super(); Object.defineProperty(this, member, { value: undefined, enumerable: true }); }
      }
      expect((await send(boot(Field), ok)).status).toBe(500);
      expect(logged().message).toContain(`declares ${member}()`);
    }
    expect(seen).toEqual([]);
  });

  it("answers 500 when the container gives no FormRequest", async () => {
    for (const value of [undefined, {}, Promise.resolve({})]) {
      class Store extends FormRequest {}
      const app = boot(Store, undefined, undefined, (container) => { container.bind(Store, () => value as never); });
      expect((await send(app, ok)).status).toBe(500);
    }
    expect(seen).toEqual([]);
  });

  it("is not resolved before the policies, and its rules run for no refused caller", async () => {
    const slot = Symbol.for("laratype.http.contractPolicies");
    delete (globalThis as Record<symbol, unknown>)[slot];
    const checks: ContractPolicyChecks = {
      async check() { return null; },
      async authorize() { throw errors.forbidden(); },
    };
    registerContractPolicies(checks);
    if (!contractAuth()) {
      registerContractAuth(() => defineMiddleware<{ user?: unknown }>(async (request, next) => {
        if (!request.header("Authorization")) throw errors.unauthorized();
        ContextApi.setUser({ id: 1 });
        return next({ user: { id: 1 } });
      }));
    }
    expect(contractPolicies()).toBeDefined();
    const guarded = defineContract()({
      update: endpoint.post("/:user").auth().authorize().body(Body).response(z.unknown()),
    });
    const api = defineApi({ users: { contract: guarded, path: "/api/users", scopes: [] } });
    let made = 0;
    const rule = vi.fn();
    class Store extends FormRequest {
      constructor() { super(); made++; }
      asyncRules() { return { email: rule }; }
    }
    class Guarded extends Controller {
      update() { return {}; }
    }
    class Policy {
      update() { return false; }
    }
    const container = new Container({ deps: depsRegistry });
    const app = new Hono();
    container.instance(HTTP_APP, app);
    new RequestKernel(container).boot();
    new ResponseKernel(container).boot();
    Route.api(api, (r) => [
      r.bind({ user: (id: string) => (id === "missing" ? null : { id }) })
        .contract(guarded, Guarded, { policy: Policy, endpoints: { update: (e) => e.request(Store as never) } }),
    ]).mount(app);
    const auth = { Authorization: "Bearer x" };
    expect((await send(app, ok, {}, "/api/users/1")).status).toBe(401);
    expect((await send(app, ok, auth, "/api/users/missing")).status).toBe(404);
    expect((await send(app, ok, auth, "/api/users/1")).status).toBe(403);
    expect([made, rule.mock.calls.length]).toEqual([0, 0]);
    delete (globalThis as Record<symbol, unknown>)[slot];
  });

  it("reads a deferred body of a raised body limit", async () => {
    const container = new Container({ deps: depsRegistry });
    const app = new Hono();
    container.instance(HTTP_APP, app);
    new RequestKernel(container).boot();
    new ResponseKernel(container).boot();
    const Store = rules(() => ({ code: (value: string) => `${value} is long` }));
    const routes = Route.api(appApi, (r) => [
      r.contract(users, UserController, { endpoints: { store: (e) => e.bodyLimit({ json: 3_000_000 }).request(Store as never) } }),
    ]);
    (globalThis as { __laratype_configs?: unknown }).__laratype_configs = { http: {} };
    routes.mount(app);
    const { status, body } = await send(app, { ...ok, code: "z".repeat(2_000_000) });
    delete (globalThis as { __laratype_configs?: unknown }).__laratype_configs;
    expect([status, body.errors]).toEqual([422, { code: ["Invalid value"] }]);
  });

  it("validates a multipart body with a file", async () => {
    const Upload = z.object({ title: z.string(), file: z.instanceof(File) });
    const upload = defineContract()({ store: endpoint.post("/").body(Upload).response(z.unknown()) });
    const api = defineApi({ users: { contract: upload, path: "/api/users", scopes: [] } });
    const container = new Container({ deps: depsRegistry });
    const app = new Hono();
    container.instance(HTTP_APP, app);
    new RequestKernel(container).boot();
    new ResponseKernel(container).boot();
    const Store = rules(() => ({ file: (file: File) => (file.size > 1 ? "too big" : undefined), title: () => undefined }));
    Route.api(api, (r) => [r.contract(upload, UserController, { endpoints: { store: (e) => e.request(Store as never) } })]).mount(app);
    const form = new FormData();
    form.set("title", "t");
    form.set("file", new File(["abc"], "a.txt"));
    const response = await app.request("/api/users", { method: "POST", body: form });
    expect([response.status, ((await response.json()) as any).errors]).toEqual([422, { file: ["too big"] }]);
  });

  it("leaves a 0.5 route as it was", async () => {
    class Old extends LaratypeRequest {
      rules() { return z.object({ email: z.string().email() }); }
    }
    class Users {
      store(request: Old) { return request.validated(); }
    }
    const container = new Container({ deps: depsRegistry });
    const app = new Hono();
    container.instance(HTTP_APP, app);
    new RequestKernel(container).boot();
    new ResponseKernel(container).boot();
    app.post("/old", RequestKernel.handle({ method: "post", path: "/old", request: Old, controller: [Users, "store"] }));
    expect((await send(app, ok, {}, "/old")).body).toEqual(ok);
    expect((await send(app, { email: "no" }, {}, "/old")).status).toBe(422);
  });
});

/** An app whose one endpoint has `body` as its body schema. */
const bootBody = (body: z.ZodType, request: unknown) => {
  const contract = defineContract()({ store: endpoint.post("/").body(body).response(z.unknown()) });
  const api = defineApi({ users: { contract, path: "/api/users", scopes: [] } });
  const container = new Container({ deps: depsRegistry });
  const app = new Hono();
  container.instance(HTTP_APP, app);
  new RequestKernel(container).boot();
  new ResponseKernel(container).boot();
  Route.api(api, (r) => [r.contract(contract, UserController, { endpoints: { store: (e: any) => e.request(request) } })]).mount(app);
  return app;
};

const failure = () => `${logged()?.message} | ${(logged()?.cause as Error | undefined)?.message}`;

describe("a rule path next to a body key that holds a dot", () => {
  const Dotted = z.object({
    "user.email": z.string().optional(),
    user: z.object({ email: z.string().optional() }).optional(),
    a: z.record(z.string(), z.unknown()).optional(),
  });

  it.each([
    ["the whole path", "user.email", { "user.email": "x" }],
    ["the whole path beside an object without the field", "user.email", { "user.email": "x", user: {} }],
    ["the last levels", "a.b.c", { a: { "b.c": 1 } }],
    ["the first levels", "a.b.c", { "a.b": 1 }],
  ])("is a 500, never a skip: %s", async (_, key, body) => {
    const rule = vi.fn();
    const schema = z.object({}).catchall(z.unknown());
    const app = bootBody(schema, rules(() => ({ [key]: rule })));
    expect((await send(app, body)).status).toBe(500);
    expect(rule).not.toHaveBeenCalled();
    expect(failure()).toContain(`FormRequest Mounted: the rule of "${key}" failed`);
  });

  it("runs the rule when the path has a value, and skips it when no key is joined", async () => {
    const rule = vi.fn();
    const app = bootBody(Dotted, rules(() => ({ "user.email": rule })));
    expect((await send(app, { "user.email": "x", user: { email: "y" } })).status).toBe(200);
    expect((await send(app, { user: {} })).status).toBe(200);
    expect(rule.mock.calls.map(([value]) => value)).toEqual(["y"]);
  });
});

describe("a rule path through a collection", () => {
  it.each(["tags.00", "tags.-1", "tags.-0", "tags.1e3", "items.01.qty", "items.0x.qty"])(
    "refuses %s, a number that is no array index",
    async (key) => {
      const rule = vi.fn();
      const app = boot(rules(() => ({ [key]: rule })));
      expect((await send(app, { ...ok, tags: ["ab", "cd"], items: [{ name: "x" }] })).status).toBe(500);
      expect(rule).not.toHaveBeenCalled();
      expect(failure()).toContain(`the rule of "${key}" failed`);
    },
  );

  it.each(["tags.length", "tags.constructor", "tags.map", "tags.__proto__", "tags.name", "tags.-a", "items.length.qty"])(
    "finds nothing at %s, as at any other name on an array",
    async (key) => {
      const rule = vi.fn();
      const app = boot(rules(() => ({ [key]: rule })));
      expect((await send(app, { ...ok, tags: ["ab", "cd"], items: [{ name: "x" }] })).status).toBe(200);
      expect(rule).not.toHaveBeenCalled();
    },
  );

  it("skips a member rule of a union when the body holds the array", async () => {
    const schema = z.object({ x: z.union([z.array(z.string()), z.object({ name: z.string() })]) });
    const rule = vi.fn();
    const app = bootBody(schema, rules(() => ({ "x.name": rule })));
    expect((await send(app, { x: ["a"] })).status).toBe(200);
    expect((await send(app, { x: { name: "b" } })).status).toBe(200);
    expect(rule.mock.calls.map(([value]) => value)).toEqual(["b"]);
  });

  it("runs on a canonical index and skips one past the end", async () => {
    const rule = vi.fn();
    const app = boot(rules(() => ({ "tags.0": rule, "tags.12": rule })));
    expect((await send(app, { ...ok, tags: ["ab"] })).status).toBe(200);
    expect(rule.mock.calls.map(([value]) => value)).toEqual(["ab"]);
  });

  it.each([
    ["a Map", () => new Map([["a", "x"]])],
    ["a Set", () => new Set(["x"])],
    ["a Map from another realm", () => runInNewContext("new Map()")],
  ])("is a 500 through %s, and a rule on the value itself runs", async (_, make) => {
    const schema = z.object({ picked: z.string().transform(() => make() as unknown) });
    const through = vi.fn();
    expect((await send(bootBody(schema, rules(() => ({ "picked.a": through }))), { picked: "x" })).status).toBe(500);
    expect(through).not.toHaveBeenCalled();
    const whole = vi.fn();
    expect((await send(bootBody(schema, rules(() => ({ picked: whole }))), { picked: "x" })).status).toBe(200);
    expect(whole).toHaveBeenCalledTimes(1);
  });
});

describe("the instance the container gives", () => {
  const Store = rules(() => ({ email: () => "taken" }));
  const bound = (make: () => unknown) =>
    boot(Store, undefined, undefined, (container) => { container.bind(Store, make as never); });

  it("may be a subclass of the mounted class", async () => {
    class Child extends Store {}
    expect((await send(bound(() => new Child()), ok)).body.errors).toEqual({ email: ["taken"] });
  });

  it.each([
    ["another FormRequest", () => new (rules(() => ({})))()],
    ["the bare base class", () => new FormRequest()],
    ["a promise of the class", () => Promise.resolve(new Store())],
    ["a rejecting promise", () => Promise.reject(new Error("late"))],
    ["an object with the brand", () => ({ [Symbol.for("laratype.validation.formRequest")]: true })],
    ["undefined", () => undefined],
    ["null", () => null],
  ])("is a 500 when it is %s", async (_, make) => {
    expect((await send(bound(make), ok)).status).toBe(500);
    expect(logged().message).toContain("the container gave no instance of Mounted");
    // An unhandled rejection would fail the run after the response
    await new Promise((r) => setTimeout(r, 10));
  });
});

describe("messages() for several issues at one path", () => {
  const Strong = z.string().min(8).regex(/^\d+$/);
  const schema = z.object({ code: Strong, codes: z.array(Strong).optional(), other: Strong.optional() });

  it("puts the message in the bag once, and keeps every message of a path without a key", async () => {
    const app = bootBody(schema, messages(() => ({ code: "Bad code.", "codes.*": "Bad code." })));
    const { status, body } = await send(app, { code: "ab", codes: ["ab", "cd"], other: "ab" });
    expect(status).toBe(422);
    expect(body.errors.code).toEqual(["Bad code."]);
    expect(body.errors["codes.0"]).toEqual(["Bad code."]);
    expect(body.errors["codes.1"]).toEqual(["Bad code."]);
    expect(body.errors.other).toHaveLength(2);
  });
});

describe("a map with several wrong values", () => {
  it.each(["asyncRules", "messages"])("handles every rejecting promise of %s() before the 500", async (method) => {
    const unhandled: unknown[] = [];
    const record = (reason: unknown) => { unhandled.push(reason); };
    process.on("unhandledRejection", record);
    try {
      const Store = formRequest({
        [method]: () => ({
          email: Promise.reject(new Error("first")),
          code: Promise.reject(new Error("second")),
          nickname: Promise.reject(new Error("third")),
        }),
      });
      expect((await send(boot(Store), method === "messages" ? { email: "no" } : ok)).status).toBe(500);
      await new Promise((r) => setTimeout(r, 10));
      expect(unhandled).toEqual([]);
      expect(logged().message).toContain('the value of "email"');
    } finally {
      process.off("unhandledRejection", record);
    }
  });
});

describe("a class with neither messages() nor asyncRules()", () => {
  class Empty extends FormRequest {}
  class Misspelled extends FormRequest {
    asyncRule() { return { email: () => "taken" }; }
  }

  it.each([["an empty class", Empty], ["a misspelled method", Misspelled]])("is a 500: %s", async (_, Store) => {
    expect((await send(boot(Store), ok)).status).toBe(500);
    expect(logged().message).toContain(`${Store.name} has neither messages() nor asyncRules()`);
    expect(seen).toEqual([]);
  });

  it.each([["messages", messages(() => ({}))], ["asyncRules", rules(() => ({}))]])(
    "is not one with %s() alone, even when it returns {}",
    async (_, Store) => {
      expect((await send(boot(Store), ok)).status).toBe(200);
    },
  );
});

describe("a rule on a path two union branches have", () => {
  const schema = z.object({ x: z.union([z.array(z.number()), z.record(z.string(), z.string())]) });

  it.each([["the array", { x: [42] }], ["the record", { x: { "0": "ab" } }]])("gets the value of %s", async (_, body) => {
    const Narrowing = rules(() => ({
      "x.0": (value: string | number) => (typeof value === "string" ? undefined : value > 0 ? undefined : "negative"),
    }));
    const response = await send(bootBody(schema, Narrowing), body);
    expect(response.status).toBe(200);
  });
});
