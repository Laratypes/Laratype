// H48 #382: the per-route body limit, the deferred request-step read, and the cached FormData walk
// (docs/v1/http.md › Default body limit › Per-route body limit).
import "reflect-metadata";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { HonoRequest } from "hono/request";
import { z } from "zod";
import { Container, depsRegistry, setConfigs } from "@laratype/core";
import { HTTP_APP, UnauthorizedException } from "@laratype/support";
import { defineApi, defineContract, endpoint } from "@laratype/contract";
import { BODY_LIMIT_DEFAULTS, enforceBodyLimit, formDataEstimate } from "../../src/request/bodyLimit";
import { bodyCacheOf } from "../../src/request/bodyCache";
import { Controller, Middleware, RequestKernel, ResponseKernel, Route, defineMiddleware } from "../../src/index";
import { contractAuth } from "../../src/routing/api/contractAuth";
import type { ApiRoutes, Ctx, EndpointRouteBuilder, Request as RequestSupport } from "../../src/index";

const events = vi.hoisted(() => ({ order: [] as string[] }));

vi.mock("../../src/request/bodyLimit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/request/bodyLimit")>();
  return {
    ...actual,
    hasCachedBody: (request: HonoRequest) => {
      events.order.push("cache-check");
      return actual.hasCachedBody(request);
    },
  };
});

const authSlot = Symbol.for("laratype.http.contractAuth");
const previousAuth = (globalThis as Record<symbol, unknown>)[authSlot];
const denyGuard = () => defineMiddleware<{ user?: unknown }>(async () => {
  throw new UnauthorizedException();
});
(globalThis as Record<symbol, unknown>)[authSlot] = denyGuard;
afterAll(() => {
  if (previousAuth === undefined) delete (globalThis as Record<symbol, unknown>)[authSlot];
  else (globalThis as Record<symbol, unknown>)[authSlot] = previousAuth;
});

const store = globalThis as { __laratype_configs?: unknown };

afterEach(() => {
  delete store.__laratype_configs;
  events.order.length = 0;
  vi.restoreAllMocks();
});

const quiet = () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  return vi.spyOn(console, "error").mockImplementation(() => {});
};

/** Creates the app and boots both kernels; `Route.api()` is evaluated before `boot()` loads the config. */
const newApp = (): Hono => {
  const container = new Container({ deps: depsRegistry });
  const app = new Hono();
  container.instance(HTTP_APP, app);
  new RequestKernel(container).boot();
  new ResponseKernel(container).boot();
  return app;
};

/** Boots in the real order: `Route.api()` already ran, then the config loads, then the routes mount. */
const boot = (routes: ApiRoutes, http?: unknown, install?: (app: Hono) => void): Hono => {
  if (http === undefined) setConfigs({});
  else setConfigs({ http });
  const app = newApp();
  install?.(app);
  routes.mount(app);
  return app;
};

const items = defineContract()({
  store: endpoint.post("/store").body(z.object({ name: z.string() })).response(z.object({ name: z.string() }), 201),
  form: endpoint.post("/form").response(z.unknown(), 201),
});
const itemsApi = defineApi({ items: { contract: items, path: "/api/items", scopes: [] } });

class Items extends Controller {
  store(ctx: Ctx<typeof items.store>) {
    return { name: ctx.body.name };
  }
  form() {
    return { ok: true };
  }
}

const guarded = defineContract()({
  store: endpoint.post("/store").auth().body(z.object({ name: z.string() })).response(z.unknown(), 201),
});
const guardedApi = defineApi({ guarded: { contract: guarded, path: "/api/guarded", scopes: [] } });

const json = (name: string, contentType = "application/json") => ({
  method: "POST",
  headers: { "Content-Type": contentType },
  body: JSON.stringify({ name }),
});

const urlencoded = (body: string) => ({
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body,
});

const expect413 = async (response: Response): Promise<void> => {
  expect(response.status).toBe(413);
  expect(await response.text()).toBe("Payload Too Large");
};

