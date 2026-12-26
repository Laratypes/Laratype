// A native web Response returned by a middleware or handler is sent as it is: status, statusText, headers, every
// Set-Cookie and body, with the context headers merged and the 5xx header scrub when its status is 5xx.
import "reflect-metadata";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { Container, depsRegistry } from "@laratype/core";
import { HTTP_APP } from "@laratype/support";
import { defineApi, defineContract, endpoint } from "@laratype/contract";
import {
  Controller, JsonResource, Middleware, RequestKernel, Response as LaratypeResponse, ResponseKernel, Route,
  defineMiddleware,
} from "../../src/index";

const anything = { "~standard": { version: 1, vendor: "test", validate: (value: unknown) => ({ value }) } } as const;

type Kind = "legacy" | "adhoc" | "contract";
type Source = "middleware" | "handler";

interface Sender {
  readonly kind: Kind;
  readonly source: Source;
  readonly sync: boolean;
  readonly typed?: boolean;
  readonly label: string;
}

const senders: Sender[] = [
  { kind: "legacy", source: "middleware", sync: true, label: "0.5 middleware sync" },
  { kind: "legacy", source: "middleware", sync: false, label: "0.5 middleware async" },
  { kind: "legacy", source: "handler", sync: true, label: "0.5 handler sync" },
  { kind: "legacy", source: "handler", sync: false, label: "0.5 handler async" },
  { kind: "adhoc", source: "middleware", sync: true, label: "ad-hoc middleware sync" },
  { kind: "adhoc", source: "middleware", sync: false, label: "ad-hoc middleware async" },
  { kind: "adhoc", source: "middleware", sync: true, typed: true, label: "ad-hoc defineMiddleware sync" },
  { kind: "adhoc", source: "middleware", sync: false, typed: true, label: "ad-hoc defineMiddleware async" },
  { kind: "adhoc", source: "handler", sync: true, label: "ad-hoc handler sync" },
  { kind: "adhoc", source: "handler", sync: false, label: "ad-hoc handler async" },
  { kind: "contract", source: "middleware", sync: true, label: "contract middleware sync" },
  { kind: "contract", source: "middleware", sync: false, label: "contract middleware async" },
  { kind: "contract", source: "middleware", sync: true, typed: true, label: "contract defineMiddleware sync" },
  { kind: "contract", source: "middleware", sync: false, typed: true, label: "contract defineMiddleware async" },
];

/** An app booted like `sauf dev`: RequestKernel puts the container on each request, ResponseKernel handles errors. */
const bootApp = (use?: (app: Hono) => void) => {
  const container = new Container({ deps: depsRegistry });
  const app = new Hono();
  container.instance(HTTP_APP, app);
  new RequestKernel(container).boot();
  new ResponseKernel(container).boot();
  use?.(app);
  return app;
};

interface Calls {
  handler: number;
  middleware: number;
}

/**
 * Mounts one GET route of the requested kind, returning the Response of `make` from its middleware or its handler.
 * `make` is called synchronously or as a Promise according to `sender.sync`; a middleware short-circuit must not run
 * the handler.
 */
