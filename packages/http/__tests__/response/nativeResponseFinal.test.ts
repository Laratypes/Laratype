// What is sent for a native Response after every middleware ran (docs/v1/http.md › Native Response): the 5xx rules, the
// header rules of a bodyless status and of a decoded fetch() result, unsent streams and the refusal diagnostics.
import "reflect-metadata";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { getRequestListener, serve as listen } from "@hono/node-server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Context } from "hono";
import { Container, depsRegistry } from "@laratype/core";
import { HTTP_APP } from "@laratype/support";
import { defineApi, defineContract, endpoint } from "@laratype/contract";
import { Controller, Middleware, RequestKernel, ResponseKernel, Route } from "../../src/index";
import { guardStreamErrors } from "../../../sauf/src/adapters/node/streamErrors";

const NativeResponse = globalThis.Response;
const anything = { "~standard": { version: 1, vendor: "test", validate: (value: unknown) => ({ value }) } } as const;

// Installs the adapter's lightweight Response globally, as serve() does
getRequestListener(() => new NativeResponse(null));

const bootApp = (outer?: (c: Context) => void | Promise<void>, before?: (c: Context) => void) => {
  const container = new Container({ deps: depsRegistry });
  const app = new Hono();
  container.instance(HTTP_APP, app);
  new RequestKernel(container).boot();
  new ResponseKernel(container).boot();
  app.use(async (c, next) => {
    before?.(c);
    await next();
    await outer?.(c);
  });
  return app;
};

const serve = (app: Hono, make: () => Response | Promise<Response>) => {
  Route.api(defineApi({}), (r) => [r.get("/target", () => make())]).mount(app);
  return app;
};

const trackedStream = () => {
  const state = { cancelled: false, pulls: 0 };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      state.pulls += 1;
      controller.enqueue(new TextEncoder().encode("chunk"));
      controller.close();
    },
    cancel() { state.cancelled = true; },
  }, { highWaterMark: 0 });
  return { stream, state };
};

let errors: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a returned native 5xx keeps its rules after an outer middleware", () => {
  const make = () => new Response("down", {
    status: 503,
    headers: { "Content-Type": "text/plain", "Content-Disposition": "inline", "Retry-After": "5" },
  });

  it("drops the headers an outer middleware writes after next()", async () => {
    const app = serve(bootApp((c) => {
      c.header("Set-Cookie", "session=1; Path=/", { append: true });
      c.header("Set-Cookie", "gone=; Max-Age=0; Path=/", { append: true });
      c.header("ETag", '"v2"');
      c.header("Cache-Control", "public, max-age=60");
      c.header("X-Accel-Redirect", "/private");
      c.header("Location", "/elsewhere");
      c.header("Refresh", "0; url=/elsewhere");
      c.header("X-Outer", "1");
    }), make);
    const response = await app.request("/target");
    expect(response.status).toBe(503);
    expect(response.headers.getSetCookie()).toEqual(["gone=; Max-Age=0; Path=/"]);
    expect(response.headers.get("etag")).toBeNull();
    expect(response.headers.get("x-accel-redirect")).toBeNull();
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("refresh")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-outer")).toBe("1");
    expect(await response.text()).toBe("down");
  });

  it.each([200, 304])("puts the answer back when an outer middleware replaces it with a %i", async (status) => {
    const app = serve(bootApp((c) => {
      c.res = new Response(status === 304 ? null : "ok", { status, headers: { "Content-Length": "2", "Content-Encoding": "gzip" } });
    }), make);
    const response = await app.request("/target");
    expect(response.status).toBe(503);
    expect(response.headers.get("content-type")).toBe("text/plain");
    expect(response.headers.get("content-disposition")).toBe("inline");
    expect(response.headers.get("content-length")).toBeNull();
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe("down");
  });

  it("keeps another error status an outer middleware answers, scrubbed", async () => {
    const app = serve(bootApp((c) => {
      c.res = new Response("bad gateway", { status: 502, headers: { "Set-Cookie": "a=1" } });
    }), make);
    const response = await app.request("/target");
    expect(response.status).toBe(502);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await response.text()).toBe("bad gateway");
  });

  it("leaves a native 2xx an outer middleware replaces alone", async () => {
    const app = serve(bootApp((c) => {
      c.res = new Response("replaced", { status: 200 });
    }), () => new Response("original"));
    expect(await (await app.request("/target")).text()).toBe("replaced");
  });

  it("sends a stream body and cancels the source when the client cancels it", async () => {
    const state = { cancelled: false };
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new TextEncoder().encode("x")); },
      cancel() { state.cancelled = true; },
    });
    const app = serve(bootApp(), () => new Response(stream, { status: 500 }));
    const response = await app.request("/target");
    await response.body!.cancel();
    expect(state.cancelled).toBe(true);
  });
});

