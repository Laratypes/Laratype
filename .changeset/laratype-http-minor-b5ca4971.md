---
"@laratype/http": minor
---

Per-route request body limit (H48 #382): r.contract() accepts a partial json/form/multipart bodyLimit map and an endpoints callback can override it with r.bodyLimit(); a route that raises any kind defers its read to the request step after auth, middleware and policies, while a lowering route keeps the early read. RouteEntry.bodyLimit, the cached FormData walk and the sauf route:list Body limit column are included. A form body that a middleware read with c.req.formData() is measured by the FormData walk and answers 413 when the estimate passes the cap; raise or disable http.bodyLimit to accept a larger one. A route bodyLimit can only lower the cap of a body read before the request step.
