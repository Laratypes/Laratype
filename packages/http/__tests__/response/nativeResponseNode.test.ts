// One pass through the real @hono/node-server adapter on port 0: a native Response (including the adapter's
// lightweight Response installed globally) is sent as it is, and a contract handler's native Response is refused.
import "reflect-metadata";
import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { getRequestListener } from "@hono/node-server";
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Container, depsRegistry } from "@laratype/core";
import { HTTP_APP } from "@laratype/support";
import { defineApi, defineContract, endpoint } from "@laratype/contract";
import {
  Controller, Middleware, RequestKernel, ResponseKernel, Route,
} from "../../src/index";

const anything = { "~standard": { version: 1, vendor: "test", validate: (value: unknown) => ({ value }) } } as const;

/** The native Response, read before @hono/node-server installs its lightweight Response globally. */
const NativeResponse = globalThis.Response;
const NativeRequest = globalThis.Request;

interface RawResponse {
  status: number;
  statusMessage: string;
  headers: IncomingHttpHeaders;
  body: string;
}

const request = (port: number, path: string, method = "GET", headers: Record<string, string> = {}): Promise<RawResponse> => new Promise((resolve, reject) => {
  const req = httpRequest({ host: "127.0.0.1", port, path, method, headers }, (res) => {
    const chunks: Buffer[] = [];
    res.on("data", (chunk: Buffer) => chunks.push(chunk));
    res.on("end", () => resolve({
      status: res.statusCode ?? 0,
      statusMessage: res.statusMessage ?? "",
      headers: res.headers,
      body: Buffer.concat(chunks).toString("utf8"),
    }));
  });
  req.on("error", reject);
  req.end();
});

const streamOf = (chunks: string[]) => new ReadableStream<Uint8Array>({
  start(controller) {
    for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
    controller.close();
  },
});

const sharedBuffer = Buffer.from("shared buffer body");
const sharedBytes = new TextEncoder().encode("shared bytes body");
const sharedBlob = new Blob(["shared blob body"]);
const sharedBodies = [
  ["buffer", sharedBuffer, "shared buffer body"],
  ["bytes", sharedBytes, "shared bytes body"],
  ["blob", sharedBlob, "shared blob body"],
] as const;

/** Holds the first overlapping request until the second arrives, then releases both in arrival order. */
const holdForOverlap = () => new Promise<void>((resolve) => {
  overlapWaiters.push(resolve);
  if (overlapWaiters.length === 1) {
    firstOverlapArrival?.();
    firstOverlapArrival = undefined;
    return;
  }
  for (const release of overlapWaiters.splice(0)) release();
});

let server: Server;
let port = 0;
let contractControllerCalls = 0;
let app: Hono;
let createdLightweight: Response | undefined;
let sharedLightEmpty: Response;
let sharedLightText: Response;
let sharedLightBuffer: Response;
let sharedNativeText: Response;
let sharedNativeOverlapText: Response;
let sharedNativeOverlapStream: Response;
let firstOverlapArrival: (() => void) | undefined;
const overlapWaiters: Array<() => void> = [];
let cancelAppStream: (() => void) | undefined;
let releaseChunkGate: (() => void) | undefined;
let fetchUpstreamUrl = "";

