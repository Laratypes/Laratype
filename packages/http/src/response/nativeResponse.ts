/**
 * Recognition and safe access for a web platform `Response` (the native fetch response), shared by the 0.5 response
 * kernel and the contract response path. Internal to `@laratype/http`: not exported from the package index.
 */

/** The private `[status, body, headers]` tuple @hono/node-server's lightweight Response keeps under a "cache" symbol. */
export type ResponseCache = [number, unknown, HeadersInit];

/**
 * The body-stream guard's layout read (docs/v1/http.md › Node adapter: stream errors › The private response layout is
 * checked once): @hono/node-server's lightweight Response keeps `[status, body, headers]` under an own symbol described
 * "cache". Reading its `body` getter would materialize a native Response, so the cache is read directly when present.
 */
export const readResponseCache = (response: object): ResponseCache | undefined => {
  for (const key of Object.getOwnPropertySymbols(response)) {
    if (key.description !== "cache") continue;
    const value = (response as Record<symbol, unknown>)[key];
    if (Array.isArray(value) && value.length === 3) {
      return value as ResponseCache;
    }
  }
  return undefined;
};

/**
 * The native Response brand check, from the deepest `bodyUsed` getter on `Response.prototype`'s chain. It accepts a
 * Response from another realm (the getter checks the internal slots, not the prototype) and refuses a plain object.
 * @hono/node-server's lightweight Response inherits from the native prototype but has no native internal slots, so the
 * getter refuses it without materializing it; the cache tuple or the installed lightweight class recognises it instead.
 */
const nativeBodyUsedGetter: (() => unknown) | undefined = (() => {
  try {
    const ResponseClass = (globalThis as { Response?: { prototype?: object } }).Response;
    let proto: object | null = ResponseClass?.prototype ?? null;
    let getter: (() => unknown) | undefined;
    while (proto && proto !== Object.prototype) {
      const descriptor = Object.getOwnPropertyDescriptor(proto, "bodyUsed");
      if (typeof descriptor?.get === "function") getter = descriptor.get;
      proto = Object.getPrototypeOf(proto);
    }
    return getter;
  } catch {
    return undefined;
  }
})();

/** Whether `value` is a web platform `Response`, from this realm, another realm, or @hono/node-server's lightweight one. */
export const isNativeResponse = (value: unknown): value is Response => {
  if (typeof value !== "object" || value === null) return false;
  if (nativeBodyUsedGetter) {
    try {
      nativeBodyUsedGetter.call(value);
      return true;
    } catch {
      // Not a same-realm native Response: try the lightweight layout and the cross-realm brand below
    }
  }
  try {
    if (readResponseCache(value) !== undefined) return true;
    // A Response from another realm (or a platform, such as undici, whose brand check is realm-bound) carries the
    // Response brand tag and the Response members; a plain object with status and headers keys has neither
    if (Object.prototype.toString.call(value) !== "[object Response]") return false;
    const candidate = value as Response;
    return typeof candidate.clone === "function"
      && "status" in candidate && "headers" in candidate && "bodyUsed" in candidate;
  } catch {
    return false;
  }
};

/** The status of a native or lightweight Response without materializing the lightweight one when it has a cache tuple. */
export const nativeResponseStatus = (response: Response, cache = readResponseCache(response)): number =>
  cache ? cache[0] : response.status;

/**
 * Whether the Response's body was already read, or its stream is locked: sending such a body would crash the adapter or
 * answer empty. A cached lightweight Response has not materialized its body yet, so only its cached stream can be locked.
 */
export const isResponseBodyUsed = (response: Response, cache = readResponseCache(response)): boolean => {
  if (cache) {
    const body = cache[1] as { locked?: unknown } | null | undefined;
    return typeof body === "object" && body !== null && body.locked === true;
  }
  try {
    return response.bodyUsed || response.body?.locked === true;
  } catch {
    return true;
  }
};

/**
 * Releases a refused Response's body: a stream or upstream fetch is cancelled. A body that is locked or already read
 * refuses cancellation (or rejects it); that failure is swallowed so it never becomes a second error.
 */
export const cancelResponseBody = (response: Response): void => {
  const cache = readResponseCache(response);
  let body: unknown;
  if (cache) {
    body = cache[1];
  } else {
    try {
      body = response.body;
    } catch {
      return;
    }
  }
  if (typeof body !== "object" || body === null) return;
  const cancel = (body as { cancel?: unknown }).cancel;
  if (typeof cancel !== "function") return;
  try {
    const result = cancel.call(body) as PromiseLike<unknown> | undefined;
    if (result && typeof result.then === "function") {
      result.then(undefined, () => {});
    }
  } catch {
    // A locked or already read stream cannot be cancelled: the refusal still answers its 500
  }
};
