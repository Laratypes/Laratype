---
"@laratype/http": patch
---

Breaking change: Yes. A middleware may call `next()` once; a second call is a `TypeError`, for a 0.5 `Middleware` class as for typed middleware. An `Error` passed to a refused `next(error)` of a 0.5 class, in a call made before the request is answered, is the answer of the request, unless the `TypeError` leaves the middleware (`return next(error)` or `await next(error)`): that answers the generic 500.

Put a retry inside the handler or around the outgoing call, not around `next()`. In a `catch` around `next()`, rethrow with `throw error` instead of calling `next(error)`.
