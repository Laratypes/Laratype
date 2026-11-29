import { isPlainObject } from "es-toolkit";

/**
 * Resource v2 (docs/v1/http.md › Resources, H9 #123): `defineResource(Model, fn)` maps a model to plain data with an
 * inferred output type. `.make`, `.collection` and `.paginate` return that data itself, so a handler returning it goes
 * through the route proof's return check against the contract's response schema, like any other value.
 */

// A registered symbol, so that two copies of this module (src and dist, two bundles) agree on what is missing
const MISSING_KEY: unique symbol = Symbol.for("laratype.resource.missing");

/** What `when()` gives for a false condition: `make` drops the key, so the output type has it optional. */
export interface MissingValue {
  readonly [MISSING_KEY]: true;
}

/** A top-level key the resource leaves out. Its `toJSON` also keeps it out of a nested object's JSON. */
const MISSING: MissingValue = Object.freeze({ [MISSING_KEY]: true as const, toJSON: () => undefined });

const isMissing = (value: unknown): boolean =>
  typeof value === "object" && value !== null && (value as Partial<MissingValue>)[MISSING_KEY] === true;

type IsAny<X> = 0 extends 1 & X ? true : false;

/**
 * Every concrete value type: `unknown` is not assignable to any of them, so it does not satisfy the constraint of
 * `when()`. Spelled out rather than `{} | null | undefined`, which every value satisfies, `unknown` included. The check
 * is a constraint, not a conditional on `V`: a conditional is deferred for a generic `V`, and `V & <deferred>` rejects
 * it. `any` satisfies every type, so it passes, as it does every other route check.
 */
type ConcreteValue = object | string | number | boolean | bigint | symbol | void | null | undefined;

/**
 * The value, or no key at all when `condition` is false. The value is kept as it is (a function too): use a
 * conditional expression to compute it only when needed. Only the top-level keys of a resource are dropped: a nested
 * `when()` keeps `MissingValue` in the type. The value needs a concrete type, a generic `T` included: `unknown` does
 * not compile, `any` does (and then the key looks required, like any other `any` key).
 *
 *   email: when(user.isAdmin, user.email),
 */
export function when<V extends ConcreteValue>(condition: boolean, value: V): V | MissingValue {
  return condition ? value : MISSING;
}

type ModelClass = abstract new (...args: any) => any;
type MayBeMissing<V> = IsAny<V> extends true ? false : [Extract<V, MissingValue>] extends [never] ? false : true;

/**
 * The data `fn` returns, with each `when()` key optional and without `MissingValue`. A union return keeps one output
 * object per member, so a discriminated union's output narrows per member.
 */
export type ResourceOutput<R> = R extends unknown
  ? {
      [K in keyof R as MayBeMissing<R[K]> extends true ? never : K]: R[K];
    } & {
      [K in keyof R as MayBeMissing<R[K]> extends true ? K : never]?: Exclude<R[K], MissingValue>;
    } extends infer O
    ? { [K in keyof O]: O[K] }
    : never
  : never;

/**
 * What `fn` returns: a plain object (checked at runtime), never an array or a promise (load relations before `make`).
 * A `then` or `toJSON` key is refused too: a `then` would make the data a thenable, and `make` refuses both at runtime
 * (a plain-JS or `any`-typed `fn` gets past this type).
 */
type ResourceData = object & {
  readonly then?: never;
  readonly toJSON?: never;
  readonly [Symbol.iterator]?: never;
};

/** A plain page of models (`{ data, ...meta }`): `paginate` maps `data` and copies the page's other fields as they are. */
export type ResourcePage<P, Out> = P extends unknown
  ? Omit<P, "data"> & { data: Out[] } extends infer O ? { [K in keyof O]: O[K] } : never
  : never;

export interface Resource<M extends ModelClass, Out> {
  /** The data of one model. */
  make(model: InstanceType<M>): Out;
  /** The data of each model, in order. */
  collection(models: Iterable<InstanceType<M>>): Out[];
  /** A plain page object whose `data` holds the models: `{ data: Out[], ...meta }`. */
  paginate<P extends { readonly data: Iterable<InstanceType<M>> }>(page: P): ResourcePage<P, Out>;
}

const describe = (value: unknown): string =>
  typeof value === "function"
    ? "a function"
    : typeof value !== "object" || value === null
      ? String(value)
      : `an instance of ${(value.constructor as { name?: string } | undefined)?.name || "an unnamed class"}`;

