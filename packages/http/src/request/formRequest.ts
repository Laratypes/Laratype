import { issuePath } from "@laratype/contract";
import type { StandardIssue } from "@laratype/contract";
import type { Container } from "@laratype/core";
import type { FormRequest } from "@laratype/validation";
import { ruleScrub, unprocessable } from "./input";

/**
 * The FormRequest of a contract route (docs/v1/validation.md › FormRequest v2), H10 #137. The class is told by the
 * brand `@laratype/validation` puts on its prototype, not by `instanceof`, which fails with two copies of the package.
 */

const FORM_REQUEST: unique symbol = Symbol.for("laratype.validation.formRequest");

/** A class `r.request()` mounts: a subclass of `FormRequest`. */
export type FormRequestClass = new (...args: any[]) => FormRequest<any>;

/** A class name for a message, without trusting its `name` (a static getter, or a method called `name`). */
export const className = (value: unknown): string => {
  try {
    const name = (value as { name?: unknown }).name;
    return typeof name === "string" && name !== "" ? name : "(anonymous class)";
  } catch {
    return "(anonymous class)";
  }
};

/** A subclass of `FormRequest`, never the base itself; a value whose reads throw is none. */
const isFormRequestClass = (value: unknown): value is FormRequestClass => {
  if (typeof value !== "function") return false;
  try {
    const prototype = (value as { prototype?: unknown }).prototype;
    if (typeof prototype !== "object" || prototype === null || Object.hasOwn(prototype, FORM_REQUEST)) return false;
    return (prototype as { readonly [FORM_REQUEST]?: unknown })[FORM_REQUEST] === true;
  } catch {
    return false;
  }
};

/** The members a FormRequest must not have, with what to use instead. */
const REFUSED_MEMBERS = [
  ["authorize", "use the contract's .authorize() and a policy"],
  ["rules", "the contract's body schema is the rules; add async checks in asyncRules()"],
] as const;

/** Why a mounted class cannot have `member`, or `undefined` when it does not: `in` runs no getter. */
export const refusedMember = (target: object, name: string): string | undefined => {
  for (const [member, fix] of REFUSED_MEMBERS) {
    if (member in target) return `${name} declares ${member}(), which a FormRequest does not have. Fix: ${fix}.`;
  }
  return undefined;
};

/**
 * The boot check of the value an endpoint's `r.request()` got: a FormRequest subclass, on an endpoint with a body
 * schema, without `authorize()` and `rules()`. No instance is created. `fail` reports the route's issue.
 */
export const checkFormRequestClass = (
  value: unknown,
  hasBody: boolean,
  fail: (message: string) => never,
): FormRequestClass => {
  if (!isFormRequestClass(value)) {
    const got = typeof value === "function" ? `the class or function ${className(value)}` : value === null ? "null" : typeof value;
    return fail(`r.request() needs a class that extends FormRequest from @laratype/validation, got ${got}`);
  }
  const name = className(value);
  if (!hasBody) fail(`r.request(${name}) needs an endpoint with a body schema (.body())`);
  const refused = refusedMember(value.prototype, name);
  if (refused !== undefined) fail(refused);
  const refusedStatic = refusedMember(value, name);
  if (refusedStatic !== undefined) fail(refusedStatic);
  for (const method of ["messages", "asyncRules"]) {
    if (method in value) fail(`${name} declares static ${method}(), which is never called. Fix: remove \`static\`.`);
  }
  return value;
};

/** What a value is, for a diagnostic: its type, never the value. */
const typeName = (value: unknown): string => {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value !== "object") return typeof value;
  try {
    const tag = Object.prototype.toString.call(value);
    return tag === "[object Error]" ? "Error" : tag === "[object Promise]" ? "promise" : "object";
  } catch {
    return "object";
  }
};

/** A `null` prototype or any realm's `Object.prototype`: the root of its chain, with its own `hasOwnProperty`. */
const isObjectPrototype = (value: object): boolean =>
  Object.getPrototypeOf(value) === null && Object.hasOwn(value, "hasOwnProperty");

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype: object | null = Object.getPrototypeOf(value);
  return prototype === null || isObjectPrototype(prototype);
};

/** A promise nobody will await: its rejection is handled, so it does not end the process. */
const ignore = (value: unknown): void => {
  try {
    const then = (value as { then?: unknown } | null | undefined)?.then;
    if (typeof then === "function") then.call(value, () => {}, () => {});
  } catch {
    // The value is already refused: what its `then` does changes nothing
  }
};

/** The value at a rule's path in the validated body, own data properties only. */
type Found = { readonly present: false } | { readonly present: true; readonly value: unknown };