const mountSender = (app: Hono, sender: Sender, make: () => Response, calls: Calls) => {
  const respond = () => (sender.sync ? make() : Promise.resolve(make()));
  const path = sender.kind === "contract" ? "/api/target" : "/target";

  if (sender.kind === "legacy") {
    class TargetController extends Controller {
      index() {
        calls.handler += 1;
        return sender.source === "handler" ? respond() : { ran: true };
      }
    }
    class TargetMiddleware extends Middleware {
      // The cast keeps TypeScript's `MiddlewareHandler` signature while the runtime value can be synchronous
      handle(): Promise<unknown> {
        calls.middleware += 1;
        return respond() as unknown as Promise<unknown>;
      }
    }
    app.get(path, RequestKernel.handle({
      method: "get",
      path,
      controller: [TargetController as never, "index"],
      ...(sender.source === "middleware" ? { middleware: [TargetMiddleware] } : {}),
    }));
    return;
  }

  if (sender.kind === "adhoc") {
    const api = defineApi({});
    const middleware = sender.typed
      ? defineMiddleware(() => {
        calls.middleware += 1;
        return respond();
      })
      : class TargetMiddleware extends Middleware {
        handle(): Promise<unknown> {
          calls.middleware += 1;
          return respond() as unknown as Promise<unknown>;
        }
      };
    const routes = Route.api(api, (r) => [
      sender.source === "middleware"
        ? r.middleware(middleware).get("/target", () => {
          calls.handler += 1;
          return { ran: true };
        })
        : r.get("/target", () => {
          calls.handler += 1;
          return respond();
        }),
    ]);
    routes.mount(app);
    return;
  }

  const contract = defineContract()({ index: endpoint.get("/").response(anything) });
  class TargetController extends Controller {
    index() {
      calls.handler += 1;
      return sender.source === "handler" ? respond() : { ran: true };
    }
  }
  const middleware = sender.typed
    ? defineMiddleware(() => {
      calls.middleware += 1;
      return respond();
    })
    : class TargetMiddleware extends Middleware {
      handle(): Promise<unknown> {
        calls.middleware += 1;
        return respond() as unknown as Promise<unknown>;
      }
    };
  const api = defineApi({ target: { contract, path: "/api/target", scopes: [] } });
  const routes = Route.api(api, (r) => [
    sender.source === "middleware"
      ? r.middleware(middleware as never).contract(contract, TargetController as never)
      : r.contract(contract, TargetController as never),
  ]);
  routes.mount(app);
};

interface Feature {
  readonly name: string;
  readonly make: () => Response;
  readonly assert: (response: Response) => Promise<void> | void;
}

const textEncoder = new TextEncoder();
let streamPulls = 0;