describe("per-route body limit: resolution and RouteEntry (H48 #382)", () => {
  it("resolves endpoint over contract over app per kind and exposes RouteEntry.bodyLimit", async () => {
    quiet();
    class Noop extends Middleware {}
    const routes = Route.api(itemsApi, (r) => [
      r.contract(items, Items, {
        bodyLimit: { json: 400, form: 250 },
        endpoints: {
          store: (er: EndpointRouteBuilder) => er.bodyLimit({ json: 500 }).middleware(Noop).withoutMiddleware(Noop),
          form: (er: EndpointRouteBuilder) => er.middleware(Noop).bodyLimit({ multipart: 350 }),
        },
      }),
    ]);
    const app = boot(routes, { bodyLimit: { json: 100, form: 200, multipart: 300 } });
    const storeRoute = routes.routes.find((route) => route.name === "items.store")!;
    const formRoute = routes.routes.find((route) => route.name === "items.form")!;
    expect(storeRoute.bodyLimit).toEqual({ json: 500, form: 250, multipart: 300 });
    expect(formRoute.bodyLimit).toEqual({ json: 400, form: 250, multipart: 350 });
    expect(Object.isFrozen(storeRoute.bodyLimit)).toBe(true);
    expect(storeRoute.middleware).toEqual([]);
    expect(formRoute.middleware).toEqual([Noop]);
    // The endpoint value wins the kind it sets; the contract value keeps the others (endpoint overrides per kind)
    await expect413(await app.request("/api/items/store", json("a".repeat(600))));
  });

  it("omits RouteEntry.bodyLimit when every declared value equals the app value", () => {
    quiet();
    const routes = Route.api(itemsApi, (r) => [r.contract(items, Items, { bodyLimit: { json: 100 } })]);
    boot(routes, { bodyLimit: { json: 100 } });
    for (const route of routes.routes) expect(Object.hasOwn(route, "bodyLimit")).toBe(false);
    // A second kind that differs makes the map present, including the kind equal to the app value
    const mixed = Route.api(itemsApi, (r) => [r.contract(items, Items, { bodyLimit: { json: 100, form: 50 } })]);
    boot(mixed, { bodyLimit: { json: 100 } });
    expect(mixed.routes[0]!.bodyLimit).toEqual({ json: 100, form: 50, multipart: BODY_LIMIT_DEFAULTS.multipart });
  });

  it("keeps false in the resolved map for an app-disabled kind the route does not set", () => {
    quiet();
    const routes = Route.api(itemsApi, (r) => [r.contract(items, Items, { bodyLimit: { form: 50 } })]);
    const app = boot(routes, { bodyLimit: { json: false } });
    expect(routes.routes[0]!.bodyLimit).toEqual({
      json: false,
      form: 50,
      multipart: BODY_LIMIT_DEFAULTS.multipart,
    });
  });

  it("allows an empty bodyLimit map and changes nothing", () => {
    quiet();
    const routes = Route.api(itemsApi, (r) => [
      r.contract(items, Items, { bodyLimit: {}, endpoints: { store: (er) => er.bodyLimit({}) } }),
    ]);
    boot(routes);
    for (const route of routes.routes) expect(Object.hasOwn(route, "bodyLimit")).toBe(false);
  });

  it("copies and freezes the maps at r.contract()/r.bodyLimit(): later mutation changes nothing", () => {
    quiet();
    const contractLimit = { json: 400 };
    const endpointLimit = { json: 500 };
    const routes = Route.api(itemsApi, (r) => {
      const item = r.contract(items, Items, {
        bodyLimit: contractLimit,
        endpoints: {
          store: (er) => {
            const built = er.bodyLimit(endpointLimit);
            endpointLimit.json = 1;
            return built;
          },
        },
      });
      contractLimit.json = 1;
      return [item];
    });
    boot(routes, { bodyLimit: { json: 100 } });
    expect(routes.routes.find((route) => route.name === "items.store")!.bodyLimit).toEqual({
      json: 500,
      form: BODY_LIMIT_DEFAULTS.form,
      multipart: BODY_LIMIT_DEFAULTS.multipart,
    });
  });
});