/** An array index, written one way: `0`, `12`. */
const ARRAY_INDEX = /^(0|[1-9]\d*)$/;

/** A segment that reads as a number, so on an array it is meant as an index. */
const NUMERIC = /^-?\d/;

// A brand check, so it holds for a collection of any realm and for a subclass
const isCollection = (value: unknown): boolean =>
  [Map.prototype, Set.prototype].some((prototype) => {
    try {
      Reflect.get(prototype, "size", value);
      return true;
    } catch {
      return false;
    }
  });

/**
 * A body key that holds a dot reads like a nested path. Called for an absent path: when a level it went through has a
 * key made of two or more of the remaining segments, the rule cannot be skipped.
 */
const refuseDottedKey = (levels: readonly object[], segments: readonly string[]): void => {
  for (const [depth, level] of levels.entries()) {
    for (let end = depth + 2; end <= segments.length; end++) {
      const key = segments.slice(depth, end).join(".");
      if (Object.hasOwn(level, key)) {
        throw new TypeError(`the body has the key ${JSON.stringify(key)}, which a rule path cannot tell from a nested path`);
      }
    }
  }
};

/**
 * Walks `segments` through own data properties. A path that is not there is absent, and so is a member of
 * `Object.prototype` or a name on an array. A member only a getter or a prototype gives, a number on an array that is no
 * index, a path through a `Map` or a `Set` and a dotted key in the way of an absent path are errors, never a skipped
 * rule.
 */
const readPath = (body: unknown, segments: readonly string[]): Found => {
  const levels: object[] = [];
  const absent = (): Found => {
    refuseDottedKey(levels, segments);
    return { present: false };
  };
  let current = body;
  for (const segment of segments) {
    if (current === null || (typeof current !== "object" && typeof current !== "function")) return absent();
    if (isCollection(current)) throw new TypeError(`${JSON.stringify(segment)} is read from a Map or a Set`);
    levels.push(current);
    // An array has fields at its indices only: any other name is absent, as on a union member without the key
    if (Array.isArray(current) && !ARRAY_INDEX.test(segment)) {
      if (NUMERIC.test(segment)) throw new TypeError(`${JSON.stringify(segment)} is not an index of an array`);
      return absent();
    }
    const own = Object.getOwnPropertyDescriptor(current, segment);
    if (own === undefined) {
      for (let proto: object | null = Object.getPrototypeOf(current); proto !== null; proto = Object.getPrototypeOf(proto)) {
        if (isObjectPrototype(proto)) break;
        if (Object.getOwnPropertyDescriptor(proto, segment) !== undefined) {
          throw new TypeError(`${JSON.stringify(segment)} is reached through a prototype of the value`);
        }
      }
      return absent();
    }
    if (!("value" in own)) throw new TypeError(`${JSON.stringify(segment)} is a getter of the value`);
    current = own.value;
  }
  return current === undefined ? absent() : { present: true, value: current };
};

/** A `messages()` key, split once. */
type MessageKey = { readonly segments: readonly string[]; readonly message: string };

/** `*` matches an array index, which a schema reports as a number; a record key is a string. */
const matches = (segments: readonly string[], path: readonly PropertyKey[]): boolean =>
  segments.length === path.length
  && segments.every((segment, index) =>
    segment === "*" ? typeof path[index] === "number" : segment === String(path[index]));

/** Whether `key` names the path more exactly than `other`: compared segment by segment, an index before `*`. */
const moreSpecific = (key: MessageKey, other: MessageKey): boolean => {
  for (const [index, segment] of key.segments.entries()) {
    const exact = segment !== "*";
    if (exact !== (other.segments[index] !== "*")) return exact;
  }
  return false;
};

/** The FormRequest of one request: its messages and rules. Every failure of the class is the generic 500. */
export interface OpenFormRequest {
  /** The body's issues with the messages of `messages()`. Call it once, and only when the body was refused. */
  messages(issues: readonly StandardIssue[]): readonly StandardIssue[];
  /** Runs `asyncRules()` on a body the schemas passed, and throws the 422 when a rule returned a message. */
  rules(raw: unknown, body: unknown): Promise<void>;
}

