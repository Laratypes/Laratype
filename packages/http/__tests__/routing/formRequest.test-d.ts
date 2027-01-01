// H10 #137: r.request() takes the FormRequest of exactly the endpoint it is mounted on
import { describe, test } from "vitest";
import { z } from "zod";
import { defineApi, defineContract, endpoint } from "@laratype/contract";
import { FormRequest } from "@laratype/validation";
import type { FormRequestMessages, FormRequestRules } from "@laratype/validation";
import { Controller, Request as LaratypeRequest, Route } from "../../src/index";

const users = defineContract()({
  index: endpoint.get("/").query(z.object({ page: z.string().optional() })).response(z.unknown()),
  store: endpoint.post("/").body(z.object({ email: z.string(), tags: z.array(z.string()) })).response(z.unknown()),
  update: endpoint.put("/").body(z.object({ email: z.string() })).response(z.unknown()),
});
const appApi = defineApi({ users: { contract: users, path: "/api/users", scopes: [] } });

class UserController extends Controller {
  index() { return {}; }
  store() { return {}; }
  update() { return {}; }
}

class StoreUserRequest extends FormRequest<typeof users.store> {
  messages(): FormRequestMessages<typeof users.store> {
    return { email: "a", "tags.*": "b" };
  }
  asyncRules(): FormRequestRules<typeof users.store> {
    return { email: async (value) => (value.length ? undefined : "c") };
  }
}
class Unannotated extends FormRequest<typeof users.store> {
  messages() {
    return { email: "a", "tags.*": "b", "tags.0": "c" };
  }
}
class Empty extends FormRequest<typeof users.store> {}

const typeOnly = (_: () => void) => {};
const store = (request: Parameters<typeof Route.api>[1]) => request;
void store;

describe("r.request() types", () => {
  test("fits the endpoint of the class", () => {
    typeOnly(() => {
      Route.api(appApi, (r) => [
        r.contract(users, UserController, {
          endpoints: { store: (r) => r.request(StoreUserRequest).bodyLimit({ json: 10 }) },
        }),
      ]);
      Route.api(appApi, (r) => [r.contract(appApi.users, UserController, { endpoints: { store: (r) => r.request(Unannotated) } })]);
      Route.api(appApi, (r) => [r.contract(users, UserController, { endpoints: { store: (r) => r.request(Empty) } })]);
    });
  });

  test("another endpoint is a compile error", () => {
    typeOnly(() => {
      Route.api(appApi, (r) => [
        r.contract(users, UserController, {
          endpoints: {
            // @ts-expect-error StoreUserRequest belongs to users.store
            update: (r) => r.request(StoreUserRequest),
          },
        }),
      ]);
    });
  });

  test("an unknown message key or rule key is an error, annotated or not", () => {
    class Messages extends FormRequest<typeof users.store> {
      messages() {
        return { email: "a", emial: "b" };
      }
    }
    class Rules extends FormRequest<typeof users.store> {
      asyncRules() {
        return { email: () => undefined, emial: () => undefined };
      }
    }
    typeOnly(() => {
      Route.api(appApi, (r) => [
        r.contract(users, UserController, {
          // @ts-expect-error emial is no path of the body
          endpoints: { store: (r) => r.request(Messages) },
        }),
      ]);
      Route.api(appApi, (r) => [
        r.contract(users, UserController, {
          // @ts-expect-error emial is no path of the body
          endpoints: { store: (r) => r.request(Rules) },
        }),
      ]);
    });
  });

  test("every member of a returned union is checked", () => {
    type Rule = () => undefined;
    class Messages extends FormRequest<typeof users.store> {
      messages(): { email: string } | { email: string; emial: string } {
        return { email: "a" };
      }
    }
    class Rules extends FormRequest<typeof users.store> {
      asyncRules(): { email: Rule } | { email: Rule; emial: Rule } {
        return { email: () => undefined };
      }
    }
    class Disjoint extends FormRequest<typeof users.store> {
      asyncRules(): { email: Rule } | { emial: Rule } {
        return { email: () => undefined };
      }
    }
    class Known extends FormRequest<typeof users.store> {
      messages(): { email: string } | { "tags.0": string } | Record<string, string> {
        return { email: "a" };
      }
      asyncRules(): { email: Rule } | Record<string, Rule> {
        return {};
      }
    }
    class BesideMap extends FormRequest<typeof users.store> {
      messages(): Record<string, string> | { emial: string } {
        return {};
      }
    }
    class RulesBesideMap extends FormRequest<typeof users.store> {
      asyncRules(): Record<string, Rule> | { emial: Rule } {
        return {};
      }
    }
    typeOnly(() => {
      Route.api(appApi, (r) => [r.contract(users, UserController, { endpoints: { store: (r) => r.request(Known) } })]);
      Route.api(appApi, (r) => [
        r.contract(users, UserController, {
          // @ts-expect-error one member of the union has emial
          endpoints: { store: (r) => r.request(Messages) },
        }),
      ]);
      Route.api(appApi, (r) => [
        r.contract(users, UserController, {
          // @ts-expect-error one member of the union has emial
          endpoints: { store: (r) => r.request(Rules) },
        }),
      ]);
      Route.api(appApi, (r) => [
        r.contract(users, UserController, {
          // @ts-expect-error emial is in no shared key
          endpoints: { store: (r) => r.request(Disjoint) },
        }),
      ]);
      Route.api(appApi, (r) => [
        r.contract(users, UserController, {
          // @ts-expect-error a string-keyed member does not hide emial
          endpoints: { store: (r) => r.request(BesideMap) },
        }),
      ]);
      Route.api(appApi, (r) => [
        r.contract(users, UserController, {
          // @ts-expect-error a string-keyed member does not hide emial
          endpoints: { store: (r) => r.request(RulesBesideMap) },
        }),
      ]);
    });
  });

  test("refuses a class that is no FormRequest of the endpoint", () => {
    class Old extends LaratypeRequest {}
    class Bare extends FormRequest {}
    typeOnly(() => {
      Route.api(appApi, (r) => [
        r.contract(users, UserController, {
          endpoints: {
            // @ts-expect-error a 0.5 request class is no FormRequest
            store: (r) => r.request(Old),
          },
        }),
      ]);
      Route.api(appApi, (r) => [
        r.contract(users, UserController, {
          endpoints: {
            // @ts-expect-error a FormRequest without its endpoint fits none
            store: (r) => r.request(Bare),
          },
        }),
      ]);
      Route.api(appApi, (r) => [
        r.contract(users, UserController, {
          endpoints: {
            // @ts-expect-error an instance is not a class
            store: (r) => r.request(new Empty()),
          },
        }),
      ]);
    });
  });

  test("an endpoint without a body schema takes none, a query-only one too", () => {
    class Index extends FormRequest<typeof users.index> {}
    typeOnly(() => {
      Route.api(appApi, (r) => [
        r.contract(users, UserController, {
          endpoints: {
            // @ts-expect-error users.index has a query and no body
            index: (r) => r.request(Index),
          },
        }),
      ]);
    });
  });

  test("the top-level builder has no request()", () => {
    typeOnly(() => {
      // @ts-expect-error r.request() belongs to an endpoints callback
      Route.api(appApi, (r) => [r.request(StoreUserRequest).contract(users, UserController)]);
    });
  });
});
