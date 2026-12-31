import type { HonoRequest } from "hono/request";
import type { ResolvedBodyLimit } from "../routing/api/types";

/**
 * The deferred body read of a raised contract route (docs/v1/http.md › Default body limit › Per-route body limit):
 * its body is read in the pipeline's `request` step, after the auth guard, route middleware and policies. A reader
 * that touches the body before then (the 0.5 `request.all()` on a route middleware) starts this same read, measured
 * against the smaller of the route's and the app's cap, and the `request` step awaits it.
 */
export interface DeferredBodyRead {
  /** The route's resolved per-kind caps. */
  readonly route: ResolvedBodyLimit;
  /** Starts the min-capped read once; every caller gets the same promise. */
  startMin(): Promise<unknown>;
  /** The read started so far, or `undefined` when none has started. */
  pending(): Promise<unknown> | undefined;
}

const reads = new WeakMap<HonoRequest, DeferredBodyRead>();

export const registerDeferredBodyRead = (
  request: HonoRequest,
  route: ResolvedBodyLimit,
  readMin: () => Promise<unknown>,
): DeferredBodyRead => {
  let pending: Promise<unknown> | undefined;
  const state: DeferredBodyRead = {
    route,
    startMin() {
      if (pending === undefined) {
        pending = readMin();
        // Mark the rejection handled until the request step awaits the same promise; a middleware that read `all()`
        // and then answered without next() must not leave an unhandled rejection behind
        pending.catch(() => {});
      }
      return pending;
    },
    pending: () => pending,
  };
  reads.set(request, state);
  return state;
};

export const deferredBodyReadOf = (request: HonoRequest): DeferredBodyRead | undefined => reads.get(request);

export const clearDeferredBodyRead = (request: HonoRequest): void => {
  reads.delete(request);
};

/**
 * Called by the 0.5 request's body readers on a deferred route (`request.all()`, `request.input()`): starts the
 * min-capped read so the `request` step cannot later raise the cap over a body already requested. No-op on every
 * other route.
 */
export const requestDeferredBodyRead = (request: HonoRequest): void => {
  deferredBodyReadOf(request)?.startMin();
};
