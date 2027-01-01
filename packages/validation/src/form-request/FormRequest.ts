import type { AnyEndpoint, InferIn, InferOut } from "@laratype/contract";

/**
 * The base class of a request class mounted with `r.request()` (docs/v1/validation.md › FormRequest v2). A `Symbol.for`
 * key, so `@laratype/http` recognizes the class and its instances across two copies of this package.
 */
const FORM_REQUEST: unique symbol = Symbol.for("laratype.validation.formRequest");

/** Values whose members are no field of a body. */
type Leaf =
  | Date
  | File
  | Blob
  | ReadonlyMap<unknown, unknown>
  | ReadonlySet<unknown>
  | ((...args: never[]) => unknown);

type IsAny<T> = 0 extends 1 & T ? true : false;

/** The levels a path goes down before any further text is accepted, so a recursive schema stays finite. */
type Depth = [never, 0, 1, 2, 3, 4, 5];

/** The dot paths of `T`'s fields, without a field whose name holds a dot; `Star` is `"*"` where an array index can be a wildcard, else `never`. */
type FieldPaths<T, Star extends string, D extends number = 6> = IsAny<T> extends true
  ? string
  : unknown extends T
    ? string
    : [D] extends [never]
      ? string
      : MemberPaths<T, Star, D>;

// Distributes over the members of a union; null, undefined and primitives have no field
type MemberPaths<T, Star extends string, D extends number> = T extends Leaf
  ? never
  : T extends readonly (infer Item)[]
    ? `${number}` | Star | `${`${number}` | Star}.${FieldPaths<Item, Star, Depth[D]>}`
    : T extends object
      ? {
          [K in keyof T & string]-?: K extends `${string}.${string}` ? never : K | `${K}.${FieldPaths<T[K], Star, Depth[D]>}`;
        }[keyof T & string]
      : never;

/** Every member of `T`: an array's items, an object's fields. */
type Members<T> = T extends Leaf
  ? never
  : T extends readonly (infer Item)[]
    ? Item
    : T extends object
      ? T[keyof T & (string | number)]
      : never;

/** The members of `T` a number can name: an array's items, a string-keyed record's values, numeric keys. */
type Numbered<T> = T extends Leaf
  ? never
  : T extends readonly (infer Item)[]
    ? Item
    : T extends object
      ? T[(string extends keyof T ? keyof T : Extract<keyof T, number | `${number}`>) & (string | number)]
      : never;

/** Every value below `T`, at any depth; `unknown` past the depth limit. */
type Below<T, D extends number = 6> = [T] extends [never]
  ? never
  : unknown extends T
    ? unknown
    : [D] extends [never]
      ? unknown
      : Members<T> extends infer M
        ? M | Below<M, Depth[D]>
        : never;

/**
 * The member `K` of `T`; a union member without the key, an array without an index, adds nothing to the type. A pattern
 * key (`${string}`, `${number}`) stands for every path it matches, and `${string}` also matches the dots of a deeper
 * path, so its type has every value below `T`.
 */
type Child<T, K extends string> = unknown extends T
  ? unknown
  : {} extends Record<K, 1>
    ? `${number}` extends K
      ? string extends K
        ? Below<T>
        : Numbered<T>
      : Below<T>
    : T extends readonly (infer Item)[]
      ? K extends `${number}`
        ? Item
        : never
      : K extends keyof T
        ? T[K]
        : never;

/** The type of the value at a dot path of `T`. */
type ValueAt<T, P extends string> = IsAny<T> extends true
  ? any
  : T extends null | undefined
    ? never
    : P extends `${infer Head}.${infer Rest}`
      ? ValueAt<Child<T, Head>, Rest>
      : Child<T, P>;

type ReadonlyBody<T> = IsAny<T> extends true
  ? any
  : T extends Leaf
    ? T
    : T extends object
      ? { readonly [K in keyof T]: ReadonlyBody<T[K]> }
      : T;

type BodySchema<E extends AnyEndpoint> = E["__types"] extends { body: infer B } ? B : never;

/**
 * What `messages()` returns: a message per dot path of the body schema's input type, `*` for an array index. An
 * `undefined` value is refused at runtime, so leave a key out instead.
 */
export type FormRequestMessages<E extends AnyEndpoint = AnyEndpoint> = {
  readonly [P in FieldPaths<InferIn<BodySchema<E>>, "*">]?: string;
};

/**
 * What `asyncRules()` returns: a rule per dot path of the body schema's output type. A rule gets the value at its path
 * and the whole body, and returns a message, or `undefined` when the value is valid.
 */
export type FormRequestRules<E extends AnyEndpoint = AnyEndpoint> = {
  readonly [P in FieldPaths<InferOut<BodySchema<E>>, never>]?: (
    value: Exclude<ValueAt<InferOut<BodySchema<E>>, P>, undefined>,
    body: ReadonlyBody<InferOut<BodySchema<E>>>,
  ) => string | undefined | Promise<string | undefined>;
};

/**
 * Extends the validation of one contract endpoint's body with messages and async rules, mounted with `r.request()`.
 * Resolved from the request's container for each request; never keep request data on the instance.
 */
export class FormRequest<E extends AnyEndpoint = AnyEndpoint> {
  /** Phantom: the endpoint the class belongs to, checked at `r.request()`. */
  declare readonly __endpoint?: E;
  /** Authorization belongs to the contract's `.authorize()` and a policy. */
  declare readonly authorize?: never;
  /** The rules are the contract's body schema; async checks go in `asyncRules()`. */
  declare readonly rules?: never;

  /** Messages that replace the schema's, called only when the body schema refused the input. */
  messages?(): FormRequestMessages<E>;

  /** Rules that run after the schemas passed, one after the other, in key order. */
  asyncRules?(): FormRequestRules<E>;
}

Object.defineProperty(FormRequest.prototype, FORM_REQUEST, { value: true });
