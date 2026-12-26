---
"@laratype/http": patch
---

A native Response returned by a middleware or handler is sent as a new copy as it is; on a contract route a native Response is refused with the generic server error once the handler step has completed.
