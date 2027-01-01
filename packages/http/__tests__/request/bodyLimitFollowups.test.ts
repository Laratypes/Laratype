// H48 #382: the body limit follow-ups (docs/v1/http.md › Default body limit and › Per-route body limit).
import "reflect-metadata";
import vm from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { z } from "zod";
import { Container, depsRegistry, setConfigs } from "@laratype/core";
import { HTTP_APP } from "@laratype/support";
import { defineApi, defineContract, endpoint } from "@laratype/contract";
import { formDataEstimate } from "../../src/request/bodyLimit";
import { Controller, RequestKernel, ResponseKernel, Route, defineMiddleware } from "../../src/index";
import type { Ctx, Request as RequestSupport } from "../../src/index";

const store = globalThis as { __laratype_configs?: unknown };

afterEach(() => {
  delete store.__laratype_configs;
  vi.restoreAllMocks();
});

const quiet = () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
};

const items = defineContract()({
  store: endpoint.post("/store").body(z.object({ name: z.string() })).response(z.object({ name: z.string() }), 201),
});
const itemsApi = defineApi({ items: { contract: items, path: "/api/items", scopes: [] } });

class Items extends Controller {
  store(ctx: Ctx<typeof items.store>) {
    return { name: ctx.body.name };
  }
}

type Before = Parameters<typeof defineMiddleware>[0];

const boot = (app: { json: number }, route: number | undefined, ...middleware: Before[]): Hono =>
  serve(new Hono(), app, route, ...middleware);

const serve = (hono: Hono, app: Record<string, number>, route: number | undefined, ...middleware: Before[]): Hono => {
  setConfigs({ http: { bodyLimit: app } });
  const container = new Container({ deps: depsRegistry });
  container.instance(HTTP_APP, hono);
  new RequestKernel(container).boot();
  new ResponseKernel(container).boot();
  const options = route === undefined ? undefined : { bodyLimit: { json: route } };
  Route.api(itemsApi, (r) => [
    middleware.length
      ? r.middleware(...middleware.map((handle) => defineMiddleware(handle as never))).contract(items, Items, options)
      : r.contract(items, Items, options),
  ]).mount(hono);
  return hono;
};

const post = (app: Hono, size: number) =>
  app.request("/api/items/store", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "a".repeat(size) }),
  });

const readers = {
  "before next()": async (request: RequestSupport, next: () => Promise<unknown>) => {
    request.all();
    return next();
  },
  "right after next(), without await": async (request: RequestSupport, next: () => Promise<unknown>) => {
    const rest = next();
    request.all();
    return rest;
  },
  "after await next()": async (request: RequestSupport, next: () => Promise<unknown>) => {
    const answer = await next();
    expect((request.all() as { name: string }).name).toMatch(/^a+$/);
    return answer;
  },
} as const;

type When = keyof typeof readers;

describe("one body read per request (H48 #382)", () => {
  it.each([
    ["before next()", 413],
    ["right after next(), without await", 201],
    ["after await next()", 201],
  ] as const)("a raised route with a read %s answers a body between the caps with %i", async (when: When, status) => {
    quiet();
    const app = boot({ json: 128 }, 4096, readers[when] as never);
    expect((await post(app, 400)).status).toBe(status);
  });

  it.each(Object.keys(readers) as When[])("a raised route with a read %s accepts a body under the app cap", async (when) => {
    quiet();
    const app = boot({ json: 128 }, 4096, readers[when] as never);
    expect((await post(app, 20)).status).toBe(201);
  });

  it.each(Object.keys(readers) as When[])("a raised route with a read %s refuses a body over its cap", async (when) => {
    quiet();
    const app = boot({ json: 128 }, 4096, readers[when] as never);
    expect((await post(app, 5000)).status).toBe(413);
  });

  it.each(Object.keys(readers) as When[])("a lowered route with a read %s keeps the route cap", async (when) => {
    quiet();
    const app = boot({ json: 4096 }, 128, readers[when] as never);
    expect((await post(app, 400)).status).toBe(413);
    expect((await post(app, 20)).status).toBe(201);
  });

  it.each(Object.keys(readers) as When[])("a default route with a read %s keeps the app cap", async (when) => {
    quiet();
    const app = boot({ json: 128 }, undefined, readers[when] as never);
    expect((await post(app, 400)).status).toBe(413);
    expect((await post(app, 20)).status).toBe(201);
  });

  it("a read that began before the request step keeps the smaller cap", async () => {
    quiet();
    const later = async (_request: unknown, next: () => Promise<unknown>) => {
      await Promise.resolve();
      return next();
    };
    const app = boot({ json: 128 }, 4096, readers["right after next(), without await"] as never, later as never);
    expect((await post(app, 400)).status).toBe(413);
  });
});

