// H10 #137: r.request() mounts a FormRequest on one endpoint; everything wrong about it fails at boot
import "reflect-metadata";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineApi, defineContract, endpoint } from "@laratype/contract";
import { FormRequest } from "@laratype/validation";
import { Controller, Request as LaratypeRequest, Route } from "../../src/index";

const users = defineContract()({
  index: endpoint.get("/").query(z.object({ page: z.string().optional() })).response(z.unknown()),
  store: endpoint.post("/").body(z.object({ email: z.string() })).response(z.unknown()),
});
const appApi = defineApi({ users: { contract: users, path: "/api/users", scopes: [] } });

class UserController extends Controller {
  index() { return {}; }
  store() { return {}; }
}

class StoreUserRequest extends FormRequest {}

/** Mounts `store` with the endpoint callback's `build`, as an untyped caller can. */
const mount = (build: (r: any) => unknown, key: "index" | "store" = "store") =>
  () => Route.api(appApi, (r) => [r.contract(users, UserController, { endpoints: { [key]: build } as never })]);

describe("r.request()", () => {
  it("mounts a FormRequest subclass on its endpoint", () => {
    const routes = mount((r) => r.request(StoreUserRequest))().routes;
    expect(routes.find((route) => route.name === "users.store")!.formRequest).toBe(StoreUserRequest);
    expect(routes.find((route) => route.name === "users.index")!.formRequest).toBeUndefined();
  });

  it("keeps the class through the other builder methods, whichever builder the callback returns", () => {
    const chained = mount((r) => r.request(StoreUserRequest).bodyLimit({ json: 10 }))().routes;
    const discarded = mount((r) => { r.middleware().request(StoreUserRequest); return r; })().routes;
    for (const routes of [chained, discarded]) {
      expect(routes.find((route) => route.name === "users.store")!.formRequest).toBe(StoreUserRequest);
    }
  });

  it("refuses a second call, on any builder of the callback", () => {
    expect(mount((r) => r.request(StoreUserRequest).request(StoreUserRequest))).toThrow(/users\.store: .*r\.request\(\) twice/);
    expect(mount((r) => { r.request(StoreUserRequest); return r.middleware().request(StoreUserRequest); })).toThrow(/twice/);
  });

  class OldRequest extends LaratypeRequest {}
  class NotARequest {}
  const branded = { [Symbol.for("laratype.validation.formRequest")]: true };
  const throwing = new Proxy(class {}, { get() { throw new Error("trap"); } });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["a string", "StoreUserRequest"],
    ["a plain class", NotARequest],
    ["a 0.5 request class", OldRequest],
    ["an instance", new StoreUserRequest()],
    ["the base class", FormRequest],
    ["a branded object", branded],
    ["a function", () => {}],
    ["a class whose reads throw", throwing],
    ["a value from another realm", runInNewContext("({})")],
  ])("refuses %s", (_, value) => {
    expect(mount((r) => r.request(value))).toThrow(/users\.store: r\.request\(\) needs a class that extends FormRequest/);
  });

  it("refuses an endpoint without a body schema", () => {
    expect(mount((r) => r.request(StoreUserRequest), "index")).toThrow(/users\.index: .*StoreUserRequest.*body schema/);
  });

  it("refuses authorize() and rules(), an inherited one too", () => {
    class Authorize extends FormRequest {
      authorize(): never { throw new Error(); }
    }
    class Child extends Authorize {}
    class Rules extends FormRequest {
      rules(): never { throw new Error(); }
    }
    class RulesGetter extends FormRequest {
      get rules(): never { throw new Error("not read at boot"); }
    }
    expect(mount((r) => r.request(Authorize))).toThrow(/users\.store: Authorize declares authorize\(\).*\.authorize\(\)/);
    expect(mount((r) => r.request(Child))).toThrow(/Child declares authorize\(\)/);
    expect(mount((r) => r.request(Rules))).toThrow(/Rules declares rules\(\).*asyncRules\(\)/);
    expect(mount((r) => r.request(RulesGetter))).toThrow(/RulesGetter declares rules\(\)/);
  });

  it("refuses a static messages() or asyncRules(), an inherited one too", () => {
    class Messages extends FormRequest {
      static messages() { return {}; }
    }
    class Rules extends FormRequest {
      static asyncRules() { return {}; }
    }
    class Child extends Rules {}
    class Field extends FormRequest {
      static asyncRules = undefined;
    }
    expect(mount((r) => r.request(Messages))).toThrow(/users\.store: Messages declares static messages\(\).*remove `static`/);
    expect(mount((r) => r.request(Rules))).toThrow(/Rules declares static asyncRules\(\).*remove `static`/);
    expect(mount((r) => r.request(Child))).toThrow(/Child declares static asyncRules\(\)/);
    expect(mount((r) => r.request(Field))).toThrow(/Field declares static asyncRules\(\)/);
  });

  it("refuses a static authorize() or rules(), an inherited one too", () => {
    class Authorize extends FormRequest {
      static authorize() { return true; }
    }
    class Rules extends FormRequest {
      static get rules(): never { throw new Error("not read at boot"); }
    }
    class Child extends Authorize {}
    expect(mount((r) => r.request(Authorize))).toThrow(/users\.store: Authorize declares authorize\(\).*\.authorize\(\)/);
    expect(mount((r) => r.request(Rules))).toThrow(/Rules declares rules\(\).*asyncRules\(\)/);
    expect(mount((r) => r.request(Child))).toThrow(/Child declares authorize\(\)/);
  });

  it("creates no instance at boot", () => {
    class Counted extends FormRequest {
      static made = 0;
      constructor() { super(); Counted.made++; }
    }
    mount((r) => r.request(Counted))();
    expect(Counted.made).toBe(0);
  });

  it("belongs to an endpoints callback only", () => {
    expect(() => Route.api(appApi, (r) => [(r as any).request(StoreUserRequest).contract(users, UserController)]))
      .toThrow(/r\.request\(\) belongs to an endpoints callback/);
  });

  it("keeps the refusal of a 0.5 request class on a contract route, with a hint", async () => {
    const { RequestKernel } = await import("../../src/index");
    expect(() => RequestKernel.handle({
      method: "post", path: "/x", endpoint: users.store, controller: [UserController, "store"], request: OldRequest,
    })).toThrow(/takes no request class \(OldRequest\).*r\.request\(\)/);
  });
});
