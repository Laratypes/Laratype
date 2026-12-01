---
"@laratype/database": patch
---

findOneBy() refuses every where shape TypeORM would silently skip: a null or undefined value at any level, an empty where, a primitive on a relation key, a sparse relation array, a non-scalar column value inside an array or operator, and a non-key object inside a relation operator now throw before the query, and a shared sub-where that would expand past the node budget is refused. This is a behaviour change: a 0.5 call that relied on { x: undefined } as no filter now throws, and a relation operator on an entity binds the related row's key instead of the whole entity.
