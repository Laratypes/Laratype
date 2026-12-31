---
"@laratype/http": patch
---

Breaking change: Yes. `next()` takes no `Response` and runs only until `handle` settles.

- Return a `Response` and throw an error; pass neither to `next()`. A `Response`, `response()` and `redirect()` included, is refused with a `TypeError`. Typed middleware refuses an `Error` of any realm with a `TypeError`; a 0.5 `Middleware` class answers the request with it. In a `catch`, use `throw error`.
- Call `next()` before `handle` returns or, when it returns a promise, before the pipeline sees that the promise has settled; a later call is a `TypeError`. A `handle` that calls `next()` from a callback returns a promise that resolves after that call.
- A middleware or interceptor that returns `undefined` after a refused `next()` call answers what refused the call, as it answers a thrown error: a `TypeError` (the generic 500, logged), unless reading the extension threw. A recorded error wins.