describe("per-route body limit: the early or deferred read stage (H48 #382)", () => {
  it("reads a lowered kind at the route cap before middleware, and a raised route accepts a body above the app cap under its cap", async () => {
    quiet();
    let calls = 0;
    class OrderController extends Controller {
      store(ctx: Ctx<typeof items.store>) {
        calls += 1;
        return { name: ctx.body.name };
      }
      form() {
        return { ok: true };
      }
    }
    const routes = Route.api(itemsApi, (r) => [
      r.middleware(
        defineMiddleware(function first(_request, next) {
          events.order.push("middleware-1");
          return next();
        }),
        defineMiddleware(function second(_request, next) {
          events.order.push("middleware-2");
          return next();
        }),
      ).contract(items, OrderController, { bodyLimit: { json: 4096 } }),
    ]);
    const app = boot(routes, { bodyLimit: { json: 128 } });
    const response = await app.request("/api/items/store", json("a".repeat(400)));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ name: "a".repeat(400) });
    expect(calls).toBe(1);
    // The cache check is the first thing the request step does, after every route middleware
    expect(events.order).toEqual(["middleware-1", "middleware-2", "cache-check"]);
    // Over the raised route cap is still the framework 413, before the handler
    calls = 0;
    events.order.length = 0;
    await expect413(await app.request("/api/items/store", json("a".repeat(4097))));
    expect(calls).toBe(0);
  });

  it("a raised route refuses an unauthenticated client with 401 and never parses the body", async () => {
    quiet();
    let called = 0;
    class GuardedController extends Controller {
      store() {
        called += 1;
        return { ok: true };
      }
    }
    const routes = Route.api(guardedApi, (r) => [
      r.contract(guarded, GuardedController, { bodyLimit: { json: 4096 } }),
    ]);
    const app = boot(routes, { bodyLimit: { json: 128 } });
    expect(contractAuth()).toBe(denyGuard);
    const parse = vi.spyOn(JSON, "parse");
    const response = await app.request("/api/guarded/store", json("a".repeat(400)));
    expect(response.status).toBe(401);
    expect(called).toBe(0);
    expect(parse).not.toHaveBeenCalled();
    // The request step never ran, so the cache check never ran either
    expect(events.order).toEqual([]);
  });

  it("a raised route's middleware sees no pre-parsed body", async () => {
    quiet();
    let seen: Record<string, unknown> | undefined;
    const capture = defineMiddleware(function capture(request, next) {
      seen = request.all();
      return next();
    });
    const routes = Route.api(itemsApi, (r) => [
      r.middleware(capture).contract(items, Items, { bodyLimit: { json: 4096 } }),
    ]);
    const app = boot(routes, { bodyLimit: { json: 128 } });
    const response = await app.request("/api/items/store", json("ada"));
    expect(response.status).toBe(201);
    expect(seen).not.toHaveProperty("name");
    expect(await response.json()).toEqual({ name: "ada" });
  });

  it("a raised route whose middleware calls request.all() on a body above the app cap answers 413", async () => {
    quiet();
    let called = 0;
    class ReadsAll extends Middleware {
      handle(request: RequestSupport, _res: Response, next: (request: RequestSupport) => Promise<unknown>) {
        request.all();
        return next(request);
      }
    }
    class Counted extends Controller {
      store() {
        called += 1;
        return { ok: true };
      }
      form() {
        return { ok: true };
      }
    }
    const routes = Route.api(itemsApi, (r) => [
      r.middleware(ReadsAll).contract(items, Counted, { bodyLimit: { json: 4096 } }),
    ]);
    const app = boot(routes, { bodyLimit: { json: 128 } });
    await expect413(await app.request("/api/items/store", json("a".repeat(400))));
    expect(called).toBe(0);
  });

  it("a mixed route with a lowered kind read before the request step answers 413 at the route's lower cap", async () => {
    quiet();
    let called = 0;
    class ReadsAll extends Middleware {
      handle(request: RequestSupport, _res: Response, next: (request: RequestSupport) => Promise<unknown>) {
        request.all();
        return next(request);
      }
    }
    class Counted extends Controller {
      store() {
        called += 1;
        return { ok: true };
      }
      form() {
        called += 1;
        return { ok: true };
      }
    }
    const routes = Route.api(itemsApi, (r) => [
      r.middleware(ReadsAll).contract(items, Counted, { bodyLimit: { json: 4096, form: 100 } }),
    ]);
    const app = boot(routes, { bodyLimit: { form: 1024, json: 128 } });
    // 500 bytes: above the route's form cap (100) and under the app's (1024); the middleware read is measured at 100
    await expect413(await app.request("/api/items/form", urlencoded(`name=${"a".repeat(500)}`)));
    expect(called).toBe(0);
    // Even without a middleware read, the request-step own read uses the route cap as it is: its form cap is 100
    const routes2 = Route.api(itemsApi, (r) => [
      r.contract(items, Counted, { bodyLimit: { json: 4096, form: 100 } }),
    ]);
    const app2 = boot(routes2, { bodyLimit: { form: 1024, json: 128 } });
    await expect413(await app2.request("/api/items/form", urlencoded(`name=${"a".repeat(500)}`)));
  });

  it("an app-wide bodyLimit: false still applies a route value, with an early read under the route cap", async () => {
    quiet();
    let seen: Record<string, unknown> | undefined;
    class CaptureAll extends Middleware {
      handle(request: RequestSupport, _res: Response, next: (request: RequestSupport) => Promise<unknown>) {
        seen = request.all();
        return next(request);
      }
    }
    const routes = Route.api(itemsApi, (r) => [
      r.middleware(CaptureAll).contract(items, Items, { bodyLimit: { json: 64 } }),
    ]);
    const app = boot(routes, { bodyLimit: false });
    const under = await app.request("/api/items/store", json("a".repeat(20)));
    expect(under.status).toBe(201);
    // The early read parsed the body before middleware, so request.all() already has it
    expect(seen).toMatchObject({ name: "a".repeat(20) });
    await expect413(await app.request("/api/items/store", json("a".repeat(200))));
  });

  it("a lowering-only route keeps the early read and answers 413 above its cap", async () => {
    quiet();
    const ran: number[] = [];
    class CaptureAll extends Middleware {
      handle(request: RequestSupport, _res: Response, next: (request: RequestSupport) => Promise<unknown>) {
        ran.push(1);
        expect(request.all()).toHaveProperty("name");
        return next(request);
      }
    }
    const routes = Route.api(itemsApi, (r) => [
      r.middleware(CaptureAll).contract(items, Items, { bodyLimit: { json: 128 } }),
    ]);
    const app = boot(routes, { bodyLimit: { json: 1024 } });
    expect((await app.request("/api/items/store", json("a".repeat(50)))).status).toBe(201);
    await expect413(await app.request("/api/items/store", json("a".repeat(200))));
    // The early read refused the over-cap body before the route middleware ran
    expect(ran).toHaveLength(1);
  });

  it("a body cached by an earlier Hono reader before the request step is measured against the smaller cap", async () => {
    quiet();
    const routes = Route.api(itemsApi, (r) => [
      r.contract(items, Items, { bodyLimit: { json: 4096 } }),
    ]);
    const app = boot(routes, { bodyLimit: { json: 128 } }, (app) => {
      app.use(async (c, next) => {
        await c.req.text();
        await next();
      });
    });
    // Above the app cap (128) and under the raised route cap (4096): the cache check at the request step applies min
    await expect413(await app.request("/api/items/store", json("a".repeat(400))));
    // Under the app cap the cached body is served and parsed normally
    expect(await (await app.request("/api/items/store", json("ada"))).json()).toEqual({ name: "ada" });
  });

  it("a cached FormData on a raised route is walked against the smaller of the route's and the app's form cap", async () => {
    quiet();
    const routes = Route.api(itemsApi, (r) => [
      r.contract(items, Items, { bodyLimit: { json: 4096, form: 1000 } }),
    ]);
    const app = boot(routes, { bodyLimit: { form: 10, json: 128 } }, (app) => {
      app.use(async (c, next) => {
        await c.req.formData();
        await next();
      });
    });
    // Estimate is name(4) + value(20) = 24: above the app's 10 though under the route's 1000
    await expect413(await app.request("/api/items/form", urlencoded(`name=${"a".repeat(20)}`)));
    // Estimate 4 + 1 = 5: under the app cap
    expect((await app.request("/api/items/form", urlencoded("name=a"))).status).toBe(201);
  });

  it("moves the Content-Type 400s with the deferred read", async () => {
    quiet();
    let called = 0;
    class Counted extends Controller {
      store() {
        called += 1;
        return { ok: true };
      }
      form() {
        return { ok: true };
      }
    }
    const routes = Route.api(itemsApi, (r) => [
      r.contract(items, Counted, { bodyLimit: { json: 4096 } }),
    ]);
    const app = boot(routes, { bodyLimit: { json: 128 } });
    const response = await app.request("/api/items/store", json("ada", "application/json, text/plain"));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ message: "Invalid Content-Type header: more than one media type." });
    expect(called).toBe(0);
    // A middleware readBody (request.all()) validates Content-Type too: the 400 applies to the middleware path as well
    class ReadsAll extends Middleware {
      handle(request: RequestSupport, _res: Response, next: (request: RequestSupport) => Promise<unknown>) {
        request.all();
        return next(request);
      }
    }
    const routes2 = Route.api(itemsApi, (r) => [
      r.middleware(ReadsAll).contract(items, Counted, { bodyLimit: { json: 4096 } }),
    ]);
    const app2 = boot(routes2, { bodyLimit: { json: 128 } });
    const bad = await app2.request("/api/items/store", json("ada", "application/json, text/plain"));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ message: "Invalid Content-Type header: more than one media type." });
  });
});

