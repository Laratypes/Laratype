import { HTTPException } from "hono/http-exception";
import type { HonoRequest } from "hono/request";
import { config } from "@laratype/core";
import type { ResolvedBodyLimit } from "../routing/api/types";
import { bodyCacheOf } from "./bodyCache";
import type { BodyCache } from "./bodyCache";

/**
 * The default request body limit (docs/v1/http.md › Default body limit): JSON, urlencoded and multipart bodies are
 * capped even when the app mounts no `bodyLimit`, so one large request cannot use as much memory as it likes.
 *
 * Enforced at the start of `readBody`, before any reader touches the stream. Not with a second Hono `bodyLimit`
 * mounted by the kernel: on Hono 4.9.6 two stacked `bodyLimit`s lose bytes of a multi-chunk body, and the outer one
 * answers its own 413 over the inner one's (H44 #341); 4.13.17 buffers the body itself and no longer loses the bytes,
 * but a second limiter would still read and buffer the whole body twice. An app's own `bodyLimit` stays the one limiter
 * in front of the pipeline, and the caps here can only tighten it: an app that needs a larger body raises
 * `http.bodyLimit`.
 */

/** The built-in caps in bytes: Fastify's JSON default, and a higher multipart cap for uploads. */
export const BODY_LIMIT_DEFAULTS = {
  json: 1_048_576,
  form: 1_048_576,
  multipart: 10_485_760,
} as const;

type MediaType = keyof typeof BODY_LIMIT_DEFAULTS;

/**
 * The media type before its parameters (RFC 9110 §8.3.1): the type and subtype are case-insensitive, the OWS before the
 * `;` is not part of them, and the parameters (`; charset=utf-8`, a quoted `;` inside a value, an empty one) never
 * change how the body is read.
 */
const leadingMediaType = (contentType: string): string => {
  const semicolon = contentType.indexOf(";");
  return (semicolon === -1 ? contentType : contentType.slice(0, semicolon)).trim().toLowerCase();
};

