import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { isEqual } from "es-toolkit";
import { isBodylessStatus, validate } from "@laratype/contract";
import type { AnyEndpoint, StandardSchemaV1 } from "@laratype/contract";
import type { KernelRouteParams } from "../contracts";
import ResponseSupport from "../supports/Response";
import JsonResource from "../resource/json/JsonResource";
import ResponseKernel from "./Response";
import { isBodyHeader, isRedirectHeader } from "./bodyHeaders";
import { cancelResponseBody, isNativeResponse } from "./nativeResponse";
import { isProduction } from "../supports/runtime";

const fail = (route: string, message: string): never => {
  throw new Error(`[@laratype/http] ${route}: ${message}`);
};

/** The JSON text sent for a value: `JSON.stringify` gives none for `undefined` (or a function), which is sent as `null`. */
const serialize = (value: unknown): string => JSON.stringify(value) ?? "null";

/**
 * Dev-mode output validation: the handler's value against the endpoint's response schema. The handler's value is what
 * is sent, so the schema must also output that same JSON: a transform, or a key it strips (an entity's password
 * hash), would send what the client's `Jsonify<output>` type doesn't say. A mismatch is the server's bug, not the
 * client's, so it throws: the exception handler answers a generic 500 and logs the issues.
 */
const checkOutput = async (schema: StandardSchemaV1, value: unknown, text: string, route: string) => {
  const result = await validate(schema, value);
  if (!result.ok) {
    const issues = Object.entries(result.errors).map(([path, messages]) => `${path || "(root)"}: ${messages.join(", ")}`);
    return fail(route, `the handler's value does not match the endpoint's response schema (${issues.join("; ")})`);
  }
  if (!isEqual(JSON.parse(text), JSON.parse(serialize(result.value)))) {
    fail(route, "the endpoint's response schema changes the handler's value (a transform, or a key it strips), so the client's type would not match what is sent: return the schema's output");
  }
};

const isSuccess = (status: number) => status >= 200 && status <= 299;

/**
 * The success response of a `Route.api` route (H4 #107, docs/v1/http.md › Response from the contract). The status is
 * the endpoint's, never the method name's: `204` without a response schema, else `200` or the one of
 * `.response(schema, status)` / `.status(n)`. A body is the handler's value (a `JsonResource` is unwrapped) serialized
 * with `JSON.stringify`, so the frontend reads it as `Jsonify<output>`. A 204 / 205 or a schema-less endpoint sends no
 * body, whatever the handler returns.
 *
 * The handler may return the 0.5 `Response` for its headers and content; a 2xx status set on it must be the
 * endpoint's. A redirect or a non-2xx one (a middleware answering 401 or 429 without calling next) is not the
 * endpoint's success and keeps the 0.5 response. Its body and redirect headers (`BODY_HEADERS`, `REDIRECT_HEADERS`) are
 * dropped: the body sent here is the server's serialization, not the one they describe, and the resource is the
 * endpoint's. The `Location` and `Content-Location` of a `201 Created` are the exception: they name the created
 * resource, not the body (RFC 9110 §15.3.2, §8.7). An endpoint cannot declare a 3xx (its status is checked to be 2xx),
 * so a redirect is a 0.5 `Response`, sent as it is above.
 *
 * A native web `Response` as the final result once the handler step (handler plus interceptors) completed with a value
 * is refused before validation or serialization: the contract stays the authority, whoever built it. A middleware
 * answering while the handler step has not completed (no `next()`, `next()` threw, or it returns before the step ends)
 * may return one, and it is sent as it is, even when the handler step completes later.
 */
export const resolveContractResponse = async (
  ctx: Context,
  result: unknown,
  endpoint: AnyEndpoint,
  route: string,
  handlerCompleted = true,
) => {
  if (isNativeResponse(result)) {
    if (!handlerCompleted) {
      return ResponseKernel.resolveResponse(ctx, result, { name: route } as KernelRouteParams);
    }
    cancelResponseBody(result);
    throw new Error(
      `[@laratype/http] ${route}: a contract route cannot answer with a native Response once the handler step has completed: return the data that the endpoint declares, throw a contract error for an error answer, use the 0.5 Response helper for extra headers or a redirect, or use an ad-hoc route to send a native Response`,
    );
  }
  const support = result instanceof ResponseSupport ? result : undefined;
  const set = support?.getHttpStatus();
  if (support && (support.getRedirectUrl() || (set !== undefined && !isSuccess(set)))) {
    return ResponseKernel.resolveResponse(ctx, support);
  }

  const { status, response: schema } = endpoint.def;
  if (set !== undefined && set !== status) {
    fail(route, `the handler answered status ${set}, but the endpoint declares ${status}: declare it on the endpoint (.response(schema, ${set}) or .status(${set}))`);
  }
  const bodyless = !schema || isBodylessStatus(status);
  const value = bodyless ? undefined : JsonResource.toJson(support ? support.getContent() : result);
  // Serialized and checked before any header is set: the 500 of a value JSON.stringify throws on (a bigint, a cycle)
  // or of a failed check must not carry the handler's cookies or cache headers
  const text = bodyless ? undefined : serialize(value);
  if (text !== undefined && !isProduction()) {
    await checkOutput(schema!, value, text, route);
  }
  const headers = support?.getHeaders() ?? {};
  for (const name in headers) {
    // The body is JSON or nothing: the handler's Content-Type, Content-Length or Content-Encoding describes its own
    // body, not the one sent here (H4 #107, the BODY_HEADERS of #272), and a Location or Refresh sends the client
    // elsewhere. A 201's Location and Content-Location are not about the body: they name the created resource
    // (RFC 9110 §15.3.2, §8.7), and the endpoint's own status decides the 201, not the Response's (H32 #312)
    if (!Object.hasOwn(headers, name)) continue;
    const lower = name.toLowerCase();
    if (isBodyHeader(name) && !(status === 201 && lower === "content-location")) continue;
    if (isRedirectHeader(name) && !(status === 201 && lower === "location")) continue;
    ctx.header(name, headers[name]);
  }

  if (text === undefined) {
    return ctx.body(null, status as 204);
  }
  return ctx.body(text, status as ContentfulStatusCode, { "Content-Type": "application/json" });
};