describe("per-route body limit: boot refusals (H48 #382)", () => {
  const contractApi = (options: unknown) => () =>
    Route.api(itemsApi, ((r: any) => [r.contract(items, Items, options)]) as never);
  const endpointApi = (limit: unknown) => () =>
    Route.api(itemsApi, ((r: any) => [
      r.contract(items, Items, { endpoints: { store: (er: any) => er.bodyLimit(limit) } }),
    ]) as never);
  const endpointNoArg = () => () =>
    Route.api(itemsApi, ((r: any) => [
      r.contract(items, Items, { endpoints: { store: (er: any) => er.bodyLimit() } }),
    ]) as never);
  const endpointTwice = () => () =>
    Route.api(itemsApi, ((r: any) => [
      r.contract(items, Items, {
        endpoints: { store: (er: any) => er.bodyLimit({ json: 100 }).middleware(Middleware).bodyLimit({ json: 100 }) },
      }),
    ]) as never);

  it("refuses every bad contract-level bodyLimit value at boot", () => {
    quiet();
    const plain = 'contract "items": { bodyLimit } must be a plain object of { json?, form?, multipart? } byte caps';
    for (const bad of [1024, false, null, "1024", [], true]) {
      expect(contractApi({ bodyLimit: bad })).toThrow(plain);
    }
    class MapClass {
      json = 1024;
    }
    expect(contractApi({ bodyLimit: new MapClass() })).toThrow(
      'contract "items": { bodyLimit } must have Object.prototype or null as its prototype, not a class instance or an Object.create(base) object',
    );
    const badValues: Array<[unknown, string]> = [
      [Number.NaN, "NaN"],
      [Number.POSITIVE_INFINITY, "Infinity"],
      [Number.NEGATIVE_INFINITY, "-Infinity"],
      [0, "0"],
      [-1, "-1"],
      [1.5, "1.5"],
      [false, "false"],
      [undefined, "undefined"],
      ["1024", "1024"],
      [null, "null"],
    ];
    for (const [value, shown] of badValues) {
      expect(contractApi({ bodyLimit: { json: value } })).toThrow(
        `contract "items": { bodyLimit }.json must be a finite positive safe integer, got ${shown}`,
      );
    }
    // Unknown keys, including a huge or odd key, and a __proto__ own key
    expect(contractApi({ bodyLimit: { max: 10 } })).toThrow(
      'contract "items": { bodyLimit } has an unknown key "max" (keys: json, form, multipart)',
    );
    expect(contractApi({ bodyLimit: { length: 1e9 } })).toThrow(
      'contract "items": { bodyLimit } has an unknown key "length" (keys: json, form, multipart)',
    );
    expect(contractApi({ bodyLimit: JSON.parse('{"__proto__": 10}') })).toThrow(
      'contract "items": { bodyLimit } has an unknown key "__proto__" (keys: json, form, multipart)',
    );
    expect(contractApi({ bodyLimit: Object.defineProperty({}, "max", { value: 10 }) })).toThrow(
      'contract "items": { bodyLimit } has an unknown key "max" (keys: json, form, multipart)',
    );
    const longKey = "\u0000" + "x".repeat(2048) + "\ud800";
    expect(contractApi({ bodyLimit: { [longKey]: 10 } })).toThrow(/has an unknown key/);
    // An inherited key on Object.prototype is refused, not dropped
    Object.defineProperty(Object.prototype, "pollutedLimit", { value: 10, enumerable: true, configurable: true, writable: true });
    try {
      // A null-prototype options map keeps the pollution out of the options themselves, so the bodyLimit map sees it
      const options = Object.assign(Object.create(null), { bodyLimit: {} });
      expect(contractApi(options)).toThrow(
        'contract "items": { bodyLimit }.pollutedLimit is inherited: contract "items": { bodyLimit } must have own keys only',
      );
    } finally {
      delete (Object.prototype as { pollutedLimit?: unknown }).pollutedLimit;
    }
    // A null-prototype map is plain and accepted, and a contract option bodyLimit: undefined is allowed as absent
    const bare = Object.assign(Object.create(null), { json: 10 });
    expect(contractApi({ bodyLimit: bare })).not.toThrow();
    expect(contractApi({ bodyLimit: undefined })).not.toThrow();
  });

  it("refuses every bad endpoint-level r.bodyLimit() value at boot", () => {
    quiet();
    const plain = "items.store: endpoints.store r.bodyLimit() must be a plain object of { json?, form?, multipart? } byte caps";
    for (const bad of [1024, false, null, "1024", [], undefined]) {
      expect(endpointApi(bad)).toThrow(plain);
    }
    expect(endpointNoArg()).toThrow(plain);
    for (const [value, shown] of [
      [Number.NaN, "NaN"],
      [Number.POSITIVE_INFINITY, "Infinity"],
      [0, "0"],
      [-5, "-5"],
      [2.5, "2.5"],
      [false, "false"],
      ["1", "1"],
    ] as const) {
      expect(endpointApi({ multipart: value })).toThrow(
        `items.store: endpoints.store r.bodyLimit().multipart must be a finite positive safe integer, got ${shown}`,
      );
    }
    expect(endpointApi({ nope: 10 })).toThrow(
      'items.store: endpoints.store r.bodyLimit() has an unknown key "nope" (keys: json, form, multipart)',
    );
  });

  it("refuses two r.bodyLimit() calls on one endpoint callback, even with equal values", () => {
    quiet();
    expect(endpointTwice()).toThrow(
      "items.store: endpoints.store called r.bodyLimit() twice: merge them into one call",
    );
  });

  it("a second r.contract() for the same contract keeps the existing mounted-twice refusal", () => {
    quiet();
    expect(() =>
      Route.api(itemsApi, (r) => [
        r.contract(items, Items, { bodyLimit: { json: 100 } }),
        r.contract(items, Items, { bodyLimit: { json: 200 } }),
      ]),
    ).toThrow('contract "items" is mounted twice');
  });

  it("mounting a route with a declared body limit before the config is loaded fails loudly", () => {
    quiet();
    const routes = Route.api(itemsApi, (r) => [r.contract(items, Items, { bodyLimit: { json: 100 } })]);
    const app = newApp();
    expect(() => routes.mount(app)).toThrow("ran before the configs were loaded");
  });
});