beforeAll(async () => {
  const container = new Container({ deps: depsRegistry });
  app = new Hono();
  container.instance(HTTP_APP, app);
  new RequestKernel(container).boot();
  new ResponseKernel(container).boot();

  const middlewareReturning = (make: () => Response) => class ReturnMiddleware extends Middleware {
    handle(): Promise<unknown> { return make() as unknown as Promise<unknown>; }
  };
  const guard = (make: () => Response) => middlewareReturning(make);

  class DummyController extends Controller {
    index() { return { ok: true }; }
  }
  class MwController extends Controller {
    index() { contractControllerCalls += 1; return { ran: true }; }
  }

  const mwContract = defineContract()({ index: endpoint.get("/").response(anything) });
  const handlerContract = defineContract()({ index: endpoint.get("/").response(anything) });
  class HandlerController extends Controller {
    index() {
      return new Response("contract handler body", { status: 200, headers: { "X-Refused": "1" } });
    }
  }

  app.use(async (c, next) => {
    if (c.req.path.startsWith("/adhoc/shared/")) {
      const id = c.req.header("X-Request-Id");
      if (id) {
        c.header("Set-Cookie", `ctx=${id}; Path=/`);
        c.header("Access-Control-Allow-Origin", `https://${id}.test`);
      }
      await next();
      const late = c.req.header("X-Late");
      if (late) c.res.headers.set("X-Late-Id", late);
      return;
    }
    if (c.req.path === "/adhoc/error" && c.req.header("X-Context")) {
      c.header("X-Context", "1");
      c.header("Set-Cookie", "ctx=1; Path=/");
    }
    await next();
  });

  // Ad-hoc routes: the lightweight Response class installed globally is constructed at request time.
  Route.api(defineApi({}), (r) => [
    r.middleware(middlewareReturning(() => {
      const headers = new Headers({ "Content-Type": "application/json", "Retry-After": "60" });
      headers.append("Set-Cookie", "a=1; Path=/");
      headers.append("Set-Cookie", "b=2; Path=/; HttpOnly");
      return new Response(JSON.stringify({ message: "slow down" }), { status: 429, headers });
    })).get("/adhoc/mw/429", () => ({ shouldNotRun: true })),
    r.middleware(middlewareReturning(() => new Response(null, {
      status: 302,
      headers: { Location: "/login", "X-Redirect": "1" },
    }))).get("/adhoc/mw/redirect", () => ({ shouldNotRun: true })),
    r.middleware(middlewareReturning(() => new Response(null, { status: 204 }))).get("/adhoc/mw/204", () => ({ shouldNotRun: true })),
    r.middleware(middlewareReturning(() => new Response(streamOf(["part1", "part2"]), {
      status: 200,
      headers: { "Content-Type": "text/plain", "X-Stream": "1" },
    }))).get("/adhoc/mw/stream", () => ({ shouldNotRun: true })),
    r.middleware(middlewareReturning(() => {
      const headers = new Headers({ "Content-Type": "text/plain", "X-Cookies": "1" });
      headers.append("Set-Cookie", "a=1; Path=/");
      headers.append("Set-Cookie", "b=2; Path=/");
      return new Response("cookies", { status: 200, headers });
    })).get("/adhoc/mw/cookies", () => ({ shouldNotRun: true })),
    r.middleware(middlewareReturning(() => new Response("boom", {
      status: 500,
      headers: {
        "Content-Type": "text/plain",
        "Content-Disposition": 'inline; filename="error.txt"',
        "Cache-Control": "public, max-age=60",
        "ETag": '"v1"',
        "Location": "/escape",
        "Refresh": "0; url=/escape",
        "X-Why": "kept",
      },
    }))).get("/adhoc/mw/500", () => ({ shouldNotRun: true })),
    r.middleware(middlewareReturning(() => new Response("head-body", {
      status: 200,
      headers: { "Content-Type": "text/plain", "X-Head": "1" },
    }))).get("/adhoc/mw/head", () => ({ shouldNotRun: true })),
    r.middleware(middlewareReturning(() => new Response("denied", {
      status: 403,
      headers: { "X-Reason": "forbidden", "WWW-Authenticate": "Bearer" },
    }))).get("/adhoc/mw/403", () => ({ shouldNotRun: true })),
    r.get("/adhoc/handler/native", () => new NativeResponse(streamOf(["native-", "stream"]), {
      status: 201,
      headers: { "Content-Type": "text/plain", "X-Native": "1" },
    })),
    r.get("/adhoc/handler/403", () => new Response("forbidden", {
      status: 403,
      headers: { "X-Reason": "handler" },
    })),
    r.get("/adhoc/handler/lightweight", () => {
      createdLightweight = new Response("lightweight", { status: 201, headers: { "X-Lightweight": "1" } });
      return createdLightweight;
    }),
    r.get("/adhoc/shared/empty", () => sharedLightEmpty),
    r.get("/adhoc/shared/text", () => sharedLightText),
    r.get("/adhoc/shared/native-text", () => sharedNativeText),
    r.get("/adhoc/shared/native-overlap-text", async () => {
      await holdForOverlap();
      return sharedNativeOverlapText;
    }),
    r.get("/adhoc/shared/native-overlap-stream", async () => {
      await holdForOverlap();
      return sharedNativeOverlapStream;
    }),
    r.get("/adhoc/shared/light-buffer", () => sharedLightBuffer),
    ...sharedBodies.flatMap(([kind, body]) => [
      r.get(`/adhoc/new-body/${kind}`, () => new Response(body as unknown as BodyInit, {
        status: 200,
        headers: { "Content-Type": "text/plain", "X-Body-Kind": kind },
      })),
      r.get(`/adhoc/new-body/${kind}/overlap`, async () => {
        await holdForOverlap();
        return new Response(body as unknown as BodyInit, {
          status: 200,
          headers: { "Content-Type": "text/plain", "X-Body-Kind": kind },
        });
      }),
    ]),
    r.get("/adhoc/error", () => Response.error()),
    r.get("/adhoc/disconnect", () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("first;"));
      },
      cancel() {
        cancelAppStream?.();
      },
    }), { status: 200, headers: { "Content-Type": "text/plain" } })),
    r.get("/adhoc/chunked-gate", () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      releaseChunkGate = release;
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(new TextEncoder().encode("first;"));
          await gate;
          controller.enqueue(new TextEncoder().encode("last;"));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "Content-Type": "text/plain" } });
    }),
    r.get("/adhoc/fetch-stream", async () => fetch(fetchUpstreamUrl)),
    r.get("/adhoc/bodyless/204", () => new Response("body", {
      status: 204,
      headers: { "Content-Type": "text/plain", "Content-Length": "4" },
    })),
    r.get("/adhoc/bodyless/205", () => new Response("body", {
      status: 205,
      headers: { "Content-Type": "text/plain", "Content-Length": "4" },
    })),
    r.get("/adhoc/bodyless/304", () => new Response("body", {
      status: 304,
      headers: { "Content-Type": "text/plain", "Content-Length": "4" },
    })),
    r.get("/adhoc/drained", async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("drained"));
          controller.close();
        },
      });
      const reader = stream.getReader();
      while (!(await reader.read()).done) {
        // read it to the end, then release the lock
      }
      reader.releaseLock();
      return new Response(stream);
    }),
    r.get("/adhoc/drained-native", async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("drained"));
          controller.close();
        },
      });
      const reader = stream.getReader();
      while (!(await reader.read()).done) {
        // read it to the end, then release the lock
      }
      reader.releaseLock();
      return new NativeResponse(stream);
    }),
  ]).mount(app);

  Route.api(defineApi({ target: { contract: mwContract, path: "/api/contract-mw", scopes: [] } }), (r) => [
    r.middleware(guard(() => new Response("blocked", {
      status: 403,
      headers: { "X-Guard": "1" },
    }))).contract(mwContract, MwController as never),
  ]).mount(app);

  Route.api(defineApi({ target: { contract: handlerContract, path: "/api/contract-handler", scopes: [] } }), (r) => [
    r.contract(handlerContract, HandlerController as never),
  ]).mount(app);

  server = createServer(getRequestListener(app.fetch));
  sharedLightEmpty = new Response(null, {
    status: 401,
    headers: { "WWW-Authenticate": "Bearer", "Set-Cookie": "own=1; Path=/" },
  });
  sharedLightText = new Response("shared text", {
    status: 200,
    headers: { "X-Shared": "1", "Set-Cookie": "own=2; Path=/" },
  });
  sharedNativeText = new NativeResponse("shared native text", {
    status: 200,
    headers: { "Content-Type": "text/plain", "X-Shared-Native": "1", "Set-Cookie": "shared=1; Path=/" },
  });
  sharedNativeOverlapText = new NativeResponse("shared overlay text", {
    status: 200,
    headers: { "Content-Type": "text/plain", "X-Shared-Overlap": "1", "Set-Cookie": "overlap=1; Path=/" },
  });
  sharedNativeOverlapStream = new NativeResponse(streamOf(["shared ", "overlap stream"]), {
    status: 200,
    headers: { "Content-Type": "text/plain", "X-Shared-Overlap-Stream": "1", "Set-Cookie": "overlap-stream=1; Path=/" },
  });
  sharedLightBuffer = new Response(Buffer.from("shared buffer body") as unknown as BodyInit, {
    status: 200,
    headers: { "Content-Type": "text/plain", "X-Shared-Buffer": "1" },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  expect(globalThis.Response).not.toBe(NativeResponse);
  expect(globalThis.Request).not.toBe(NativeRequest);
});

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  contractControllerCalls = 0;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  Object.defineProperty(globalThis, "Response", { configurable: true, writable: true, value: NativeResponse });
  Object.defineProperty(globalThis, "Request", { configurable: true, writable: true, value: NativeRequest });
});

