---
"@laratype/http": patch
---

Route.model binding resolves a path key through the model's find(id): a key that does not fit the model's primary key column is a miss and answers 404, matching a missing row.