describe("per-route body limit: resolution happens at mount after the config loads (H48 #382)", () => {
  it("an app json cap above the built-in default keeps a route value equal to the built-in default as a lowering", async () => {
    quiet();
    const routes = Route.api(itemsApi, (r) => [r.contract(items, Items, { bodyLimit: { json: BODY_LIMIT_DEFAULTS.json } })]);
    const app = boot(routes, { bodyLimit: { json: 5_000_000 } });
    expect(routes.routes[0]!.bodyLimit).toEqual({
      json: BODY_LIMIT_DEFAULTS.json,
      form: BODY_LIMIT_DEFAULTS.form,
      multipart: BODY_LIMIT_DEFAULTS.multipart,
    });
    await expect413(await app.request("/api/items/store", json("a".repeat(BODY_LIMIT_DEFAULTS.json))));
    expect((await app.request("/api/items/store", json("ada"))).status).toBe(201);
  });

  it("app bodyLimit: false plus a route value early-reads under the route cap", async () => {
    quiet();
    const routes = Route.api(itemsApi, (r) => [r.contract(items, Items, { bodyLimit: { json: BODY_LIMIT_DEFAULTS.json } })]);
    const app = boot(routes, { bodyLimit: false });
    expect(routes.routes[0]!.bodyLimit).toEqual({
      json: BODY_LIMIT_DEFAULTS.json,
      form: false,
      multipart: false,
    });
    await expect413(await app.request("/api/items/store", json("a".repeat(BODY_LIMIT_DEFAULTS.json))));
    expect((await app.request("/api/items/store", json("ada"))).status).toBe(201);
  });

  it("an app json cap below the default applies to the kind the route does not set", async () => {
    quiet();
    const routes = Route.api(itemsApi, (r) => [r.contract(items, Items, { bodyLimit: { form: 50 } })]);
    const app = boot(routes, { bodyLimit: { json: 100_000 } });
    expect(routes.routes[0]!.bodyLimit).toEqual({
      json: 100_000,
      form: 50,
      multipart: BODY_LIMIT_DEFAULTS.multipart,
    });
    await expect413(await app.request("/api/items/store", json("a".repeat(100_000))));
    await expect413(await app.request("/api/items/form", urlencoded(`name=${"a".repeat(50)}`)));
    expect((await app.request("/api/items/form", urlencoded("name=a"))).status).toBe(201);
  });

  it("an app multipart cap above the default applies to the kind the route does not set", async () => {
    quiet();
    const routes = Route.api(itemsApi, (r) => [r.contract(items, Items, { bodyLimit: { form: 50 } })]);
    const app = boot(routes, { bodyLimit: { multipart: 50_000_000 } });
    expect(routes.routes[0]!.bodyLimit).toEqual({
      json: BODY_LIMIT_DEFAULTS.json,
      form: 50,
      multipart: 50_000_000,
    });
    const body = `--x\r\nContent-Disposition: form-data; name="data"\r\n\r\n${"a".repeat(BODY_LIMIT_DEFAULTS.multipart)}\r\n--x--\r\n`;
    const response = await app.request("/api/items/form", {
      method: "POST",
      headers: { "Content-Type": "multipart/form-data; boundary=x" },
      body,
    });
    expect(response.status).toBe(201);
  });
});