const features: Feature[] = [
  {
    name: "401 with headers and statusText",
    make: () => new Response("unauthorized", {
      status: 401,
      statusText: "Denied",
      headers: {
        "WWW-Authenticate": 'Bearer realm="test"',
        "X-Request-Id": "req-401",
        "Content-Type": "text/plain; charset=utf-8",
      },
    }),
    assert: async (response) => {
      expect(response.status).toBe(401);
      expect(response.statusText).toBe("Denied");
      expect(response.headers.get("www-authenticate")).toBe('Bearer realm="test"');
      expect(response.headers.get("x-request-id")).toBe("req-401");
      expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(await response.text()).toBe("unauthorized");
    },
  },
  {
    name: "403 with headers",
    make: () => new Response("forbidden", {
      status: 403,
      headers: { "X-Reason": "forbidden", "Content-Type": "text/plain; charset=utf-8" },
    }),
    assert: async (response) => {
      expect(response.status).toBe(403);
      expect(response.headers.get("x-reason")).toBe("forbidden");
      expect(await response.text()).toBe("forbidden");
    },
  },
  {
    name: "429 with headers",
    make: () => new Response(JSON.stringify({ message: "slow down" }), {
      status: 429,
      headers: { "Retry-After": "60", "Content-Type": "application/json" },
    }),
    assert: async (response) => {
      expect(response.status).toBe(429);
      expect(response.headers.get("retry-after")).toBe("60");
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(await response.json()).toEqual({ message: "slow down" });
    },
  },
  {
    name: "redirect keeps its Location",
    make: () => new Response(null, {
      status: 302,
      headers: { Location: "/login", "X-Redirect": "1" },
    }),
    assert: async (response) => {
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("/login");
      expect(response.headers.get("x-redirect")).toBe("1");
      expect(await response.text()).toBe("");
    },
  },
  {
    name: "204 has no body",
    make: () => new Response(null, { status: 204 }),
    assert: async (response) => {
      expect(response.status).toBe(204);
      expect(response.headers.get("content-type")).toBeNull();
      expect(await response.text()).toBe("");
    },
  },
  {
    name: "stream is never buffered",
    make: () => {
      streamPulls = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          streamPulls += 1;
          controller.enqueue(textEncoder.encode("streamed"));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "Content-Type": "text/plain", "X-Stream": "1" } });
    },
    assert: async (response) => {
      expect(response.status).toBe(200);
      expect(response.headers.get("x-stream")).toBe("1");
      // The kernel returned the stream untouched: nothing started reading it before the consumer does
      expect(response.bodyUsed).toBe(false);
      expect(await response.text()).toBe("streamed");
      expect(streamPulls).toBeGreaterThan(0);
    },
  },
  {
    name: "two Set-Cookie headers",
    make: () => {
      const headers = new Headers({ "Content-Type": "text/plain; charset=utf-8", "X-Custom": "yes" });
      headers.append("Set-Cookie", "a=1; Path=/");
      headers.append("Set-Cookie", "b=2; Path=/; HttpOnly");
      return new Response("cookies", { status: 200, headers });
    },
    assert: async (response) => {
      expect(response.status).toBe(200);
      expect(response.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Path=/; HttpOnly"]);
      expect(response.headers.get("x-custom")).toBe("yes");
      expect(await response.text()).toBe("cookies");
    },
  },
  {
    name: "HEAD keeps status and headers without a body",
    make: () => new Response("head-body", {
      status: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8", "X-Head": "1" },
    }),
    assert: async (response) => {
      expect(response.status).toBe(200);
      expect(response.headers.get("x-head")).toBe("1");
      expect(await response.text()).toBe("");
    },
  },
  {
    name: "500 keeps status and body with the error header scrub",
    make: () => new Response("the handler's error body", {
      status: 500,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "public, max-age=60",
        "ETag": '"v1"',
        "Last-Modified": "Wed, 21 Oct 2015 07:28:00 GMT",
        "Set-Cookie": "sid=abc; Path=/",
        "X-Why": "kept",
      },
    }),
    assert: async (response) => {
      expect(response.status).toBe(500);
      expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("etag")).toBeNull();
      expect(response.headers.get("last-modified")).toBeNull();
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(response.headers.get("x-why")).toBe("kept");
      expect(await response.text()).toBe("the handler's error body");
    },
  },
];

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a native Response is sent as it is", () => {
  for (const feature of features) {
    for (const sender of senders) {
      it(`${feature.name} — ${sender.label}`, async () => {
        const calls: Calls = { handler: 0, middleware: 0 };
        const app = bootApp();
        mountSender(app, sender, feature.make, calls);
        const method = feature.name.startsWith("HEAD") ? "HEAD" : "GET";
        const response = await app.request(sender.kind === "contract" ? "/api/target" : "/target", { method });
        await feature.assert(response);
        if (sender.source === "middleware") {
          expect(calls.middleware).toBe(1);
          // A middleware answering with a Response ends the request: the controller never runs
          expect(calls.handler).toBe(0);
        } else {
          expect(calls.handler).toBe(1);
        }
      });
    }
  }

  it("205 and 304 keep their status and carry no body", async () => {
    for (const status of [205, 304]) {
      const calls: Calls = { handler: 0, middleware: 0 };
      const app = bootApp();
      mountSender(app, senders[0]!, () => new Response(null, { status }), calls);
      const response = await app.request("/target");
      expect(response.status, String(status)).toBe(status);
      expect(await response.text(), String(status)).toBe("");
    }
  });

  it("merges headers set on the context as Hono does, keeping every Set-Cookie", async () => {
    const app = bootApp((app) => {
      app.use(async (c, next) => {
        c.header("Vary", "Origin");
        c.header("X-Middleware", "context");
        c.header("Set-Cookie", "mid=1; Path=/");
        await next();
      });
    });
    const headers = new Headers({ "Content-Type": "text/custom", "X-Middleware": "response" });
    headers.append("Set-Cookie", "a=1; Path=/");
    headers.append("Set-Cookie", "b=2; Path=/");
    Route.api(defineApi({}), (r) => [
      r.get("/target", () => new Response("ok", { status: 201, headers })),
    ]).mount(app);
    const response = await app.request("/target", { headers: { Origin: "https://frontend.test" } });
    expect(response.status).toBe(201);
    expect(response.headers.get("vary")).toBe("Origin");
    // The context header wins over the response's, and the response's own Content-Type is kept
    expect(response.headers.get("x-middleware")).toBe("context");
    expect(response.headers.get("content-type")).toBe("text/custom");
    expect(response.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Path=/", "mid=1; Path=/"]);
    expect(await response.text()).toBe("ok");
  });

  it("keeps the CORS headers Hono sets on the context", async () => {
    const app = bootApp((app) => {
      app.use(cors({ origin: "https://frontend.test", credentials: true }));
    });
    Route.api(defineApi({}), (r) => [
      r.get("/target", () => new Response("ok", { status: 200, headers: { "X-Own": "1" } })),
    ]).mount(app);
    const response = await app.request("/target", { headers: { Origin: "https://frontend.test" } });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("https://frontend.test");
    expect(response.headers.get("access-control-allow-credentials")).toBe("true");
    expect(response.headers.get("vary")).toContain("Origin");
    expect(response.headers.get("x-own")).toBe("1");
  });

  it("sends an immutable fetch-style Response with merged headers", async () => {
    const app = bootApp((app) => {
      app.use(async (c, next) => {
        c.header("X-Context", "1");
        await next();
      });
    });
    Route.api(defineApi({}), (r) => [
      r.get("/target", () => Response.redirect("https://example.test/login", 302)),
    ]).mount(app);
    const response = await app.request("/target");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://example.test/login");
    expect(response.headers.get("x-context")).toBe("1");
  });

  it("answers a logged 500 for a Response whose body was already read", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = bootApp();
    Route.api(defineApi({}), (r) => [
      r.get("/target", async () => {
        const response = new Response("already read");
        await response.text();
        return response;
      }),
    ]).mount(app);
    const response = await app.request("/target");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: "Server Error" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(errors).toHaveBeenCalledTimes(1);
    expect((errors.mock.calls[0]![0] as Error).message).toMatch(/body has already been read/);
  });

  it("answers a logged 500 for a Response with a locked body stream, without a second error", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = bootApp();
    Route.api(defineApi({}), (r) => [
      r.get("/target", () => {
        const response = new Response(new ReadableStream<Uint8Array>({
          start(controller) { controller.enqueue(new Uint8Array([1])); controller.close(); },
        }));
        response.body!.getReader();
        return response;
      }),
    ]).mount(app);
    const response = await app.request("/target");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: "Server Error" });
    expect(errors).toHaveBeenCalledTimes(1);
  });
});