describe("native Response through @hono/node-server", () => {
  it("sends a lightweight middleware Response as it is (429, headers, every Set-Cookie)", async () => {
    const response = await request(port, "/adhoc/mw/429");
    expect(response.status).toBe(429);
    expect(response.headers["content-type"]).toBe("application/json");
    expect(response.headers["retry-after"]).toBe("60");
    expect(response.headers["set-cookie"]).toEqual(["a=1; Path=/", "b=2; Path=/; HttpOnly"]);
    expect(response.body).toBe(JSON.stringify({ message: "slow down" }));
  });

  it("sends 403, a redirect, 204 and HEAD through the adapter", async () => {
    const forbidden = await request(port, "/adhoc/mw/403");
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers["x-reason"]).toBe("forbidden");
    expect(forbidden.headers["www-authenticate"]).toBe("Bearer");
    expect(forbidden.body).toBe("denied");

    const redirect = await request(port, "/adhoc/mw/redirect");
    expect(redirect.status).toBe(302);
    expect(redirect.headers.location).toBe("/login");
    expect(redirect.headers["x-redirect"]).toBe("1");
    expect(redirect.body).toBe("");

    const noContent = await request(port, "/adhoc/mw/204");
    expect(noContent.status).toBe(204);
    expect(noContent.headers["content-type"]).toBeUndefined();
    expect(noContent.body).toBe("");

    const head = await request(port, "/adhoc/mw/head", "HEAD");
    expect(head.status).toBe(200);
    expect(head.headers["x-head"]).toBe("1");
    expect(head.body).toBe("");
  });

  it("streams a lightweight and a native Response body, and keeps two Set-Cookie headers", async () => {
    const lightweightStream = await request(port, "/adhoc/mw/stream");
    expect(lightweightStream.status).toBe(200);
    expect(lightweightStream.headers["x-stream"]).toBe("1");
    expect(lightweightStream.body).toBe("part1part2");

    const nativeStream = await request(port, "/adhoc/handler/native");
    expect(nativeStream.status).toBe(201);
    expect(nativeStream.headers["x-native"]).toBe("1");
    expect(nativeStream.body).toBe("native-stream");

    const cookies = await request(port, "/adhoc/mw/cookies");
    expect(cookies.headers["set-cookie"]).toEqual(["a=1; Path=/", "b=2; Path=/"]);
    expect(cookies.headers["x-cookies"]).toBe("1");
  });

  it("scrubs a returned 5xx Response's headers only, keeping status, body and body headers", async () => {
    const response = await request(port, "/adhoc/mw/500");
    expect(response.status).toBe(500);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers.etag).toBeUndefined();
    expect(response.headers.location).toBeUndefined();
    expect(response.headers.refresh).toBeUndefined();
    expect(response.headers["content-disposition"]).toBe('inline; filename="error.txt"');
    expect(response.headers["x-why"]).toBe("kept");
    expect(response.body).toBe("boom");
  });

  it("sends a new Response copy each time and leaves a shared lightweight Response unchanged", async () => {
    const beforeEmpty = [...sharedLightEmpty.headers];
    const beforeText = [...sharedLightText.headers];
    for (const [path, id, status, body, ownCookie] of [
      ["/adhoc/shared/empty", "a", 401, "", "own=1; Path=/"],
      ["/adhoc/shared/empty", "b", 401, "", "own=1; Path=/"],
      ["/adhoc/shared/text", "a", 200, "shared text", "own=2; Path=/"],
      ["/adhoc/shared/text", "b", 200, "shared text", "own=2; Path=/"],
      ["/adhoc/shared/text", "", 200, "shared text", "own=2; Path=/"],
    ] as const) {
      const response = await request(port, path, "GET", id ? { "X-Request-Id": id, "X-Late": id } : {});
      expect(response.status, `${path} ${id}`).toBe(status);
      expect(response.body, `${path} ${id}`).toBe(body);
      const cookies = [...(response.headers["set-cookie"] ?? [])].sort();
      expect(cookies, `${path} ${id}`).toEqual([ownCookie, ...(id ? [`ctx=${id}; Path=/`] : [])].sort());
      if (id) {
        expect(response.headers["access-control-allow-origin"], id).toBe(`https://${id}.test`);
        expect(response.headers["x-late-id"], id).toBe(id);
      } else {
        expect(response.headers["x-late-id"]).toBeUndefined();
      }
    }
    expect([...sharedLightEmpty.headers]).toEqual(beforeEmpty);
    expect([...sharedLightText.headers]).toEqual(beforeText);
    expect(sharedLightEmpty.headers.getSetCookie()).toEqual(["own=1; Path=/"]);
    expect(sharedLightText.headers.getSetCookie()).toEqual(["own=2; Path=/"]);
    expect(sharedLightEmpty.headers.get("access-control-allow-origin")).toBeNull();
    expect(sharedLightText.headers.get("x-late-id")).toBeNull();
  });

  const withTimeout = <T>(promise: Promise<T>, label: string): Promise<T> => Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`timed out: ${label}`)), 2_000)),
  ]);

  it("answers a logged 500 on the second use of a shared native string-body Response, without the first request's headers or cookies", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const first = await request(port, "/adhoc/shared/native-text", "GET", { "X-Request-Id": "first" });
    expect(first.status).toBe(200);
    expect(first.body).toBe("shared native text");
    expect(first.headers["x-shared-native"]).toBe("1");
    expect([...(first.headers["set-cookie"] ?? [])].sort()).toEqual(["ctx=first; Path=/", "shared=1; Path=/"].sort());

    const second = await request(port, "/adhoc/shared/native-text", "GET", { "X-Request-Id": "second" });
    expect(second.status).toBe(500);
    expect(JSON.parse(second.body)).toEqual({ message: "Server Error" });
    expect(second.headers["x-shared-native"]).toBeUndefined();
    expect(second.headers["set-cookie"]).toBeUndefined();
    expect(second.headers["access-control-allow-origin"]).toBe("https://second.test");
    expect(errors).toHaveBeenCalledTimes(1);
    expect((errors.mock.calls[0]![0] as Error).message).toContain("build a new Response for each request");
  });

  it("answers a logged 500 for an overlapping second use of a shared native Response with a body, without the first request's headers or cookies", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const cases = [
      ["/adhoc/shared/native-overlap-text", "shared overlay text", "x-shared-overlap", "overlap=1; Path=/"],
      ["/adhoc/shared/native-overlap-stream", "shared overlap stream", "x-shared-overlap-stream", "overlap-stream=1; Path=/"],
    ] as const;
    for (const [path, body, sharedHeader, sharedCookie] of cases) {
      errors.mockClear();
      const firstEntered = new Promise<void>((resolve) => {
        firstOverlapArrival = resolve;
      });
      const firstRequest = request(port, path, "GET", { "X-Request-Id": "first", "X-Late": "first" });
      await withTimeout(firstEntered, `${path} first arrival`);
      const secondRequest = request(port, path, "GET", { "X-Request-Id": "second", "X-Late": "second" });
      const [first, second] = await Promise.all([firstRequest, secondRequest]);

      expect(first.status, path).toBe(200);
      expect(first.body, path).toBe(body);
      expect(first.headers[sharedHeader], path).toBe("1");
      expect(first.headers["access-control-allow-origin"], path).toBe("https://first.test");
      expect(first.headers["x-late-id"], path).toBe("first");
      expect([...(first.headers["set-cookie"] ?? [])].sort(), path).toEqual([sharedCookie, "ctx=first; Path=/"].sort());

      expect(second.status, path).toBe(500);
      expect(JSON.parse(second.body), path).toEqual({ message: "Server Error" });
      expect(second.headers[sharedHeader], path).toBeUndefined();
      expect(second.headers["set-cookie"], path).toBeUndefined();
      expect(second.headers["access-control-allow-origin"], path).toBe("https://second.test");
      expect(errors, path).toHaveBeenCalledTimes(1);
      expect((errors.mock.calls[0]![0] as Error).message, path).toContain("build a new Response for each request");
    }
  });

  it("sends a new Response built from a shared Buffer, Uint8Array or Blob on every request, in a row and overlapping", async () => {
    for (const [kind, , expected] of sharedBodies) {
      const path = `/adhoc/new-body/${kind}`;
      for (let index = 0; index < 3; index += 1) {
        const response = await request(port, path);
        expect(response.status, `${path} ${index}`).toBe(200);
        expect(response.headers["x-body-kind"], `${path} ${index}`).toBe(kind);
        expect(response.body, `${path} ${index}`).toBe(expected);
      }
      const overlapPath = `${path}/overlap`;
      const firstEntered = new Promise<void>((resolve) => {
        firstOverlapArrival = resolve;
      });
      const firstRequest = request(port, overlapPath);
      await withTimeout(firstEntered, `${overlapPath} first arrival`);
      const secondRequest = request(port, overlapPath);
      const [first, second] = await Promise.all([firstRequest, secondRequest]);
      for (const [label, response] of [["first", first], ["second", second]] as const) {
        expect(response.status, `${overlapPath} ${label}`).toBe(200);
        expect(response.headers["x-body-kind"], `${overlapPath} ${label}`).toBe(kind);
        expect(response.body, `${overlapPath} ${label}`).toBe(expected);
      }
    }
  });

  it("sends a shared lightweight Response with a Buffer body on both requests", async () => {
    for (const label of ["first", "second"]) {
      const response = await request(port, "/adhoc/shared/light-buffer");
      expect(response.status, label).toBe(200);
      expect(response.headers["x-shared-buffer"], label).toBe("1");
      expect(response.body, label).toBe("shared buffer body");
    }
  });

  it("cancels an app-built stream when the client disconnects", async () => {
    let resolveCancelled!: () => void;
    const cancelled = new Promise<void>((resolve) => {
      resolveCancelled = resolve;
    });
    cancelAppStream = () => resolveCancelled();
    const req = httpRequest({ host: "127.0.0.1", port, path: "/adhoc/disconnect" }, (res) => {
      res.once("data", () => {
        res.destroy();
        req.destroy();
      });
      res.on("error", () => {});
    });
    req.on("error", () => {});
    req.end();
    await withTimeout(cancelled, "app stream cancellation");
    cancelAppStream = undefined;
  });

  it("closes the upstream of a returned fetch stream when the client disconnects", async () => {
    let resolveUpstreamClosed!: () => void;
    const upstreamClosed = new Promise<void>((resolve) => {
      resolveUpstreamClosed = resolve;
    });
    const upstream = createServer((_request, response) => {
      response.writeHead(200, { "Content-Type": "text/plain" });
      response.write("first;");
      response.on("close", () => resolveUpstreamClosed());
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const upstreamPort = (upstream.address() as AddressInfo).port;
    fetchUpstreamUrl = `http://127.0.0.1:${upstreamPort}/`;
    try {
      const req = httpRequest({ host: "127.0.0.1", port, path: "/adhoc/fetch-stream" }, (res) => {
        res.once("data", () => {
          res.destroy();
          req.destroy();
        });
        res.on("error", () => {});
      });
      req.on("error", () => {});
      req.end();
      await withTimeout(upstreamClosed, "fetch upstream close");
    } finally {
      fetchUpstreamUrl = "";
      upstream.closeAllConnections();
      await new Promise<void>((resolve, reject) => upstream.close((error) => (error ? reject(error) : resolve())));
    }
  });

  it("delivers the first streamed chunk before the last one is produced", async () => {
    const chunks: string[] = [];
    let resolveFirst!: () => void;
    const firstChunk = new Promise<void>((resolve) => {
      resolveFirst = resolve;
    });
    const finished = new Promise<string>((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port, path: "/adhoc/chunked-gate" }, (res) => {
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          chunks.push(chunk);
          if (chunks.join("").includes("first;")) resolveFirst();
        });
        res.on("end", () => resolve(chunks.join("")));
        res.on("error", reject);
      });
      req.on("error", reject);
      req.end();
    });
    try {
      await withTimeout(firstChunk, "first chunk before the gate");
      expect(chunks.join("")).toContain("first;");
      expect(chunks.join("")).not.toContain("last;");
      releaseChunkGate?.();
      expect(await withTimeout(finished, "chunked body end")).toBe("first;last;");
    } finally {
      releaseChunkGate?.();
      releaseChunkGate = undefined;
    }
  });

  it.each([
    ["/adhoc/bodyless/204", 204],
    ["/adhoc/bodyless/205", 205],
    ["/adhoc/bodyless/304", 304],
  ] as const)("sends a lightweight %s Response with a body without the body or Content-Length", async (path, status) => {
    const response = await request(port, path);
    expect(response.status).toBe(status);
    expect(response.body).toBe("");
    if (status !== 304) expect(response.headers["content-length"]).toBeUndefined();
  });

  it("answers a logged generic 500 for Response.error() with and without context headers", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const withContext of [false, true]) {
      const response = await request(port, "/adhoc/error", "GET", withContext ? { "X-Context": "1" } : {});
      expect(response.status).toBe(500);
      expect(JSON.parse(response.body)).toEqual({ message: "Server Error" });
      expect(response.headers["x-context"], String(withContext)).toBe(withContext ? "1" : undefined);
      expect(response.headers["set-cookie"]).toBeUndefined();
    }
    expect(errors).toHaveBeenCalledTimes(2);
    expect((errors.mock.calls[0]![0] as Error).message).toContain("the response status 0 cannot be sent");
  });

  it("answers a logged generic 500 for a drained stream in a lightweight and a native Response", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const path of ["/adhoc/drained", "/adhoc/drained-native"]) {
      errors.mockClear();
      const response = await request(port, path);
      expect(response.status, path).toBe(500);
      expect(JSON.parse(response.body), path).toEqual({ message: "Server Error" });
      expect(errors, path).toHaveBeenCalledTimes(1);
      if (path === "/adhoc/drained") {
        expect((errors.mock.calls[0]![0] as Error).message, path).toMatch(/body has already been read/);
      }
    }
  });

  it("returns a new lightweight Response copy without materializing its cached body", async () => {
    const response = await app.fetch(new NativeRequest("http://localhost/adhoc/handler/lightweight"));
    expect(response).not.toBe(createdLightweight);
    // The private cache tuple the lightweight class keeps is still there: the body getter never materialized it
    expect(Object.getOwnPropertySymbols(response).some((key) => key.description === "cache")).toBe(true);
    expect(Object.getOwnPropertySymbols(createdLightweight!).some((key) => key.description === "cache")).toBe(true);
    expect(response.status).toBe(201);
    expect(response.headers.get("x-lightweight")).toBe("1");
    expect(await response.text()).toBe("lightweight");
  });

  it("sends a contract middleware Response as is and refuses a contract handler Response as the generic 500", async () => {
    const denied = await request(port, "/api/contract-mw");
    expect(denied.status).toBe(403);
    expect(denied.headers["x-guard"]).toBe("1");
    expect(denied.body).toBe("blocked");
    expect(contractControllerCalls).toBe(0);

    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const refused = await request(port, "/api/contract-handler");
    expect(refused.status).toBe(500);
    expect(JSON.parse(refused.body)).toEqual({ message: "Server Error" });
    expect(refused.headers["x-refused"]).toBeUndefined();
    expect(refused.headers["cache-control"]).toBe("no-store");
    expect(errors).toHaveBeenCalledTimes(1);
    expect((errors.mock.calls[0]![0] as Error).message).toContain(
      "a contract route cannot answer with a native Response once the handler step has completed",
    );
  });
});