describe("a returned 5xx with a stream body an outer middleware replaces", () => {
  const source = () => {
    const state = { pulls: 0, cancelled: false };
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        state.pulls += 1;
        controller.enqueue(new TextEncoder().encode("x"));
      },
      cancel() { state.cancelled = true; },
    }, { highWaterMark: 0 });
    return { stream, state };
  };
  const headers = { "Content-Type": "text/plain", "Content-Disposition": "inline" };

  it("is put back with one reader: nothing queues and a cancel reaches the source", async () => {
    const { stream, state } = source();
    const app = serve(bootApp((c) => { c.res = new Response("ok"); }), () => new Response(stream, { status: 503, headers }));
    const response = await app.request("/target");
    expect(response.status).toBe(503);
    expect(response.headers.get("content-disposition")).toBe("inline");
    const reader = response.body!.getReader();
    for (let i = 0; i < 3; i++) await reader.read();
    // One reader: no second branch pulls or keeps what the client read
    expect(state.pulls).toBeLessThanOrEqual(4);
    await reader.cancel();
    expect(state.cancelled).toBe(true);
  });

  it("is put back when the replacing answer carries the same stream", async () => {
    const { stream, state } = source();
    const app = serve(bootApp((c) => { c.res = new Response(c.res.body, { status: 200 }); }), () => new Response(stream, { status: 503, headers }));
    const response = await app.request("/target");
    expect(response.status).toBe(503);
    const reader = response.body!.getReader();
    expect((await reader.read()).done).toBe(false);
    expect(state.cancelled).toBe(false);
    await reader.cancel();
  });

  it.each([
    ["cloned", (c: Context) => { c.res.clone(); }],
    ["read", async (c: Context) => { await c.res.body!.getReader().read(); }],
  ])("is sent without a body or body headers when a middleware %s it first", async (_label, use) => {
    const { stream } = source();
    const app = serve(bootApp(async (c) => {
      await use(c);
      c.res = new Response("ok", { headers: { "Content-Type": "text/html", "Content-Length": "2" } });
    }), () => new Response(stream, { status: 503, headers: { ...headers, "Retry-After": "5" } }));
    const response = await app.request("/target");
    expect(response.status).toBe(503);
    for (const name of ["content-type", "content-disposition", "content-length"]) {
      expect(response.headers.get(name)).toBeNull();
    }
    expect(response.headers.get("retry-after")).toBe("5");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe("");
    expect(errors).not.toHaveBeenCalled();
  });
});

