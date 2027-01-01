---
"@laratype/http": patch
---

Breaking change: Yes. `next()` refuses more values, and a refused call that does not end the request is logged.

- `next()` of a 0.5 `Middleware` class, typed middleware and interceptors refuses a promise or another thenable with a `TypeError`. Await the value first.
- `next()` of an interceptor takes no argument: it refuses an `Error` or a `Response` with a `TypeError` (throw the error, or return the `Response`), and a thenable or an unreadable value. Any other argument is ignored, so `promise.then(next)` works.
- `next()` of all three refuses an object or function whose prototype or `then` cannot be read.
- A refused second or late `next(error)` of a 0.5 class records the error as the answer only when it is neither a thenable nor unreadable.
- A refused call whose failure is not the outcome of the request is logged once with `console.warn`, with the name of the middleware or interceptor and the reason.
