---
"@laratype/http": patch
---

Breaking change: Yes. `next()` takes no `Response` and runs only until `handle` settles.

- Return a `Response` and throw an error; pass neither to `next()`. A `Response`, `response()` and `redirect()` included, is refused with a `TypeError`. Typed middleware refuses an `Error` with a `TypeError`; a 0.5 `Middleware` class answers the request with it. In a `catch`, use `throw error`.
- Call `next()` before `handle` returns or its promise settles; a later call is a `TypeError`. A `handle` that calls `next()` from a callback returns a promise that resolves after that call.
- A middleware or interceptor that returns `undefined` after a refused `next()` call answers the generic 500, unless an error is recorded.
