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

const request = (port: number, path: string, method = "GET"): Promise<RawResponse> => new Promise((resolve, reject) => {
  const req = httpRequest({ host: "127.0.0.1", port, path, method }, (res) => {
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

let server: Server;
let port = 0;
let contractControllerCalls = 0;
let app: Hono;
let createdLightweight: Response | undefined;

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
        "Cache-Control": "public, max-age=60",
        "ETag": '"v1"',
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

  it("scrubs a returned 5xx Response's headers only, keeping status and body", async () => {
    const response = await request(port, "/adhoc/mw/500");
    expect(response.status).toBe(500);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers.etag).toBeUndefined();
    expect(response.headers["x-why"]).toBe("kept");
    expect(response.body).toBe("boom");
  });

  it("returns the lightweight Response without materializing its cached body", async () => {
    const response = await app.fetch(new NativeRequest("http://localhost/adhoc/handler/lightweight"));
    expect(response).toBe(createdLightweight);
    // The private cache tuple the lightweight class keeps is still there: the body getter never materialized it
    expect(Object.getOwnPropertySymbols(response).some((key) => key.description === "cache")).toBe(true);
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
    expect((errors.mock.calls[0]![0] as Error).message).toContain("cannot return a native Response");
  });
});
