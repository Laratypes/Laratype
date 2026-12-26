---
"@laratype/http": patch
---

A native Response returned by a middleware or handler is sent as a new copy as it is, with a stream body used once so build a new Response for each request and a decoded fetch result dropping Content-Encoding and Content-Length; on a contract route a native Response is refused with the generic server error once the handler step has completed.
