---
"@laratype/auth": patch
---

Breaking change: Yes. A lookup value is a string, a boolean or a finite number (any other value resolves `null`), and after the column's `transformer.to` it must fit its column by the rule in `docs/v1/database.md` › Model: pass `String(value)` on a string-like or enum column, a number or a plain decimal string on a numeric column, a boolean, `0`, `1`, `"0"` or `"1"` on a boolean column, and a string on a date/time column. A `transformer.to` that returns something other than a scalar (a `FindOperator`, for example) resolves `null` too.

TokenGuard.attempt() checks every lookup field by column or relation property path against that rule before the lookup; a composite relation name resolves `null`, the name of an embed (top-level or nested) resolves `null`, an unknown name or a leaf that exists only inside an embed goes to TypeORM's own refusal after the known fields are checked, a transformer.to that throws rejects, and the lookup query stays TypeORM's `where(where)` with the column transformer's `to` running twice for one attempt (the check and the query).
