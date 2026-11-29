import type { Http2Bindings, HttpBindings } from "@hono/node-server";

type Fetch = (request: Request, env: HttpBindings | Http2Bindings, ...rest: never[]) => unknown;
type Outgoing = HttpBindings["outgoing"] | Http2Bindings["outgoing"];
type ResponseCache = [number, unknown, HeadersInit];

/** The native Response, read before @hono/node-server installs its lightweight class globally (#276, H25). */
const NativeResponse = globalThis.Response;

/** @hono/node-server's own warning when its private response layout is not the one the guard reads (#292, H28). */
const layoutWarning = "[sauf] @hono/node-server's response layout changed: response stream errors are not guarded in this process (falling back to the adapter's own handling); update sauf or @hono/node-server";

/** The adapter's private layout, checked once per process: `unknown` until a probe can see its Response class. */
let adapterLayout: "unknown" | "checked" | "changed" = "unknown";
let warnedAboutLayout = false;

/**
 * The body a Response carries, read without materializing @hono/node-server's lightweight Response: its `body` getter
 * builds a full Response, which would take a string body off the adapter's fast path. The lightweight Response keeps
 * `[status, body, headers]` under a symbol described "cache".
 */
const readCache = (res: Response): ResponseCache | undefined => {
  for (const key of Object.getOwnPropertySymbols(res)) {
    if (key.description !== "cache") {
      continue;
    }
    const value = (res as unknown as Record<symbol, unknown>)[key];
    if (Array.isArray(value) && value.length === 3) {
      return value as ResponseCache;
    }
  }
  return undefined;
}

const peekBody = (res: Response): { body: unknown, cache?: ResponseCache } => {
  const cache = readCache(res);
  return cache ? { body: cache[1], cache } : { body: res.body };
}

const warnLayoutChanged = () => {
  if (warnedAboutLayout) {
    return;
  }
  warnedAboutLayout = true;
  adapterLayout = "changed";
  try {
    console.warn(layoutWarning);
  }
  catch {
    // A failing console.warn must not fail the request
  }
}

/**
 * Whether @hono/node-server's private layout is the one the guard reads (#292, H28). Once the adapter has installed
 * its lightweight Response globally, a probe response must carry the `[status, body, headers]` cache tuple. If it does
 * not, the guard cannot read a body without materializing the response, so it logs one warning and leaves responses to
 * @hono/node-server's own handling. A direct call with the native Response installed is checked on its first response.
 */
const adapterLayoutIsKnown = (): boolean => {
  if (adapterLayout !== "unknown") {
    return adapterLayout === "checked";
  }
  const AdapterResponse = globalThis.Response;
  if (AdapterResponse === NativeResponse) {
    return true;
  }
  let cache: ResponseCache | undefined;
  try {
    // A bodyless lightweight Response: its constructor caches `[200, null, undefined]` on the expected layout
    cache = readCache(new AdapterResponse(null));
  }
  catch {
    cache = undefined;
  }
  if (!cache) {
    warnLayoutChanged();
    return false;
  }
  adapterLayout = "checked";
  return true;
}

/**
 * The class to rebuild a cached response with: the adapter's lightweight Response, never a user subclass whose
 * constructor may not take `(body, init)` (#292, H28). The lightweight class is the one whose prototype is the native
 * Response. A non-cached response is rebuilt with the native Response, keeping the adapter's Content-Length path (H25).
 */
const responseClass = (res: Response, cached: boolean): typeof Response => {
  if (!cached) {
    return NativeResponse;
  }
  let cls: typeof Response | null = (res.constructor as typeof Response | undefined) ?? null;
  while (cls && cls !== NativeResponse && Object.getPrototypeOf(cls) !== NativeResponse) {
    cls = Object.getPrototypeOf(cls) as typeof Response | null;
  }
  return cls ?? NativeResponse;
}

/**
 * A client abort, told by the HTTP/1 response or by the HTTP/2 stream it wraps: `Http2ServerResponse` has no
 * `destroyed` (and its `closed` is undefined), so an HTTP/2 abort would otherwise look like a stream error (#292, H28).
 */
const outgoingGone = (outgoing: Outgoing) => {
  const stream = (outgoing as { stream?: { destroyed?: boolean, closed?: boolean } }).stream;
  return (outgoing as { destroyed?: boolean }).destroyed === true
    || (outgoing as { closed?: boolean }).closed === true
    || stream?.destroyed === true
    || stream?.closed === true;
}

/**
 * A pass-through of `body` that never errors. When `body` fails, the response is destroyed (the client sees
 * an aborted response), the error is reported once, and the stream handed to the adapter ends.
 */
