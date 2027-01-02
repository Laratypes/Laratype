---
"@laratype/auth": patch
---

Breaking change: Yes. A token guard needs a user model with one top-level primary column: `issueToken()` and `verify()` refuse a model with a composite primary key or a primary key inside an embed with `InternalException`.

`verify()` updates only `last_used_at`. Entity-instance update hooks of the token model no longer run for this write, and a subscriber of the token model gets only the updated column, not the loaded record. An update-date or version column changes with the write. A `last_used_at` column that is not updatable is not written.

A model query may bind one parameter name to two `Buffer` values, or to two plain `Uint8Array` values, of equal bytes. The error for a shared parameter name also suggests a string condition with a named parameter.
