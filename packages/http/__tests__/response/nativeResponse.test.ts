// A native web Response returned by a middleware or handler is sent as it is: status, statusText, headers, every
// Set-Cookie and body, with the context headers merged and the 5xx header scrub when its status is 5xx.
import "reflect-metadata";
import { createServer } from "node:http";
import { gzipSync } from "node:zlib";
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
    make: () => {
      const body = "the handler's error body";
      return new Response(body, {
        status: 500,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Length": String(body.length),
          "Content-Disposition": 'inline; filename="error.txt"',
          "Cache-Control": "public, max-age=60",
          "ETag": '"v1"',
          "Last-Modified": "Wed, 21 Oct 2015 07:28:00 GMT",
          "Set-Cookie": "sid=abc; Path=/",
          "Location": "/escape",
          "Refresh": "0; url=/escape",
          "X-Why": "kept",
        },
      });
    },
    assert: async (response) => {
      expect(response.status).toBe(500);
      expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(response.headers.get("content-length")).toBe(String("the handler's error body".length));
      expect(response.headers.get("content-disposition")).toBe('inline; filename="error.txt"');
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("etag")).toBeNull();
      expect(response.headers.get("last-modified")).toBeNull();
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("refresh")).toBeNull();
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

  it("sends a new Response copy each time and never mutates a shared Response without a body", async () => {
    const sharedEmpty = new Response(null, {
      status: 401,
      statusText: "Shared Denied",
      headers: { "WWW-Authenticate": "Bearer", "Set-Cookie": "own=1; Path=/" },
    });
    const initialEmpty = [...sharedEmpty.headers];
    const app = bootApp((app) => {
      app.use(async (c, next) => {
        const id = c.req.header("X-Request-Id");
        if (id) {
          c.header("Set-Cookie", `ctx=${id}; Path=/`);
          c.header("Access-Control-Allow-Origin", `https://${id}.test`);
        }
        await next();
        const late = c.req.header("X-Late");
        if (late) c.res.headers.set("X-Late-Id", late);
      });
    });
    Route.api(defineApi({}), (r) => [
      r.get("/empty", () => sharedEmpty),
    ]).mount(app);

    for (const id of ["a", "b", ""] as const) {
      const response = await app.request("/empty", {
        headers: id ? { "X-Request-Id": id, "X-Late": id } : {},
      });
      expect(response, id).not.toBe(sharedEmpty);
      expect(response.status, id).toBe(401);
      expect(response.statusText, id).toBe("Shared Denied");
      expect(await response.text(), id).toBe("");
      expect(response.headers.getSetCookie(), id).toEqual(id ? ["own=1; Path=/", `ctx=${id}; Path=/`] : ["own=1; Path=/"]);
      expect(response.headers.get("www-authenticate"), id).toBe("Bearer");
      if (id) {
        expect(response.headers.get("access-control-allow-origin"), id).toBe(`https://${id}.test`);
        expect(response.headers.get("x-late-id"), id).toBe(id);
      } else {
        expect(response.headers.get("x-late-id")).toBeNull();
      }
    }
    expect([...sharedEmpty.headers]).toEqual(initialEmpty);
    expect(sharedEmpty.headers.getSetCookie()).toEqual(["own=1; Path=/"]);
    expect(sharedEmpty.headers.get("access-control-allow-origin")).toBeNull();
    expect(sharedEmpty.headers.get("x-late-id")).toBeNull();
  });

  it("answers a logged 500 on the second use of a native Response with a body, without the first request's headers or cookies", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const shared = new Response("shared body", {
      status: 200,
      headers: { "Content-Type": "text/plain", "X-Shared": "1", "Set-Cookie": "shared=1; Path=/" },
    });
    const initial = [...shared.headers];
    const app = bootApp((app) => {
      app.use(async (c, next) => {
        const id = c.req.header("X-Request-Id");
        if (id) {
          c.header("Set-Cookie", `ctx=${id}; Path=/`);
          c.header("Access-Control-Allow-Origin", `https://${id}.test`);
        }
        await next();
      });
    });
    Route.api(defineApi({}), (r) => [
      r.get("/shared", () => shared),
    ]).mount(app);

    const first = await app.request("/shared", { headers: { "X-Request-Id": "first" } });
    expect(first.status).toBe(200);
    expect(await first.text()).toBe("shared body");
    expect(first.headers.get("x-shared")).toBe("1");
    expect(first.headers.getSetCookie()).toEqual(["shared=1; Path=/", "ctx=first; Path=/"]);
    expect([...shared.headers]).toEqual(initial);

    const second = await app.request("/shared", { headers: { "X-Request-Id": "second" } });
    expect(second.status).toBe(500);
    expect(await second.json()).toEqual({ message: "Server Error" });
    expect(second.headers.get("x-shared")).toBeNull();
    expect(second.headers.getSetCookie()).toEqual([]);
    expect(second.headers.get("access-control-allow-origin")).toBe("https://second.test");
    expect(errors).toHaveBeenCalledTimes(1);
    expect((errors.mock.calls[0]![0] as Error).message).toContain("build a new Response for each request");
    expect([...shared.headers]).toEqual(initial);
  });

  it.each([204, 205, 304])("sends a lightweight %s Response with a body without the body or Content-Length", async (status) => {
    class LightweightBodyless extends Response {
      constructor() {
        super(null, {
          status,
          headers: { "Content-Type": "text/plain", "Content-Length": "4" },
        });
        Object.defineProperty(this, Symbol("cache"), {
          value: [status, "body", { "Content-Type": "text/plain", "Content-Length": "4" }],
        });
      }
    }
    const app = bootApp();
    Route.api(defineApi({}), (r) => [
      r.get("/target", () => new LightweightBodyless() as unknown as Response),
    ]).mount(app);
    const response = await app.request("/target");
    expect(response.status).toBe(status);
    expect(await response.text()).toBe("");
    if (status !== 304) expect(response.headers.get("content-length")).toBeNull();
  });

  it("reads ctx.res lazily and hands a 0.5 middleware the real context Response", async () => {
    let contextRes: Response | undefined;
    let seenRes: unknown;
    const app = bootApp((app) => {
      app.use(async (c, next) => {
        contextRes = c.res;
        await next();
      });
    });
    class HeaderMiddleware extends Middleware {
      handle(_request: unknown, res: Response): Promise<unknown> {
        seenRes = res;
        res.headers.append("Set-Cookie", "s=1; Path=/");
        return res as unknown as Promise<unknown>;
      }
    }
    class Target extends Controller { index() { return { ran: true }; } }
    app.get("/target", RequestKernel.handle({
      method: "get",
      path: "/target",
      controller: [Target as never, "index"],
      middleware: [HeaderMiddleware],
    }));
    const response = await app.request("/target");
    expect(seenRes).toBe(contextRes);
    expect(response.headers.getSetCookie()).toEqual(["s=1; Path=/"]);
  });

  it.each([false, true])("answers a logged generic 500 for Response.error() with context headers: %s", async (withContext) => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = bootApp((app) => {
      if (!withContext) return;
      app.use(async (c, next) => {
        c.header("X-Context", "1");
        c.header("Set-Cookie", "ctx=1; Path=/");
        await next();
      });
    });
    Route.api(defineApi({}), (r) => [
      r.get("/target", () => Response.error()),
    ]).mount(app);
    const response = await app.request("/target");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: "Server Error" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-context"), String(withContext)).toBe(withContext ? "1" : null);
    expect(errors).toHaveBeenCalledTimes(1);
    expect((errors.mock.calls[0]![0] as Error).message).toContain("the response status 0 cannot be sent");
  });

  it("answers a logged 500 for a native or lightweight Response whose stream was drained", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const drained = async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("drained"));
          controller.close();
        },
      });
      const reader = stream.getReader();
      while (!(await reader.read()).done) {
        // read it to the end
      }
      reader.releaseLock();
      return stream;
    };
    class LightweightLike extends Response {
      constructor(body: ReadableStream<Uint8Array>, status: number) {
        super(null, { status });
        Object.defineProperty(this, Symbol("cache"), {
          value: [status, body, { "Content-Type": "text/plain" }],
        });
      }
    }
    const app = bootApp();
    Route.api(defineApi({}), (r) => [
      r.get("/native", async () => new Response(await drained())),
      r.get("/lightweight", async () => new LightweightLike(await drained(), 201) as unknown as Response),
    ]).mount(app);
    for (const path of ["/native", "/lightweight"]) {
      errors.mockClear();
      const response = await app.request(path);
      expect(response.status, path).toBe(500);
      expect(await response.json(), path).toEqual({ message: "Server Error" });
      expect(errors, path).toHaveBeenCalledTimes(1);
      if (path === "/lightweight") {
        expect((errors.mock.calls[0]![0] as Error).message, path).toMatch(/body has already been read/);
      }
    }
  });

  it("drops Content-Encoding and Content-Length from a decoded fetch result, but keeps an app-built gzip Response", async () => {
    const original = "compressed upstream answer";
    const compressed = gzipSync(Buffer.from(original));
    const upstream = createServer((_request, response) => {
      response.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Encoding": "gzip",
        "Content-Length": String(compressed.length),
      });
      response.end(compressed);
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const port = (upstream.address() as { port: number }).port;
    try {
      const app = bootApp();
      Route.api(defineApi({}), (r) => [
        r.get("/fetched", async () => fetch(`http://127.0.0.1:${port}/`)),
        r.get("/built", () => new Response(compressed as unknown as BodyInit, {
          status: 200,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Content-Encoding": "gzip",
            "Content-Length": String(compressed.length),
          },
        })),
      ]).mount(app);

      const fetched = await app.request("/fetched");
      expect(fetched.status).toBe(200);
      expect(fetched.headers.get("content-encoding")).toBeNull();
      expect(fetched.headers.get("content-length")).toBeNull();
      expect(await fetched.text()).toBe(original);

      const built = await app.request("/built");
      expect(built.status).toBe(200);
      expect(built.headers.get("content-encoding")).toBe("gzip");
      expect(built.headers.get("content-length")).toBe(String(compressed.length));
      expect(Buffer.from(await built.arrayBuffer()).equals(compressed)).toBe(true);
    } finally {
      await new Promise<void>((resolve, reject) => upstream.close((error) => (error ? reject(error) : resolve())));
    }
  });

  it("sends a native Response from a middleware after next() as it is on a 0.5 route and an ad-hoc route", async () => {
    class Replace extends Middleware {
      async handle(request: any, _res: any, next: any) {
        await next(request);
        return new Response("replaced", { status: 202, headers: { "X-Replaced": "1" } });
      }
    }
    const app = bootApp();
    class Target extends Controller { index() { return { ran: true }; } }
    app.get("/legacy", RequestKernel.handle({
      method: "get",
      path: "/legacy",
      controller: [Target as never, "index"],
      middleware: [Replace],
    }));
    Route.api(defineApi({}), (r) => [
      r.middleware(Replace).get("/adhoc", () => ({ ran: true })),
    ]).mount(app);
    for (const path of ["/legacy", "/adhoc"]) {
      const response = await app.request(path);
      expect(response.status, path).toBe(202);
      expect(response.headers.get("x-replaced"), path).toBe("1");
      expect(await response.text(), path).toBe("replaced");
    }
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

  it("sends a new Response built from a shared Buffer, Uint8Array or Blob on every request, in a row and overlapping", async () => {
    const sharedBuffer = Buffer.from("shared buffer body");
    const sharedBytes = new TextEncoder().encode("shared bytes body");
    const sharedBlob = new Blob(["shared blob body"]);
    const bodies = [
      ["buffer", sharedBuffer, "shared buffer body"],
      ["bytes", sharedBytes, "shared bytes body"],
      ["blob", sharedBlob, "shared blob body"],
    ] as const;
    const waiters: Array<() => void> = [];
    let firstArrival: (() => void) | undefined;
    const holdForOverlap = () => new Promise<void>((resolve) => {
      waiters.push(resolve);
      if (waiters.length === 1) {
        firstArrival?.();
        firstArrival = undefined;
        return;
      }
      for (const release of waiters.splice(0)) release();
    });
    const app = bootApp();
    Route.api(defineApi({}), (r) => [
      ...bodies.flatMap(([kind, body]) => [
        r.get(`/${kind}`, () => new Response(body as unknown as BodyInit, {
          status: 200,
          headers: { "Content-Type": "text/plain", "X-Body-Kind": kind },
        })),
        r.get(`/${kind}/overlap`, async () => {
          await holdForOverlap();
          return new Response(body as unknown as BodyInit, {
            status: 200,
            headers: { "Content-Type": "text/plain", "X-Body-Kind": kind },
          });
        }),
      ]),
    ]).mount(app);

    for (const [kind, , expected] of bodies) {
      for (let index = 0; index < 3; index += 1) {
        const response = await app.request(`/${kind}`);
        expect(response.status, `${kind} ${index}`).toBe(200);
        expect(response.headers.get("x-body-kind"), `${kind} ${index}`).toBe(kind);
        expect(await response.text(), `${kind} ${index}`).toBe(expected);
      }
      const firstEntered = new Promise<void>((resolve) => {
        firstArrival = resolve;
      });
      const firstPromise = app.request(`/${kind}/overlap`);
      await firstEntered;
      const secondPromise = app.request(`/${kind}/overlap`);
      const [first, second] = await Promise.all([firstPromise, secondPromise]);
      expect(first.status, `${kind} overlap first`).toBe(200);
      expect(first.headers.get("x-body-kind"), `${kind} overlap first`).toBe(kind);
      expect(await first.text(), `${kind} overlap first`).toBe(expected);
      expect(second.status, `${kind} overlap second`).toBe(200);
      expect(second.headers.get("x-body-kind"), `${kind} overlap second`).toBe(kind);
      expect(await second.text(), `${kind} overlap second`).toBe(expected);
    }
  });

  it("sends a shared lightweight Response with a Buffer body on both requests", async () => {
    const body = Buffer.from("shared lightweight buffer");
    class LightweightBuffer extends Response {
      constructor() {
        super(null, { status: 200 });
        Object.defineProperty(this, Symbol("cache"), {
          value: [200, body, { "Content-Type": "text/plain" }],
        });
      }
    }
    const app = bootApp();
    Route.api(defineApi({}), (r) => [
      r.get("/target", () => new LightweightBuffer() as unknown as Response),
    ]).mount(app);
    for (const label of ["first", "second"]) {
      const response = await app.request("/target");
      expect(response.status, label).toBe(200);
      expect(await response.text(), label).toBe("shared lightweight buffer");
    }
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

  it("does not treat an app object with its own cache symbol as a Response", async () => {
    const app = bootApp();
    const value = {
      value: 1,
      [Symbol("cache")]: [201, "cached", { "X-Cache": "1" }],
    };
    Route.api(defineApi({}), (r) => [
      r.get("/target", () => value as never),
    ]).mount(app);
    const response = await app.request("/target");
    expect(response.status).toBe(200);
    expect(response.headers.get("x-cache")).toBeNull();
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await response.json()).toEqual({ value: 1 });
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
