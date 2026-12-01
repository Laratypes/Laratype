// Type test for the http config's trustProxy option (H35 #320): run by `bunx vitest run --project types`.
import { describe, expectTypeOf, it } from "vitest";
import { defineConfig } from "@laratype/core";
import type { HttpConfig } from "../../src/index";

/** Type-level checks only: the body is type-checked but never run. */
const typeOnly = (_fn: () => void) => {};

describe("HttpConfig.trustProxy", () => {
  it("accepts false, an absent key and lists of strings", () => {
    typeOnly(() => {
      const off = defineConfig<HttpConfig>({ trustProxy: false });
      const absent = defineConfig<HttpConfig>({});
      const list = defineConfig<HttpConfig>({ trustProxy: ["127.0.0.1", "::1", "loopback", "10.0.0.0/8"] });
      const readonly = defineConfig<HttpConfig>({ trustProxy: ["loopback"] as const });
      expectTypeOf(off.trustProxy).toEqualTypeOf<false | readonly string[] | undefined>();
      expectTypeOf(absent.trustProxy).toEqualTypeOf<false | readonly string[] | undefined>();
      expectTypeOf(list.trustProxy).toEqualTypeOf<false | readonly string[] | undefined>();
      expectTypeOf(readonly.trustProxy).toEqualTypeOf<false | readonly string[] | undefined>();
    });
  });

  it("rejects true and a number", () => {
    typeOnly(() => {
      // @ts-expect-error true trusts every peer, which the setting never does
      defineConfig<HttpConfig>({ trustProxy: true });
      // @ts-expect-error a number is not a list of addresses
      defineConfig<HttpConfig>({ trustProxy: 1 });
    });
  });

  it("keeps the bodyLimit keys of the same config file", () => {
    typeOnly(() => {
      const config = defineConfig<HttpConfig>({
        bodyLimit: { json: 1_024, form: false },
        trustProxy: ["loopback"],
      });
      expectTypeOf(config.bodyLimit).toEqualTypeOf<{ readonly json?: number | false; readonly form?: number | false; readonly multipart?: number | false } | false | undefined>();
    });
  });
});