describe("the native Response brand", () => {
  it("does not treat a plain object with status and headers keys as a Response", async () => {
    const app = bootApp();
    const value = { status: 401, headers: new Headers({ "X-Not-A-Response": "1" }), body: "not a response" };
    Route.api(defineApi({}), (r) => [
      r.get("/target", () => value as never),
    ]).mount(app);
    const response = await app.request("/target");
    expect(response.status).toBe(200);
    expect(response.headers.get("x-not-a-response")).toBeNull();
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await response.json()).toEqual({ status: 401, headers: {}, body: "not a response" });
  });

  it("does not treat a tagged plain object without the Response members as a Response", async () => {
    const app = bootApp();
    const value = Object.assign(
      { [Symbol.toStringTag]: "Response", status: 503, headers: { "X-Fake": "1" } },
      { body: "not a response" },
    );
    Route.api(defineApi({}), (r) => [
      r.get("/target", () => value as never),
    ]).mount(app);
    const response = await app.request("/target");
    expect(response.status).toBe(200);
    expect(response.headers.get("x-fake")).toBeNull();
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await response.json()).toEqual({ status: 503, headers: { "X-Fake": "1" }, body: "not a response" });
  });

  it("ignores inherited status and headers keys on a plain object, and hostile symbol traps", async () => {
    const inherited = Object.create({ status: 503, headers: new Headers({ "X-Inherited": "1" }) }) as Record<string, unknown>;
    inherited.body = "ok";
    const hostile = new Proxy({ status: 503, headers: new Headers({ "X-Hostile": "1" }) }, {
      getOwnPropertyDescriptor() { throw new TypeError("trap"); },
      ownKeys() { throw new TypeError("trap"); },
    });
    const app = bootApp();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    Route.api(defineApi({}), (r) => [
      r.get("/inherited", () => inherited as never),
      r.get("/hostile", () => hostile as never),
    ]).mount(app);

    const ok = await app.request("/inherited");
    expect(ok.status).toBe(200);
    expect(ok.headers.get("x-inherited")).toBeNull();
    expect(await ok.json()).toEqual({ body: "ok" });

    const trapped = await app.request("/hostile");
    expect(trapped.status).toBe(500);
    expect(errors).toHaveBeenCalled();
  });

  it("sends a very long unicode body and header value unchanged", async () => {
    const body = `héllo 😀 ${"x".repeat(100_000)}`;
    const app = bootApp();
    Route.api(defineApi({}), (r) => [
      r.get("/target", () => new Response(body, {
        status: 200,
        headers: { "Content-Type": "text/plain; charset=utf-8", "X-Long": "a".repeat(8 * 1024) },
      })),
    ]).mount(app);
    const response = await app.request("/target");
    expect(response.status).toBe(200);
    expect(response.headers.get("x-long")).toBe("a".repeat(8 * 1024));
    expect(await response.text()).toBe(body);
  });

  it("recognises a Response from another realm shape (not instanceof the global Response)", async () => {
    const inner = new Response("foreign", {
      status: 401,
      headers: { "X-Foreign": "1", "Content-Type": "text/plain" },
    });
    // A Response from another realm has its own prototype and brand getters, so it is not instanceof this realm's
    // Response; its tag and Response members are the brand this realm can see
    const foreign = Object.create(null) as Record<string | symbol, unknown>;
    Object.defineProperties(foreign, {
      [Symbol.toStringTag]: { value: "Response" },
      status: { get: () => inner.status },
      statusText: { get: () => inner.statusText },
      headers: { get: () => inner.headers },
      body: { get: () => inner.body },
      bodyUsed: { get: () => inner.bodyUsed },
      clone: { value: () => inner.clone() },
      text: { value: () => inner.text() },
    });
    expect(foreign instanceof Response).toBe(false);

    const app = bootApp();
    Route.api(defineApi({}), (r) => [
      r.get("/target", () => foreign as never),
    ]).mount(app);
    const response = await app.request("/target");
    expect(response.status).toBe(401);
    expect(response.headers.get("x-foreign")).toBe("1");
    expect(await response.text()).toBe("foreign");
  });
});