const isIterable = (value: unknown): value is Iterable<unknown> =>
  value != null && typeof (value as Iterable<unknown>)[Symbol.iterator] === "function";

/** The `[@laratype/http]` prefix and the model name, in the one place this file builds them. */
const failMessage = (model: ModelClass, message: string): string => `[@laratype/http] ${model.name}: ${message}`;

/**
 * The keys `make` and `paginate` refuse, and why (H42 #339): a `toJSON` key makes JSON.stringify send its result
 * instead of the mapped data the contract checked, a `constructor` key shadows the value's class for code that reads
 * `value.constructor` (it is a reserved `Object.prototype` key, so it is never data here), and a `then` key makes the
 * data a thenable that the response pipeline awaits.
 */
const RESERVED_KEY_REASONS: ReadonlyMap<PropertyKey, string> = new Map([
  ["toJSON", "JSON.stringify would send its result instead of the resource data"],
  ["constructor", "it is a reserved key: an own constructor would shadow the value's class"],
  ["then", "it would become a thenable that the response pipeline awaits"],
]);

/** The own enumerable keys of a value: the copy `make` builds and the check below inspect the same list. */
const ownEnumerableKeys = (value: object): PropertyKey[] =>
  Reflect.ownKeys(value).filter((key) => Object.prototype.propertyIsEnumerable.call(value, key));

/**
 * Throws on a refused key among `keys` (`subject` names the caller's rule). The list comes from descriptors, so a
 * getter is never invoked, and one read of the object's own keys serves both the check and the copy (H42 #339).
 */
const assertNoReservedKeys = (model: ModelClass, subject: string, keys: PropertyKey[]): void => {
  for (const key of keys) {
    const reason = RESERVED_KEY_REASONS.get(key);
    if (reason !== undefined) throw new TypeError(failMessage(model, `${subject} ${String(key)} key: ${reason}`));
  }
};

/**
 * A resource for `Model`: `fn` maps one instance to plain data, and its return type is the output type.
 * The model class types `fn`'s argument; it is not checked at runtime.
 *
 *   const UserResource = defineResource(User, (user) => ({
 *     id: user.id,
 *     email: when(user.isAdmin, user.email),
 *   }));
 *   UserResource.make(user);   // { id: number; email?: string }
 */
export function defineResource<M extends ModelClass, R extends ResourceData>(
  model: M,
  fn: (model: InstanceType<M>) => R,
): Resource<M, ResourceOutput<R>> {
  type Out = ResourceOutput<R>;
  const make = (instance: InstanceType<M>): Out => {
    const data: unknown = fn(instance);
    // A copy keeps own fields only: a class instance would lose its getters and send its private fields
    if (!isPlainObject(data)) {
      throw new TypeError(failMessage(model, `the resource function must return a plain object, got ${describe(data)}`));
    }
    const keys = ownEnumerableKeys(data);
    assertNoReservedKeys(model, "the resource function must not return a", keys);
    // fromEntries defines own properties, so a `__proto__` key stays a key; own keys include symbol keys
    const entries = keys.map((key) => [key, data[key]] as const).filter(([, value]) => !isMissing(value));
    return Object.fromEntries(entries) as Out;
  };

  return Object.freeze({
    make,
    collection: (models: Iterable<InstanceType<M>>) => Array.from(models, make),
    paginate: <P extends { readonly data: Iterable<InstanceType<M>> }>(page: P) => {
      if (!isPlainObject(page)) {
        throw new TypeError(failMessage(model, `paginate() takes a plain page object ({ data, ...meta }), got ${describe(page)}`));
      }
      const data = page.data;
      if (!isIterable(data)) {
        throw new TypeError(failMessage(model, `paginate() takes a page whose data holds the models, got data ${describe(data)}`));
      }
      const keys = ownEnumerableKeys(page);
      assertNoReservedKeys(model, "the page must not have a", keys);
      // The copy is built from the checked keys: a spread would read the page's own keys again, and a Proxy could
      // answer a reserved key the check never saw. `data` is mapped from the one read above, never read again.
      const dataIndex = keys.indexOf("data");
      const values = keys.map((key) => (key === "data" ? undefined : Reflect.get(page, key)));
      const mapped = Array.from(data, make);
      const entries = keys.map((key, index) => [key, index === dataIndex ? mapped : values[index]] as const);
      if (dataIndex === -1) entries.push(["data", mapped] as const);
      return Object.fromEntries(entries) as unknown as ResourcePage<P, Out>;
    },
  });
}
