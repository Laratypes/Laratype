---
"@laratype/contract": patch
---

Route path check: a param must not be named `__proto__`, `constructor` or `prototype`. A leading lookaround group that ends the regex is refused also when it holds nested groups. `apiPaths()` and `apiRoutes()` check the joined path (folder prefix and endpoint path), so the router, the typed client and the OpenAPI output refuse the same routes with the same message.
