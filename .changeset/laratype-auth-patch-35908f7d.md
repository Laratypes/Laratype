---
"@laratype/auth": patch
---

Breaking change: Yes. A model query that binds one parameter name to two binary values is accepted only for two `Buffer` values or two plain `Uint8Array` values of equal bytes: a mix of the two, or separate instances of a subclass, throws `InternalException`. Two arrays are one value when they have one length and equal items at every index; a hole and `undefined` differ. `TokenGuard.attempt()` passes on unchanged what a column transformer throws; only the refusal of the column value rule itself resolves `null`.
