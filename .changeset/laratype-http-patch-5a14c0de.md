---
"@laratype/http": patch
---

Breaking change: Yes. `next()` refuses more values, and a refused call that does not end the request is logged.

- `next()` of a 0.5 `Middleware` class and of typed middleware refuses a promise or another thenable with a `TypeError`. Await the value first.
- `next()` of an interceptor takes no argument: it refuses an `Error` or a `Response` with a `TypeError` (throw the error, or return the `Response`), and an unreadable value as below. Any other argument is ignored.
- `next()` of all three refuses an object or function whose prototype or `then` cannot be read.
- A refused call whose failure is not the outcome of the request is logged once with `console.warn`, with the name of the middleware or interceptor and the reason.
