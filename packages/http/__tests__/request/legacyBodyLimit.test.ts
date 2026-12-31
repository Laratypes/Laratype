// H48 #382: a 0.5 route has no per-route body limit (docs/v1/http.md › Default body limit › Per-route body limit), and
// an invalid or missing route cap value falls back to the app cap instead of disabling it.
import "reflect-metadata";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { HonoRequest } from "hono/request";
import { Container, depsRegistry, setConfigs } from "@laratype/core";
import { HTTP_APP } from "@laratype/support";
import { enforceBodyLimit, routeRaisesBodyLimit } from "../../src/request/bodyLimit";
import { readBody } from "../../src/request/input";
import { Controller, Middleware, RequestKernel, ResponseKernel, defineRouteGroup } from "../../src/index";
import type { ResolvedBodyLimit } from "../../src/index";

const store = globalThis as { __laratype_configs?: unknown };

afterEach(() => {
  delete store.__laratype_configs;
  vi.restoreAllMocks();
});

const quiet = () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  return vi.spyOn(console, "error").mockImplementation(() => {});
};

const bootApp = (bodyLimit: { json?: number | false; form?: number | false }): Hono => {
  setConfigs({ http: { bodyLimit } });
  const container = new Container({ deps: depsRegistry });
  const app = new Hono();
  container.instance(HTTP_APP, app);
  new RequestKernel(container).boot();
  new ResponseKernel(container).boot();
  return app;
};

class Legacy extends Controller {
  store() {
    return { ok: true };
  }
}

const NO_KEY = Symbol("no key");

describe("a 0.5 route has no per-route body limit (H48 #382)", () => {
  const mountLegacy = (app: Hono, bodyLimit: unknown = NO_KEY, middlewareCalls?: number[]) => {
    class Refuse extends Middleware {
      handle() {
        middlewareCalls?.push(1);
        return new Response("Unauthorized", { status: 401 });
      }
    }
    const route: Record<string, unknown> = {
      path: "/legacy",
      method: "post",
      controller: [Legacy, "store"],
      middleware: [Refuse],
    };
    if (bodyLimit !== NO_KEY) route.bodyLimit = bodyLimit;
    defineRouteGroup("/api", route as never, { apps: app } as never);
  };

  const sendChunked = async (bodyLimit: unknown, contentType: "json" | "form") => {
    const app = bootApp({ json: 1_024, form: 1_024 });
    const calls: number[] = [];
    mountLegacy(app, bodyLimit, calls);
    const chunkSize = 256;
    const payload = new TextEncoder().encode(
      contentType === "json" ? JSON.stringify({ name: "a".repeat(24 * chunkSize) }) : `name=${"a".repeat(24 * chunkSize)}`,
    );
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        const at = pulled * chunkSize;
        if (at >= payload.length) {
          controller.close();
          return;
        }
        pulled += 1;
        controller.enqueue(payload.slice(at, at + chunkSize));
      },
    });
    const init = {
      method: "post",
      headers: { "Content-Type": contentType === "json" ? "application/json" : "application/x-www-form-urlencoded" },
      body,
      duplex: "half",
    } as RequestInit & { duplex: "half" };
    const response = await app.request("/api/legacy", init);
    return {
      status: response.status,
      text: await response.text(),
      pulled,
      calls,
      total: Math.ceil(payload.length / chunkSize),
    };
  };

  it.each([
    ["false", false],
    ["a number", 5_000_000],
    ["a partial map", { json: 5_000_000 }],
  ])("ignores a bodyLimit %s on a 0.5 route so the app cap answers 413 with the same chunk stop as no key", async (_label, bodyLimit) => {
    quiet();
    // The no-key case keeps the app cap and the early read: 413 stops the chunked stream at the cap
    const baseline = await sendChunked(NO_KEY, "json");
    expect(baseline.status).toBe(413);
    expect(baseline.text).toBe("Payload Too Large");
    expect(baseline.calls).toEqual([]);
    expect(baseline.pulled).toBeLessThan(baseline.total);

    const current = await sendChunked(bodyLimit, "json");
    expect(current.status).toBe(413);
    expect(current.text).toBe("Payload Too Large");
    expect(current.calls).toEqual([]);
    expect(current.pulled).toBe(baseline.pulled);
  });

  it("ignores a partial map for a form body on a 0.5 route too", async () => {
    quiet();
    const baseline = await sendChunked(NO_KEY, "form");
    expect(baseline.status).toBe(413);
    expect(baseline.text).toBe("Payload Too Large");
    expect(baseline.calls).toEqual([]);
    expect(baseline.pulled).toBeLessThan(baseline.total);

    const current = await sendChunked({ form: 5_000_000 }, "form");
    expect(current.status).toBe(413);
    expect(current.text).toBe("Payload Too Large");
    expect(current.calls).toEqual([]);
    expect(current.pulled).toBe(baseline.pulled);
  });
});

describe("capOfKind()'s route cap fallback (H48 #382)", () => {
  const appLimits = { json: 64, form: 64, multipart: 64 } as const;
  const invalidCaps: unknown[] = [undefined, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, "2048", null, {}, true];

  const requestWithBody = () =>
    new HonoRequest(
      new Request("http://localhost/x", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": "100" },
        body: JSON.stringify({ name: "a".repeat(90) }),
      }),
    );

  it("falls back to the app cap for an invalid or undefined route kind in both modes", async () => {
    setConfigs({ http: { bodyLimit: { json: 64 } } });
    for (const value of invalidCaps) {
      for (const mode of ["route", "min"] as const) {
        const route = { json: value, form: 64, multipart: 64 } as unknown as ResolvedBodyLimit;
        await expect(
          enforceBodyLimit(requestWithBody(), { route, mode }),
          `enforceBodyLimit mode=${mode} route.json=${String(value)}`,
        ).rejects.toMatchObject({ status: 413 });
        await expect(
          readBody(requestWithBody(), { route, mode }),
          `readBody mode=${mode} route.json=${String(value)}`,
        ).rejects.toMatchObject({ status: 413 });
      }
    }
    delete store.__laratype_configs;
  });

  it("follows the same rule in routeRaisesBodyLimit(): an invalid kind is not raised", () => {
    for (const value of invalidCaps) {
      const route = { json: value, form: 64, multipart: 64 } as unknown as ResolvedBodyLimit;
      expect(routeRaisesBodyLimit(route, appLimits), `route.json=${String(value)}`).toBe(false);
    }
    expect(routeRaisesBodyLimit({ json: 128, form: 64, multipart: 64 }, appLimits)).toBe(true);
    expect(routeRaisesBodyLimit({ json: false, form: 64, multipart: 64 }, appLimits)).toBe(false);
  });
});
