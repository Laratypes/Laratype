---
"@laratype/http": patch
---

Breaking change: Yes. A middleware may call `next()` once; a second call is a `TypeError`, for a 0.5 `Middleware` class as for typed middleware.

Put a retry inside the handler or around the outgoing call, not around `next()`. In a `catch` around `next()`, rethrow with `throw error` instead of calling `next(error)`.