describe("the cached FormData walk (H48 #382)", () => {
  it("stops early on a huge entry count (at most cap + 2 entries)", () => {
    const original = FormData.prototype.entries;
    let nextCalls = 0;
    FormData.prototype.entries = function* () {
      for (let index = 0; index < 1_000_000; index++) {
        nextCalls += 1;
        yield ["", ""] as [string, FormDataEntryValue];
      }
    };
    try {
      const estimate = formDataEstimate(new FormData(), 5);
      expect(estimate).toBeGreaterThan(5);
      expect(nextCalls).toBe(7);
    } finally {
      FormData.prototype.entries = original;
    }
  });

  it("measures a __proto__ field name as data without polluting any prototype", () => {
    const data = new FormData();
    data.append("__proto__", "secret");
    expect(formDataEstimate(data, 1_000)).toBe("__proto__".length + "secret".length);
    expect(({} as Record<string, unknown>).secret).toBeUndefined();
    expect((Object.prototype as Record<string, unknown>).secret).toBeUndefined();
  });

  it("does not measure a Proxy or a non-FormData value", async () => {
    expect(formDataEstimate(new Proxy(new FormData(), {}), 1)).toBeUndefined();
    expect(formDataEstimate({ entries: () => [["a", "b"]] }, 1)).toBeUndefined();
    expect(formDataEstimate({ length: 1e9 }, 1)).toBeUndefined();
    expect(formDataEstimate("name=a", 1)).toBeUndefined();
    expect(formDataEstimate(null, 1)).toBeUndefined();
    expect(formDataEstimate(undefined, 1)).toBeUndefined();
    expect(formDataEstimate(42, 1)).toBeUndefined();
    // A cached non-FormData value is not measured by the limit either: no 413, whatever a fake entries() yields
    setConfigs({ http: { bodyLimit: { form: 1 } } });
    const request = new HonoRequest(
      new Request("http://localhost/x", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "name=a",
      }),
    );
    bodyCacheOf(request).formData = Promise.resolve({
      entries: () => [["name", "a".repeat(1_000)]],
    } as unknown as FormData);
    await expect(enforceBodyLimit(request)).resolves.toBeUndefined();
    delete store.__laratype_configs;
  });

  it("counts UTF-16 code units as the documented lower bound of UTF-8 bytes", () => {
    const data = new FormData();
    // "é" is 1 code unit (2 UTF-8 bytes); "😀" is 2 code units (4 UTF-8 bytes): the estimate is 1 + 2 = 3
    data.append("é", "😀");
    expect(formDataEstimate(data, 2)).toBe(3);
    expect(formDataEstimate(data, 3)).toBe(3);
    // A lone surrogate and a control character are each one code unit
    const odd = new FormData();
    odd.append("\ud800", "\u0000");
    expect(formDataEstimate(odd, 100)).toBe(2);
    // A very long string is measured by length and stopped once the cap is passed
    const long = new FormData();
    long.append("a", "b".repeat(100_000));
    expect(formDataEstimate(long, 100)).toBe(100_001);
  });

  it("adds field names, string and File sizes, and one separator per entry after the first", () => {
    const data = new FormData();
    data.append("file", new File(["abc"], "f.txt"));
    data.append("a", "bc");
    // file: name 4 + File size 3 = 7; second entry: separator 1 + name 1 + value 2 = 4; total 11
    expect(formDataEstimate(data, 100)).toBe(11);
    expect(formDataEstimate(data, 10)).toBe(11);
  });

  it("does not walk a FormData when the kind has no numeric cap", async () => {
    setConfigs({ http: { bodyLimit: { form: false } } });
    const entries = vi.fn(() => [["name", "value"]] as const);
    const request = new HonoRequest(
      new Request("http://localhost/x", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "name=value",
      }),
    );
    bodyCacheOf(request).formData = Promise.resolve({ entries } as unknown as FormData);
    await expect(enforceBodyLimit(request)).resolves.toBeUndefined();
    expect(entries).not.toHaveBeenCalled();
    delete store.__laratype_configs;
  });
});
