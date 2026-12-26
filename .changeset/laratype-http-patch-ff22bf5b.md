---
"@laratype/http": patch
---

Route.api refuses an ad-hoc route and defineRouteGroup refuses a 0.5 route whose full joined path has a refused param regex, an unbalanced `{` or `}`, a segment starting with `:` that is not a complete param, a param regex containing `/` when the raw path ends with `?`, or a refused plain segment, using the same route path rule as endpoints and defineApi.
