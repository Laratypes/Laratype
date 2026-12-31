---
"@laratype/database": patch
---

The default route key lookup needs a model with one own primary column. findByRouteKey() without routeKeyName resolves the primary key as find() does: a composite or ambiguous primary key is refused with a ModelError before any query, and a single embedded primary key or a declared join column is filtered by its own column.