describe("a returned 5xx whose stream fails is a failed transfer over HTTP", () => {
  interface Transfer {
    readonly chunks: number;
    readonly guarded: boolean;
    readonly Source?: typeof Response;
    readonly replaced?: number;
  }

  const transfer = async ({ chunks, guarded, Source = Response, replaced }: Transfer) => {
    const outer = replaced === undefined ? undefined : (c: Context) => {
      c.res = new Response(replaced === 302 ? null : "ok", { status: replaced, headers: { Location: "/next" } });
    };
    const app = serve(bootApp(outer), () => {
      let sent = 0;
      return new Source(new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent++ < chunks) controller.enqueue(new TextEncoder().encode("part;"));
          else controller.error(new Error("stream failed"));
        },
      }), { status: 503, headers: { "Content-Type": "text/plain" } });
    });
    const server = listen({ fetch: guarded ? guardStreamErrors(app.fetch, () => {}) : app.fetch, port: 0 });
    await new Promise((resolve) => server.once("listening", resolve));
    try {
      return await new Promise<{ status?: number, complete: boolean }>((resolve) => {
        const request = httpRequest({ host: "127.0.0.1", port: (server.address() as AddressInfo).port, path: "/target" }, (res) => {
          res.on("data", () => {});
          res.on("error", () => {});
          res.on("close", () => resolve({ status: res.statusCode, complete: res.complete }));
        });
        request.on("error", () => resolve({ complete: false }));
        request.end();
      });
    }
    finally {
      server.close();
    }
  };

  const expectFailed = async (options: Transfer) => {
    const { status, complete } = await transfer(options);
    expect(complete).toBe(false);
    // The guard destroys a response that fails before its first chunk, which can be before the status line leaves
    if (!(options.guarded && options.chunks === 0)) expect(status).toBe(503);
  };

  it.each([[0, false], [1, false], [0, true], [1, true]])("after %i chunks, guarded: %s", async (chunks, guarded) => {
    await expectFailed({ chunks, guarded });
  });

  const replacedCases = [["lightweight", () => Response], ["native", () => NativeResponse]].flatMap(([label, source]) =>
    [200, 302].flatMap((replaced) => [0, 1].flatMap((chunks) => [false, true].map((guarded) =>
      [label as string, replaced, chunks, guarded, source as () => typeof Response] as const))));

  it.each(replacedCases)("put back: %s, replaced by %i, after %i chunks, guarded: %s", async (_label, replaced, chunks, guarded, source) => {
    await expectFailed({ chunks, guarded, replaced, Source: source() });
  });
});

describe("the headers of a put-back 5xx", () => {
  it("keeps the replacing answer's other headers, merges the cookies and keeps its own body headers", async () => {
    const app = serve(bootApp((c) => {
      const headers = new Headers({
        "Access-Control-Allow-Origin": "https://app.test", "Vary": "Origin", "X-Request-Id": "r1",
        "Content-Type": "text/html", "Content-Length": "2", "ETag": '"replaced"', "Location": "/next",
      });
      headers.append("Set-Cookie", "outer=1; Path=/");
      headers.append("Set-Cookie", "outergone=; Max-Age=0; Path=/");
      headers.append("Set-Cookie", "both=; Max-Age=0; Path=/");
      c.res = new Response("ok", { status: 200, headers });
    }), () => {
      const headers = new Headers({ "Content-Type": "text/plain", "Content-Disposition": "inline", "X-Own": "1", "Vary": "Accept" });
      headers.append("Set-Cookie", "own=1; Path=/");
      headers.append("Set-Cookie", "owngone=; Max-Age=0; Path=/");
      headers.append("Set-Cookie", "both=; Max-Age=0; Path=/");
      return new Response("down", { status: 503, headers });
    });
    const response = await app.request("/target");
    expect(response.status).toBe(503);
    expect([...response.headers]).toEqual([
      ["access-control-allow-origin", "https://app.test"],
      ["cache-control", "no-store"],
      ["content-disposition", "inline"],
      ["content-type", "text/plain"],
      ["set-cookie", "owngone=; Max-Age=0; Path=/"],
      ["set-cookie", "both=; Max-Age=0; Path=/"],
      ["vary", "Accept"],
      ["x-own", "1"],
      ["x-request-id", "r1"],
    ]);
  });
});

describe("a native 5xx built to answer a thrown error", () => {
  const sources = [["lightweight", () => Response], ["native", () => NativeResponse]] as const;

  /** The status and body a client reads over HTTP, `complete` false for a failed transfer */
  const read = async (app: Hono) => {
    const server = listen({ fetch: app.fetch, port: 0 });
    await new Promise((resolve) => server.once("listening", resolve));
    try {
      return await new Promise<{ status?: number, complete: boolean, body: string }>((resolve) => {
        const request = httpRequest({ host: "127.0.0.1", port: (server.address() as AddressInfo).port, path: "/target" }, (res) => {
          let body = "";
          res.on("data", (chunk) => { body += chunk; });
          res.on("error", () => {});
          res.on("close", () => resolve({ status: res.statusCode, complete: res.complete, body }));
        });
        request.on("error", () => resolve({ complete: false, body: "" }));
        request.end();
      });
    }
    finally {
      server.close();
    }
  };

  const errorAnswer = (c: Context, Source: typeof Response) => {
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        if (sent++ < 3) controller.enqueue(new TextEncoder().encode("part;"));
        else controller.close();
      },
    });
    return ResponseKernel.resolveResponse(c, new Source(stream, { status: 503 })) as Response;
  };

  const whole = { status: 503, complete: true, body: "part;part;part;" };
  const failing = () => {
    throw new Error("handler failed");
  };

  it.each(sources)("is sent whole from a middleware that reads c.error (%s)", async (_label, source) => {
    const app = serve(bootApp((c) => {
      if (c.error) c.res = errorAnswer(c, source());
    }), failing);
    expect(await read(app)).toEqual(whole);
  });

  it.each(sources)("is sent whole from an app.onError override (%s)", async (_label, source) => {
    const app = serve(bootApp(), failing);
    app.onError((_error, c) => errorAnswer(c, source()));
    expect(await read(app)).toEqual(whole);
  });
});

