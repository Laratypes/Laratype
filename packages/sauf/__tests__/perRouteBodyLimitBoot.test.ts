// H48 #382: Route.api() runs at module import, before ConfigLoadServiceProvider loads app/config/http.ts; the route
// body limit must resolve at mount against the loaded config. Boots like `sauf dev` with the real config file fixture.
import "reflect-metadata";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { z } from "zod";
import { Container, depsRegistry, Facade } from "@laratype/core";
import { ConfigLoadServiceProvider, HTTP_APP, RouteAppServiceProvider, RouteRegistry, bootProviders, setAppManifest } from "@laratype/support";
import type { AppManifest } from "@laratype/support";
import { defineApi, defineContract, endpoint } from "@laratype/contract";
import { Controller, RequestKernel, ResponseKernel, Route } from "@laratype/http";
import type { Ctx } from "@laratype/http";
import { routeRow } from "../src/commands/route/list";

const store = globalThis as { __laratype_configs?: unknown; __laratype_config?: unknown; __laratype_manifest?: unknown };

afterEach(() => {
  delete store.__laratype_configs;
  delete store.__laratype_config;
  delete store.__laratype_manifest;
  Facade.setFacadeApplication(undefined);
  vi.restoreAllMocks();
});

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

const json = (name: string) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ name }),
});

const urlencoded = (body: string) => ({
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body,
});

const manifestWithConfig = (): AppManifest => ({
  configs: [
    { name: "config", path: "app/config/config.ts", load: () => import("./fixtures/h48-body-limit/config") },
    { name: "http", path: "app/config/http.ts", load: () => import("./fixtures/h48-body-limit/http") },
  ],
  routes: [],
  commands: [],
  models: [],
  migrations: [],
  seeders: [],
  factories: [],
  modules: [],
  lang: [],
});

describe("per-route body limit at the real app boot (H48 #382)", () => {
  it("resolves RouteEntry.bodyLimit, the request path and the route:list row from the real app config file", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    // Route.api() runs at import time, before ConfigLoadServiceProvider boot reads app/config/http.ts
    const routes = Route.api(itemsApi, (r) => [
      r.contract(items, Items, { bodyLimit: { form: 500 } }),
    ]);
    class H48RouteProvider extends RouteAppServiceProvider {
      routes() {
        return routes.mount(this.apps);
      }
    }
    setAppManifest(manifestWithConfig());
    const app = new Hono();
    const container = new Container({ deps: depsRegistry }).instance(HTTP_APP, app);
    await bootProviders(container, [ConfigLoadServiceProvider, RequestKernel, ResponseKernel, H48RouteProvider]);

    const entry = RouteRegistry.current().routes.find((route) => route.name === "items.form")!;
    expect(entry.bodyLimit).toEqual({ json: 2_000, form: 500, multipart: 10_485_760 });
    expect(routeRow(entry)["Body limit"]).toBe("form: 500");
    // The app's real json cap (2 000) applies to the kind the route does not set; the default 1 MiB would allow it
    const jsonOver = await app.request("/api/items/store", json("a".repeat(3_000)));
    expect(jsonOver.status).toBe(413);
    expect((await app.request("/api/items/store", json("ada"))).status).toBe(201);
    // The route's form cap (500) lowers the app form cap
    expect((await app.request("/api/items/form", urlencoded(`name=${"a".repeat(600)}`))).status).toBe(413);
    expect((await app.request("/api/items/form", urlencoded("name=ada"))).status).toBe(201);
  });
});
