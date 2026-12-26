---
"@laratype/http": patch
---

A Route.model binding resolves every bound model through findOne({ where: { [primaryKey]: param } }): a column value type refusal (code COLUMN_VALUE_TYPE) is a miss and answers 404, matching a missing row, while every other error rejects; a param that is not a string is a miss before any query.
