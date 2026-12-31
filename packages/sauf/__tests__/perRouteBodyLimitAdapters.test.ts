// H48 #382: the raised route's deferred read over the real serving adapters. The Node adapter (@hono/node-server) and
// Bun.serve hand the fetch handler a Request the same way; they differ in how a chunked body reaches it (a Node
// stream wrapper vs Bun's ReadableStream) and in whether the fetch client sets Content-Length on a string body, so the
// test drives both a declared-length body and a chunked stream on whichever adapter the running runtime provides.
import "reflect-metadata";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { serve } from "@hono/node-server";
import type { ServerType } from "@hono/node-server";
import { Hono } from "hono";
import { z } from "zod";
import { Container, depsRegistry, setConfigs } from "@laratype/core";
import { HTTP_APP } from "@laratype/support";
import { defineApi, defineContract, endpoint } from "@laratype/contract";
import { Controller, RequestKernel, ResponseKernel, Route } from "@laratype/http";
import type { Ctx } from "@laratype/http";

interface AdapterServer {
  origin: string;
  close: () => Promise<void>;
}

const store = globalThis as { __laratype_configs?: unknown };

/** A Bun server when the test runs under Bun, otherwise the Node adapter the tests run on. */
const listen = async (app: Hono): Promise<AdapterServer | undefined> => {
  const bun = (globalThis as {
    Bun?: { serve: (options: { fetch: typeof app.fetch; port: number; hostname: string }) => { port: number; stop: (force?: boolean) => void } };
  }).Bun;
  if (bun !== undefined) {
    const server = bun.serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
    return {
      origin: `http://127.0.0.1:${server.port}`,
      close: async () => { server.stop(true); },
    };
  }
  let server: ServerType | undefined;
  try {
    server = await new Promise<ServerType>((resolve, reject) => {
      const listening = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, () => resolve(listening));
      listening.on("error", reject);
    });
  } catch {
    return undefined;
  }
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    close: () => new Promise<void>((resolve) => server!.close(() => resolve())),
  };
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

const boot = (): Hono => {
  // Route.api runs at module import, before ConfigLoadServiceProvider fills the config store; the mount resolves
  // the route's body limit once the config is loaded
  const routes = Route.api(itemsApi, (r) => [
    r.contract(items, Items, { bodyLimit: { json: 4_096 } }),
  ]);
  setConfigs({ http: { bodyLimit: { json: 128 } } });
  const container = new Container({ deps: depsRegistry });
  const app = new Hono();
  container.instance(HTTP_APP, app);
  new RequestKernel(container).boot();
  new ResponseKernel(container).boot();
  routes.mount(app);
  return app;
};

describe("the per-route body limit over the serving adapters (H48 #382)", () => {
  let adapter: AdapterServer | undefined;

  beforeAll(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    adapter = await listen(boot());
    if (adapter === undefined) store.__laratype_configs = undefined;
  });

  afterAll(async () => {
    delete store.__laratype_configs;
    vi.restoreAllMocks();
    if (adapter !== undefined) await adapter.close();
  });

  it("reads a raised route's body in the request step with a declared Content-Length and a chunked stream", async () => {
    expect(adapter).toBeDefined();
    const { origin } = adapter!;
    const url = `${origin}/api/items/store`;
    // Above the app cap (128) and under the raised route cap (4096), sent with a Content-Length by fetch
    const declared = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "a".repeat(400) }),
    });
    expect(declared.status).toBe(201);
    expect(await declared.json()).toEqual({ name: "a".repeat(400) });
    // A chunked body with no Content-Length follows the route's counting stream at the raised cap too
    const chunkedBody = new TextEncoder().encode(JSON.stringify({ name: "b".repeat(400) }));
    const stream = (bytes: Uint8Array) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (let at = 0; at < bytes.length; at += 64) controller.enqueue(bytes.slice(at, at + 64));
          controller.close();
        },
      });
    const init = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: stream(chunkedBody),
      duplex: "half",
    } as RequestInit & { duplex: "half" };
    const chunked = await fetch(url, init);
    expect(chunked.status).toBe(201);
    expect(await chunked.json()).toEqual({ name: "b".repeat(400) });
    // Over the raised cap is the framework 413 on the chunked path (no Content-Length to short-circuit it)
    const over = new TextEncoder().encode(JSON.stringify({ name: "c".repeat(5_000) }));
    const refused = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: stream(over),
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    expect(refused.status).toBe(413);
    expect(await refused.text()).toBe("Payload Too Large");
  });
});
