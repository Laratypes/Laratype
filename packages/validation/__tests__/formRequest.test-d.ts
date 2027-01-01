// H10 #137: the types of the FormRequest class: message and rule keys are dot paths of the body schema
import { describe, expectTypeOf, test } from "vitest";
import { z } from "zod";
import { endpoint } from "@laratype/contract";
import { FormRequest } from "@laratype/validation";
import type { FormRequestMessages, FormRequestRules } from "@laratype/validation";

const Body = z.object({
  email: z.string(),
  age: z.string().transform(Number),
  nickname: z.string().nullable().optional(),
  tags: z.array(z.string()),
  items: z.array(z.object({ name: z.string(), qty: z.number().default(1) })),
  address: z.object({ city: z.string() }).optional(),
  meta: z.record(z.string(), z.number()),
  avatar: z.instanceof(File).optional(),
});
const store = endpoint.post("/").body(Body);

const typeOnly = (_: () => void) => {};

describe("FormRequest types", () => {
  test("message keys are dot paths of the input type, with * or an index for an array", () => {
    typeOnly(() => {
      const messages: FormRequestMessages<typeof store> = {
        email: "a",
        age: "b",
        tags: "c",
        "tags.*": "d",
        "tags.0": "e",
        "items.*.name": "f",
        "items.3.qty": "g",
        "address.city": "h",
        "meta.anything": "i",
        avatar: "j",
      };
      // @ts-expect-error an unknown key is a type error
      const unknownKey: FormRequestMessages<typeof store> = { emial: "a" };
      // @ts-expect-error a File is a leaf
      const intoFile: FormRequestMessages<typeof store> = { "avatar.size": "a" };
      // @ts-expect-error a message is a string
      const wrong: FormRequestMessages<typeof store> = { email: 1 };
      return { messages, unknownKey, intoFile, wrong };
    });
  });

  test("a rule gets the output value at its path and the read-only body", () => {
    typeOnly(() => {
      const rules: FormRequestRules<typeof store> = {
        email: (value, body) => {
          expectTypeOf(value).toEqualTypeOf<string>();
          expectTypeOf(body.age).toEqualTypeOf<number>();
          // @ts-expect-error the body is read-only
          body.email = "x";
          // @ts-expect-error its arrays are read-only too
          body.tags.push("x");
          return undefined;
        },
        age: async (value) => {
          expectTypeOf(value).toEqualTypeOf<number>();
          return undefined;
        },
        // null is a value, an absent one never reaches the rule
        nickname: (value) => {
          expectTypeOf(value).toEqualTypeOf<string | null>();
          return undefined;
        },
        "items.0.qty": (value) => {
          expectTypeOf(value).toEqualTypeOf<number>();
          return "no";
        },
        "address.city": async (value) => {
          expectTypeOf(value).toEqualTypeOf<string>();
          return value ? undefined : "no";
        },
      };
      return rules;
    });
  });

  test("rule keys are paths of the output type without *", () => {
    typeOnly(() => {
      // @ts-expect-error a rule key has no *
      const star: FormRequestRules<typeof store> = { "tags.*": () => undefined };
      // @ts-expect-error an unknown rule key
      const unknownKey: FormRequestRules<typeof store> = { emial: () => undefined };
      // @ts-expect-error a rule returns a message or undefined, never a boolean
      const boolean: FormRequestRules<typeof store> = { email: () => true };
      // @ts-expect-error the value of email is a string
      const value: FormRequestRules<typeof store> = { email: (v: number) => undefined };
      return { star, unknownKey, boolean, value };
    });
  });

  test("a key that holds a dot is no path of either map", () => {
    const dotted = endpoint.post("/").body(z.object({
      "user.email": z.string(),
      user: z.object({ name: z.string(), "first.name": z.string() }),
    }));
    typeOnly(() => {
      const messages: FormRequestMessages<typeof dotted> = { "user.name": "a" };
      const rules: FormRequestRules<typeof dotted> = { "user.name": () => undefined };
      // @ts-expect-error a key with a dot cannot be told from a nested path
      const message: FormRequestMessages<typeof dotted> = { "user.email": "a" };
      // @ts-expect-error a key with a dot cannot be told from a nested path
      const rule: FormRequestRules<typeof dotted> = { "user.email": () => undefined };
      // @ts-expect-error nested too
      const nested: FormRequestRules<typeof dotted> = { "user.first.name": () => undefined };
      return { messages, rules, message, rule, nested };
    });
  });

  test("a rule on a key of some union members gets the type of those members", () => {
    const union = endpoint.post("/").body(z.union([
      z.object({ kind: z.literal("mail"), email: z.string(), to: z.object({ id: z.number() }) }),
      z.object({ kind: z.literal("sms"), phone: z.number() }),
    ]));
    typeOnly(() => {
      const rules: FormRequestRules<typeof union> = {
        kind: (value) => {
          expectTypeOf(value).toEqualTypeOf<"mail" | "sms">();
          return undefined;
        },
        email: (value) => {
          expectTypeOf(value).toEqualTypeOf<string>();
          return undefined;
        },
        phone: (value) => {
          expectTypeOf(value).toEqualTypeOf<number>();
          return undefined;
        },
        "to.id": (value) => {
          expectTypeOf(value).toEqualTypeOf<number>();
          return undefined;
        },
      };
      return rules;
    });
  });

  test("an array member of a union gives a value at an index only", () => {
    const mixed = endpoint.post("/").body(z.object({
      x: z.union([z.array(z.number()), z.object({ name: z.string() })]),
    }));
    typeOnly(() => {
      const rules: FormRequestRules<typeof mixed> = {
        "x.name": (value) => {
          expectTypeOf(value).toEqualTypeOf<string>();
          return undefined;
        },
        "x.0": (value) => {
          expectTypeOf(value).toEqualTypeOf<number>();
          return undefined;
        },
      };
      return rules;
    });
  });

  describe("a rule value covers every branch its path pattern overlaps", () => {
    const Strings = z.record(z.string(), z.string());

    test("an array next to a record", () => {
      const body = endpoint.post("/").body(z.object({
        x: z.union([z.array(z.number()), Strings]),
        y: z.object({ x: z.union([z.array(z.number()), Strings]) }),
        z: z.union([z.array(z.number()), Strings]).nullable().optional(),
      }));
      typeOnly(() => {
        const rules: FormRequestRules<typeof body> = {
          "x.0": (value) => {
            expectTypeOf(value).toEqualTypeOf<string | number>();
            return undefined;
          },
          "y.x.0": (value) => {
            expectTypeOf(value).toEqualTypeOf<string | number>();
            return undefined;
          },
          "z.0": (value) => {
            expectTypeOf(value).toEqualTypeOf<string | number>();
            return undefined;
          },
        };
        // @ts-expect-error the value at x.0 may be a number
        const top: FormRequestRules<typeof body> = { "x.0": (v: string) => undefined };
        // @ts-expect-error one level deeper too
        const deeper: FormRequestRules<typeof body> = { "y.x.0": (v: string) => undefined };
        // @ts-expect-error and with null and undefined members
        const optional: FormRequestRules<typeof body> = { "z.0": (v: string) => undefined };
        return { rules, top, deeper, optional };
      });
    });

    test("an object next to a record", () => {
      const body = endpoint.post("/").body(z.object({
        x: z.union([z.object({ a: z.number() }), Strings]),
        y: z.object({ x: z.union([z.object({ a: z.number() }), Strings]).nullable() }),
      }));
      typeOnly(() => {
        const rules: FormRequestRules<typeof body> = {
          "x.a": (value) => {
            expectTypeOf(value).toEqualTypeOf<string | number>();
            return undefined;
          },
          "y.x.a": (value) => {
            expectTypeOf(value).toEqualTypeOf<string | number>();
            return undefined;
          },
          "x.other": (value) => {
            expectTypeOf(value).toEqualTypeOf<string | number>();
            return undefined;
          },
        };
        return rules;
      });
    });

    test("a record of objects, whose pattern also matches deeper paths", () => {
      const body = endpoint.post("/").body(z.object({ x: z.record(z.string(), z.object({ a: z.number() })) }));
      typeOnly(() => {
        const rules: FormRequestRules<typeof body> = {
          "x.k": (value) => {
            expectTypeOf(value).toEqualTypeOf<number | { a: number }>();
            return undefined;
          },
          "x.k.a": (value) => {
            expectTypeOf(value).toEqualTypeOf<number | { a: number }>();
            return undefined;
          },
        };
        // @ts-expect-error x.k may be an object
        const object: FormRequestRules<typeof body> = { "x.k": (v: number) => undefined };
        // @ts-expect-error the pattern of x.k.a also matches the key "k.a"
        const number: FormRequestRules<typeof body> = { "x.k.a": (v: number) => undefined };
        return { rules, object, number };
      });
    });

    test("an array of objects next to a record", () => {
      const body = endpoint.post("/").body(z.object({
        x: z.union([z.array(z.object({ a: z.number() })), Strings]),
      }));
      typeOnly(() => {
        // @ts-expect-error x.0.a is a number in the array branch
        const narrow: FormRequestRules<typeof body> = { "x.0.a": (v: string) => undefined };
        // @ts-expect-error x.0 is an object in the array branch and a string in the record
        const item: FormRequestRules<typeof body> = { "x.0": (v: string) => undefined };
        const rules: FormRequestRules<typeof body> = {
          "x.0.a": (value) => {
            expectTypeOf(value).toEqualTypeOf<string | number | { a: number }>();
            return undefined;
          },
        };
        return { narrow, item, rules };
      });
    });

    test("records of objects and arrays of objects, one level deeper, with null and undefined members", () => {
      const body = endpoint.post("/").body(z.object({
        y: z.object({
          x: z.record(z.string(), z.object({ a: z.number() }).nullable()).nullable().optional(),
          list: z.union([z.array(z.object({ a: z.number() }).optional()), Strings, z.null(), z.undefined()]),
        }),
      }));
      typeOnly(() => {
        const rules: FormRequestRules<typeof body> = {
          "y.x.k": (value) => {
            expectTypeOf(value).toEqualTypeOf<number | { a: number } | null>();
            return undefined;
          },
          "y.x.k.a": (value) => {
            expectTypeOf(value).toEqualTypeOf<number | { a: number } | null>();
            return undefined;
          },
          "y.list.0.a": (value) => {
            expectTypeOf(value).toEqualTypeOf<string | number | { a: number }>();
            return undefined;
          },
        };
        // @ts-expect-error the record branch and the deeper paths are part of the type
        const narrow: FormRequestRules<typeof body> = { "y.list.0": (v: string) => undefined };
        return { rules, narrow };
      });
    });

    test("a record or an array as the whole body", () => {
      const body = endpoint.post("/").body(z.union([z.array(z.number()), Strings]));
      typeOnly(() => {
        const rules: FormRequestRules<typeof body> = {
          "0": (value) => {
            expectTypeOf(value).toEqualTypeOf<string | number>();
            return undefined;
          },
        };
        return rules;
      });
    });
  });

  test("plain paths keep their exact type", () => {
    interface Tree { name: string; children: Tree[]; named: Record<string, Tree> }
    const Node: z.ZodType<Tree> = z.lazy(() => z.object({ name: z.string(), children: z.array(Node), named: z.record(z.string(), Node) }));
    const body = endpoint.post("/").body(z.object({
      list: z.array(z.number()),
      map: z.record(z.string(), z.string()),
      loose: z.record(z.string(), z.any()),
      blank: z.record(z.string(), z.unknown()),
      anything: z.any(),
      tree: Node,
      address: z.object({ city: z.string().optional() }).optional(),
    }));
    typeOnly(() => {
      const rules: FormRequestRules<typeof body> = {
        "list.0": (value) => {
          expectTypeOf(value).toEqualTypeOf<number>();
          return undefined;
        },
        "map.k": (value) => {
          expectTypeOf(value).toEqualTypeOf<string>();
          return undefined;
        },
        "loose.k": (value) => {
          expectTypeOf(value).toBeAny();
          return undefined;
        },
        "blank.k": (value) => {
          expectTypeOf(value).toBeUnknown();
          return undefined;
        },
        anything: (value) => {
          expectTypeOf(value).toBeAny();
          return undefined;
        },
        "tree.name": (value) => {
          expectTypeOf(value).toEqualTypeOf<string>();
          return undefined;
        },
        "tree.children.0.name": (value) => {
          expectTypeOf(value).toEqualTypeOf<string>();
          return undefined;
        },
        "address.city": (value) => {
          expectTypeOf(value).toEqualTypeOf<string>();
          return undefined;
        },
      };
      return rules;
    });
  });

  test("a subclass declares messages() and asyncRules(), never authorize() or rules()", () => {
    class Store extends FormRequest<typeof store> {
      messages(): FormRequestMessages<typeof store> {
        return { email: "a" };
      }
      asyncRules(): FormRequestRules<typeof store> {
        return { email: () => undefined };
      }
    }
    class Async extends FormRequest<typeof store> {
      // @ts-expect-error messages() is synchronous
      async messages(): Promise<FormRequestMessages<typeof store>> {
        return {};
      }
    }
    class Unannotated extends FormRequest<typeof store> {
      // @ts-expect-error a rule with the wrong value type makes the method incompatible
      asyncRules() {
        return { email: (v: number) => undefined };
      }
    }
    class Authorize extends FormRequest<typeof store> {
      // @ts-expect-error the base declares authorize() as never
      authorize() {
        return true;
      }
    }
    class Rules extends FormRequest<typeof store> {
      // @ts-expect-error the base declares rules() as never
      rules() {
        return Body;
      }
    }
    return [Store, Async, Unannotated, Authorize, Rules];
  });
});
