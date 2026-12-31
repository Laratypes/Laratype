---
"@laratype/http": patch
---

Model binding needs a model with one primary column. On a 0.5 route a model with a composite primary key, or with its primary key inside an embedded class, is refused before any lookup: bind that param with a resolver function through Route.bind.