const guardBody = (
  body: ReadableStream<Uint8Array>,
  outgoing: Outgoing,
  report: (error: unknown) => void,
) => {
  const reader = body.getReader();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let failed = false;
  let finished = false;
  // The response or its stream closed: the client left (or the adapter canceled this stream)
  let closed = false;
  const finish = () => {
    if (finished) {
      return;
    }
    finished = true;
    try {
      controller.close();
    }
    catch {
      // Already closed or canceled
    }
  }
  const fail = (error: unknown) => {
    if (failed) {
      return;
    }
    failed = true;
    // Already closed: the client went away first, and a body tied to the request signal failed because of it.
    // On HTTP/2 `outgoing.destroyed` is undefined; `outgoingGone` also reads the stream and the close event (#292)
    const clientGone = closed || outgoingGone(outgoing);
    // First, before the adapter ends the response: the socket closes and nothing more reaches the client
    if (!clientGone) {
      try {
        outgoing.destroy();
      }
      catch {
        // The response was destroyed between the check and here
      }
    }
    finish();
    if (clientGone) {
      return;
    }
    try {
      report(error);
    }
    catch {
      // A failing reporter must not error the stream: the adapter would write its message to the client
    }
  }
  // Also when no read is pending (the adapter waits for `drain`): the response is aborted at once
  reader.closed.catch(fail);
  // The source is canceled when the response closes, even if the adapter never read or canceled the guarded stream
  // (the client left before the adapter started writing): else `outgoing` lives as long as the source (an SSE stream).
  // Already destroyed (an async handler resolved after the client left): the adapter never reads it, cancel at once
  const cancelSource = () => {
    reader.cancel().catch(() => {});
  }
  const onClose = () => {
    closed = true;
    cancelSource();
  }
  if (outgoingGone(outgoing)) {
    cancelSource();
  }
  else {
    outgoing.once("close", onClose);
  }

  return new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    async pull(c) {
      let result: ReadableStreamReadResult<Uint8Array>;
      try {
        result = await reader.read();
      }
      catch (error) {
        fail(error);
        return;
      }
      if (result.done) {
        finish();
        return;
      }
      // The response is gone: never enqueue after `finish`, or the closed controller rejects and the adapter logs it
      if (failed || closed) {
        return;
      }
      try {
        c.enqueue(result.value);
      }
      catch {
        // Canceled between the check and the enqueue
      }
    },
    cancel(reason) {
      closed = true;
      return reader.cancel(reason);
    },
  }, { highWaterMark: 0 });
}

/**
 * Wraps the fetch callback given to @hono/node-server (#276). When a response body stream fails partway,
 * the adapter's own handler logs it and can write `Error: ${err.message}` to the client. Here the error is
 * logged once on the server and the response is destroyed, so the message never reaches the client.
 */
export const guardStreamErrors = <F extends Fetch>(
  fetch: F,
  report: (error: unknown) => void = (error) => console.error(error),
) => {
  // The startup check: when @hono/node-server has already installed its Response class (a direct call, or a later
  // app start), probe the layout now; else the first response probes it. A changed layout is not wrapped at all.
  if (!adapterLayoutIsKnown()) {
    return fetch;
  }
  if (adapterLayout === "unknown") {
    // `serve()` and `getRequestListener()` install the adapter's Response class synchronously after this call, so the
    // probe runs once the current stack unwinds, before the server takes requests
    queueMicrotask(() => {
      adapterLayoutIsKnown();
    });
  }
  const guard = (res: unknown, env: HttpBindings | Http2Bindings | undefined) => {
    // Not `instanceof Response`: the adapter replaces the global Response, and a native one (from fetch) is not an instance of it
    if (!env?.outgoing || typeof res !== "object" || res === null || !("body" in res && "headers" in res && "status" in res)) {
      return res;
    }
    if (!adapterLayoutIsKnown()) {
      return res;
    }
    const { body, cache } = peekBody(res as Response);
    if (typeof (body as ReadableStream | null)?.getReader !== "function") {
      return res;
    }
    const guarded = guardBody(body as ReadableStream<Uint8Array>, env.outgoing, report);
    try {
      // Status and headers only: the adapter never writes a statusText, and reading it would materialize the Response.
      // A cached one keeps its tuple's status and headers as they are: the `headers` getter turns plain headers into
      // a Headers, and the adapter then adds a default Content-Type the response never had.
      // Never `response.constructor`: a subclass may take other arguments (#292, H28)
      if (cache) {
        return new (responseClass(res as Response, true))(guarded, { status: cache[0], headers: cache[2] });
      }
      const { status, statusText, headers } = res as Response;
      return new NativeResponse(guarded, { status, statusText, headers });
    }
    catch {
      // A status or headers the native Response refuses (or another layout): leave the response to the adapter
      warnLayoutChanged();
      return res;
    }
  }

  return ((request: Request, env: HttpBindings | Http2Bindings, ...rest: never[]) => {
    const res = fetch(request, env, ...rest);
    return typeof (res as PromiseLike<unknown> | null)?.then === "function"
      ? Promise.resolve(res).then((value) => guard(value, env))
      : guard(res, env);
  }) as F;
}
