// Run with bun by response/nativeResponsePutBack.test.ts: prints what a returned native 5xx sends on Bun, as one JSON line.
import "reflect-metadata";
import { Hono } from "hono";
import type { Context } from "hono";
import { Container, depsRegistry } from "@laratype/core";
import { HTTP_APP } from "@laratype/support";
import { defineApi } from "@laratype/contract";
import { RequestKernel, ResponseKernel, Route } from "../../src/index";

const uses: Record<string, (c: Context) => unknown> = {
  untouched: () => {},
  replaced: (c) => { c.res = new Response("ok"); },
  read: (c) => c.res.text(),
  locked: (c) => { c.res.body!.getReader(); },
  thrown: (c) => { c.res = new Response("ok"); },
};

const log = console.log;
console.log = () => {};
console.error = () => {};
const results: Record<string, unknown> = {};
for (const [name, use] of Object.entries(uses)) {
  const container = new Container({ deps: depsRegistry });
  const app = new Hono();
  container.instance(HTTP_APP, app);
  new RequestKernel(container).boot();
  new ResponseKernel(container).boot();
  app.use(async (c, next) => {
    await next();
    await use(c);
  });
  const make = () => {
    if (name === "thrown") throw new Error("boom");
    return new Response("down", { status: 503, headers: { "Content-Type": "text/plain", "Retry-After": "5" } });
  };
  Route.api(defineApi({}), (r) => [r.get("/target", make)]).mount(app);
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: app.fetch });
  const response = await fetch(`http://127.0.0.1:${server.port}/target`);
  results[name] = {
    status: response.status,
    body: await response.text(),
    type: response.headers.get("content-type"),
    retry: response.headers.get("retry-after"),
  };
  server.stop(true);
}
log(JSON.stringify(results));
process.exit(0);

declare const Bun: {
  serve: (options: { port: number; hostname: string; fetch: Hono["fetch"] }) => { port: number; stop: (force?: boolean) => void };
};
