import { isNativeResponse } from "../response/nativeResponse";

/** The brand of the framework `Response` class: a `Symbol.for` key, so it holds across two copies of @laratype/http. */
export const FRAMEWORK_RESPONSE: unique symbol = Symbol.for("laratype.http.response");

/** Whether `value` is an answer: a web `Response`, of this realm or another one, or the framework `Response` class. */
export const isResponse = (value: unknown): boolean => {
  if (typeof value !== "object" || value === null) return false;
  if (isNativeResponse(value)) return true;
  try {
    return (value as { readonly [FRAMEWORK_RESPONSE]?: unknown })[FRAMEWORK_RESPONSE] === true;
  } catch {
    // A value whose brand cannot be read (a strict Proxy) is not a Response
    return false;
  }
};
