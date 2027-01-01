// A returned native 5xx that is put back or cannot be sent, and one error answer over another
// (docs/v1/http.md › Native Response).
import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getRequestListener } from "@hono/node-server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { Container, depsRegistry } from "@laratype/core";
import { HTTP_APP } from "@laratype/support";
import { defineApi } from "@laratype/contract";
import { RequestKernel, ResponseKernel, Route } from "../../src/index";
import { readResponseCache } from "../../src/response/nativeResponse";

const NativeResponse = globalThis.Response;

// Installs the adapter's lightweight Response globally, as serve() does
getRequestListener(() => new NativeResponse(null));

const forms = [["lightweight", globalThis.Response], ["native", NativeResponse]] as const;

const bootApp = (outer?: (c: Context) => unknown) => {
  const container = new Container({ deps: depsRegistry });
  const app = new Hono();
  container.instance(HTTP_APP, app);
  new RequestKernel(container).boot();
  new ResponseKernel(container).boot();
  app.use(async (c, next) => {
    await next();
    await outer?.(c);
  });
  return app;
};

const serve = (app: Hono, make: () => Response | Promise<Response>, path = "/target") => {
  Route.api(defineApi({}), (r) => [r.get(path, () => make())]).mount(app);
  return app;
};

const replaceWith = (status: number, headers?: Record<string, string>) => (c: Context) => {
  c.res = new Response(status === 200 ? "ok" : null, { status, headers });
};

const downHeaders = { "Content-Type": "text/plain", "Content-Disposition": "inline", "Content-Length": "4", "Retry-After": "5" };

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a put-back 5xx keeps its statusText", () => {
  const cases = forms.flatMap(([label, Source]) => [200, 204, 302, 304].flatMap((replaced) =>
    ["GET", "HEAD"].map((method) => [label, replaced, method, Source] as const)));

  it.each(cases)("%s, replaced by %i, %s", async (label, replaced, method, Source) => {
    let original: Response | undefined;
    const app = serve(bootApp(replaceWith(replaced)), () => {
      original = new Source("down", { status: 503, statusText: "Try later", headers: downHeaders });
      return original;
    });
    const response = await app.request("/target", { method });
    expect(response.status).toBe(503);
    expect(response.statusText).toBe("Try later");
    expect(await response.text()).toBe(method === "HEAD" ? "" : "down");
    // The lightweight original is not materialized to read the statusText
    if (label === "lightweight") expect(readResponseCache(original!)).toBeDefined();
  });

  it.each(forms)("%s: none given stays empty", async (_label, Source) => {
    const app = serve(bootApp(replaceWith(200)), () => new Source("down", { status: 503 }));
    const response = await app.request("/target");
    expect(response.statusText).toBe("");
    expect(await response.text()).toBe("down");
  });

  it.each([
    ["a statusText the platform refuses", () => ({ status: 503, statusText: "a\nb" })],
    ["a statusText getter that throws", () => ({ status: 503, get statusText(): string { throw new Error("no"); } })],
  ])("puts a lightweight 5xx with %s back with an empty one", async (_label, init) => {
    const app = serve(bootApp(replaceWith(200)), () => new Response("down", init()));
    const response = await app.request("/target");
    expect(response.status).toBe(503);
    expect(response.statusText).toBe("");
    expect(await response.text()).toBe("down");
  });

  it("puts back the statusText of another realm's Response", async () => {
    const other = {
      [Symbol.toStringTag]: "Response",
      status: 503,
      statusText: "Try later",
      headers: new Headers(),
      body: null,
      bodyUsed: false,
      url: "",
      clone() { return this; },
    } as unknown as Response;
    const app = serve(bootApp(replaceWith(200)), () => other);
    const response = await app.request("/target");
    expect(response.status).toBe(503);
    expect(response.statusText).toBe("Try later");
  });

  it.each([200, 204, 302, 304])("puts a thrown error's 5xx back beside it, replaced by %i", async (replaced) => {
    const app = serve(bootApp(replaceWith(replaced)), () => { throw new Error("boom"); });
    const response = await app.request("/target");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: "Server Error" });
  });
});