/** The `application` subtype of JSON: `json` itself, or a `+json` structured suffix (RFC 6838) with a non-empty name. */
const JSON_SUBTYPE = /^[a-z0-9!#$&^_.+-]+\+json$/;

/**
 * Whether the request's Content-Type is JSON: `application/json` or `application/*+json`, in any case, with any
 * parameters, and the OWS RFC 9110 §8.3.1 allows before the `;` (H31 #308). Broader than Hono's `validator('json')` on
 * purpose: the pipeline reads the body itself, so the parameters never decide, and a header Hono's regex rejects
 * (`application/json;`, a `_` in a parameter name, a quoted `;` in a value) is parsed as JSON instead of dropped to `{}`.
 */
export const isJsonMediaType = (contentType: string | undefined): boolean => {
  if (contentType === undefined) return false;
  const type = leadingMediaType(contentType);
  if (!type.startsWith("application/")) return false;
  const subtype = type.slice("application/".length);
  return subtype === "json" || JSON_SUBTYPE.test(subtype);
};

/** The two media types Hono's `parseBody()` reads as form fields. */
export type FormMediaType = "multipart/form-data" | "application/x-www-form-urlencoded";

/**
 * The form media type `formMediaType` answers, or `undefined`, from the three rules the `^4.8.0` peer range and the
 * 0.5 cap used:
 * - 4.8.0–4.12.27 (`parseBody` in `hono/utils/body.ts`): `contentType?.startsWith("multipart/form-data") || ...` on
 *   the value `headers.get("Content-Type")` returns (leading/trailing HTTP whitespace stripped by `Headers`; case and
 *   parameters as sent);
 * - 4.12.28+ (4.12.28 is the first release; `dist/utils/body.js:7`): `contentType?.split(";")[0].trim().toLowerCase()`
 *   compared exactly to the two types;
 * - the 0.5 default cap's own rule (`mediaTypeOf` before B30): `contentType.toLowerCase().startsWith(...)`, which also
 *   returns a form for a suffixed spelling (`Application/X-WWW-Form-Urlencodedx`) the two exact rules miss.
 * The helper keeps all three arms as the description of every spelling a peer or the old cap read as a form. Through
 * `readBody`, however, the arms decide nothing for a suffixed or embedded form name in the leading type: that header is
 * the form-name 400 before this helper or the cap runs, so the third arm does not restore a pipeline parse or cap. A
 * header the pipeline accepts has a leading type exactly one of the two form names; it is parsed, validated and capped
 * from that type, and a spelling no arm accepts is `{}` to the pipeline, as it is to `parseBody()` on every peer.
 * `readBody` also refuses a Content-Type holding more than one media type, or a form type name outside its leading media
 * type (Bun's form parser picks the type by a substring search over the whole header), before this helper or the cap
 * runs. The classifier and the default cap both use this helper (`mediaTypeOf`), so for an accepted header the parse and
 * the cap read the same leading type.
 */
export const formMediaType = (contentType: string | undefined): FormMediaType | undefined => {
  if (contentType === undefined) return undefined;
  const exact = contentType.split(";")[0]!.trim().toLowerCase();
  if (exact === "multipart/form-data" || exact === "application/x-www-form-urlencoded") return exact;
  if (contentType.startsWith("multipart/form-data")) return "multipart/form-data";
  if (contentType.startsWith("application/x-www-form-urlencoded")) return "application/x-www-form-urlencoded";
  const lower = contentType.toLowerCase();
  if (lower.startsWith("multipart/form-data")) return "multipart/form-data";
  if (lower.startsWith("application/x-www-form-urlencoded")) return "application/x-www-form-urlencoded";
  return undefined;
};

/**
 * The media type whose cap applies to a request, or `undefined` when no default cap applies (a media type the pipeline
 * does not parse). The form types come from `formMediaType`, the same union of the peer range's classifiers the parse
 * uses. `readBody` has already refused a Content-Type holding more than one media type or a form type name outside the
 * leading media type, so the cap and the parse see the same accepted leading type. JSON uses `isJsonMediaType`: the
 * leading media type only, its parameters ignored (H31 #308).
 */
const mediaTypeOf = (contentType: string | undefined): MediaType | undefined => {
  if (isJsonMediaType(contentType)) return "json";
  const form = formMediaType(contentType);
  if (form === "multipart/form-data") return "multipart";
  if (form === "application/x-www-form-urlencoded") return "form";
  return undefined;
};

/**
 * A configured cap: a finite byte count of 0 or more, `false` for no cap. Any other value (a string, a negative
 * number, `NaN`) is ignored and the built-in default stays, so a typo never removes the cap.
 */
const capOf = (value: unknown, fallback: number): number | false =>
  value === false ? false : (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback);

/**
 * `config()` types its path against the app's `Register` config interface. The framework reads an optional key no app
 * has to register, so the string overload is reached through this cast.
 */
const readConfig = config as unknown as (path: string) => unknown;

/**
 * Reads `http.bodyLimit` at the start of each body read. `ConfigLoadServiceProvider` runs before the kernel in an app;
 * a bare kernel (a test, a kernel booted without the config providers) has no config store yet, and the defaults apply.
 */
const configuredLimits = (): unknown => {
  try {
    return readConfig("http.bodyLimit");
  } catch {
    return undefined;
  }
};

/**
 * The app's caps in force: the configured value, else the built-in default, per media type; `false` is no cap.
 * `bodyLimit: false` disables all three caps; a value that is not an object leaves every default in place.
 */
const limitsOf = (configured: unknown): ResolvedBodyLimit => {
  if (configured === false) return { json: false, form: false, multipart: false };
  const values = configured !== null && typeof configured === "object" ? (configured as Record<string, unknown>) : {};
  return {
    json: capOf(values.json, BODY_LIMIT_DEFAULTS.json),
    form: capOf(values.form, BODY_LIMIT_DEFAULTS.form),
    multipart: capOf(values.multipart, BODY_LIMIT_DEFAULTS.multipart),
  };
};

/** The app caps at request time: without a config store yet (a bare kernel in a test) the built-in defaults apply. */
export const resolveAppBodyLimit = (): ResolvedBodyLimit => limitsOf(configuredLimits());

/**
 * The app caps at route mount, after the config is loaded: a config store that is still missing throws the config
 * error instead of freezing built-in defaults into the route (H48 #382).
 */
export const resolveAppBodyLimitAtBoot = (): ResolvedBodyLimit => limitsOf(readConfig("http.bodyLimit"));

/**
 * A route cap is a finite number or `false`: any other value, `undefined` included, falls back to the app cap so an
 * invalid or missing route entry can never remove the cap.
 */
export const routeCapOf = (value: unknown, appCap: number | false): number | false =>
  value === false || (typeof value === "number" && Number.isFinite(value)) ? value : appCap;

/** Whether a route raises any kind above the app cap: such a route defers its read to the `request` step. */
export const routeRaisesBodyLimit = (route: ResolvedBodyLimit, app: ResolvedBodyLimit = resolveAppBodyLimit()): boolean =>
  (["json", "form", "multipart"] as const).some((kind) => {
    const appCap = app[kind];
    const routeCap = routeCapOf(route[kind], appCap);
    // An app cap of `false` has no limit to raise above: any route value is a lowering there (docs/v1/http.md)
    return appCap !== false && routeCap !== false && routeCap > appCap;
  });

export interface BodyLimitReadOptions {
  /** The route's resolved caps, when it overrides the app value. */
  readonly route?: ResolvedBodyLimit;
  /** `route`: use the route cap as it is; `min` (any read outside the request step's own read): the smaller cap. */
  readonly mode?: "route" | "min";
}

/** The smaller of two caps, where `false` is no cap at all. */
const minCap = (left: number | false, right: number | false): number | false => {
  if (left === false) return right;
  if (right === false) return left;
  return Math.min(left, right);
};

/** The cap that applies to a media type: the app cap, or the route's in `route` mode or the smaller one in `min` mode. */
const capOfKind = (kind: MediaType, options: BodyLimitReadOptions | undefined): number | false => {
  const appCap = resolveAppBodyLimit()[kind];
  if (options?.route === undefined) return appCap;
  // An invalid or undefined route kind falls back to the app cap in both modes; it is never "no cap"
  const routeCap = routeCapOf(options.route[kind], appCap);
  return options.mode === "route" ? routeCap : minCap(routeCap, appCap);
};

/**
 * Whether Hono's body cache is already filled: an earlier middleware read the body through one of Hono's readers or
 * parsed it as a form. A raised route checks this at the start of the `request` step, so a body cached before then is
 * measured against the smaller of the route's and the app's cap.
 */
export const hasCachedBody = (request: HonoRequest): boolean => {
  const cache = bodyCacheOf(request);
  return (
    cache.arrayBuffer !== undefined ||
    cache.blob !== undefined ||
    cache.text !== undefined ||
    cache.formData !== undefined ||
    cache.parsedBody !== undefined
  );
};

const PAYLOAD_TOO_LARGE = Symbol.for("laratype.http.payloadTooLarge");

/**
 * The 413, byte for byte Hono `bodyLimit`'s default answer: `Payload Too Large` as `text/plain`, which the exception
 * filter sends as it is. Branded, so a read turns it into this 413 and never the malformed-body 400, and another copy
 * of this module still recognizes it.
 */
const payloadTooLarge = (): HTTPException => {
  const error = new HTTPException(413, { res: new Response("Payload Too Large", { status: 413 }) });
  return Object.assign(error, { [PAYLOAD_TOO_LARGE]: true });
};

export const isPayloadTooLarge = (error: unknown): boolean =>
  typeof error === "object" && error !== null && (error as Record<symbol, unknown>)[PAYLOAD_TOO_LARGE] === true;

/** Whether a cache entry is a promise that has not settled yet, settled to a value, or failed: failures are left to the read. */
const settle = async <T>(value: Promise<T> | T): Promise<T | undefined> => {
  try {
    return await value;
  } catch {
    return undefined;
  }
};

/**
 * The size of a body an earlier middleware already read through Hono's cache. A rejection is left to the read itself:
 * a `BodyLimitError` must reach `bodyLimit`'s handler, and a malformed body its 400. `undefined` when the cache holds
 * no bytes or text.
 */
const cachedBytes = async (cache: BodyCache): Promise<number | undefined> => {
  if (cache.arrayBuffer !== undefined) return (await settle(cache.arrayBuffer))?.byteLength;
  if (cache.blob !== undefined) return (await settle(cache.blob))?.size;
  if (cache.text !== undefined) {
    const text = await settle(cache.text);
    return text === undefined ? undefined : new TextEncoder().encode(text).byteLength;
  }
  return undefined;
};

/**
 * A lower-bound estimate of the bytes a cached `FormData` keeps (docs/v1/http.md › Default body limit › Invariants ›
 * Cached bodies): walks its own `entries()`, adding each field name's `length`, its value's size (a string field's
 * `length`, or a `File`/`Blob`'s `size`) and 1 for the separator before every entry after the first. The lengths are
 * UTF-16 code units, a lower bound of the UTF-8 bytes. The walk stops as soon as the estimate passes `cap`: the first
 * entry can add 0 and every later entry adds at least 1, so a numeric cap bounds it to `cap + 2` entries. A value that
 * is not a real `FormData` (including a `Proxy` of one) is not measured and answers `undefined`; the estimate is not
 * a measure of peak memory.
 */
export const formDataEstimate = (value: unknown, cap: number): number | undefined => {
  let iterator: IterableIterator<[string, FormDataEntryValue]>;
  let next: IteratorResult<[string, FormDataEntryValue]>;
  try {
    // `instanceof` is inside the try: a Proxy can throw from its `getPrototypeOf` trap
    if (typeof FormData === "undefined" || !(value instanceof FormData)) return undefined;
    iterator = FormData.prototype.entries.call(value) as IterableIterator<[string, FormDataEntryValue]>;
    // The brand check: a Proxy around a FormData passes `instanceof`, and the native iterator throws on it by its first
    // step at the latest. A first step costs the same whatever the number of entries, unlike a lookup by name
    next = iterator.next();
  } catch {
    return undefined;
  }
  let size = 0;
  let entries = 0;
  for (;; next = iterator.next()) {
    if (next.done === true) return size;
    const [name, field] = next.value;
    if (entries > 0) size += 1;
    entries += 1;
    size += name.length + (typeof field === "string" ? field.length : field.size);
    if (size > cap) return size;
  }
};

/**
 * Caps the body before the pipeline reads it. A declared Content-Length over the cap is refused without reading the
 * stream. Otherwise the stream is counted: a missing or smaller Content-Length is not trusted, and the read errors on
 * the chunk that crosses the cap, so the source is not pulled further (the streams' own read-ahead aside). A body an
 * earlier middleware cached is measured from the cache instead: bytes or text exactly, a cached `FormData` through
 * the bounded estimate above.
 */
export const enforceBodyLimit = async (request: HonoRequest, options?: BodyLimitReadOptions): Promise<void> => {
  const type = mediaTypeOf(request.header("Content-Type"));
  if (type === undefined) return;
  const cap = capOfKind(type, options);
  if (cap === false) return;
  const cache = bodyCacheOf(request);
  if (cache.arrayBuffer !== undefined || cache.blob !== undefined || cache.text !== undefined) {
    const bytes = await cachedBytes(cache);
    if (bytes !== undefined && bytes > cap) throw payloadTooLarge();
    // The cache serves the read; there is no stream left to wrap
    if (bytes !== undefined) return;
  }
  if (cache.formData !== undefined) {
    const formData = await settle(cache.formData);
    const estimate = formDataEstimate(formData, cap);
    if (estimate !== undefined) {
      if (estimate > cap) throw payloadTooLarge();
      // The cache serves the parsed FormData; its bytes are already spent
      return;
    }
  }
  const raw = request.raw;
  if (raw.body === null || raw.bodyUsed) return;
  const contentLength = raw.headers.get("Content-Length");
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isInteger(declared) && declared > cap) throw payloadTooLarge();
  }
  let size = 0;
  const limited = raw.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > cap) controller.error(payloadTooLarge());
        else controller.enqueue(chunk);
      },
    }),
  );
  // Hono's own bodyLimit replaces `raw` the same way; Node's fetch needs `duplex` for a streamed request body
  const init: RequestInit & { duplex: "half" } = { body: limited, duplex: "half" };
  request.raw = new Request(raw, init);
};
