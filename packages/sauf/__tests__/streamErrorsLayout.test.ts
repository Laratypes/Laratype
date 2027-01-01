import { EventEmitter } from "node:events";
import { getRequestListener } from "@hono/node-server";
import { afterEach, describe, expect, it, vi } from "vitest";

// #292 (H28): the stream guard reads @hono/node-server's private response cache symbol. When the installed adapter
// does not have the expected layout, the guard must warn once and leave responses to the adapter, never crash.

const Native = globalThis.Response;
const NativeRequest = globalThis.Request;

const setGlobalResponse = (value: unknown) => {
  Object.defineProperty(globalThis, "Response", { configurable: true, writable: true, value });
};

const setGlobalRequest = (value: unknown) => {
  Object.defineProperty(globalThis, "Request", { configurable: true, writable: true, value });
};

/** A body that enqueues a chunk and then fails on its own: `reader.closed` rejects without a read. */
const failingOnItsOwn = () => new ReadableStream<Uint8Array>({
  start(controller) {
    controller.enqueue(new TextEncoder().encode("first-chunk;"));
    setTimeout(() => controller.error(new Error("boom")), 10);
  },
});

/** A class shaped like @hono/node-server's lightweight Response: its prototype is the native Response class. */
const lightweightLike = (cache: unknown) => class FakeResponse extends Native {
  constructor(body?: BodyInit | null, init?: ResponseInit) {
    super(body, init);
    if (cache !== undefined) {
      Object.defineProperty(this, Symbol("cache"), { value: cache, configurable: true });
    }
  }
};

/** A fresh copy of the module, so its one-per-process layout state does not leak between cases. */
const loadGuard = async () => {
  vi.resetModules();
  setGlobalResponse(Native);
  const { guardStreamErrors } = await import("../src/adapters/node/streamErrors");
  return guardStreamErrors;
};

/** A fresh copy whose captured native Response is `responseClass` (a stub, in the rebuild-failure test). */
const loadGuardWith = async (responseClass: typeof Response) => {
  vi.resetModules();
  setGlobalResponse(responseClass);
  const { guardStreamErrors } = await import("../src/adapters/node/streamErrors");
  return guardStreamErrors;
};

describe("guardStreamErrors adapter layout check", () => {
  afterEach(() => {
    setGlobalResponse(Native);
    setGlobalRequest(NativeRequest);
    vi.restoreAllMocks();
  });

  it.each([
    ["the cache symbol is missing", undefined],
    ["the cache tuple has another shape", [200, null]],
    ["the cache value is not a tuple", "cache"],
  ])("warns once and falls back when %s", async (_case, cache) => {
    const guardStreamErrors = await loadGuard();
    // One case checks at guard creation (a later app start), the same path as any another: the probe runs once
    setGlobalResponse(lightweightLike(cache));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const report = vi.fn();

    const fetchCallback = guardStreamErrors(
      (_request: Request, _env: unknown) => new Native("ok", { status: 201, headers: { "x-a": "1" } }),
      report,
    );
    for (let request = 0; request < 2; request++) {
      const res = await fetchCallback(new Request("http://localhost/"), { outgoing: {} } as never);

      expect(res.status).toBe(201);
      expect(res.headers.get("x-a")).toBe("1");
      expect(await res.text()).toBe("ok");
    }

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("@hono/node-server");
    expect(report).not.toHaveBeenCalled();
  });

  it("checks the layout on the first response when the adapter installs its Response later", async () => {
    const guardStreamErrors = await loadGuard();
    const report = vi.fn();
    // `sauf start` builds the guard before `serve()` installs the adapter's global Response
    const fetchCallback = guardStreamErrors((_request: Request, _env: unknown) => new Native("ok"), report);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    setGlobalResponse(lightweightLike(undefined));

    for (let request = 0; request < 2; request++) {
      const res = await fetchCallback(new Request("http://localhost/"), { outgoing: {} } as never);

      expect(await res.text()).toBe("ok");
    }

    expect(warn).toHaveBeenCalledTimes(1);
    expect(report).not.toHaveBeenCalled();
  });

  it.each([101, 204, 205, 304])("leaves a %s response with a stream body untouched", async (status) => {
    const guardStreamErrors = await loadGuard();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("kept;"));
        controller.close();
      },
    });
    const response = { status, headers: {}, body } as unknown as Response;
    const outgoing = Object.assign(new EventEmitter(), { destroyed: false, destroy: vi.fn() });
    const fetchCallback = guardStreamErrors((_request: Request, _env: unknown) => response, vi.fn());

    const res = await fetchCallback(new NativeRequest("http://localhost/"), { outgoing } as never);

    expect(res).toBe(response);
    // Never read, never locked: the adapter sends it as the handler built it
    expect(await new Native(res.body).text()).toBe("kept;");
  });

  it("falls back for one response when the rebuild throws, leaves its body usable, and guards again", async () => {
    let calls = 0;
    // Throws on the rebuild, after the validation passed and guardBody installed its reader (call 1)
    class FlakyResponse extends Native {
      constructor(body?: BodyInit | null, init?: ResponseInit) {
        if (calls++ === 1) {
          throw new TypeError("forced rebuild failure");
        }
        super(body, init);
      }
    }
    const guardStreamErrors = await loadGuardWith(FlakyResponse);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const report = vi.fn();
    const outgoing = Object.assign(new EventEmitter(), { destroyed: false, destroy: vi.fn() });
    const responses = [
      new Native(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("kept;"));
          controller.close();
        },
      }), { status: 201 }),
      new Native(failingOnItsOwn()),
    ];
    let next = 0;
    const fetchCallback = guardStreamErrors((_request: Request, _env: unknown) => responses[next++], report);

    const fallback = await fetchCallback(new NativeRequest("http://localhost/"), { outgoing } as never);
    expect(fallback).toBe(responses[0]);
    // The original body was never locked and the close listener was removed: it streams exactly as it was
    expect(await responses[0].text()).toBe("kept;");
    expect(outgoing.listenerCount("close")).toBe(0);
    expect(report).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();

    // Only that response fell back: the guard is still active for the next one
    const guarded = await fetchCallback(new NativeRequest("http://localhost/"), { outgoing } as never);
    expect(await guarded.text()).toBe("first-chunk;");
    expect(report).toHaveBeenCalledTimes(1);
    expect(outgoing.destroy).toHaveBeenCalledTimes(1);
  });

  it("passes its layout probe on the installed @hono/node-server Response class", async () => {
    const guardStreamErrors = await loadGuard();
    // Whatever @hono/node-server version the lock resolves installs its class here
    getRequestListener(() => new Native("ok"));
    expect(globalThis.Response).not.toBe(Native);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const report = vi.fn();
    const outgoing = Object.assign(new EventEmitter(), { destroyed: false, destroy: vi.fn() });

    const fetchCallback = guardStreamErrors((_request: Request, _env: unknown) => new Native(failingOnItsOwn()), report);
    // A changed layout must fail here, not fall back silently: the probe would warn once and leave the guard off
    expect(warn).not.toHaveBeenCalled();
    const res = await fetchCallback(new NativeRequest("http://localhost/"), { outgoing } as never);

    expect(warn).not.toHaveBeenCalled();
    expect(await res.text()).toBe("first-chunk;");
    expect(report).toHaveBeenCalledTimes(1);
    expect(outgoing.destroy).toHaveBeenCalledTimes(1);
  });
});
