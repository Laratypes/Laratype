import { afterEach, describe, expect, it, vi } from "vitest";

// #292 (H28): the stream guard reads @hono/node-server's private response cache symbol. When the installed adapter
// does not have the expected layout, the guard must warn once and leave responses to the adapter, never crash.

const Native = globalThis.Response;

const setGlobalResponse = (value: unknown) => {
  Object.defineProperty(globalThis, "Response", { configurable: true, writable: true, value });
};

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

describe("guardStreamErrors adapter layout check", () => {
  afterEach(() => {
    setGlobalResponse(Native);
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
      () => new Native("ok", { status: 201, headers: { "x-a": "1" } }),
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
    const fetchCallback = guardStreamErrors(() => new Native("ok"), report);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    setGlobalResponse(lightweightLike(undefined));

    for (let request = 0; request < 2; request++) {
      const res = await fetchCallback(new Request("http://localhost/"), { outgoing: {} } as never);

      expect(await res.text()).toBe("ok");
    }

    expect(warn).toHaveBeenCalledTimes(1);
    expect(report).not.toHaveBeenCalled();
  });
});
