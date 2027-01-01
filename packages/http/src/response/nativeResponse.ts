import { Readable } from "node:stream";

/**
 * Recognition and safe access for a web platform `Response` (the native fetch response), shared by the 0.5 response
 * kernel and the contract response path. Internal to `@laratype/http`: not exported from the package index.
 */

/** The private `[status, body, headers]` tuple @hono/node-server's lightweight Response keeps under a "cache" symbol. */
export type ResponseCache = [number, unknown, HeadersInit];

/** The platform's native Response prototype, the deepest Response prototype before Object.prototype. */
const platformResponsePrototype: object | undefined = (() => {
  try {
    const ResponseClass = (globalThis as { Response?: { prototype?: object } }).Response;
    let proto: object | null = ResponseClass?.prototype ?? null;
    let deepest: object | undefined;
    while (proto && proto !== Object.prototype) {
      deepest = proto;
      proto = Object.getPrototypeOf(proto);
    }
    return deepest;
  } catch {
    return undefined;
  }
})();

/** Whether `value` inherits from the platform's Response.prototype (a native or lightweight Response, not a plain object). */
const inheritsPlatformResponse = (value: object): boolean => {
  if (!platformResponsePrototype) return false;
  try {
    let proto = Object.getPrototypeOf(value);
    while (proto) {
      if (proto === platformResponsePrototype) return true;
      proto = Object.getPrototypeOf(proto);
    }
    return false;
  } catch {
    return false;
  }
};

/**
 * The body-stream guard's layout read (docs/v1/http.md › Node adapter: stream errors › The private response layout is
 * checked once): @hono/node-server's lightweight Response keeps `[status, body, headers]` under an own symbol described
 * "cache". Reading its `body` getter would materialize a native Response, so the cache is read directly when present.
 * The tuple counts only on an object inheriting from the platform's Response.prototype with a number status, so an app
 * object with its own cache symbol is not a Response.
 */
export const readResponseCache = (response: object): ResponseCache | undefined => {
  if (!inheritsPlatformResponse(response)) return undefined;
  for (const key of Object.getOwnPropertySymbols(response)) {
    if (key.description !== "cache") continue;
    const value = (response as Record<symbol, unknown>)[key];
    if (Array.isArray(value) && value.length === 3 && typeof value[0] === "number") {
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
 * The statusText of a native or lightweight Response, or `undefined` when it cannot be read. A cached lightweight
 * Response keeps it in its private init, so it is read through a bodyless copy: reading it on the Response itself would
 * materialize it.
 */
export const nativeResponseStatusText = (response: Response, cache = readResponseCache(response)): string | undefined => {
  try {
    return (cache ? new globalThis.Response(null, response) : response).statusText;
  } catch {
    return undefined;
  }
};

/**
 * The URL of a fetch Response, or an empty string for a locally built one. A cached lightweight Response has no URL and
 * its getter would materialize it, so it counts as locally built.
 */
export const nativeResponseUrl = (response: Response, cache = readResponseCache(response)): string => {
  if (cache) return "";
  try {
    return response.url;
  } catch {
    return "";
  }
};

/**
 * The body streams already passed on to a Response copy: a stream is sent once, so a second use is refused even before
 * the first copy's adapter reads it. Only a stream, an object with a `getReader` function, is remembered: a string,
 * Buffer, Uint8Array or Blob body and a Response without a body stay reusable.
 */
const passedOnBodyStreams = new WeakSet<object>();

const isBodyStream = (body: unknown): body is object =>
  typeof body === "object" && body !== null && typeof (body as { getReader?: unknown }).getReader === "function";

/** Whether this body stream was already passed on to a Response copy. */
export const isBodyStreamPassedOn = (body: unknown): boolean =>
  isBodyStream(body) && passedOnBodyStreams.has(body);

/** Remembers a body stream passed on to a Response copy, so it is never passed on again. */
export const markBodyStreamPassedOn = (body: unknown): void => {
  if (isBodyStream(body)) passedOnBodyStreams.add(body);
};

/** A web ReadableStream that was disturbed (read or cancelled), even after its lock was released. */
const isStreamDisturbed = (stream: ReadableStream<unknown>): boolean => {
  try {
    // Node's types only list Node streams, but Readable.isDisturbed reads a web stream's disturbance too
    return Readable.isDisturbed(stream as unknown as Parameters<typeof Readable.isDisturbed>[0]);
  } catch {
    return false;
  }
};

/** Whether a kept body can still be sent: anything but a stream that is locked or was already read. */
export const isStreamSendable = (body: unknown): boolean =>
  !isBodyStream(body) || !((body as ReadableStream<unknown>).locked || isStreamDisturbed(body as ReadableStream<unknown>));

/**
 * Whether the Response's body was already read, its stream is locked or drained: sending such a body would crash the
 * adapter or answer empty. A cached lightweight Response has not materialized its body yet, so its raw cached stream is
 * checked directly.
 */
export const isResponseBodyUsed = (response: Response, cache = readResponseCache(response)): boolean => {
  if (cache) {
    const body = cache[1] as { getReader?: unknown; locked?: unknown } | null | undefined;
    if (typeof body !== "object" || body === null || typeof body.getReader !== "function") return false;
    const stream = body as ReadableStream<unknown>;
    return stream.locked === true || isStreamDisturbed(stream);
  }
  try {
    const body = response.body;
    return response.bodyUsed || body?.locked === true || (body != null && isStreamDisturbed(body));
  } catch {
    return true;
  }
};

/** Cancels a value with a `cancel()` method, a stream; a failed cancel, a locked stream's included, is ignored */
export const cancelStream = (body: unknown): void => {
  try {
    if (typeof body !== "object" || body === null) return;
    const cancel = (body as { cancel?: unknown }).cancel;
    if (typeof cancel !== "function") return;
    const result = cancel.call(body) as PromiseLike<unknown> | undefined;
    if (result && typeof result.then === "function") {
      result.then(undefined, () => {});
    }
  } catch {
    // The refusal or the answer stands
  }
};

/** The body of a Response, read from a lightweight one's cache so it is not materialized */
const responseBody = (response: Response): unknown => {
  const cache = readResponseCache(response);
  return cache ? cache[1] : response.body;
};

/**
 * Releases the body of a Response that is not sent (refused, or a bodyless status): a stream or upstream fetch is
 * cancelled. A stream another response is sending is left alone. Nothing here throws: a body that cannot be read or
 * cancelled (locked, already read, a throwing getter) never replaces the caller's own diagnostic.
 */
export const cancelResponseBody = (response: Response): void => {
  try {
    const body = responseBody(response);
    if (!isBodyStreamPassedOn(body)) cancelStream(body);
  } catch {
    // The refusal or the answer stands
  }
};

/**
 * Cancels the stream of an answer another one replaces, handed on or not, unless the answer that is sent carries that
 * same stream (`carried`). Nothing here throws.
 */
export const cancelReplacedBody = (response: Response, carried: unknown): void => {
  try {
    const body = responseBody(response);
    if (body !== carried) cancelStream(body);
  } catch {
    // The answer stands
  }
};
