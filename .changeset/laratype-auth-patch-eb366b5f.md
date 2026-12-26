---
"@laratype/auth": patch
---

TokenGuard.attempt() checks every lookup field against its column type before any query or password check: a value that does not fit its column (code COLUMN_VALUE_TYPE), a relation field or an embedded field resolves null, numbers and booleans stay valid on columns of that type, a column transformer's to runs once, an unknown field name still rejects, and a database error rejects.
