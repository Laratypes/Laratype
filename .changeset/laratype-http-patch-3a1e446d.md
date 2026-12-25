---
"@laratype/http": patch
---

A Route.model binding resolves a Laratype Model with a single primary key through find(id): a key that does not fit the model's primary key column is a miss and answers 404, matching a missing row. A plain TypeORM BaseEntity keeps findOne({ where }), a composite-key Model keeps the lookup by its first primary column, and an array handed as the route param answers 404 without a query.
