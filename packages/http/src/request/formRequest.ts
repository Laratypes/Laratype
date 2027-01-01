import type { FormRequest } from "@laratype/validation";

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
  return value;
};
