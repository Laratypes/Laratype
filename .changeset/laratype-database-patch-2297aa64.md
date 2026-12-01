---
"@laratype/database": patch
---

findOneBy() now refuses the where shapes TypeORM would skip or bind as `'[object Object]'`: a null or undefined value at any level, an empty object or array root, a primitive on a relation key, a sparse relation array, a non-scalar column value inside an array or operator, a view on a non-binary column or a `Uint16Array` / `DataView` on a binary one, and a non-key object inside a relation operator throw a documented diagnostic before the query; a shared sub-where that would expand past the node budget is refused. This is a behaviour change: a 0.5 call that relied on `{ x: undefined }` as no filter now throws, and a relation operator on an entity binds the related row's key instead of the whole entity.