describe("a thrown error after a returned 5xx", () => {
  it.each([
    ["as it is", () => {}],
    ["replaced", (c: Context) => { c.res = new Response("ok"); }],
  ])("cancels the returned stream, with the answer %s", async (_label, change) => {
    const { stream, state } = trackedStream();
    const app = serve(bootApp((c) => {
      change(c);
      throw new Error("commit failed");
    }), () => new Response(stream, { status: 503 }));
    const response = await app.request("/target");
    expect(response.status).toBe(500);
    expect(state.cancelled).toBe(true);
  });

  it("answers the thrown error's 500 after a returned string body", async () => {
    const app = serve(bootApp(() => {
      throw new Error("commit failed");
    }), () => new Response("down", { status: 503 }));
    const response = await app.request("/target");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: "Server Error" });
    expect(errors).toHaveBeenCalledTimes(1);
  });

  it("leaves a stream that was read", async () => {
    const { stream, state } = trackedStream();
    const app = serve(bootApp(async (c) => {
      await c.res.body!.getReader().read();
      c.res = new Response("ok");
      throw new Error("commit failed");
    }), () => new Response(stream, { status: 503 }));
    expect((await app.request("/target")).status).toBe(500);
    expect(state.cancelled).toBe(false);
    expect(errors).toHaveBeenCalledTimes(1);
  });
});