/** Resolves the class from the request's container, as a controller, and checks what only an instance shows. */
export const openFormRequest = (formRequest: FormRequestClass, container: Container): OpenFormRequest => {
  const name = className(formRequest);
  // Whatever the app's code throws is a 500, a status of its own included: the caller is not told anything by it
  const failed = (what: string, cause: unknown) =>
    new Error(`[@laratype/http] FormRequest ${name}: ${what} failed`, { cause });
  const attempt = <T>(what: string, run: () => T): T => {
    try {
      return run();
    } catch (cause) {
      throw failed(what, cause);
    }
  };
  const wrong = (what: string): never => {
    throw new TypeError(`[@laratype/http] ${what}`);
  };

  const instance = attempt("the constructor", () => container.make(formRequest)) as unknown as Record<string, unknown>;
  // Another FormRequest, the base included, would leave out the mounted rules
  if (!attempt("the constructor", () => Object.prototype.isPrototypeOf.call(formRequest.prototype, instance))) {
    ignore(instance);
    wrong(`the container gave no instance of ${name}`);
  }
  const refused = attempt("the constructor", () => refusedMember(instance, name));
  if (refused !== undefined) wrong(refused);
  // A misspelled method name would leave the class without its checks
  if (!attempt("the constructor", () => "messages" in instance || "asyncRules" in instance)) {
    wrong(`${name} has neither messages() nor asyncRules()`);
  }

  /** The map `method` returns, as its own entries: never an empty one in place of a wrong value. */
  const entries = <T>(method: "messages" | "asyncRules", kind: "string" | "function"): { map: object; list: Array<[string, T]> } | undefined => {
    const what = `${method}()`;
    const member = attempt(what, () => instance[method]);
    if (member === undefined && !attempt(what, () => method in instance)) return undefined;
    if (typeof member !== "function") wrong(`${name}.${method} must be a method, got ${typeName(member)}`);
    const map = attempt(what, () => Reflect.apply(member as () => unknown, instance, [])) as object;
    if (!attempt(what, () => isPlainObject(map))) {
      ignore(map);
      wrong(`${name}.${what} must return a plain object, got ${typeName(map)}`);
    }
    const list: Array<[string, T]> = [];
    // Every value is read once, also past a wrong one, so no rejecting promise is left unhandled. The first one is thrown
    let first: { readonly error: unknown } | undefined;
    for (const key of attempt(what, () => Reflect.ownKeys(map))) {
      try {
        const value = attempt(what, () => (map as Record<PropertyKey, unknown>)[key]);
        if (typeof key === "string" && typeof value === kind) {
          list.push([key, value as T]);
          continue;
        }
        ignore(value);
        if (typeof key !== "string") wrong(`${name}.${what} has a symbol key`);
        wrong(`${name}.${what}: the value of ${JSON.stringify(key)} must be a ${kind}, got ${typeName(value)}`);
      } catch (error) {
        first ??= { error };
      }
    }
    if (first) throw first.error;
    return { map, list };
  };

  return {
    messages(issues) {
      const found = entries<string>("messages", "string");
      if (found === undefined) return issues;
      const keys: MessageKey[] = found.list.map(([key, message]) => ({ segments: key.split("."), message }));
      // A replaced message stands for every issue at its path: one entry of the bag
      const replaced = new Set<string>();
      return issues.flatMap((issue) => {
        const path = issuePath(issue);
        let best: MessageKey | undefined;
        for (const key of keys) {
          if (matches(key.segments, path) && (best === undefined || moreSpecific(key, best))) best = key;
        }
        if (best === undefined) return [issue];
        const at = path.map(String).join(".");
        if (replaced.has(at)) return [];
        replaced.add(at);
        return [{ message: best.message, path }];
      });
    },

    async rules(raw, body) {
      type Rule = (value: unknown, body: unknown) => unknown;
      const found = entries<Rule>("asyncRules", "function");
      if (found === undefined) return;
      const wildcard = found.list.find(([key]) => key.includes("*"));
      if (wildcard) wrong(`${name}.asyncRules(): the key ${JSON.stringify(wildcard[0])} has a "*", which a rule key cannot have`);
      // Every value is read before the first rule runs, so a rule that changes the body changes neither what a later rule
      // gets nor what is scrubbed out of its message
      const pending = found.list.flatMap(([key, rule]) => {
        const what = `the rule of ${JSON.stringify(key)}`;
        const segments = key.split(".");
        const target = attempt(what, () => readPath(body, segments));
        if (!target.present) return [];
        return [{ key, what, rule, segments, value: target.value, scrubbed: attempt(what, () => ruleScrub(segments, [raw, body])) }];
      });
      const failures: Array<{ path: string[]; message: string }> = [];
      for (const { key, what, rule, segments, value, scrubbed } of pending) {
        let message: unknown;
        try {
          message = await Reflect.apply(rule, found.map, [value, body]);
        } catch (cause) {
          throw failed(what, cause);
        }
        if (message === undefined) continue;
        if (typeof message !== "string") {
          wrong(`${name}: the rule of ${JSON.stringify(key)} must return a message or undefined, got ${typeName(message)}`);
        }
        failures.push({ path: segments, message: scrubbed(message as string) });
      }
      if (failures.length) throw unprocessable(failures);
    },
  };
};
