---
"@laratype/auth": patch
---

Breaking change: Yes. A token guard needs a user model with one top-level primary column: `issueToken()` and `verify()` refuse a model with a composite primary key or a primary key inside an embed with `InternalException`.

`verify()` updates only `last_used_at`. Entity-instance update hooks of the token model no longer run for this write.
