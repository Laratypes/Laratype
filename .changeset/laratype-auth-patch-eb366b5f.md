---
"@laratype/auth": patch
---

Breaking change: Yes. A lookup value, after the column's `transformer.to`, must fit its column by the rule in `docs/v1/database.md` › Model — string-like (including an enum column: pass `String(value)`), numeric (a finite number, a bigint, a boolean or a plain decimal string), boolean (`true`, `false`, `0`, `1`, `"0"` or `"1"`), date/time (`Date` or a string) and binary (a scalar) columns — and a `transformer.to` that returns something other than a scalar (a `FindOperator`, for example) resolves `null` too, so pass `String(value)` on a string-like or enum column, a plain decimal string on a numeric column, and a `Date` or a string on a date/time column.

TokenGuard.attempt() checks every lookup field by column or relation property path against that rule before the lookup; a composite relation name resolves `null`, the name of an embed (top-level or nested) resolves `null`, an unknown name or a leaf that exists only inside an embed goes to TypeORM's own refusal after the known fields are checked, a transformer.to that throws rejects, and the lookup query stays TypeORM's `where(where)` with the column transformer's `to` running twice for one attempt (the check and the query).
