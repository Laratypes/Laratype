---
"@laratype/http": patch
---

A native Response returned by a middleware or handler is sent as it is; on a contract route a native Response returned by the handler is refused with the generic server error.
