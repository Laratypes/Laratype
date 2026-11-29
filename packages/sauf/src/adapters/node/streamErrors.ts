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

/** Statuses a response carries no body for: a native Response refuses a stream body at these (#292 review). */
const nullBodyStatuses = new Set([101, 204, 205, 304]);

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
    // The layout of the locked @hono/node-server 2.x: it caches `body == null` as `[status, null, headers]` without
    // building a native Response, so a bodyless probe is `[200, null, undefined]` on the expected layout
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

type PreparedResponse = { cls: typeof Response, init: ResponseInit };

/**
 * The class and init to rebuild `res` with. Read once, before the body is touched, so a throwing status, statusText or
 * headers getter cannot leave the original response locked (a rebuild failure falls back for that response only).
 */
const prepareResponse = (res: Response, cache: ResponseCache | undefined): PreparedResponse => {
  if (cache) {
    // The cached status and plain headers as they are: the `headers` getter would turn them into a Headers and add a
    // default Content-Type the response never had (H25)
    return { cls: responseClass(res, true), init: { status: cache[0], headers: cache[2] } };
  }
  return {
    cls: NativeResponse,
    init: { status: res.status, statusText: res.statusText, headers: res.headers },
  };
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
  // The replacement could not be built: the original body must go to the adapter untouched (#292 review)
  let released = false;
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
    if (failed || released) {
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

  const stream = new ReadableStream<Uint8Array>({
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

  return {
    stream,
    /**
     * Hand the body back untouched: the replacement could not be built. The reader lock is released and the close
     * listener removed; `fail` ignores the source from now on, so the adapter reads the original body as before.
     */
    release() {
      released = true;
      outgoing.off("close", onClose);
      try {
        reader.releaseLock();
      }
      catch {
        // A read already started (the replacement was built): the original body is not recoverable
      }
    },
  };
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
    const response = res as Response;
    // 101, 204, 205 and 304 have no body to stream; a native Response refuses a stream body at those, and the adapter
    // must send them as they are (#292 review)
    if (nullBodyStatuses.has(response.status)) {
      return res;
    }
    const { body, cache } = peekBody(response);
    if (typeof (body as ReadableStream | null)?.getReader !== "function") {
      return res;
    }
    let prepared: PreparedResponse;
    try {
      // Read the status, statusText and headers and validate them before the body is locked. This response falls back
      // on its own if they are unusable; it never changes the process-wide layout state (#292 review)
      prepared = prepareResponse(response, cache);
      new prepared.cls(null, prepared.init);
    }
    catch {
      return res;
    }
    const guarded = guardBody(body as ReadableStream<Uint8Array>, env.outgoing, report);
    try {
      // Never `response.constructor`: a subclass may take other arguments (#292, H28)
      return new prepared.cls(guarded.stream, prepared.init);
    }
    catch {
      // The source is still usable: release it to the adapter untouched. Only this response falls back (#292 review)
      guarded.release();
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