describe("header rules hold after the context headers are merged", () => {
  // Reads ctx.res, so Hono merges the context's store into the returned Response
  const describingAnotherBody = (c: Context) => {
    c.res.headers.set("Content-Length", "4");
    c.res.headers.set("Content-Encoding", "gzip");
  };

  it.each([204, 205])("sends no Content-Length with a lightweight %i", async (status) => {
    const app = serve(bootApp(undefined, describingAnotherBody), () => new Response(null, { status }));
    const response = await app.request("/target");
    expect(response.status).toBe(status);
    expect(response.headers.get("content-length")).toBeNull();
  });

  it.each([204, 205])("sends no context Content-Length with a %i that is not lightweight", async (status) => {
    const app = serve(bootApp(undefined, describingAnotherBody), () => new NativeResponse(null, { status }));
    expect((await app.request("/target")).headers.get("content-length")).toBeNull();
  });

  it("sends no Content-Encoding or Content-Length with a decoded fetch() result", async () => {
    const zipped = gzipSync("decoded text");
    const upstream: Server = createServer((_req, res) => {
      res.writeHead(200, { "Content-Encoding": "gzip", "Content-Length": String(zipped.length) });
      res.end(zipped);
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    try {
      const url = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/`;
      const app = serve(bootApp(undefined, describingAnotherBody), () => fetch(url));
      const response = await app.request("/target");
      expect(response.headers.get("content-encoding")).toBeNull();
      expect(response.headers.get("content-length")).toBeNull();
      expect(await response.text()).toBe("decoded text");
    }
    finally {
      upstream.close();
    }
  });
});

describe("a stream that is not sent is cancelled", () => {
  it.each([204, 205, 304])("cancels the stream of a lightweight %i", async (status) => {
    const { stream, state } = trackedStream();
    const app = serve(bootApp(), () => new Response(stream, { status }));
    const response = await app.request("/target");
    expect(response.status).toBe(status);
    expect(state.cancelled).toBe(true);
    expect(errors).not.toHaveBeenCalled();
  });

  it("cancels the stream of a Response refused for its status", async () => {
    const { stream, state } = trackedStream();
    const app = serve(bootApp(), () => new Response(stream, { status: 999 }));
    expect((await app.request("/target")).status).toBe(500);
    expect(state.cancelled).toBe(true);
    expect(errors).toHaveBeenCalledTimes(1);
  });

  it.each([204, 999])("causes no second error for a locked stream at %i", async (status) => {
    const { stream } = trackedStream();
    stream.getReader();
    const app = serve(bootApp(), () => new Response(stream, { status }));
    expect((await app.request("/target")).status).toBe(500);
    expect(errors).toHaveBeenCalledTimes(1);
  });

  it("does not cancel a stream another response is sending", async () => {
    const { stream, state } = trackedStream();
    let status = 200;
    const app = serve(bootApp(), () => new Response(stream, { status }));
    const first = await app.request("/target");
    status = 999;
    expect((await app.request("/target")).status).toBe(500);
    expect(state.cancelled).toBe(false);
    expect(await first.text()).toBe("chunk");
  });
});

describe("a refusal keeps its own diagnostic", () => {
  it("when reading the refused body throws", async () => {
    const contract = defineContract()({ index: endpoint.get("/").response(anything) });
    class Refused extends Controller {
      index() {
        const response = new NativeResponse("x");
        Object.defineProperty(response, "body", {
          value: { get cancel(): never { throw new Error("unreadable body"); } },
        });
        return response;
      }
    }
    const app = bootApp();
    Route.api(defineApi({ target: { contract, path: "/api/target", scopes: [] } }), (r) => [
      r.contract(contract, Refused),
    ]).mount(app);
    expect((await app.request("/api/target")).status).toBe(500);
    expect(errors).toHaveBeenCalledTimes(1);
    expect(String(errors.mock.calls[0]![0])).toContain("a contract route cannot answer with a native Response");
  });
});

describe("a contract middleware's answer before the handler step completed", () => {
  const contract = defineContract()({ index: endpoint.get("/").response(anything) });
  const run = async (inner: new () => Middleware) => {
    let finish!: () => void;
    const done = new Promise<void>((resolve) => { finish = resolve; });
    class Slow extends Controller {
      async index() {
        await new Promise((resolve) => setTimeout(resolve, 5));
        finish();
        return { ok: true };
      }
    }
    class Outer extends Middleware {
      async handle(request: never, _res: never, next: (arg: unknown) => Promise<unknown>) {
        const answer = await next(request);
        await done;
        return answer;
      }
    }
    const app = bootApp();
    Route.api(defineApi({ target: { contract, path: "/api/target", scopes: [] } }), (r) => [
      r.middleware(Outer as never, inner as never).contract(contract, Slow),
    ]).mount(app);
    return app.request("/api/target");
  };

  it("is sent even when the handler completes while an outer middleware still runs", async () => {
    class Timeout extends Middleware {
      handle(request: never, _res: never, next: (arg: unknown) => Promise<unknown>) {
        return Promise.race([next(request), Promise.resolve(new Response("gateway timeout", { status: 504 }))]);
      }
    }
    const response = await run(Timeout);
    expect(response.status).toBe(504);
    expect(await response.text()).toBe("gateway timeout");
    expect(errors).not.toHaveBeenCalled();
  });

  it("is refused when the middleware answers after the handler step completed", async () => {
    class Late extends Middleware {
      async handle(request: never, _res: never, next: (arg: unknown) => Promise<unknown>) {
        await next(request);
        return new Response("late", { status: 401 });
      }
    }
    expect((await run(Late)).status).toBe(500);
  });
});

describe("headers for one request are set on the context", () => {
  it("do not stay on a Response kept in a constant", async () => {
    const constant = new Response(null, { status: 204 });
    let count = 0;
    class Cookie extends Middleware {
      async handle(request: never, _res: never, next: (arg: unknown) => Promise<unknown>) {
        const answer = await next(request);
        count += 1;
        return answer;
      }
    }
    const app = bootApp((c) => { c.header("Set-Cookie", `n=${count}`, { append: true }); });
    Route.api(defineApi({}), (r) => [r.middleware(Cookie as never).get("/target", () => constant)]).mount(app);
    expect((await app.request("/target")).headers.getSetCookie()).toEqual(["n=1"]);
    expect((await app.request("/target")).headers.getSetCookie()).toEqual(["n=2"]);
  });
});
