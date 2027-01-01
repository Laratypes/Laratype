// Run with bun by response/nativeResponsePutBack.test.ts: prints what a returned native 5xx sends on Bun, as one JSON line.
import "reflect-metadata";
import { Hono } from "hono";
import type { Context } from "hono";
import { Container, depsRegistry } from "@laratype/core";
import { HTTP_APP } from "@laratype/support";
import { defineApi } from "@laratype/contract";
import { RequestKernel, ResponseKernel, Route } from "../../src/index";

/** A stream the app builds, with whether it was cancelled. */
const source = () => {
  const state = { cancelled: false, pulls: 0 };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.pulls++ === 0) controller.enqueue(new TextEncoder().encode("down"));
      else controller.close();
    },
    cancel() { state.cancelled = true; },
  }, { highWaterMark: 0 });
  return { stream, state };
};

const bootApp = (use: (c: Context) => unknown) => {
  const container = new Container({ deps: depsRegistry });
  const app = new Hono();
  container.instance(HTTP_APP, app);
  new RequestKernel(container).boot();
  new ResponseKernel(container).boot();
  app.use(async (c, next) => {
    await next();
    await use(c);
  });
  return app;
};

const readOne = async (c: Context) => {
  const reader = c.res.body!.getReader();
  await reader.read();
  reader.releaseLock();
};

interface Case {
  /** The handler's 5xx body: a string, which Bun takes over, or a stream the app builds. */
  readonly body: "string" | "stream";
  readonly use: (c: Context, other: ReadableStream) => unknown;
  readonly thrown?: boolean;
}

const cases: Record<string, Case> = {
  untouched: { body: "string", use: () => {} },
  replaced: { body: "string", use: (c) => { c.res = new Response("ok"); } },
  read: { body: "string", use: (c) => c.res.text() },
  locked: { body: "string", use: (c) => { c.res.body!.getReader(); } },
  thrown: { body: "string", thrown: true, use: (c) => { c.res = new Response("ok"); } },
  streamReplaced: { body: "stream", use: (c) => { c.res = new Response("ok"); } },
  released: { body: "stream", use: async (c) => { await readOne(c); c.res = new Response("ok"); } },
  wrapped: { body: "stream", use: (c) => { c.res = new Response(c.res.body, { status: 200 }); } },
  subRequest: {
    body: "stream",
    use: async (c, other) => {
      const sub = bootApp(() => {});
      Route.api(defineApi({}), (r) => [r.get("/f", () => new Response(other))]).mount(sub);
      c.res = await sub.request("/f");
    },
  },
  kernelCopy: {
    body: "stream",
    use: (c, other) => { c.res = ResponseKernel.resolveResponse(c, new Response(other)) as Response; },
  },
};

const log = console.log;
console.log = () => {};
console.error = () => {};
const results: Record<string, unknown> = {};
for (const [name, { body, use, thrown }] of Object.entries(cases)) {
  const own = source();
  const other = source();
  const app = bootApp((c) => use(c, other.stream));
  const make = () => {
    if (thrown) throw new Error("boom");
    return new Response(body === "string" ? "down" : own.stream, {
      status: 503,
      headers: { "Content-Type": "text/plain", "Retry-After": "5" },
    });
  };
  Route.api(defineApi({}), (r) => [r.get("/target", make)]).mount(app);
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: app.fetch });
  const response = await fetch(`http://127.0.0.1:${server.port}/target`);
  results[name] = {
    status: response.status,
    body: await response.text(),
    type: response.headers.get("content-type"),
    retry: response.headers.get("retry-after"),
    ownCancelled: own.state.cancelled,
    otherCancelled: other.state.cancelled,
  };
  server.stop(true);
}
log(JSON.stringify(results));
process.exit(0);

declare const Bun: {
  serve: (options: { port: number; hostname: string; fetch: Hono["fetch"] }) => { port: number; stop: (force?: boolean) => void };
};