describe("a returned 5xx left in c.res after its body was read or locked", () => {
  const uses = [
    ["read as text", async (c: Context) => { await c.res.text(); }],
    ["locked", (c: Context) => { c.res.body!.getReader(); }],
    ["read and released", async (c: Context) => {
      const reader = c.res.body!.getReader();
      await reader.read();
      reader.releaseLock();
    }],
  ] as const;
  const bodies = [
    ["a string", () => "down"],
    ["a stream", () => new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("down"));
        controller.close();
      },
    })],
  ] as const;
  const cases = forms.flatMap(([label, Source]) => bodies.flatMap(([kind, body]) => uses.flatMap(([name, use]) =>
    ["GET", "HEAD"].map((method) => [label, kind, name, method, Source, body, use] as const))));

  it.each(cases)("%s with %s body, %s, %s: status and headers, no body", async (_l, _k, _n, method, Source, body, use) => {
    const app = serve(bootApp(use), () => new Source(body(), { status: 503, statusText: "Try later", headers: downHeaders }));
    const response = await app.request("/target", { method });
    expect(response.status).toBe(503);
    expect(response.statusText).toBe("Try later");
    for (const name of ["content-type", "content-disposition", "content-length"]) {
      expect(response.headers.get(name)).toBeNull();
    }
    expect(response.headers.get("retry-after")).toBe("5");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe("");
  });

  it.each(forms)("%s: a clone leaves the body to be sent", async (_label, Source) => {
    const app = serve(bootApp(async (c) => { await c.res.clone().text(); }), () => new Source("down", { status: 503, headers: downHeaders }));
    const response = await app.request("/target");
    expect(response.headers.get("content-disposition")).toBe("inline");
    expect(await response.text()).toBe("down");
  });

  it.each(forms)("%s: holds after the context set a header", async (_label, Source) => {
    const app = serve(bootApp(async (c) => {
      c.header("X-Outer", "1");
      await c.res.text();
    }), () => new Source("down", { status: 503, headers: downHeaders }));
    const response = await app.request("/target");
    expect(response.headers.get("x-outer")).toBe("1");
    expect(response.headers.get("content-type")).toBeNull();
    expect(await response.text()).toBe("");
  });

  it("drops the body of another error answer that was read", async () => {
    const app = serve(bootApp(async (c) => {
      c.res = new Response("bad gateway", { status: 502, headers: { "Content-Type": "text/plain" } });
      await c.res.text();
    }), () => new Response("down", { status: 503 }));
    const response = await app.request("/target");
    expect(response.status).toBe(502);
    expect(response.headers.get("content-type")).toBeNull();
    expect(await response.text()).toBe("");
  });
});

describe("the statusText of another 503 answer that was read", () => {
  const own = (after?: (response: Response) => void) => async (c: Context) => {
    c.res = new Response("x", { status: 503, statusText: "Maintenance" });
    await c.res.text();
    after?.(c.res);
  };
  const handler = (Source: typeof Response) => () => new Source("down", { status: 503, statusText: "Try later" });

  it.each(forms)("%s: is the answer's own", async (_label, Source) => {
    const app = serve(bootApp(own()), handler(Source));
    const response = await app.request("/target");
    expect(response.statusText).toBe("Maintenance");
    expect(await response.text()).toBe("");
  });

  it.each(forms)("%s: is the handler's only when the answer's cannot be read", async (_label, Source) => {
    const app = serve(bootApp(own((response) => {
      Object.defineProperty(response, "statusText", { get() { throw new Error("no"); } });
    })), handler(Source));
    const response = await app.request("/target");
    expect(response.statusText).toBe("Try later");
  });
});

describe("an answer in c.res whose body getter throws", () => {
  const broken = (status: number) => (c: Context) => {
    c.res = new Response("x", { status });
    Object.defineProperty(c.res, "body", { get() { throw new Error("no body"); } });
    Object.defineProperty(c.res, "bodyUsed", { get() { throw new Error("no body"); } });
    for (const key of Object.getOwnPropertySymbols(c.res)) {
      if (key.description === "cache") delete (c.res as unknown as Record<symbol, unknown>)[key];
    }
  };

  it("is replaced by the 5xx", async () => {
    const app = serve(bootApp(broken(200)), () => new Response("down", { status: 503 }));
    const response = await app.request("/target");
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("down");
  });

  it("is sent without a body when it is an error answer", async () => {
    const app = serve(bootApp(broken(502)), () => new Response("down", { status: 503 }));
    const response = await app.request("/target");
    expect(response.status).toBe(502);
    expect(await response.text()).toBe("");
  });
});

