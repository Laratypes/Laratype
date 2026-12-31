---
"@laratype/auth": patch
---

Breaking change: Yes. A model query that binds one parameter name to two binary values is accepted only for two `Buffer` values or two plain `Uint8Array` values of equal bytes: a mix of the two, or separate instances of a subclass, throws `InternalException`. `TokenGuard.attempt()` passes a column transformer error on unchanged also when the error's `message` is not a string or its `code` or `message` getter throws.