describe("other handler results stay as they are", () => {
  it("keeps the 0.5 Response helper, strings, objects, JsonResource, null and thrown errors unchanged", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = bootApp();
    const Thrower = class extends Controller { index() { throw new Error("boom"); } };
    Route.api(defineApi({}), (r) => [
      r.get("/helper", () => new LaratypeResponse({ ok: true }, 201, { "X-Helper": "1" })),
      r.get("/string", () => "hello"),
      r.get("/object", () => ({ ok: true })),
      r.get("/resource", () => new JsonResource({ id: 1 })),
      r.get("/null", () => null),
      r.get("/throw", () => { throw new Error("boom"); }),
    ]).mount(app);
    app.get("/legacy-throw", RequestKernel.handle({ method: "get", path: "/legacy-throw", controller: [Thrower as never, "index"] }));

    const helper = await app.request("/helper");
    expect(helper.status).toBe(201);
    expect(helper.headers.get("x-helper")).toBe("1");
    expect(await helper.json()).toEqual({ ok: true });

    const string = await app.request("/string");
    expect(string.status).toBe(200);
    expect(string.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(string.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await string.text()).toBe("hello");

    const object = await app.request("/object");
    expect(object.headers.get("content-type")).toMatch(/^application\/json/);
    expect(object.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await object.json()).toEqual({ ok: true });

    const resource = await app.request("/resource");
    expect(await resource.json()).toEqual({ id: 1 });

    const nothing = await app.request("/null");
    expect(nothing.status).toBe(200);
    expect(await nothing.text()).toBe("");

    for (const path of ["/throw", "/legacy-throw"]) {
      const thrown = await app.request(path);
      expect(thrown.status, path).toBe(500);
      expect(await thrown.json(), path).toEqual({ message: "Server Error" });
    }
    expect(errors).toHaveBeenCalled();
  });
});