describe("the answer a 5xx replaces", () => {
  const source = () => {
    const state = { cancelled: false };
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode("chunk"));
        controller.close();
      },
      cancel() { state.cancelled = true; },
    }, { highWaterMark: 0 });
    return { stream, state };
  };
  const answers = [["a returned", () => new Response("down", { status: 503 })], ["a thrown", (): Response => { throw new Error("boom"); }]] as const;
  const cases = forms.flatMap(([label, Source]) => answers.map(([name, make]) => [label, name, Source, make] as const));

  const copies = [
    ["a sub.request answer", async (c: Context, Source: typeof Response, stream: ReadableStream) => {
      const sub = serve(bootApp(), () => new Source(stream), "/f");
      c.res = await sub.request("/f");
    }],
    ["ResponseKernel's copy", (c: Context, Source: typeof Response, stream: ReadableStream) => {
      c.res = ResponseKernel.resolveResponse(c, new Source(stream)) as Response;
    }],
  ] as const;
  const copyCases = cases.flatMap(([label, name, Source, make]) => copies.map(([kind, copy]) => [label, name, kind, Source, make, copy] as const));

  it.each(copyCases)("%s, under %s 5xx: cancels the stream of %s", async (_l, _n, _k, Source, make, copy) => {
    const { stream, state } = source();
    const app = serve(bootApp((c) => copy(c, Source, stream)), make);
    const response = await app.request("/target");
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(state.cancelled).toBe(true);
  });

  it.each(forms)("%s: a copy that wraps the 5xx's own stream leaves it to be sent", async (_label, Source) => {
    const { stream, state } = source();
    const app = serve(bootApp((c) => {
      c.res = new Response(c.res.body, { status: 200 });
    }), () => new Source(stream, { status: 503 }));
    const response = await app.request("/target");
    expect(state.cancelled).toBe(false);
    expect(await response.text()).toBe("chunk");
  });

  it.each(cases)("%s, under %s 5xx: is cancelled when the answer does not carry it", async (_l, _n, Source, make) => {
    const { stream, state } = source();
    const app = serve(bootApp((c) => { c.res = new Source(stream, { status: 200 }); }), make);
    await app.request("/target");
    expect(state.cancelled).toBe(true);
  });

  it.each(forms)("%s: a replacing answer without a body is left as it is", async (_label, Source) => {
    const app = serve(bootApp((c) => { c.res = new Source(null, { status: 204 }); }), () => new Response("down", { status: 503 }));
    const response = await app.request("/target");
    expect(await response.text()).toBe("down");
  });
});

describe("the cookies when one error answer replaces another", () => {
  const gone = (name: string) => `${name}=; Max-Age=0; Path=/`;
  const withCookies = (...cookies: string[]) => cookies.map((cookie) => ["Set-Cookie", cookie] as [string, string]);
  const returned = (...cookies: string[]) => () => new Response("down", { status: 503, headers: withCookies(...cookies) });
  const thrown = (...cookies: string[]) => (): Response => {
    throw new HTTPException(401, { res: new Response("no", { status: 401, headers: withCookies(...cookies) }) });
  };
  const over = (...cookies: string[]) => (c: Context) => {
    c.res = new Response("bad gateway", { status: 502, headers: withCookies(...cookies) });
  };

  it.each([
    ["a returned", returned],
    ["a thrown", thrown],
  ])("keeps the expiring cookies of %s answer in place of the new answer's", async (_label, first) => {
    const app = serve(bootApp(over(gone("new"), "live=1")), first(gone("old"), "session=1"));
    const response = await app.request("/target");
    expect(response.status).toBe(502);
    expect(response.headers.getSetCookie()).toEqual([gone("old")]);
  });

  it.each([
    ["a returned", returned],
    ["a thrown", thrown],
  ])("keeps the new answer's expiring cookies when %s answer has none", async (_label, first) => {
    const app = serve(bootApp(over(gone("new"), "live=1")), first());
    const response = await app.request("/target");
    expect(response.headers.getSetCookie()).toEqual([gone("new")]);
  });

  it("keeps the expiring cookies of a returned 5xx that a thrown error replaces", async () => {
    const app = serve(bootApp(() => { throw new Error("boom"); }), returned(gone("old"), "session=1"));
    const response = await app.request("/target");
    expect(response.status).toBe(500);
    expect(response.headers.getSetCookie()).toEqual([gone("old")]);
  });
});

describe("a middleware that refuses after next()", () => {
  it.each([401, 403, 429])("replaces a handler's 5xx with a %i", async (status) => {
    const app = serve(bootApp(replaceWith(status)), () => new Response("down", { status: 503 }));
    expect((await app.request("/target")).status).toBe(status);
  });

  it.each([301, 302, 307])("does not replace a handler's 5xx with a %i", async (status) => {
    const app = serve(bootApp(replaceWith(status, { Location: "/login" })), () => new Response("down", { status: 503 }));
    const response = await app.request("/target");
    expect(response.status).toBe(503);
    expect(response.headers.get("location")).toBeNull();
  });
});

describe("a returned 5xx on Bun", () => {
  it("is sent as docs/v1/http.md says for a string and for an app's own stream", () => {
    const fixture = fileURLToPath(new URL("../fixtures/nativePutBack.bun.ts", import.meta.url));
    const output = execFileSync("bun", [fixture], { encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "ignore"] });
    const untouched = { ownCancelled: false, otherCancelled: false };
    const bodyless = { status: 503, body: "", type: null, retry: "5", ...untouched };
    const whole = { status: 503, body: "down", type: "text/plain", retry: "5", ...untouched };
    expect(JSON.parse(output.trim().split("\n").at(-1)!)).toEqual({
      untouched: whole,
      replaced: bodyless,
      read: bodyless,
      locked: bodyless,
      // A thrown error's answer is kept as a clone, so it is put back whole
      thrown: { ...whole, status: 500, body: '{"message":"Server Error"}', type: "application/json", retry: null },
      streamReplaced: whole,
      released: { ...bodyless, ownCancelled: true },
      wrapped: whole,
      subRequest: { ...whole, otherCancelled: true },
      kernelCopy: { ...whole, otherCancelled: true },
    });
  }, 60_000);
});