describe("a middleware that reads and answers itself (H48 #382)", () => {
  it.each([
    ["a body over the smaller cap", 400],
    ["a body under the smaller cap", 20],
  ])("leaves no unhandled rejection for %s", async (_label, size) => {
    quiet();
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const own = async (request: RequestSupport) => {
        request.all();
        return new Response("own", { status: 202 });
      };
      const app = boot({ json: 128 }, 4096, own as never);
      const response = await post(app, size);
      expect(response.status).toBe(202);
      expect(await response.text()).toBe("own");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});

describe("the cached FormData estimate (H48 #382)", () => {
  const form = () => {
    const data = new FormData();
    data.append("a", "12");
    return data;
  };
  const trap = () => {
    throw new Error("trap");
  };

  it("checks the brand without a lookup that walks the entries", () => {
    const has = vi.spyOn(FormData.prototype, "has");
    expect(formDataEstimate(form(), 100)).toBe(3);
    expect(has).not.toHaveBeenCalled();
  });

  it("measures a subclass through the native methods", () => {
    class Sub extends FormData {
      override entries(): never {
        return trap();
      }
    }
    const data = new Sub();
    data.append("a", "12");
    expect(formDataEstimate(data, 100)).toBe(3);
  });

  const revoked = () => {
    const proxy = Proxy.revocable(form(), {});
    proxy.revoke();
    return proxy.proxy;
  };

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["a number", 1],
    ["a string", "a=1"],
    ["an empty object", {}],
    ["inherited names", JSON.parse('{"__proto__":{"a":1},"constructor":{"prototype":{}}}')],
    ["a plain object from another realm", vm.runInNewContext("({ entries() { return [] } })")],
    ["an object with the FormData prototype", Object.create(FormData.prototype)],
    ["a Proxy", new Proxy(form(), {})],
    ["a Proxy whose traps throw", new Proxy(form(), { get: trap, getPrototypeOf: trap })],
    ["a revoked Proxy", revoked()],
    ["a getter that throws", Object.create(FormData.prototype, { entries: { get: trap } })],
  ])("does not measure %s", (_label, value) => {
    expect(formDataEstimate(value, 100)).toBeUndefined();
  });
});

const send = (app: Hono, contentType: string, body: string) =>
  app.request("/api/items/store", { method: "POST", headers: { "Content-Type": contentType }, body });

describe("the Content-Type refusals on a contract route (H48 #382)", () => {
  const many = { message: "Invalid Content-Type header: more than one value." };
  const outside = { message: "Invalid Content-Type header: a form media type name that is not the leading media type." };

  it.each([
    ["two media types", "application/json, text/plain", many],
    ["a trailing empty element", "application/json,", many],
    ["a leading empty element", ", application/json", many],
    ["an unterminated quote that opens inside a token", 'application/json; x=a"b,c', many],
    ["a form type name that ends in more characters", "application/x-www-form-urlencodedx", outside],
    ["a form type name inside another type", "x-multipart/form-data", outside],
  ])("answers 400 for %s", async (_label, contentType, message) => {
    quiet();
    const response = await send(boot({ json: 128 }, undefined), contentType, '{"name":"ada"}');
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual(message);
  });

  // A quoted-string opens at any `"`, as the Fetch parsing of `Headers` reads it
  it("reads a comma inside a quote that opens inside a token as part of one value, under the cap", async () => {
    quiet();
    const app = boot({ json: 128 }, undefined);
    const contentType = 'application/json; x=a"b,c"';
    expect((await send(app, contentType, '{"name":"ada"}')).status).toBe(201);
    expect((await send(app, contentType, JSON.stringify({ name: "a".repeat(400) }))).status).toBe(413);
  });
});

describe("the multipart Content-Type spellings of real clients (H48 #382)", () => {
  it.each([
    ["WebKit", "multipart/form-data; boundary=----WebKitFormBoundary7MA4YWxkTrZu0gW", "----WebKitFormBoundary7MA4YWxkTrZu0gW"],
    ["Firefox", "multipart/form-data; boundary=----geckoformboundary4f1a9c2b", "----geckoformboundary4f1a9c2b"],
    ["curl", "multipart/form-data; boundary=------------------------d74496d66958873e", "------------------------d74496d66958873e"],
    ["form-data (axios)", "multipart/form-data; boundary=--------------------------515890814546601021194782", "--------------------------515890814546601021194782"],
    ["undici", "multipart/form-data; boundary=----formdata-undici-012345678901", "----formdata-undici-012345678901"],
    ["a quoted boundary", 'multipart/form-data; boundary="a b"', "a b"],
    ["whitespace before the ;", "multipart/form-data ; boundary=x", "x"],
    ["a mixed-case type", "Multipart/Form-Data; boundary=x", "x"],
  ])("reads and caps the body of %s", async (_client, contentType, boundary) => {
    quiet();
    const app = serve(new Hono(), { multipart: 512 }, undefined);
    const body = (value: string) =>
      `--${boundary}\r\nContent-Disposition: form-data; name="name"\r\n\r\n${value}\r\n--${boundary}--\r\n`;
    const accepted = await send(app, contentType, body("ada"));
    expect(await accepted.json()).toEqual({ name: "ada" });
    expect(accepted.status).toBe(201);
    expect((await send(app, contentType, body("a".repeat(600)))).status).toBe(413);
  });
});

describe("a middleware's own parseBody({ dot: true }) (H48 #382)", () => {
  it("answers Hono's nesting error with the generic 500", async () => {
    quiet();
    const hono = new Hono();
    hono.use(async (c, next) => {
      await c.req.parseBody({ dot: true });
      await next();
    });
    const key = Array.from({ length: 34 }, () => "k").join(".");
    const response = await send(serve(hono, {}, undefined), "application/x-www-form-urlencoded", `${key}=1`);
    expect(response.status).toBe(500);
  });
});
